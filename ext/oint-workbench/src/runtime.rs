//! Application-owned actor. Neither a TSX view nor a subscription owns execution.
use base64::Engine as _;
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use oint_cli::{ManagedProcess, ProcessError, ProcessEvent, process::ProcessStop};
use oint_core::{TurnStatus, Workbench};
use serde_json::Value;
#[cfg(test)]
use serde_json::json;

#[path = "runtime/approval.rs"]
mod approval;
#[path = "runtime/code_index.rs"]
mod code_index;
#[path = "runtime/collaboration/mod.rs"]
mod collaboration;
#[path = "runtime/connection.rs"]
mod connection;
#[path = "runtime/discovery.rs"]
mod discovery;
#[path = "runtime/execution.rs"]
mod execution;
#[cfg(test)]
#[path = "runtime/fixture.rs"]
mod fixture;
#[path = "runtime/native_tools.rs"]
mod native_tools;
#[path = "runtime/persistent.rs"]
mod persistent;
#[path = "runtime/policy.rs"]
mod policy;
#[path = "runtime/project_board.rs"]
mod project_board;
#[path = "runtime/skills.rs"]
pub(crate) mod skills;
#[path = "runtime/stream.rs"]
mod stream;
#[path = "runtime/toolbox.rs"]
mod toolbox;
#[path = "runtime/web_search.rs"]
mod web_search;
use connection::Connection;
pub(crate) use discovery::resolve as resolve_launcher;
use discovery::*;
use tokio::sync::{oneshot, watch};

use crate::code_index_dto::*;
use crate::collaboration_dto::CollaborationStateView;
use crate::dto::*;
use crate::project_board_dto::{BoardAction, ProjectBoardView};

type Reply<T> = oneshot::Sender<Result<T, String>>;
const MAX_CONNECTIONS: usize = 8;
const MAX_INPUT: usize = 64 * 1024;
const MAX_TURN_INPUT: usize = oint_core::MAX_INPUT_BYTES;
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);
const PROFILE_ENV: &str = "OINT_PROFILE_ACTOR";
const PROFILE_SLOW_TICK: Duration = Duration::from_millis(100);

