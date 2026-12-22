use super::{dispatch::session, *};
use serde_json::json;
use std::sync::atomic::AtomicUsize;

const MAX_REQUESTS: usize = 2;
const PARALLEL_READS: usize = 3;
static REQUESTS: AtomicUsize = AtomicUsize::new(0);

struct Permit;

impl Permit {
    fn acquire() -> Result<Self, String> {
        let mut count = REQUESTS.load(Ordering::Acquire);
        loop {
            if count >= MAX_REQUESTS {
                return Err("CLI 能力查询正在进行，请稍后重试".into());
            }
            match REQUESTS.compare_exchange_weak(
                count,
                count + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Ok(Self),
                Err(current) => count = current,
            }
        }
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        REQUESTS.fetch_sub(1, Ordering::AcqRel);
    }
}

pub(super) struct Query {
    catalog: AgentCatalog,
    cwd: PathBuf,
    backend: String,
    model: String,
    permission: String,
}

pub(super) struct PendingQuery {
    caller: String,
    reply: Reply<String>,
    result: oneshot::Receiver<Result<String, String>>,
    deadline: Instant,
}

impl PendingQuery {
    pub(super) fn new(
        caller: String,
        reply: Reply<String>,
        result: oneshot::Receiver<Result<String, String>>,
    ) -> Self {
        Self {
            caller,
            reply,
            result,
            deadline: Instant::now() + Duration::from_secs(95),
        }
    }
}

pub(super) fn prepare(actor: &mut Actor, group: &Group, caller: &str) -> Result<Query, String> {
    let current = session(actor, caller)?;
    let cwd = if let Some(agent) = group.find(caller) {
        agent.cwd.clone()
    } else if current.project_id.is_empty() {
        user_home_directory()?.to_string_lossy().into_owned()
    } else {
        actor
            .store
            .project_path(&current.project_id)
            .map_err(|error| error.to_string())?
            .to_string_lossy()
            .into_owned()
    };
    let permission = session(actor, &group.root)?.permission_mode.as_str().into();
    Ok(Query {
        catalog: actor.agent_catalog()?,
        cwd: PathBuf::from(cwd),
        backend: current.backend.as_str().into(),
        model: current.model,
        permission,
    })
}

pub(super) fn start(
    query: Query,
    cache: Arc<crate::model_catalog::CatalogCache>,
) -> Result<oneshot::Receiver<Result<String, String>>, String> {
    start_with(query, move |backend, cwd, selected| {
        cache.load(backend, cwd, selected, true)?.models
    })
}

fn start_with(
    query: Query,
    reader: impl Fn(&BackendView, &Path, &str) -> Result<ModelCatalogView, String>
    + Send
    + Sync
    + 'static,
) -> Result<oneshot::Receiver<Result<String, String>>, String> {
    let permit = Permit::acquire()?;
    let (sender, result) = oneshot::channel();
    thread::Builder::new()
        .name("oint-cli-capabilities".into())
        .spawn(move || {
            let _permit = permit;
            let value = read_parallel(&query, &reader, &|| sender.is_closed());
            let _ = sender.send(Ok(value));
        })
        .map_err(|error| format!("无法启动 CLI 能力查询：{error}"))?;
    Ok(result)
}

fn model_value(model: &ModelView) -> Value {
    json!({
        "id":model.id,"label":model.label,"description":model.description,"aliases":model.aliases,
        "reasoningEfforts":model.reasoning_efforts,"defaultReasoningEffort":model.default_reasoning_effort
    })
}

fn backend_value(backend: &BackendView) -> Value {
    json!({
        "id":backend.id,"label":backend.label,"enabled":backend.enabled,"available":backend.enabled && backend.available,
        "status":backend.status,"error":backend.error,"launchMode":backend.launch_mode,
        "models":[],"defaultModel":"","defaultReasoningEffort":"",
        "liveSteering":false,"workspaceModes":["shared","worktree"]
    })
}

fn read_parallel(
    query: &Query,
    reader: &(impl Fn(&BackendView, &Path, &str) -> Result<ModelCatalogView, String> + Sync),
    cancelled: &(impl Fn() -> bool + Sync),
) -> String {
    let enabled: Vec<&BackendView> = query
        .catalog
        .backends
        .iter()
        .filter(|backend| backend.enabled && backend.available)
        .collect();
    let next = AtomicUsize::new(0);
    let output = Mutex::new(
        enabled
            .iter()
            .map(|backend| backend_value(backend))
            .collect::<Vec<_>>(),
    );
    let work = || {
        loop {
            if cancelled() {
                break;
            }
            let index = next.fetch_add(1, Ordering::Relaxed);
            let Some(backend) = enabled.get(index) else {
                break;
            };
            let selected = if backend.id == query.backend {
                &query.model
            } else {
                ""
            };
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                reader(backend, &query.cwd, selected)
            }))
            .unwrap_or_else(|_| Err("CLI 模型目录查询意外中断，请重试".into()));
            let mut output = output.lock().unwrap_or_else(|error| error.into_inner());
            let value = &mut output[index];
            match result {
                Ok(catalog) => {
                    value["models"] =
                        json!(catalog.models.iter().map(model_value).collect::<Vec<_>>());
                    value["defaultModel"] = json!(catalog.default_model);
                    value["defaultReasoningEffort"] = json!(catalog.default_reasoning_effort);
                }
                Err(error) => {
                    value["optionsError"] = json!(error);
                }
            }
        }
    };
    thread::scope(|scope| {
        for _ in 1..PARALLEL_READS.min(enabled.len()) {
            if thread::Builder::new()
                .name("oint-cli-options".into())
                .spawn_scoped(scope, work)
                .is_err()
            {
                break;
            }
        }
        work();
    });
    let backends = output
        .into_inner()
        .unwrap_or_else(|error| error.into_inner());
    json!({
        "backends":backends,"sendModes":["auto","queue","restart"],"workspaces":["shared","worktree"],
        "freshContext":true,"permissionModes":["ask-for-approval","auto-edit","full-access"],
        "permissionScope":"root","defaultPermission":query.permission
    }).to_string()
}

pub(super) fn pump(actor: &mut Actor) {
    let mut pending = Vec::new();
    for mut query in std::mem::take(&mut actor.groups.queries) {
        if query.reply.is_closed() {
            continue;
        }
        let result = if Instant::now() >= query.deadline {
            Some(Err("CLI 能力查询超时，请检查启动配置后重试".into()))
        } else {
            match query.result.try_recv() {
                Ok(value) => Some(value),
                Err(oneshot::error::TryRecvError::Empty) => None,
                Err(oneshot::error::TryRecvError::Closed) => {
                    Some(Err("CLI 能力查询已中断，请重试".into()))
                }
            }
        };
        if let Some(result) = result {
            let allowed = actor.collaboration_group(&query.caller, &json!({}));
            let _ = query.reply.send(allowed.and(result));
        } else {
            pending.push(query);
        }
    }
    actor.groups.queries = pending;
}

#[cfg(test)]
mod tests;
