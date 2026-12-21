use super::{state::*, *};
use oint_core::Session;
use serde_json::json;

pub(super) fn session(actor: &Actor, id: &str) -> Result<Session, String> {
    actor
        .store
        .overview()
        .map_err(|error| error.to_string())?
        .sessions
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "会话不存在".into())
}

pub(super) fn commit(
    actor: &mut Actor,
    group: Group,
    member: Option<&oint_core::Participant>,
) -> Result<(), String> {
    let created = member.and_then(|member| group.find(&member.id)).cloned();
    if let Err(error) = actor.groups.commit(&actor.store, group, member) {
        if let Some(agent) = created
            && let Err(cleanup) = workspace::cleanup(actor, &agent)
        {
            return Err(format!(
                "{error}\n新 worktree 未清理（{}）：{cleanup}",
                agent.cwd
            ));
        }
        return Err(error);
    }
    actor.changed();
    Ok(())
}

fn reset_context(actor: &mut Actor, session_id: &str) -> Result<(), String> {
    let current = session(actor, session_id)?;
    if current.archived
        || matches!(
            current.status,
            oint_core::SessionStatus::Running | oint_core::SessionStatus::AwaitingApproval
        )
        || is_running(actor, session_id)
    {
        return Err("请等待子智能体当前轮次结束后再重置上下文".into());
    }
    if let Some(connection) = actor.connections.get_mut(session_id) {
        connection.broken = true;
        connection.pending = None;
        connection.deadline = None;
        connection
            .process
            .dispose()
            .map_err(|error| format!("旧 CLI 连接未确认停止，上下文未清除：{error}"))?;
    }
    actor.connections.remove(session_id);
    actor
        .store
        .reset_native_context(session_id)
        .map_err(|error| error.to_string())
}

pub(super) fn is_running(actor: &Actor, session: &str) -> bool {
    actor
        .connections
        .get(session)
        .is_some_and(|connection| connection.turn.is_some())
}

pub(super) fn owned(group: &Group, caller: &str, child: &str) -> bool {
    group.find(child).is_some() && (caller == group.root || group.descendant(child, caller))
}

pub(super) fn text(input: &Value, field: &str, max: usize) -> Result<String, String> {
    let value = input[field]
        .as_str()
        .ok_or_else(|| format!("{field} 必须是文本"))?
        .trim();
    if value.is_empty() || value.len() > max || value.contains('\0') {
        return Err(format!("{field} 不能为空且不能超过 {max} 字节"));
    }
    Ok(value.to_owned())
}

pub(super) fn optional(input: &Value, field: &str, max: usize) -> Result<String, String> {
    match input.get(field) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(value)) if value.len() <= max && !value.contains('\0') => {
            Ok(value.trim().to_owned())
        }
        _ => Err(format!("{field} 格式无效或过长")),
    }
}

pub(super) fn terminal(status: &str) -> bool {
    !matches!(status, "queued" | "dispatching" | "running" | "waiting")
}

pub(super) fn stop(actor: &mut Actor, sessions: &[String]) -> Result<(), String> {
    let mut errors = Vec::new();
    for session in sessions {
        if let Some(connection) = actor.connections.get_mut(session) {
            connection.broken = true;
            connection.pending = None;
            connection.approvals.clear();
            connection.deadline = None;
            if let Err(error) = connection.process.dispose() {
                errors.push(format!("停止子智能体 {session} 失败：{error}"));
                continue;
            }
            if let Some(turn) = connection.turn.as_deref() {
                match actor.store.finish_turn(turn, TurnStatus::Cancelled) {
                    Ok(()) => {
                        connection.turn = None;
                        actor.last.insert(session.clone(), "cancelled".into());
                    }
                    Err(error) => {
                        errors.push(format!("保存子智能体 {session} 的取消状态失败：{error}"))
                    }
                }
            }
        }
    }
    if !sessions.is_empty() {
        actor.changed();
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("\n"))
    }
}

impl Actor {
    pub(crate) fn cleanup_collaboration_workspaces(&self, roots: &[String]) -> Result<(), String> {
        let view = self.store.overview().map_err(|error| error.to_string())?;
        for root in roots {
            if let Some(group) = self.groups.get(root) {
                if is_running(self, root)
                    || group.agents.iter().any(|agent| is_running(self, &agent.id))
                    || view.sessions.iter().any(|session| {
                        (&session.id == root || group.find(&session.id).is_some())
                            && matches!(
                                session.status,
                                oint_core::SessionStatus::Running
                                    | oint_core::SessionStatus::AwaitingApproval
                            )
                    })
                {
                    return Err("请先停止主会话和所有子智能体，再清理工作区".into());
                }
                workspace::validate_group_cleanup(self, group)?;
            }
        }
        for root in roots {
            if let Some(group) = self.groups.get(root) {
                workspace::cleanup_group(self, group)?;
            }
        }
        Ok(())
    }

    pub(crate) fn collaboration_state(
        &self,
        caller: &str,
    ) -> Result<CollaborationStateView, String> {
        session(self, caller)?;
        let root = self.groups.root_of(caller);
        let group = self.groups.snapshot(&root).unwrap_or_else(|| Group {
            root,
            ..Group::default()
        });
        CollaborationStateView::from_value(
            serde_json::to_value(group).map_err(|error| error.to_string())?,
        )
    }