fn actor_profile_enabled() -> bool {
    std::env::var_os(PROFILE_ENV).is_some_and(|value| {
        let value = value.to_string_lossy();
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

pub(crate) fn user_home_directory() -> Result<PathBuf, String> {
    #[cfg(windows)]
    let configured = std::env::var_os("USERPROFILE")
        .filter(|value| !value.is_empty())
        .or_else(|| std::env::var_os("HOME").filter(|value| !value.is_empty()));
    #[cfg(not(windows))]
    let configured = std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|value| !value.is_empty()));
    let path = configured
        .map(PathBuf::from)
        .ok_or("无法确定系统用户目录")?;
    if !path.is_absolute() || !path.is_dir() {
        return Err("系统用户目录必须是已存在的绝对目录".into());
    }
    path.canonicalize()
        .map_err(|error| format!("无法解析系统用户目录：{error}"))
}

pub(crate) struct SessionCommandContext {
    pub root: PathBuf,
    pub backend: BackendView,
    pub model: String,
    pub live: Option<CommandCatalogView>,
}

pub(crate) enum Command {
    Overview(Reply<OverviewView>),
    ProjectRoot {
        project: String,
        reply: Reply<PathBuf>,
    },
    TaskWorkspace {
        project: String,
        task: String,
        reply: Reply<(PathBuf, PathBuf, oint_git::project_task::TaskWorkspace)>,
    },
    AddProject {
        path: String,
        reply: Reply<ProjectView>,
    },
    RemoveProject {
        project: String,
        reply: Reply<bool>,
    },
    DeleteSession {
        session: String,
        reply: Reply<bool>,
    },
    NewSession {
        project: String,
        reply: Reply<SessionView>,
    },
    GetSession {
        session: String,
        reply: Reply<Option<SessionView>>,
    },
    ProjectBoardGet {
        project: String,
        reply: Reply<ProjectBoardView>,
    },
    ProjectBoardAction {
        project: String,
        action: BoardAction,
        reply: Reply<ProjectBoardView>,
    },
    OpenBoardConversation {
        project: String,
        task: Option<String>,
        reply: Reply<SessionView>,
    },
    OpenSideConversation {
        parent: String,
        reply: Reply<SessionView>,
    },
    AgentCatalog {
        refresh: bool,
        reply: Reply<AgentCatalog>,
    },
    SessionCommandContext {
        session: String,
        reply: Reply<SessionCommandContext>,
    },
    ConfigureBackend {
        backend: String,
        enabled: bool,
        path: String,
        model: String,
        launch_mode: String,
        magpie_executable: String,
        reply: Reply<AgentCatalog>,
    },
    SetDefaults {
        backend: String,
        permission_mode: String,
        reply: Reply<AgentCatalog>,
    },
    ConfigureSession {
        session: String,
        backend: String,
        model: String,
        reasoning_effort: String,
        permission_mode: String,
        session_mode: Option<String>,
        reply: Reply<SessionView>,
    },
    UpdateProject {
        project: String,
        name: String,
        icon: String,
        reply: Reply<ProjectView>,
    },
    ProjectImage {
        icon: String,
        reply: Reply<crate::files::VerifiedImage>,
    },
    RenameSession {
        session: String,
        title: String,
        reply: Reply<SessionView>,
    },
    ArchiveSession {
        session: String,
        archived: bool,
        reply: Reply<SessionView>,
    },
    Preferences(Reply<Vec<PreferenceView>>),
    BuiltinToolDefinition {
        name: String,
        reply: Reply<String>,
    },
    SetPreference {
        key: String,
        value: String,
        reply: Reply<bool>,
    },
    Page {
        session: String,
        before: Option<i64>,
        reply: Reply<SessionPage>,
    },
    MessageText {
        id: String,
        offset: u64,
        tool_input: bool,
        reply: Reply<String>,
    },
    NativeTranscriptPage {
        owner: String,
        backend: String,
        agent: String,
        before: Option<i64>,
        reply: Reply<NativeTranscriptPageView>,
    },
    NativeTranscriptText {
        owner: String,
        backend: String,
        agent: String,
        message: String,
        offset: u64,
        tool_input: bool,
        reply: Reply<String>,
    },
    Start {
        session: String,
        command: String,
        text: String,
        attachments: Vec<oint_core::MessageAttachment>,
        reply: Reply<TurnView>,
    },
    ImportAttachment {
        name: String,
        media_type: String,
        bytes: Vec<u8>,
        reply: Reply<oint_core::MessageAttachment>,
    },
    ReadAttachment {
        attachment: oint_core::MessageAttachment,
        reply: Reply<Vec<u8>>,
    },
    Cancel {
        session: String,
        turn: String,
        reply: Reply<bool>,
    },
    Approve {
        session: String,
        approval: String,
        turn: String,
        answer: ApprovalAnswer,
        reply: Reply<bool>,
    },
    CollaborationState {
        session: String,
        reply: Reply<CollaborationStateView>,
    },
    CollaborationAction {
        session: String,
        tool: String,
        input: Value,
        reply: Reply<String>,
    },
    PersistentStatus {
        session: String,
        reply: Reply<PersistentStatusView>,
    },
    ResolveProgress {
        session: String,
        source: String,
        reply: Reply<PersistentStatusView>,
    },
    ApplyModelCatalog {
        backend: String,
        identity: String,
        catalog: ModelCatalogView,
    },
    CodeIndexStatus {
        project_id: String,
        check_stale: bool,
        reply: Reply<ProjectIndexStatusView>,
    },
    CodeIndexStart {
        project_id: String,
        full: bool,
        reply: Reply<ProjectIndexStatusView>,
    },
    CodeIndexCancel {
        project_id: String,
        reply: Reply<bool>,
    },
    CodeIndexClear {
        project_id: String,
        reply: Reply<ProjectIndexStatusView>,
    },
    Skills(Reply<Vec<crate::dto::SkillView>>),
    ReadSkill {
        id: String,
        path: Option<String>,
        reply: Reply<crate::dto::SkillFileView>,
    },
    ImportSkill {
        source_path: String,
        reply: Reply<crate::dto::SkillView>,
    },
    CreateSkill {
        name: String,
        description: String,
        content: String,
        reply: Reply<crate::dto::SkillView>,
    },
    CopySkill {
        id: String,
        name: String,
        description: String,
        content: String,
        reply: Reply<crate::dto::SkillView>,
    },
    UpdateSkill {
        id: String,
        name: String,
        description: String,
        content: String,
        reply: Reply<crate::dto::SkillView>,
    },
    SetSkillEnabled {
        id: String,
        enabled: bool,
        reply: Reply<crate::dto::SkillView>,
    },
    DeleteSkill {
        id: String,
        reply: Reply<bool>,
    },
}

/// Event-driven wakeup signal for the actor thread so idle dispatch latency
/// stays sub-millisecond while idle CPU usage approaches zero.
#[derive(Default)]
pub(crate) struct ActorWake {
    notified: Mutex<bool>,
    condvar: Condvar,
}

impl ActorWake {
    pub(crate) fn wake(&self) {
        let mut notified = self.notified.lock().unwrap_or_else(|e| e.into_inner());
        *notified = true;
        self.condvar.notify_one();
    }

    pub(crate) fn wait(&self, timeout: Duration) {
        let mut notified = self.notified.lock().unwrap_or_else(|e| e.into_inner());
        if *notified {
            *notified = false;
            return;
        }
        let (mut guard, _) = self
            .condvar
            .wait_timeout(notified, timeout)
            .unwrap_or_else(|e| e.into_inner());
        *guard = false;
    }
}

/// The handle owns a single actor, bounded queues and coalesced change notifications.
/// Dropping the final handle asks the actor to release only its owned processes.
pub(crate) struct Client {
    normal: SyncSender<Command>,
    control: SyncSender<Command>,
    stopped: Arc<AtomicBool>,
    wake: Arc<ActorWake>,
    changes: watch::Receiver<ChangeStamp>,
    model_cache: Arc<crate::model_catalog::CatalogCache>,
    home: PathBuf,
    worker: Mutex<Option<thread::JoinHandle<Result<(), String>>>>,
    process_stops: Arc<Mutex<Vec<ProcessStop>>>,
    shutdown_timed_out: AtomicBool,
}
impl Drop for Client {
    fn drop(&mut self) {
        if !self.shutdown_timed_out.load(Ordering::Acquire) {
            let _ = self.stop_and_join();
        }
    }
}
impl Client {
    pub(crate) fn open(home: PathBuf) -> Result<Arc<Self>, String> {
        let user_home = user_home_directory()?;
        let store = Workbench::open(&home).map_err(|e| e.to_string())?;
        let skills = skills::SkillLibrary::open(store.data_dir())?;
        let model_cache = Arc::new(crate::model_catalog::CatalogCache::open(&home));
        let (normal, rx) = mpsc::sync_channel(32);
        let (control, controls) = mpsc::sync_channel(16);
        let stopped = Arc::new(AtomicBool::new(false));
        let wake = Arc::new(ActorWake::default());
        let runtime_id = format!(
            "{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let (changes, subscription) = watch::channel(ChangeStamp {
            runtime_id: runtime_id.clone(),
            sequence: 1,
            workspace_sequence: 1,
            catalog_sequence: 1,
            index_sequence: 1,
            global_sequence: 1,
            preference_sequence: 1,
            session_change_overflow_sequence: 1,
            session_content_overflow_sequence: 1,
            project_board_overflow_sequence: 1,
            session_sequences: vec![],
            session_content_sequences: vec![],
            project_board_sequences: vec![],
        });
        let groups = collaboration::GroupStore::load(&store)?;
        let process_stops = Arc::new(Mutex::new(Vec::new()));
        let mut actor = Actor {
            store,
            user_home: user_home.clone(),
            skills,
            #[cfg(test)]
            fixture: None,
            connections: HashMap::new(),
            attachment_starts: HashMap::new(),
            last: HashMap::new(),
            failures: HashMap::new(),
            catalog: None,
            native_defaults: HashMap::new(),
            model_cache: model_cache.clone(),
            error: None,
            changes,
            runtime_id: runtime_id.clone(),
            groups,
            code_index: code_index::CodeIndexRuntime::new(home.clone(), wake.clone()),
            wake: wake.clone(),
            native_tools: Vec::new(),
            process_stops: process_stops.clone(),
            dirty_sequences: HashMap::new(),
            dirty_revision: 0,
            telemetry: HashMap::new(),
        };
        // Client::open is called on a blocking worker, never from the UI thread.
        let initial_catalog = actor.refresh_catalog()?;
        actor.recover_project_board_runs()?;
        let prewarm_root = actor
            .store
            .first_project_path()
            .ok()
            .flatten()
            .filter(|path| path.is_dir())
            .unwrap_or_else(|| user_home.clone());
        let stop = stopped.clone();
        let worker_wake = wake.clone();
        let worker = thread::Builder::new()
            .name("oint-workbench".into())
            .spawn(move || actor.run(rx, controls, stop, worker_wake))
            .map_err(|e| format!("cannot start workbench worker: {e}"))?;
        let home_dir = home.clone();
        let client = Arc::new(Self {
            normal,
            control,
            stopped,
            wake,
            changes: subscription,
            model_cache,
            home: home_dir,
            worker: Mutex::new(Some(worker)),
            process_stops,
            shutdown_timed_out: AtomicBool::new(false),
        });
        client.prewarm_models(initial_catalog, Some(prewarm_root));
        Ok(client)
    }

    pub(crate) fn model_cache(&self) -> Arc<crate::model_catalog::CatalogCache> {
        self.model_cache.clone()
    }

    pub(crate) fn notify_model_catalog(
        &self,
        backend: String,
        identity: String,
        catalog: ModelCatalogView,
    ) {
        if !self.stopped.load(Ordering::Acquire)
            && self
                .normal
                .try_send(Command::ApplyModelCatalog {
                    backend,
                    identity,
                    catalog,
                })
                .is_ok()
        {
            self.wake.wake();
        }
    }

    pub(crate) fn prewarm_models(&self, catalog: AgentCatalog, root: Option<PathBuf>) {
        let root = root.unwrap_or_else(|| self.home.clone());
        let default_backend = catalog.default_backend;
        let mut backends: Vec<BackendView> = catalog
            .backends
            .into_iter()
            .filter(|backend| backend.enabled && backend.available)
            .collect();
        if backends.is_empty() {
            return;
        }
        backends.sort_by_key(|backend| backend.id != default_backend);
        let stopped = self.stopped.clone();
        let cache = self.model_cache.clone();
        let sender = self.normal.clone();
        let wake = self.wake.clone();
        let _ = thread::Builder::new()
            .name("oint-model-prewarm".into())
            .spawn(move || {
                for entry in backends {
                    if stopped.load(Ordering::Acquire) {
                        break;
                    }
                    if let Ok(catalog) = cache.load(&entry, &root, "", true)
                        && let Ok(models) = catalog.models
                        && !stopped.load(Ordering::Acquire)
                        && sender
                            .try_send(Command::ApplyModelCatalog {
                                backend: entry.id,
                                identity: catalog.identity,
                                catalog: models,
                            })
                            .is_ok()
                    {
                        wake.wake();
                    }
                }
            });
    }

    pub(crate) fn stamp(&self) -> ChangeStamp {
        self.changes.borrow().clone()
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<ChangeStamp> {
        let mut subscription = self.changes.clone();
        subscription.borrow_and_update();
        subscription
    }

    pub(crate) fn stop_and_join(&self) -> Result<(), String> {
        self.stopped.store(true, Ordering::Release);
        self.wake.wake();
        let mut worker_slot = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(worker) = worker_slot.as_ref() {
            let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
            let grace = Instant::now() + Duration::from_millis(100);
            while !worker.is_finished() && Instant::now() < grace {
                thread::sleep(Duration::from_millis(2));
            }
            if !worker.is_finished() {
                let processes = self
                    .process_stops
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .clone();
                for process in processes {
                    let _ = process.terminate();
                }
            }
            while !worker.is_finished() {
                if Instant::now() >= deadline {
                    self.shutdown_timed_out.store(true, Ordering::Release);
                    return Err(
                        "工作台关闭超时；已请求终止所属进程，持久化将在后台完成或下次启动恢复"
                            .into(),
                    );
                }
                thread::sleep(Duration::from_millis(2));
            }
            worker_slot
                .take()
                .expect("checked worker handle")
                .join()
                .map_err(|_| "工作台关闭线程异常终止".to_owned())??;
        }
        Ok(())
    }

    pub(crate) async fn call<T>(
        &self,
        priority: bool,
        make: impl FnOnce(Reply<T>) -> Command,
    ) -> Result<T, String> {
        if self.stopped.load(Ordering::Acquire) {
            return Err("工作台已关闭".into());
        }
        let (reply, result) = oneshot::channel();
        let queue = if priority {
            &self.control
        } else {
            &self.normal
        };
        queue
            .try_send(make(reply))
            .map_err(|_| "工作台命令队列已满或已关闭；未接受此次操作".to_owned())?;
        self.wake.wake();
        // If the caller goes away after enqueue, the accepted command still runs.
        // The caller must reuse commandId rather than inventing a retry.
        result
            .await
            .map_err(|_| "工作台中断；外部发送结果可能未知，请勿自动重放".to_owned())?
    }
}

#[cfg(test)]
mod shutdown_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn blocking_actor_commands_cannot_hold_shutdown_forever() {
        let processes = Arc::new(Mutex::new(Vec::new()));
        let worker = thread::spawn(|| {
            thread::sleep(SHUTDOWN_TIMEOUT + Duration::from_millis(100));
            Ok(())
        });
        let client = Client {
            normal: mpsc::sync_channel(1).0,
            control: mpsc::sync_channel(1).0,
            stopped: Arc::new(AtomicBool::new(false)),
            wake: Arc::new(ActorWake::default()),
            changes: watch::channel(ChangeStamp {
                runtime_id: "test".into(),
                sequence: 1,
                workspace_sequence: 1,
                catalog_sequence: 1,
                index_sequence: 1,
                global_sequence: 1,
                preference_sequence: 1,
                session_change_overflow_sequence: 1,
                session_content_overflow_sequence: 1,
                project_board_overflow_sequence: 1,
                session_sequences: vec![],
                session_content_sequences: vec![],
                project_board_sequences: vec![],
            })
            .1,
            model_cache: Arc::new(crate::model_catalog::CatalogCache::open(
                &std::env::temp_dir(),
            )),
            home: std::env::temp_dir(),
            worker: Mutex::new(Some(worker)),
            process_stops: processes,
            shutdown_timed_out: AtomicBool::new(false),
        };
        let started = Instant::now();
        let result = client.stop_and_join();
        assert!(result.is_err());
        assert!(started.elapsed() < SHUTDOWN_TIMEOUT + Duration::from_millis(500));
        let worker = client
            .worker
            .lock()
            .unwrap()
            .take()
            .expect("timed-out worker remains owned");
        worker
            .join()
            .expect("test worker exits after deadline")
            .expect("test worker completed");
    }
}

