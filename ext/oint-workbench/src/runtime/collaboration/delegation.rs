use super::{dispatch::*, state::*, *};
use oint_core::{BackendId, Participant};
use serde_json::json;

mod configuration;

pub(super) fn action(
    actor: &mut Actor,
    mut group: Group,
    caller: &str,
    input: &Value,
) -> Result<String, String> {
    let action = input["action"].as_str().unwrap_or("delegate");
    match action {
        "capabilities" => Err("请通过异步协作入口读取 CLI 能力".into()),
        "delegate" | "send" => {
            let workspace_mode = optional(input, "workspace", 32)?;
            if !matches!(workspace_mode.as_str(), "" | "shared" | "worktree") { return Err("workspace 无效".into()); }
            let fresh_context = match input.get("freshContext") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(value)) => *value,
                _ => return Err("freshContext 必须是布尔值".into()),
            };
            let send_mode = optional(input, "sendMode", 32)?;
            if !matches!(send_mode.as_str(), "" | "auto" | "queue" | "steer" | "restart") { return Err("sendMode 无效".into()); }
            let delivery = if send_mode == "steer" {
                Some(oint_subagent::resolve_send_mode(oint_subagent::SendMode::Steer, false))
            } else {
                None
            };
            let task = text(input, "task", 48 * 1024)?;
            let context = optional(input, "context", 8 * 1024)?;
            let expected = optional(input, "expectedResult", 4 * 1024)?;
            let files = match input.get("files") {
                None => vec![],
                Some(Value::Array(values)) if values.len() <= 64 => values.iter().map(|value| value.as_str().filter(|value| value.len() <= 512 && !value.contains('\0')).ok_or("files 必须是文件路径文本")).collect::<Result<Vec<_>, _>>()?,
                _ => return Err("files 格式无效或过长".into()),
            };
            let request = optional(input, "requestId", 256)?;
            let fingerprint = input.to_string();
            if !request.is_empty() && let Some(existing) = group.tasks.iter().find(|item| item.parent == caller && item.request_id == request) {
                if !existing.fingerprint.is_empty() && existing.fingerprint != fingerprint { return Err("同一协作请求 ID 已用于不同参数，不会重放".into()); }
                return Ok(reply(existing));
            }
            if group.tasks.len() >= 2_000 { return Err("子智能体任务历史已达到容量上限".into()); }
            let owner = session(actor, &group.root)?;
            if let Some(requested) = input["permissionMode"].as_str() && !requested.is_empty() && requested != owner.permission_mode.as_str() { return Err("子智能体权限由主会话统一设置，不能单独指定".into()); }
            let mut prompt = format!("[Oint 子智能体 / independent child]\n你是独立会话，任务来自 {}。在实际工作目录内执行；共享工作区请协调互不重叠的文件，隔离 worktree 从 Git HEAD 创建，不包含其他工作区未提交的改动。返回简洁结果和实际验证证据。\n\n{}", group.name(caller), task);
            if !context.is_empty() { prompt.push_str(&format!("\n\n上下文：\n{context}")); }
            if !files.is_empty() { prompt.push_str(&format!("\n\n相关文件：\n{}", files.join("\n"))); }
            if !expected.is_empty() { prompt.push_str(&format!("\n\n预期结果：\n{expected}")); }
            if prompt.len() > MAX_INPUT { return Err("子智能体任务和上下文合计超过 64 KiB".into()); }
            let mut member = None;
            let child = if action == "send" {
                let child = text(input, "childSessionId", 256)?;
                if !owned(&group, caller, &child) { return Err("目标不是当前会话所属的子智能体".into()); }
                let child_session = session(actor, &child)?;
                if child_session.archived { return Err("目标子智能体已归档".into()); }
                if group.find(&child).is_some_and(|agent| agent.member) { return Err("请使用 oint_board_post 在蜂群看板中 @该成员".into()); }
                if !workspace_mode.is_empty() && let Some(agent) = group.find(&child) {
                    let current = agent.workspace.as_ref().map_or("shared", |workspace| workspace.mode.as_str());
                    if workspace_mode != current { return Err("不能在续接任务中改变子智能体工作区，请派遣新子智能体".into()); }
                }
                if send_mode == "restart" {
                    let targets: Vec<_> = group.agents.iter().filter(|agent| agent.id == child || group.descendant(&agent.id, &child)).map(|agent| agent.id.clone()).collect();
                    for item in &mut group.tasks { if targets.contains(&item.child_session_id) && !terminal(&item.status) { item.status = "cancelled".into(); item.notify = false; item.finished_at = Some(now()); } }
                    commit(actor, group.clone(), None)?;
                    stop(actor, &targets)?;
                }
                if let Some(agent) = group.agents.iter_mut().find(|agent| agent.id == child) { agent.stopped = false; }
                child
            } else {
                if group.agents.len() >= 128 || group.agents.iter().filter(|agent| agent.parent == caller && !agent.member && !agent.stopped).count() >= 10 { return Err("同一会话最多派遣 10 个活跃子智能体".into()); }
                let mut ancestor = caller;
                let mut depth = 0;
                while let Some(agent) = group.find(ancestor) { depth += 1; ancestor = &agent.parent; }
                if depth >= 8 { return Err("嵌套子智能体最多 8 层".into()); }
                let (agent, participant) = make_agent(actor, &group, caller, input, "backend", false, None)?;
                let child = agent.id.clone();
                group.agents.push(agent);
                member = Some(participant);
                child
            };
            let item = Delegation { task_id:uid(), parent:caller.into(), child_session_id:child, request_id:request,
                task, status:"queued".into(), result:String::new(), turn:String::new(), created_at:now(), finished_at:None,
                notify:input["mode"] != "wait", prompt, fingerprint, fresh_context, restart:send_mode == "restart" };
            let result = reply_with_delivery(&item, delivery);
            group.tasks.push(item);
            commit(actor, group, member.as_ref())?;
            Ok(result)
        }
        "list" => Ok(json!({"tasks":group.tasks.iter().filter(|item| owned(&group, caller, &item.child_session_id)).collect::<Vec<_>>(),
            "agents":group.agents.iter().filter(|agent| owned(&group, caller, &agent.id)).collect::<Vec<_>>()}).to_string()),
        "read" | "status" | "wait" | "cancel" => {
            let task_id = optional(input, "taskId", 256)?;
            let child = optional(input, "childSessionId", 256)?;
            let index = group.tasks.iter().enumerate().rev().find(|(_, item)|
                (!task_id.is_empty() && item.task_id == task_id) || (task_id.is_empty() && !child.is_empty() && item.child_session_id == child))
                .map(|(index, _)| index).ok_or("找不到指定的子智能体任务")?;
            let target = group.tasks[index].child_session_id.clone();
            if !owned(&group, caller, &target) { return Err("不能访问其他会话的子智能体任务".into()); }
            if action == "cancel" && !terminal(&group.tasks[index].status) {
                let targets: Vec<_> = group.agents.iter().filter(|agent| agent.id == target || group.descendant(&agent.id, &target)).map(|agent| agent.id.clone()).collect();
                for item in &mut group.tasks { if targets.contains(&item.child_session_id) && !terminal(&item.status) { item.status="cancelled".into(); item.finished_at=Some(now()); item.notify=false; } }
                for agent in &mut group.agents { if targets.contains(&agent.id) { agent.stopped=true; agent.status="stopped".into(); } }
                for letter in &mut group.mailbox { if !letter.delivered && (targets.contains(&letter.to) || targets.contains(&letter.from)) { letter.error="任务已取消，消息未投递".into(); } }
                commit(actor, group.clone(), None)?;
                stop(actor, &targets)?;
            }
            if terminal(&group.tasks[index].status) && group.tasks[index].parent == caller {
                group.tasks[index].notify=false;
                let id = group.tasks[index].task_id.clone();
                for letter in &mut group.mailbox { if !letter.delivered && letter.kind=="receipt" && letter.to==caller && letter.from==target && letter.text.contains(&id) { letter.delivered=true; } }
                commit(actor, group.clone(), None)?;
            }
            Ok(reply(&group.tasks[index]))
        }
        _ => Err("不支持的子智能体操作".into()),
    }
}