    pub(crate) fn collaboration_action(
        &mut self,
        caller: &str,
        tool: &str,
        input: Value,
    ) -> Result<String, String> {
        let group = self.collaboration_group(caller, &input)?;
        match tool {
            "oint_delegate" => delegation::action(self, group, caller, &input),
            "oint_team" => teams::action(self, group, caller, &input),
            _ => Err("未知协作工具".into()),
        }
    }

    pub(super) fn collaboration_group(&self, caller: &str, input: &Value) -> Result<Group, String> {
        if !input.is_object() || input.to_string().len() > 256 * 1024 {
            return Err("协作请求格式无效或过长".into());
        }
        let current = session(self, caller)?;
        let root = self.groups.root_of(caller);
        let owner = session(self, &root)?;
        if current.archived || owner.archived {
            return Err("已归档会话不接受协作操作".into());
        }
        let group = self.groups.snapshot(&root).unwrap_or_else(|| Group {
            root,
            ..Group::default()
        });
        if !group.allowed(caller) {
            return Err("当前子智能体已停止或团队已暂停".into());
        }
        Ok(group)
    }

    pub(crate) fn handle_collaboration(
        &mut self,
        caller: String,
        tool: String,
        input: Value,
        reply: Reply<String>,
    ) {
        if tool == "oint_delegate" && input["action"] == "capabilities" {
            let result = self
                .collaboration_group(&caller, &input)
                .and_then(|group| capabilities::prepare(self, &group, &caller))
                .and_then(|query| capabilities::start(query, self.model_cache.clone()));
            match result {
                Ok(result) => self
                    .groups
                    .queries
                    .push(capabilities::PendingQuery::new(caller, reply, result)),
                Err(error) => {
                    let _ = reply.send(Err(error));
                }
            }
            return;
        }
        let waiting =
            tool == "oint_delegate" && (input["action"] == "wait" || input["mode"] == "wait");
        let timeout = input["timeoutMs"].as_u64().unwrap_or(30_000).min(45_000);
        let result = self.collaboration_action(&caller, &tool, input);
        if waiting
            && timeout > 0
            && self.groups.waits.len() < 32
            && let Ok(value) = &result
            && let Ok(value) = serde_json::from_str::<Value>(value)
            && !terminal(value["status"].as_str().unwrap_or("completed"))
            && let Some(task) = value["taskId"].as_str()
        {
            self.groups.waits.push(PendingWait {
                root: self.groups.root_of(&caller),
                caller,
                task: task.to_owned(),
                deadline: Instant::now() + Duration::from_millis(timeout),
                reply,
            });
            return;
        }
        let _ = reply.send(result);
    }

    pub(crate) fn pump_collaboration(&mut self) {
        capabilities::pump(self);
        if self.groups.roots().is_empty() && self.groups.waits.is_empty() {
            return;
        }
        if Instant::now() < self.groups.next_tick {
            return;
        }
        self.groups.next_tick = Instant::now() + Duration::from_millis(60);
        for root in self.groups.roots() {
            if let Err(error) = self.pump_group(&root) {
                self.error = Some(format!("协作执行失败：{error}"));
                self.changed();
            }
        }
        let mut pending = Vec::new();
        for wait in std::mem::take(&mut self.groups.waits) {
            let ready = Instant::now() >= wait.deadline
                || self
                    .groups
                    .get(&wait.root)
                    .and_then(|group| group.tasks.iter().find(|task| task.task_id == wait.task))
                    .is_none_or(|task| terminal(&task.status));
            if ready {
                let result = self.collaboration_action(
                    &wait.caller,
                    "oint_delegate",
                    json!({"action":"read","taskId":wait.task}),
                );
                let _ = wait.reply.send(result);
            } else if !wait.reply.is_closed() {
                pending.push(wait);
            }
        }
        self.groups.waits = pending;
    }