struct Actor {
    store: Workbench,
    user_home: PathBuf,
    skills: skills::SkillLibrary,
    #[cfg(test)]
    fixture: Option<PathBuf>,
    connections: HashMap<String, Connection>,
    attachment_starts: HashMap<String, execution::PendingAttachmentStart>,
    last: HashMap<String, String>,
    failures: HashMap<String, String>,
    catalog: Option<AgentCatalog>,
    native_defaults: HashMap<String, NativeDefaults>,
    model_cache: Arc<crate::model_catalog::CatalogCache>,
    error: Option<String>,
    changes: watch::Sender<ChangeStamp>,
    runtime_id: String,
    groups: collaboration::GroupStore,
    code_index: code_index::CodeIndexRuntime,
    wake: Arc<ActorWake>,
    native_tools: Vec<native_tools::PendingTool>,
    process_stops: Arc<Mutex<Vec<ProcessStop>>>,
    dirty_sequences: HashMap<String, Vec<DirtySequenceView>>,
    dirty_revision: u32,
    pub(crate) telemetry: HashMap<String, connection::Telemetry>,
}

#[derive(Clone, Default)]
struct NativeDefaults {
    identity: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
}

impl Actor {
    fn remember_native_defaults(
        &mut self,
        backend: &str,
        identity: &str,
        model: Option<String>,
        reasoning_effort: Option<String>,
    ) {
        let Some(entry) = self
            .catalog
            .as_ref()
            .and_then(|catalog| catalog.backends.iter().find(|entry| entry.id == backend))
        else {
            return;
        };
        if crate::model_catalog::backend_identity(entry) != identity {
            return;
        }
        let defaults = self.native_defaults.entry(backend.into()).or_default();
        if defaults.identity != identity {
            *defaults = NativeDefaults {
                identity: identity.into(),
                ..NativeDefaults::default()
            };
        }
        if model.is_some() {
            defaults.model = model;
        }
        if reasoning_effort.is_some() {
            defaults.reasoning_effort = reasoning_effort;
        }
        if let Some(entry) = self.catalog.as_mut().and_then(|catalog| {
            catalog
                .backends
                .iter_mut()
                .find(|entry| entry.id == backend)
        }) {
            apply_native_defaults(entry, defaults);
        }
    }

    fn track_process(&self, process: &ManagedProcess) {
        let mut handles = self
            .process_stops
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        handles.retain(ProcessStop::is_active);
        handles.push(process.stop_handle());
    }

    fn changed(&self) {
        self.publish_change(true, false);
    }

    fn catalog_changed(&self) {
        self.publish_change(false, true);
    }

    fn index_changed(&self) {
        self.changes.send_modify(|stamp| {
            stamp.sequence = stamp.sequence.wrapping_add(1);
            stamp.index_sequence = stamp.index_sequence.wrapping_add(1);
        });
    }

    fn record_dirty_sequences(&mut self, session: &str, sequences: &[i64]) {
        const MAX_DIRTY_SEQUENCES: usize = 64;
        if sequences.is_empty() {
            return;
        }
        self.dirty_revision = self.dirty_revision.wrapping_add(1).max(1);
        let revision = self.dirty_revision;
        let list = self.dirty_sequences.entry(session.to_owned()).or_default();
        for &sequence in sequences {
            if let Some(pos) = list.iter().position(|entry| entry.sequence == sequence) {
                list.remove(pos);
            }
            list.push(DirtySequenceView { sequence, revision });
            if list.len() > MAX_DIRTY_SEQUENCES {
                list.remove(0);
            }
        }
    }

    fn session_changed(&self, session: &str) {
        if self.groups.get(&self.groups.root_of(session)).is_some() {
            self.changed();
        } else {
            self.publish_scoped_change(true, false, Some(session));
        }
    }

    /// Scoped notification for streaming content updates (text/reasoning/tool
    /// deltas) that do not alter the project/session list or global topology.
    fn session_content_changed(&self, session: &str) {
        self.publish_session_content_change(session);
        let root = self.groups.root_of(session);
        if root != session && self.groups.get(&root).is_some() {
            self.publish_session_content_change(&root);
        }
    }