pub(super) fn reply(task: &Delegation) -> String {
    reply_with_delivery(task, None)
}

fn reply_with_delivery(
    task: &Delegation,
    delivery: Option<oint_subagent::DeliveryResolution>,
) -> String {
    let mut payload = json!({
        "taskId": task.task_id,
        "childSessionId": task.child_session_id,
        "status": task.status,
        "result": task.result,
        "turnId": task.turn,
        "task": task.task,
        "createdAt": task.created_at,
        "finishedAt": task.finished_at
    });
    if let Some(resolution) = delivery
        && let Some(object) = payload.as_object_mut()
    {
        object.insert("deliveryMode".into(), json!(resolution.effective));
        if let Some(from) = resolution.degraded_from {
            object.insert("degradedFrom".into(), json!(from));
            object.insert(
                "note".into(),
                json!("当前 CLI 连接不支持运行中实时引导，已自动降级为 queue（下一轮接收）"),
            );
        }
    }
    payload.to_string()
}

pub(super) fn make_agent(
    actor: &mut Actor,
    group: &Group,
    caller: &str,
    input: &Value,
    backend_key: &str,
    member: bool,
    name: Option<String>,
) -> Result<(Agent, Participant), String> {
    let (mut agent, participant) =
        prepare_agent(actor, group, caller, input, backend_key, member, name)?;
    initialize_workspace(actor, input, &mut agent)?;
    Ok((agent, participant))
}