    fn pump_group(&mut self, root: &str) -> Result<(), String> {
        let Some(mut group) = self.groups.snapshot(root) else {
            return Ok(());
        };
        let view = self.store.overview().map_err(|error| error.to_string())?;
        let Some(owner) = view.sessions.iter().find(|item| item.id == root) else {
            self.groups.remove(root);
            return Ok(());
        };
        if owner.archived {
            return Ok(());
        }
        let mut dirty = false;
        for agent in &mut group.agents {
            let status = if agent.stopped {
                "stopped"
            } else if agent.member
                && group
                    .team
                    .as_ref()
                    .is_some_and(|team| team.status != "active")
            {
                "offline"
            } else if let Some(connection) = self.connections.get(&agent.id)
                && connection.turn.is_some()
            {
                if connection.approvals.is_empty() {
                    "running"
                } else {
                    "waiting"
                }
            } else if self
                .last
                .get(&agent.id)
                .is_some_and(|status| matches!(status.as_str(), "failed" | "interrupted"))
            {
                "failed"
            } else {
                "idle"
            };
            if agent.status != status {
                agent.status = status.into();
                dirty = true;
            }
        }
        for index in 0..group.tasks.len() {
            let child = group.tasks[index].child_session_id.clone();
            if matches!(group.tasks[index].status.as_str(), "running" | "waiting")
                && !is_running(self, &child)
            {
                let status = self
                    .last
                    .get(&child)
                    .cloned()
                    .unwrap_or_else(|| "interrupted".into());
                let task = &mut group.tasks[index];
                task.status = status;
                task.result = self
                    .store
                    .turn_output(&task.turn)
                    .map_err(|error| error.to_string())?;
                if task.result.is_empty() {
                    task.result = self.failures.get(&child).cloned().unwrap_or_default();
                }
                task.finished_at = Some(now());
                dirty = true;
            }
            if terminal(&group.tasks[index].status) && group.tasks[index].notify {
                let task = &group.tasks[index];
                let result: String = task.result.chars().take(24_000).collect();
                let notification = format!(
                    "[Oint 子智能体结果 / internal completion]\n这不是用户消息。使用结果继续原任务，不要重复已经给出的答案或复述回执。\n任务 {} · {}\n{}\n{}",
                    task.task_id, task.status, task.task, result
                );
                group.send(&child, &task.parent.clone(), notification, "receipt");
                group.tasks[index].notify = false;
                dirty = true;
            }
        }
        if dirty {
            commit(self, group.clone(), None)?;
        }
        for index in 0..group.tasks.len() {
            if group.tasks[index].status != "queued" {
                continue;
            }
            let task = group.tasks[index].clone();
            if !group.allowed(&task.child_session_id)
                || is_running(self, &task.child_session_id)
                || self
                    .connections
                    .values()
                    .filter(|connection| connection.turn.is_some())
                    .count()
                    >= MAX_CONNECTIONS
            {
                continue;
            }
            group.tasks[index].status = "dispatching".into();
            commit(self, group.clone(), None)?;
            let prompt = if task.prompt.is_empty() {
                &task.task
            } else {
                &task.prompt
            };
            let prepared = if task.fresh_context {
                reset_context(self, &task.child_session_id)
            } else {
                Ok(())
            };
            match prepared.and_then(|()| {
                self.submit_text(
                    &task.child_session_id,
                    &task.task_id,
                    prompt,
                    Default::default(),
                )
            }) {
                Ok(turn) => {
                    group.tasks[index].turn = turn.id;
                    group.tasks[index].status = if terminal(&turn.status) {
                        turn.status
                    } else {
                        "running".into()
                    };
                }
                Err(error) => {
                    group.tasks[index].status = "failed".into();
                    group.tasks[index].result = error;
                    group.tasks[index].finished_at = Some(now());
                }
            }
            commit(self, group.clone(), None)?;
        }
        for index in 0..group.mailbox.len() {
            let letter = group.mailbox[index].clone();
            if letter.delivered
                || !letter.error.is_empty()
                || !letter.turn.is_empty()
                || !group.allowed(&letter.to)
                || is_running(self, &letter.to)
                || self
                    .connections
                    .values()
                    .filter(|connection| connection.turn.is_some())
                    .count()
                    >= MAX_CONNECTIONS
            {
                continue;
            }
            let prompt = if letter.kind == "receipt" {
                letter.text.clone()
            } else {
                format!(
                    "[Oint 团队消息 / team messages]\n来自 {}\n{}",
                    group.name(&letter.from),
                    letter.text
                )
            };
            group.mailbox[index].turn = "dispatching".into();
            commit(self, group.clone(), None)?;
            match self.submit_text(&letter.to, &letter.id, &prompt, Default::default()) {
                Ok(turn) => {
                    group.mailbox[index].turn = turn.id;
                    group.mailbox[index].delivered = true;
                }
                Err(error) => {
                    group.mailbox[index].error = format!("投递结果未确认，不会自动重放：{error}");
                }
            }
            commit(self, group.clone(), None)?;
        }
        Ok(())
    }

    pub(crate) fn cancel_collaboration(&mut self, caller: &str) -> Result<(), String> {
        let root = self.groups.root_of(caller);
        let Some(mut group) = self.groups.snapshot(&root) else {
            return Ok(());
        };
        let targets: Vec<_> = group
            .agents
            .iter()
            .filter(|agent| owned(&group, caller, &agent.id))
            .map(|agent| agent.id.clone())
            .collect();
        if targets.is_empty() {
            return Ok(());
        }
        for agent in &mut group.agents {
            if targets.contains(&agent.id) {
                agent.stopped = true;
                agent.status = "stopped".into();
            }
        }
        for task in &mut group.tasks {
            if targets.contains(&task.child_session_id) && !terminal(&task.status) {
                task.status = "cancelled".into();
                task.finished_at = Some(now());
                task.notify = false;
            }
        }
        for letter in &mut group.mailbox {
            if !letter.delivered && (targets.contains(&letter.to) || targets.contains(&letter.from))
            {
                letter.error = "发起会话取消，消息未继续投递".into();
            }
        }
        commit(self, group, None)?;
        stop(self, &targets)
    }
}