    fn publish_session_content_change(&self, session: &str) {
        const MAX_SESSION_STAMPS: usize = 256;
        let mut stamp = self.changes.borrow().clone();
        stamp.sequence = stamp.sequence.wrapping_add(1);
        if let Some(index) = stamp
            .session_content_sequences
            .iter()
            .position(|entry| entry.session_id == session)
        {
            stamp.session_content_sequences.remove(index);
        }
        if stamp.session_content_sequences.len() >= MAX_SESSION_STAMPS {
            stamp.session_content_sequences.remove(0);
            stamp.session_content_overflow_sequence =
                stamp.session_content_overflow_sequence.wrapping_add(1);
        }
        stamp.session_content_sequences.push(SessionChangeStamp {
            session_id: session.into(),
            sequence: stamp.sequence,
        });
        self.changes.send_replace(stamp);
    }

    fn publish_change(&self, workspace: bool, catalog: bool) {
        self.publish_scoped_change(workspace, catalog, None);
    }

    fn project_board_changed(&self, project: &str) {
        const MAX_PROJECT_BOARD_STAMPS: usize = 256;
        let mut stamp = self.changes.borrow().clone();
        stamp.sequence = stamp.sequence.wrapping_add(1);
        if let Some(index) = stamp
            .project_board_sequences
            .iter()
            .position(|entry| entry.project_id == project)
        {
            stamp.project_board_sequences.remove(index);
        }
        if stamp.project_board_sequences.len() >= MAX_PROJECT_BOARD_STAMPS {
            stamp.project_board_sequences.remove(0);
            stamp.project_board_overflow_sequence =
                stamp.project_board_overflow_sequence.wrapping_add(1);
        }
        stamp.project_board_sequences.push(ProjectBoardChangeStamp {
            project_id: project.into(),
            sequence: stamp.sequence,
        });
        self.changes.send_replace(stamp);
    }