pub(super) fn prepare_agent(
    actor: &mut Actor,
    group: &Group,
    caller: &str,
    input: &Value,
    backend_key: &str,
    member: bool,
    name: Option<String>,
) -> Result<(Agent, Participant), String> {
    let parent = session(actor, caller)?;
    let backend = optional(input, backend_key, 64)?;
    let backend = if backend.is_empty() {
        parent.backend.as_str().to_owned()
    } else {
        backend
    };
    let catalog = actor.agent_catalog()?;
    if !catalog
        .backends
        .iter()
        .any(|item| item.id == backend && item.enabled && item.available)
    {
        let enabled: Vec<&str> = catalog
            .backends
            .iter()
            .filter(|item| item.enabled && item.available)
            .map(|item| item.id.as_str())
            .collect();
        return Err(if enabled.is_empty() {
            "当前没有已启用的可用 CLI，请检查 Agent CLI 设置".into()
        } else {
            format!(
                "所选 CLI（{backend}）未启用或未安装，仅可派遣已启用的 CLI：{}",
                enabled.join(", ")
            )
        });
    }
    let (model, effort) = if member {
        // Swarm members always use their CLI's default model; users may still
        // switch a member session's model manually inside the session view.
        (String::new(), String::new())
    } else {
        configuration::select(input)?
    };
    if model.starts_with('-')
        || model.chars().any(char::is_control)
        || effort.starts_with('-')
        || effort.chars().any(char::is_control)
    {
        return Err("模型或思考强度 ID 无效".into());
    }
    let backend_id = BackendId::parse(&backend).map_err(|error| error.to_string())?;
    if backend_id == BackendId::Fixture {
        return Err("协作仅支持真实 CLI".into());
    }
    let id = uid();
    let name = name.unwrap_or_else(|| format!("{}-{}", backend, &id[..8]));
    let root = actor
        .store
        .get_session(&group.root)
        .map_err(|error| error.to_string())?
        .ok_or("主会话不存在")?;
    let project_cwd = if root.project_id.is_empty() {
        user_home_directory()?.to_string_lossy().into_owned()
    } else {
        actor
            .store
            .project_path(&root.project_id)
            .map_err(|error| error.to_string())?
            .to_string_lossy()
            .into_owned()
    };
    let cwd = group
        .find(caller)
        .map_or(project_cwd, |parent| parent.cwd.clone());
    let agent = Agent {
        id: id.clone(),
        parent: caller.into(),
        name: name.clone(),
        backend,
        model: model.clone(),
        member,
        stopped: false,
        cwd,
        workspace: None,
        status: if member { "waiting" } else { "queued" }.into(),
        role: String::new(),
        group: String::new(),
        last_read_seq: 0,
        last_woken_seq: 0,
        last_activity_at: now(),
        failed_notified: false,
        stalled_notified: false,
    };
    let participant = Participant {
        id,
        title: name,
        backend: backend_id,
        model,
        reasoning_effort: effort,
    };
    Ok((agent, participant))
}

pub(super) fn initialize_workspace(
    actor: &Actor,
    input: &Value,
    agent: &mut Agent,
) -> Result<(), String> {
    match optional(input, "workspace", 32)?.as_str() {
        "" | "shared" => Ok(()),
        "worktree" => workspace::create(actor, agent),
        _ => Err("workspace 无效".into()),
    }
}