    fn publish_scoped_change(&self, workspace: bool, catalog: bool, session: Option<&str>) {
        const MAX_SESSION_STAMPS: usize = 256;
        let mut stamp = self.changes.borrow().clone();
        stamp.sequence = stamp.sequence.wrapping_add(1);
        if workspace {
            stamp.workspace_sequence = stamp.workspace_sequence.wrapping_add(1);
            if let Some(session) = session {
                if let Some(index) = stamp
                    .session_sequences
                    .iter()
                    .position(|entry| entry.session_id == session)
                {
                    stamp.session_sequences.remove(index);
                }
                if stamp.session_sequences.len() >= MAX_SESSION_STAMPS {
                    stamp.session_sequences.remove(0);
                    stamp.session_change_overflow_sequence =
                        stamp.session_change_overflow_sequence.wrapping_add(1);
                }
                let sequence = stamp.workspace_sequence;
                stamp.session_sequences.push(SessionChangeStamp {
                    session_id: session.into(),
                    sequence,
                });
            } else {
                stamp.global_sequence = stamp.global_sequence.wrapping_add(1);
            }
        }
        if catalog {
            stamp.catalog_sequence = stamp.catalog_sequence.wrapping_add(1);
        }
        self.changes.send_replace(stamp);
    }
    fn run(
        mut self,
        rx: Receiver<Command>,
        controls: Receiver<Command>,
        stopped: Arc<AtomicBool>,
        wake: Arc<ActorWake>,
    ) -> Result<(), String> {
        let mut board_jobs = project_board::BoardJobs::default();
        'running: while !stopped.load(Ordering::Acquire) {
            // Bound work per tick so a noisy CLI cannot starve cancel/approval.
            let started = Instant::now();
            let mut handled_full_batch = false;
            for step in 0..8 {
                let command = match controls.try_recv() {
                    Ok(command) => Some(command),
                    Err(_) => match rx.try_recv() {
                        Ok(command) => Some(command),
                        Err(TryRecvError::Disconnected) => break 'running,
                        Err(TryRecvError::Empty) => None,
                    },
                };
                if let Some(command) = command {
                    board_jobs.handle(&mut self, command);
                    if step == 7 || started.elapsed() >= Duration::from_millis(2) {
                        handled_full_batch = true;
                        break;
                    }
                } else {
                    break;
                }
            }
            self.pump();
            self.pump_attachment_starts();
            self.pump_collaboration();
            if let Err(error) = board_jobs.pump(&mut self) {
                self.error = Some(error);
                self.changed();
            }
            if self.code_index.pump(&self.store) {
                self.index_changed();
            }
            self.pump_native_tools();
            let tick_elapsed = started.elapsed();
            if tick_elapsed >= PROFILE_SLOW_TICK && actor_profile_enabled() {
                let _ = writeln!(
                    std::io::stderr().lock(),
                    "[oint-workbench] actor_tick elapsed_ms={:.1} handled_full_batch={} connections={}",
                    tick_elapsed.as_secs_f64() * 1000.0,
                    handled_full_batch,
                    self.connections.len()
                );
            }
            if handled_full_batch || stopped.load(Ordering::Acquire) {
                continue;
            }
            let io_active = !self.attachment_starts.is_empty()
                || !self.native_tools.is_empty()
                || self.connections.values().any(|connection| {
                    connection.retry_deadline().is_none()
                        && (connection.turn.is_some()
                            || connection.pending.is_some()
                            || connection.deadline.is_some())
                });
            let retry_deadline = self
                .connections
                .values()
                .filter_map(|connection| connection.retry_deadline())
                .min();
            let wait_timeout = if io_active {
                Duration::from_millis(4)
            } else if let Some(deadline) = retry_deadline {
                deadline.saturating_duration_since(Instant::now())
            } else if self.groups.has_active_work(&self.connections)
                || board_jobs.busy()
                || self.code_index.has_active_jobs()
            {
                Duration::from_millis(60)
            } else {
                // Truly idle: park on Condvar with 1s safety heartbeat;
                // any incoming UI command or shutdown wakes in <50us.
                Duration::from_millis(1000)
            };
            wake.wait(wait_timeout);
        }
        // Covers window disposal/VM teardown too. A Job handle is never global.
        let finished = board_jobs.finish(&mut self);
        self.shutdown().and(finished)
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::MessageText {
                id,
                offset,
                tool_input,
                reply,
            } => {
                let _ = reply.send(self.message_text(&id, offset, tool_input));
            }
            Command::NativeTranscriptPage {
                owner,
                backend,
                agent,
                before,
                reply,
            } => {
                let result = self
                    .store
                    .read_native_transcript(&owner, &backend, &agent, before, 40)
                    .map(|page| NativeTranscriptPageView {
                        items: page.items.into_iter().map(Into::into).collect(),
                        next_before: page.next_before,
                    })
                    .map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            Command::NativeTranscriptText {
                owner,
                backend,
                agent,
                message,
                offset,
                tool_input,
                reply,
            } => {
                let result = self
                    .store
                    .read_native_transcript_text(
                        &owner,
                        &backend,
                        &agent,
                        &message,
                        offset,
                        128 * 1024,
                        tool_input,
                    )
                    .map_err(|error| error.to_string())
                    .and_then(decode_message_text);
                let _ = reply.send(result);
            }
            Command::Overview(reply) => {
                let _ = reply.send(self.overview());
            }
            Command::GetSession { session, reply } => {
                let _ = reply.send(self.get_session(&session));
            }
            Command::ProjectBoardGet { project, reply } => {
                let _ = reply.send(self.project_board(&project).map(Into::into));
            }
            Command::ProjectBoardAction {
                project,
                action,
                reply,
            } => {
                let _ = reply.send(self.project_board_action(&project, action).map(Into::into));
            }
            Command::OpenBoardConversation {
                project,
                task,
                reply,
            } => {
                let _ = reply.send(self.open_board_conversation(&project, task.as_deref()));
            }
            Command::OpenSideConversation { parent, reply } => {
                let _ = reply.send(self.open_side_conversation(&parent));
            }
            Command::ProjectRoot { project, reply } => {
                let result = self
                    .store
                    .project_path(&project)
                    .map_err(|error| match error {
                        oint_core::Error::NotFound(_) => "项目不存在".into(),
                        error => error.to_string(),
                    });
                let _ = reply.send(result);
            }
            Command::TaskWorkspace {
                project,
                task,
                reply,
            } => {
                let _ = reply.send(self.task_workspace(&project, &task));
            }
            Command::AddProject { path, reply } => {
                let _ = reply.send(self.add_project(&path));
            }
            Command::RemoveProject { project, reply } => {
                let result = self.remove_project(&project);
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::DeleteSession { session, reply } => {
                let result = self.delete_session(&session);
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::NewSession { project, reply } => {
                let result = self.new_session(&project).map_err(|e| e.to_string());
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::AgentCatalog { refresh, reply } => {
                let result = if refresh {
                    self.refresh_catalog()
                } else {
                    self.agent_catalog()
                };
                if refresh && result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::SessionCommandContext { session, reply } => {
                let _ = reply.send(self.session_command_context(&session));
            }
            Command::ConfigureBackend {
                backend,
                enabled,
                path,
                model,
                launch_mode,
                magpie_executable,
                reply,
            } => {
                let result = self
                    .store
                    .configure_backend_with_launch(
                        &backend,
                        enabled,
                        &path,
                        &model,
                        &launch_mode,
                        &magpie_executable,
                    )
                    .map_err(|e| e.to_string())
                    .and_then(|_| self.refresh_catalog());
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::SetDefaults {
                backend,
                permission_mode,
                reply,
            } => {
                let result = self
                    .store
                    .set_defaults(&backend, &permission_mode)
                    .map_err(|e| e.to_string())
                    .and_then(|_| self.refresh_catalog());
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::ConfigureSession {
                session,
                backend,
                model,
                reasoning_effort,
                permission_mode,
                session_mode,
                reply,
            } => {
                let result = (|| {
                    let current = self
                        .store
                        .get_session(&session)
                        .map_err(|error| error.to_string())?
                        .ok_or("会话不存在")?;
                    let mut related = vec![session.clone()];
                    if let Some(group) = self.groups.get(&session) {
                        related.extend(group.agents.iter().map(|agent| agent.id.clone()));
                    }
                    if current.permission_mode.as_str() != permission_mode
                        && let Some(side) = self
                            .store
                            .side_session_for(&session)
                            .map_err(|error| error.to_string())?
                    {
                        if let Some(group) = self.groups.get(&side) {
                            related.extend(group.agents.iter().map(|agent| agent.id.clone()));
                        }
                        related.push(side);
                    }
                    if related.iter().any(|id| {
                        self.connections
                            .get(id)
                            .is_some_and(|connection| connection.turn.is_some())
                    }) {
                        return Err("请先停止受配置变更影响的会话轮次".into());
                    }
                    let updated = match session_mode.as_deref() {
                        Some(mode) => self.store.configure_session_with_mode(
                            &session,
                            &backend,
                            &model,
                            &permission_mode,
                            &reasoning_effort,
                            mode,
                        ),
                        None => self.store.configure_session_with_effort(
                            &session,
                            &backend,
                            &model,
                            &permission_mode,
                            &reasoning_effort,
                        ),
                    }
                    .map_err(|error| error.to_string())
                    .and_then(|value| self.session_view(value))?;
                    self.fail_attachment_start(&session, "会话配置已变化，附件尚未发送");
                    if let Some(connection) = self.connections.get_mut(&session) {
                        connection.deadline = None;
                    }
                    // Related sessions inherit permission changes on their next connection.
                    for id in related.into_iter().skip(1) {
                        let stale = self.connections.get(&id).is_some_and(|connection| {
                            connection.configuration.permission_mode.as_str()
                                != updated.permission_mode
                        });
                        if stale {
                            self.fail_attachment_start(&id, "会话权限已变化，附件尚未发送");
                            let mut connection = self
                                .connections
                                .remove(&id)
                                .expect("stale connection exists");
                            let _ = connection.process.dispose();
                        }
                    }
                    self.changed();
                    Ok(updated)
                })();
                let _ = reply.send(result);
            }
            Command::UpdateProject {
                project,
                name,
                icon,
                reply,
            } => {
                let result =
                    crate::project_images::save(&self.store, &project, &icon).and_then(|icon| {
                        self.store
                            .update_project(&project, &name, &icon)
                            .map(Into::into)
                            .map_err(|error| error.to_string())
                    });
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::ProjectImage { icon, reply } => {
                let _ = reply.send(crate::project_images::source(&self.store, &icon));
            }
            Command::RenameSession {
                session,
                title,
                reply,
            } => {
                let result = self
                    .store
                    .rename_session(&session, &title)
                    .map_err(|e| e.to_string())
                    .and_then(|value| self.session_view(value));
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::ArchiveSession {
                session,
                archived,
                reply,
            } => {
                let result = self
                    .store
                    .set_session_archived(&session, archived)
                    .map_err(|e| e.to_string())
                    .and_then(|value| self.session_view(value));
                if result.as_ref().is_ok_and(|value| value.archived) {
                    self.fail_attachment_start(&session, "会话已归档，附件尚未发送");
                    if let Some(connection) = self.connections.get_mut(&session) {
                        connection.deadline = None;
                    }
                }
                if result.is_ok() {
                    self.changed();
                }
                let _ = reply.send(result);
            }
            Command::Preferences(reply) => {
                let result = self
                    .store
                    .get_preferences()
                    .map(|values| values.into_iter().map(Into::into).collect())
                    .map_err(|e| e.to_string());
                let _ = reply.send(result);
            }
            Command::BuiltinToolDefinition { name, reply } => {
                let result = self.agent_catalog().and_then(|catalog| {
                    let backends = connection::enabled_collaboration_backends(Some(&catalog));
                    oint_cli::bridge::tools::documentation(&name, &backends).and_then(
                        |definition| {
                            serde_json::to_string_pretty(&definition)
                                .map_err(|error| error.to_string())
                        },
                    )
                });
                let _ = reply.send(result);
            }
            Command::SetPreference { key, value, reply } => {
                let result = self
                    .store
                    .set_preference(&key, &value)
                    .map(|_| {
                        let mut stamp = self.changes.borrow().clone();
                        stamp.sequence = stamp.sequence.wrapping_add(1);
                        stamp.preference_sequence = stamp.preference_sequence.wrapping_add(1);
                        self.changes.send_replace(stamp);
                        true
                    })
                    .map_err(|e| e.to_string());
                let _ = reply.send(result);
            }
            Command::Page {
                session,
                before,
                reply,
            } => {
                let _ = reply.send(self.page(&session, before));
            }
            Command::Start {
                session,
                command,
                text,
                attachments,
                reply,
            } => {
                if attachments.is_empty() {
                    let result =
                        self.submit(&session, &command, &text, &attachments, Default::default());
                    let _ = reply.send(result);
                } else {
                    self.start_attachments(session, command, text, attachments, reply);
                }
            }
            Command::ImportAttachment {
                name,
                media_type,
                bytes,
                reply,
            } => {
                let result = self
                    .store
                    .store_attachment(&name, &media_type, &bytes)
                    .map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            Command::ReadAttachment { attachment, reply } => {
                let result = self
                    .store
                    .read_attachment(&attachment)
                    .map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            Command::Cancel {
                session,
                turn,
                reply,
            } => {
                let result = self.cancel(&session, &turn);
                let _ = reply.send(result);
            }
            Command::Approve {
                session,
                approval,
                turn,
                answer,
                reply,
            } => {
                let result = self.approve(&session, &approval, &turn, answer);
                let _ = reply.send(result);
            }
            Command::CollaborationState { session, reply } => {
                let _ = reply.send(self.collaboration_state(&session));
            }
            Command::CollaborationAction {
                session,
                tool,
                input,
                reply,
            } => {
                self.handle_collaboration(session, tool, input, reply);
            }
            Command::PersistentStatus { session, reply } => {
                let _ = reply.send(self.persistent_status(&session));
            }
            Command::ResolveProgress {
                session,
                source,
                reply,
            } => {
                let result = self
                    .store
                    .save_progress(&session, None, None, Some(&source))
                    .map_err(|error| error.to_string())
                    .and_then(|_| {
                        if let Some(state) = self
                            .connections
                            .get_mut(&session)
                            .and_then(|connection| connection.persistent.as_mut())
                        {
                            state.needs_refresh = true;
                        }
                        self.session_changed(&session);
                        self.persistent_status(&session)
                    });
                let _ = reply.send(result);
            }
            Command::ApplyModelCatalog {
                backend,
                identity,
                catalog,
            } => {
                if let Some(current) = &mut self.catalog
                    && let Some(entry) = current.backends.iter_mut().find(|item| item.id == backend)
                    && crate::model_catalog::backend_identity(entry) == identity
                {
                    entry.models = catalog.models;
                    entry.default_model = catalog.default_model;
                    entry.default_reasoning_effort = catalog.default_reasoning_effort;
                    if let Some(defaults) = self.native_defaults.get(&backend) {
                        apply_native_defaults(entry, defaults);
                    }
                    self.catalog_changed();
                }
            }
            Command::CodeIndexStatus {
                project_id,
                check_stale,
                reply,
            } => {
                self.code_index
                    .request_status(&self.store, &project_id, check_stale, reply);
            }
            Command::CodeIndexStart {
                project_id,
                full,
                reply,
            } => {
                let result = self.code_index.start(&self.store, &project_id, full);
                if result.is_ok() {
                    self.index_changed();
                }
                let _ = reply.send(result);
            }
            Command::CodeIndexCancel { project_id, reply } => {
                let cancelled = self.code_index.cancel(&project_id);
                if cancelled {
                    self.index_changed();
                }
                let _ = reply.send(Ok(cancelled));
            }
            Command::CodeIndexClear { project_id, reply } => {
                let result = self.code_index.clear(&self.store, &project_id);
                if result.is_ok() {
                    self.index_changed();
                }
                let _ = reply.send(result);
            }
            Command::Skills(reply) => {
                let result = self
                    .skills
                    .list()
                    .map(|skills| skills.into_iter().map(Into::into).collect());
                let _ = reply.send(result);
            }
            Command::ReadSkill { id, path, reply } => {
                let result = self.skills.read_file(&id, path.as_deref()).map(Into::into);
                let _ = reply.send(result);
            }
            Command::ImportSkill { source_path, reply } => {
                let result = self.skills.import(Path::new(&source_path)).map(Into::into);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::CreateSkill {
                name,
                description,
                content,
                reply,
            } => {
                let result = self
                    .skills
                    .create(&name, &description, &content)
                    .map(Into::into);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::CopySkill {
                id,
                name,
                description,
                content,
                reply,
            } => {
                let result = self
                    .skills
                    .copy_builtin(&id, &name, &description, &content)
                    .map(Into::into);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::UpdateSkill {
                id,
                name,
                description,
                content,
                reply,
            } => {
                let result = self
                    .skills
                    .update(&id, &name, &description, &content)
                    .map(Into::into);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::SetSkillEnabled { id, enabled, reply } => {
                let result = self.skills.set_enabled(&id, enabled).map(Into::into);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
            Command::DeleteSkill { id, reply } => {
                let result = self.skills.delete(&id);
                if result.is_ok() {
                    self.catalog_changed();
                }
                let _ = reply.send(result);
            }
        }
    }

    fn agent_catalog(&mut self) -> Result<AgentCatalog, String> {
        self.catalog
            .clone()
            .map(Ok)
            .unwrap_or_else(|| self.refresh_catalog())
    }

    fn session_command_context(&mut self, session: &str) -> Result<SessionCommandContext, String> {
        let target = self
            .store
            .get_session(session)
            .map_err(|error| error.to_string())?
            .ok_or("会话不存在")?;
        let backend = self
            .agent_catalog()?
            .backends
            .into_iter()
            .find(|backend| {
                backend.id == target.backend.as_str() && backend.enabled && backend.available
            })
            .ok_or("请先在设置中启用 CLI 并检查路径。")?;
        let launcher = resolve_launcher(&backend)?;
        let connection = self.connections.get(session).filter(|connection| {
            !connection.broken && connection.configuration.backend == target.backend && connection.configuration.model == target.model
                && connection.configuration.permission_mode == target.permission_mode
                && matches!(&connection.driver, connection::Driver::Native { launcher: current, .. } if *current == launcher)
        });
        let root = connection
            .map(|connection| PathBuf::from(&connection.cwd))
            .or(self.task_session_cwd(session)?)
            .or_else(|| self.groups.session_cwd(session).map(PathBuf::from))
            .map(Ok)
            .unwrap_or_else(|| {
                if target.project_id.is_empty() {
                    Ok(self.user_home.clone())
                } else {
                    self.store
                        .project_path(&target.project_id)
                        .map_err(|error| error.to_string())
                }
            })?;
        Ok(SessionCommandContext {
            root,
            backend,
            model: target.model,
            live: connection.and_then(|connection| connection.commands.clone()),
        })
    }

    fn refresh_catalog(&mut self) -> Result<AgentCatalog, String> {
        let mut catalog: AgentCatalog = self
            .store
            .agent_settings()
            .map_err(|e| e.to_string())?
            .into();
        let search_path = std::env::var_os("PATH");
        for backend in &mut catalog.backends {
            let extras = extra_search_directories(&backend.id);
            let discovery = passive_discover_with_extras(
                &backend.id,
                &backend.configured_path,
                search_path.as_deref(),
                &extras,
                metadata_is_file,
            );
            backend.available = discovery.path.is_some();
            backend.executable_path = discovery.path.unwrap_or_default();
            backend.status = discovery.status.into();
            backend.error = discovery.error;
            if backend.available {
                match resolve(backend) {
                    Ok(launcher) => {
                        if let Some(path) = launcher.magpie_executable() {
                            backend.detected_magpie_path = path.to_string_lossy().into_owned();
                        }
                        let target = launcher.script.as_ref().unwrap_or(&launcher.executable);
                        backend.executable_path = target.to_string_lossy().into_owned();
                        self.model_cache.populate(backend);
                        if let Some(defaults) = self.native_defaults.get(&backend.id) {
                            apply_native_defaults(backend, defaults);
                        }
                    }
                    Err(error) => {
                        backend.available = false;
                        backend.status = "invalid".into();
                        backend.error = error;
                    }
                }
            }
        }
        self.catalog = Some(catalog.clone());
        Ok(catalog)
    }

    fn new_session(&mut self, project: &str) -> Result<SessionView, String> {
        let catalog = self.agent_catalog()?;
        let (backend, model) = select_session_backend(&catalog)?;
        let permission = oint_core::PermissionMode::parse(&catalog.default_permission_mode)
            .map_err(|error| error.to_string())?;
        self.store
            .create_session_with_configuration(project, backend, &model, permission, "新会话")
            .map_err(|e| e.to_string())
            .map(Into::into)
    }

    fn overview(&self) -> Result<OverviewView, String> {
        let value = self.store.overview().map_err(|e| e.to_string())?;
        let bindings = self
            .store
            .owned_session_bindings()
            .map_err(|error| error.to_string())?;
        let owned: HashMap<_, _> = bindings
            .iter()
            .map(|binding| (binding.session_id.as_str(), binding))
            .collect();
        let mut sessions = Vec::new();
        let mut owned_sessions = Vec::with_capacity(owned.len());
        for session in value.sessions {
            if let Some(binding) = owned.get(session.id.as_str()) {
                owned_sessions.push(self.owned_session_view(session.into(), binding));
            } else if !owned.contains_key(self.groups.root_of(&session.id).as_str()) {
                sessions.push(SessionView::from(session));
            }
        }
        let board_notices = self.board_notices(&owned_sessions)?;
        let mut collaboration = Vec::new();
        let roots = self.groups.roots();
        let session_index: HashMap<_, _> = if roots.is_empty() {
            HashMap::new()
        } else {
            sessions
                .iter()
                .enumerate()
                .map(|(position, session)| (session.id.clone(), position))
                .collect()
        };
        for root_id in roots {
            if owned.contains_key(root_id.as_str()) {
                continue;
            }
            let Some(group) = self.groups.get(&root_id) else {
                continue;
            };
            for agent in &group.agents {
                if let Some(position) = session_index.get(&agent.id) {
                    let session = &mut sessions[*position];
                    session.collaboration_root_id = Some(root_id.clone());
                }
                collaboration.push(CollaborationMembershipView {
                    root_id: root_id.clone(),
                    session_id: agent.id.clone(),
                    name: agent.name.clone(),
                    backend: agent.backend.clone(),
                    member: agent.member,
                    stopped: agent.stopped,
                    status: agent.status.clone(),
                });
            }
        }
        Ok(OverviewView {
            runtime_id: self.runtime_id.clone(),
            sequence: self.changes.borrow().sequence,
            workspace_sequence: self.changes.borrow().workspace_sequence,
            revision: value.revision,
            projects: value.projects.into_iter().map(Into::into).collect(),
            sessions,
            owned_sessions,
            board_notices,
            collaboration,
            error: self.error.clone(),
        })
    }
    fn add_project(&self, path: &str) -> Result<ProjectView, String> {
        let path = Path::new(path);
        if !path.is_absolute() || !path.is_dir() {
            return Err("项目必须是已存在的绝对目录".into());
        }
        let path = path.canonicalize().map_err(|e| e.to_string())?;
        let path_text = path.to_str().ok_or("项目路径必须是有效 Unicode")?;
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or(path_text);
        let project = self
            .store
            .add_project(path_text, name)
            .map_err(|e| e.to_string())?;
        self.changed();
        Ok(project.into())
    }
    fn remove_project(&mut self, project: &str) -> Result<bool, String> {
        let task_workspaces = self.project_tasks_for_removal(project)?;
        let sessions = self
            .store
            .overview()
            .map_err(|error| error.to_string())?
            .sessions
            .into_iter()
            .filter(|session| session.project_id == project)
            .collect::<Vec<_>>();
        // Never dispose an owned process or otherwise disturb execution to make
        // deletion possible: the core transaction rejects any active session.
        if let Some(session) = sessions.iter().find(|session| {
            matches!(
                session.status,
                oint_core::SessionStatus::Running | oint_core::SessionStatus::AwaitingApproval
            ) || self
                .connections
                .get(&session.id)
                .is_some_and(|connection| connection.turn.is_some())
                || self.attachment_starts.contains_key(&session.id)
        }) {
            return Err(format!(
                "cannot delete active session {}; stop it first",
                session.id
            ));
        }
        let sessions = sessions
            .into_iter()
            .map(|session| session.id)
            .collect::<Vec<_>>();
        let roots = self
            .groups
            .roots()
            .into_iter()
            .filter(|root| sessions.contains(root))
            .collect::<Vec<_>>();
        self.cleanup_collaboration_workspaces(&roots)?;
        self.cleanup_project_task_workspaces(project, &task_workspaces)?;
        self.store
            .remove_project(project)
            .map_err(|error| error.to_string())?;
        self.code_index.remove_project(project);
        for session in sessions {
            self.connections.remove(&session);
            self.telemetry.remove(&session);
            self.last.remove(&session);
            self.failures.remove(&session);
            self.groups.remove(&session);
        }
        Ok(true)
    }

    fn delete_session(&mut self, session: &str) -> Result<bool, String> {
        let mut sessions = vec![session.to_owned()];
        if let Some(side) = self
            .store
            .side_session_for(session)
            .map_err(|error| error.to_string())?
        {
            if let Some(group) = self.groups.get(&side) {
                sessions.extend(group.agents.iter().map(|agent| agent.id.clone()));
            }
            sessions.push(side);
        }
        if let Some(group) = self.groups.get(session) {
            sessions.extend(group.agents.iter().map(|agent| agent.id.clone()));
        }
        if sessions.iter().any(|id| {
            self.attachment_starts.contains_key(id)
                || self
                    .connections
                    .get(id)
                    .is_some_and(|connection| connection.turn.is_some())
        }) {
            return Err(format!(
                "cannot delete active session {session}; stop it first"
            ));
        }
        self.cleanup_collaboration_workspaces(&sessions)?;
        self.store
            .delete_session(session)
            .map_err(|error| error.to_string())?;
        for id in sessions {
            self.connections.remove(&id);
            self.telemetry.remove(&id);
            self.last.remove(&id);
            self.failures.remove(&id);
            self.groups.remove(&id);
        }
        Ok(true)
    }

    fn message_text(&self, id: &str, offset: u64, tool_input: bool) -> Result<String, String> {
        let bytes = if tool_input {
            self.store.read_tool_input(id, offset, 128 * 1024)
        } else {
            self.store.read_message_text(id, offset, 128 * 1024)
        }
        .map_err(|error| error.to_string())?;
        decode_message_text(bytes)
    }

    fn page(&self, session: &str, before: Option<i64>) -> Result<SessionPage, String> {
        let page = self
            .store
            .read_messages(session, before, 40)
            .map_err(|e| e.to_string())?;
        let root = self.groups.root_of(session);
        let group = self.groups.get(&root);
        let mut sources = vec![session.to_owned()];
        if let Some(group) = group {
            sources.extend(
                group
                    .agents
                    .iter()
                    .filter(|agent| session == root || group.descendant(&agent.id, session))
                    .map(|agent| agent.id.clone()),
            );
        }
        let mut approvals = Vec::new();
        for source in sources {
            let pending = self
                .store
                .pending_approvals(&source)
                .map_err(|error| error.to_string())?;
            for item in pending {
                if let Some(request) = self
                    .connections
                    .get(&source)
                    .and_then(|connection| connection.approvals.get(&item.id))
                {
                    let mut approval = request.view(item);
                    approval.source_name = group
                        .and_then(|group| group.find(&source))
                        .map(|agent| agent.name.clone())
                        .unwrap_or_default();
                    approvals.push(approval);
                }
            }
        }
        let collaboration_state = self.collaboration_state_for_session(session, &root)?;
        let telemetry = self
            .connections
            .get(session)
            .map(|connection| &connection.telemetry)
            .or_else(|| self.telemetry.get(session));
        let output_speed = telemetry.and_then(|value| value.output_speed);
        Ok(SessionPage {
            runtime_id: self.runtime_id.clone(),
            sequence: self.changes.borrow().sequence,
            session_id: session.into(),
            items: page.items.into_iter().map(Into::into).collect(),
            next_before: page.next_before,
            approvals,
            active_turn_id: self.connections.get(session).and_then(|c| c.turn.clone()),
            last_status: self.last.get(session).cloned(),
            error: self.failures.get(session).cloned(),
            collaboration_state,
            tokens_per_second: output_speed.map(|rate| rate.tokens_per_second),
            tokens_per_second_estimated: output_speed.map(|rate| rate.estimated),
            cache_rate: telemetry.and_then(|value| value.cache_rate),
            input_tokens: telemetry.and_then(|value| value.input_tokens),
            output_tokens: telemetry.and_then(|value| value.output_tokens),
            cached_read_tokens: telemetry.and_then(|value| value.cached_read_tokens),
            cached_write_tokens: telemetry.and_then(|value| value.cached_write_tokens),
            context_used: telemetry.and_then(|value| value.context_used),
            context_size: telemetry.and_then(|value| value.context_size),
            context_estimated: telemetry.and_then(|value| value.context_estimated),
            dirty_sequences: self
                .dirty_sequences
                .get(session)
                .cloned()
                .unwrap_or_default(),
        })
    }

    fn collaboration_state_for_session(
        &self,
        session: &str,
        root: &str,
    ) -> Result<Option<CollaborationStateView>, String> {
        let Some(group) = self.groups.snapshot(root) else {
            return Ok(None);
        };
        let value = project_collaboration_state(
            serde_json::to_value(group).map_err(|error| error.to_string())?,
            session,
        );
        CollaborationStateView::from_value(value).map(Some)
    }

    fn persistent_status(&self, session: &str) -> Result<PersistentStatusView, String> {
        let target = self
            .store
            .get_session(session)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "会话不存在".to_owned())?;
        let state = self
            .connections
            .get(session)
            .and_then(|connection| connection.persistent.as_ref());
        let (
            active,
            session_elapsed_seconds,
            turn_elapsed_seconds,
            budget_seconds,
            budget_remaining_seconds,
            budget_deadline_utc,
            compaction_count,
        ) = match state {
            Some(state) => {
                let snapshot = state.snapshot();
                (
                    true,
                    snapshot.session_elapsed_seconds,
                    snapshot.turn_elapsed_seconds,
                    snapshot.budget_seconds,
                    snapshot.budget_remaining_seconds,
                    snapshot.budget_deadline_utc,
                    snapshot.compaction_count,
                )
            }
            None => (
                false,
                0,
                0,
                persistent::DEFAULT_BUDGET_SECONDS,
                persistent::DEFAULT_BUDGET_SECONDS,
                String::new(),
                0,
            ),
        };
        let (sleeping, sleep_requested_seconds, sleep_remaining_seconds, sleep_reason) =
            match self.active_sleep(session) {
                Some((requested, remaining, reason)) => (true, requested, remaining, reason),
                None => (false, 0, 0, String::new()),
            };
        let progress = self
            .store
            .load_progress(session)
            .map_err(|error| error.to_string())?;
        let preferences = self
            .store
            .get_preferences()
            .map_err(|error| error.to_string())?;
        let checkpoint_enabled = native_tools::tool_enabled(&preferences, "oint_checkpoint")
            && native_tools::tool_enabled(&preferences, "oint_todo");
        let todos_recorded = progress.todos.is_some();
        let checkpoint = progress
            .effective_checkpoint()
            .map(|cp| PersistentCheckpointView {
                updated_at_utc: persistent::format_utc_iso(cp.updated_at / 1000),
                goal: cp.goal,
                status: cp.status,
                completed: cp.completed,
                next_steps: cp.next_steps,
                notes: cp.notes,
                revision: cp.revision,
                updated_at: cp.updated_at,
            });
        let todos = progress
            .todos
            .map(|list| {
                list.items
                    .into_iter()
                    .map(|item| SessionTodoItemView {
                        id: item.id,
                        content: item.content,
                        status: item.status,
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(PersistentStatusView {
            session_mode: target.session_mode.as_str().to_owned(),
            active,
            session_elapsed_seconds,
            turn_elapsed_seconds,
            budget_seconds,
            budget_remaining_seconds,
            budget_deadline_utc,
            compaction_count,
            sleeping,
            sleep_requested_seconds,
            sleep_remaining_seconds,
            sleep_reason,
            checkpoint_enabled,
            checkpoint_conflict: progress.conflict,
            checkpoint_stale: progress.checkpoint_stale,
            todos_recorded,
            checkpoint,
            todos,
        })
    }
}

fn apply_native_defaults(entry: &mut BackendView, defaults: &NativeDefaults) {
    if crate::model_catalog::backend_identity(entry) != defaults.identity {
        return;
    }
    if let Some(model) = &defaults.model {
        entry.default_model.clone_from(model);
    }
    if let Some(effort) = &defaults.reasoning_effort {
        entry.default_reasoning_effort.clone_from(effort);
    }
}

fn decode_message_text(mut bytes: Vec<u8>) -> Result<String, String> {
    if let Err(error) = std::str::from_utf8(&bytes) {
        if error.error_len().is_some() || error.valid_up_to() == 0 {
            return Err("消息正文的 UTF-8 字节偏移无效".into());
        }
        bytes.truncate(error.valid_up_to());
    }
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

fn project_collaboration_state(mut value: Value, session: &str) -> Value {
    let mut visible = std::collections::HashSet::from([session.to_owned()]);
    loop {
        let previous = visible.len();
        if let Some(agents) = value.get("agents").and_then(Value::as_array) {
            for agent in agents {
                let id = agent.get("id").and_then(Value::as_str);
                let parent = agent.get("parent").and_then(Value::as_str);
                if parent.is_some_and(|parent| visible.contains(parent))
                    && let Some(id) = id
                {
                    visible.insert(id.to_owned());
                }
            }
        }
        if previous == visible.len() {
            break;
        }
    }
    for field in ["agents", "nativeAgents", "tasks", "mailbox", "receipts"] {
        if let Some(items) = value.get_mut(field).and_then(Value::as_array_mut) {
            items.retain(|item| match field {
                "agents" => item
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| visible.contains(id)),
                "nativeAgents" => item
                    .get("owner")
                    .and_then(Value::as_str)
                    .is_some_and(|id| visible.contains(id)),
                "tasks" => ["parent", "childSessionId"].into_iter().any(|key| {
                    item.get(key)
                        .and_then(Value::as_str)
                        .is_some_and(|id| visible.contains(id))
                }),
                "mailbox" => ["from", "to"].into_iter().any(|key| {
                    item.get(key)
                        .and_then(Value::as_str)
                        .is_some_and(|id| visible.contains(id))
                }),
                "receipts" => item
                    .get("caller")
                    .and_then(Value::as_str)
                    .is_some_and(|id| visible.contains(id)),
                _ => false,
            });
        }
    }
    value
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod runtime_tests;

#[cfg(test)]
mod page_collaboration_tests {
    use super::*;

    #[test]
    fn session_page_projects_only_current_session_descendants_and_related_mail() {
        let state = project_collaboration_state(
            serde_json::json!({
                "agents": [
                    {"id": "child", "parent": "lead"},
                    {"id": "grandchild", "parent": "child"},
                    {"id": "sibling", "parent": "lead"}
                ],
                "nativeAgents": [{"owner": "child"}, {"owner": "sibling"}],
                "tasks": [
                    {"parent": "child", "childSessionId": "grandchild"},
                    {"parent": "lead", "childSessionId": "sibling"}
                ],
                "mailbox": [
                    {"id": "parent-to-child", "from": "lead", "to": "child"},
                    {"id": "sibling-to-parent", "from": "sibling", "to": "lead"}
                ],
                "receipts": [{"caller": "child"}, {"caller": "sibling"}]
            }),
            "child",
        );
        assert_eq!(state["agents"].as_array().unwrap().len(), 2);
        assert_eq!(state["mailbox"].as_array().unwrap().len(), 1);
        assert_eq!(state["receipts"].as_array().unwrap().len(), 1);
    }
}
