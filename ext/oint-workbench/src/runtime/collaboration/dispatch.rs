use super::{state::*, *};
use oint_core::Session;
use serde_json::json;

const STALL_THRESHOLD_MS: u64 = 15 * 60 * 1000;

pub(super) fn session(actor: &Actor, id: &str) -> Result<Session, String> {
    actor
        .store
        .get_session(id)
        .map_err(|error| error.to_string())?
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

pub(super) fn commit_many(
    actor: &mut Actor,
    group: Group,
    participants: &[oint_core::Participant],
) -> Result<(), String> {
    if participants.is_empty() {
        return commit(actor, group, None);
    }
    let created: Vec<Agent> = participants
        .iter()
        .filter_map(|p| group.find(&p.id).cloned())
        .collect();
    for (index, participant) in participants.iter().enumerate() {
        let is_last = index + 1 == participants.len();
        let save_result = if is_last {
            actor
                .groups
                .commit(&actor.store, group.clone(), Some(participant))
        } else {
            group.validate().and_then(|()| {
                let state = serde_json::to_string(&group).map_err(|e| e.to_string())?;
                if state.len() > 8 * 1024 * 1024 {
                    return Err("协作历史已达到容量上限".into());
                }
                actor
                    .store
                    .save_collaboration(&group.root, &state, Some(participant))
                    .map_err(|e| e.to_string())
            })
        };
        if let Err(error) = save_result {
            let mut cleanup_errors = Vec::new();
            for agent in &created {
                if let Err(cleanup) = workspace::cleanup(actor, agent) {
                    cleanup_errors.push(format!("{}：{cleanup}", agent.cwd));
                }
            }
            if !cleanup_errors.is_empty() {
                return Err(format!(
                    "{error}\n新 worktree 未清理：{}",
                    cleanup_errors.join("；")
                ));
            }
            return Err(error);
        }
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

pub(super) fn include_failure_detail(result: String, failure: Option<&str>) -> String {
    let failure = failure.map(str::trim).filter(|failure| !failure.is_empty());
    match (result.trim().is_empty(), failure) {
        (true, Some(failure)) => failure.to_owned(),
        (false, Some(failure)) if !result.contains(failure) => {
            format!("{result}\n\n[执行状态] {failure}")
        }
        _ => result,
    }
}

pub(super) fn recover_delegated_results(
    store: &oint_core::Workbench,
    group: &mut Group,
    notify: bool,
) -> Result<bool, String> {
    let mut changed = false;
    for task in &mut group.tasks {
        changed |= recover_delegated_task(store, task, notify)?;
    }
    Ok(changed)
}

fn recover_delegated_task(
    store: &oint_core::Workbench,
    task: &mut Delegation,
    notify: bool,
) -> Result<bool, String> {
    if !matches!(
        task.status.as_str(),
        "running" | "waiting" | "queued" | "dispatching"
    ) || task.turn.is_empty()
        || task.turn == "dispatching"
    {
        return Ok(false);
    }
    let Some(turn_status) = store
        .turn_status(&task.turn)
        .map_err(|error| error.to_string())?
    else {
        return Ok(false);
    };
    if !turn_status.is_terminal() {
        return Ok(false);
    }

    let status = match turn_status {
        oint_core::TurnStatus::Completed => "completed",
        oint_core::TurnStatus::Failed => "failed",
        oint_core::TurnStatus::Cancelled => "cancelled",
        oint_core::TurnStatus::Interrupted => "interrupted",
        oint_core::TurnStatus::Running | oint_core::TurnStatus::AwaitingApproval => {
            return Ok(false);
        }
    };
    let result = store
        .turn_output(&task.turn)
        .map_err(|error| error.to_string())?;
    task.status = status.into();
    task.result = include_failure_detail(result, None);
    task.finished_at = Some(now());
    task.notify &= notify;
    Ok(true)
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
    pub(crate) fn activate_swarm_coordinator(
        &mut self,
        session_id: &str,
        title: Option<&str>,
    ) -> Result<(), String> {
        teams::activate_coordinator(self, session_id, title)
    }

    pub(in crate::runtime) fn swarm_prompt_prefix(
        &self,
        session_id: &str,
        access: &crate::runtime::toolbox::Access,
    ) -> Option<String> {
        let root = self.groups.root_of(session_id);
        let group = self.groups.get(&root)?;
        let enabled_backends =
            crate::runtime::connection::enabled_collaboration_backends(self.catalog.as_ref());
        teams::swarm_prompt_prefix(group, session_id, &enabled_backends, access)
    }

    pub(crate) fn cleanup_collaboration_workspaces(&self, roots: &[String]) -> Result<(), String> {
        for root in roots {
            if let Some(group) = self.groups.get(root) {
                let is_db_active = |id: &str| {
                    self.store
                        .get_session(id)
                        .ok()
                        .flatten()
                        .is_some_and(|session| {
                            matches!(
                                session.status,
                                oint_core::SessionStatus::Running
                                    | oint_core::SessionStatus::AwaitingApproval
                            )
                        })
                };
                if is_running(self, root)
                    || is_db_active(root)
                    || group
                        .agents
                        .iter()
                        .any(|agent| is_running(self, &agent.id) || is_db_active(&agent.id))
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
            "oint_swarm" => teams::action(self, group, caller, &input),
            "oint_board_post" => teams::board_post(self, group, caller, &input),
            "oint_board_read" => teams::board_read(self, group, caller, &input),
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
            return Err("当前成员已停止或蜂群已暂停".into());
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
        let active_roots = self.groups.active_roots(&self.connections);
        if active_roots.is_empty() && self.groups.waits.is_empty() {
            return;
        }
        if Instant::now() < self.groups.next_tick {
            return;
        }
        self.groups.next_tick = Instant::now() + Duration::from_millis(60);
        for root in active_roots {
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
        let Some(owner) = self
            .store
            .get_session(root)
            .map_err(|error| error.to_string())?
        else {
            self.groups.remove(root);
            return Ok(());
        };
        if owner.archived {
            return Ok(());
        }
        let mut dirty = false;
        let swarm_active = group
            .swarm
            .as_ref()
            .is_some_and(|swarm| swarm.status == "active");

        // 1. Reconcile member & delegation agent statuses
        let mut newly_failed: Vec<(String, String)> = Vec::new();
        let mut newly_stalled: Vec<String> = Vec::new();
        let current_ts = now();
        for agent in &mut group.agents {
            let status = if agent.stopped {
                "stopped"
            } else if agent.member && !swarm_active {
                "offline"
            } else if let Some(connection) = self.connections.get(&agent.id)
                && connection.turn.is_some()
            {
                if connection.approvals.is_empty() {
                    "running"
                } else {
                    "awaiting_approval"
                }
            } else if self
                .last
                .get(&agent.id)
                .is_some_and(|status| matches!(status.as_str(), "failed" | "interrupted"))
            {
                "failed"
            } else if agent.member {
                "waiting"
            } else {
                "idle"
            };
            if agent.member && status == "running" {
                let session_updated = self
                    .store
                    .get_session(&agent.id)
                    .ok()
                    .flatten()
                    .map_or(0, |s| s.updated_at.max(0) as u64);
                let latest = agent.last_activity_at.max(session_updated);
                if latest > agent.last_activity_at {
                    agent.last_activity_at = latest;
                    agent.stalled_notified = false;
                }
                if swarm_active
                    && !agent.stalled_notified
                    && latest > 0
                    && current_ts.saturating_sub(latest) >= STALL_THRESHOLD_MS
                {
                    agent.stalled_notified = true;
                    newly_stalled.push(agent.name.clone());
                    dirty = true;
                }
            }
            if agent.member && swarm_active && status == "failed" && !agent.failed_notified {
                agent.failed_notified = true;
                let reason = self
                    .failures
                    .get(&agent.id)
                    .cloned()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "执行中断或失败".into());
                newly_failed.push((agent.name.clone(), reason));
                dirty = true;
            }
            if agent.status != status {
                agent.status = status.into();
                dirty = true;
            }
        }
        if swarm_active {
            if group
                .agents
                .iter()
                .any(|a| a.member && !a.stopped && a.status == "running")
                && let Some(swarm) = &mut group.swarm
                && !swarm.had_busy_worker
            {
                swarm.had_busy_worker = true;
                dirty = true;
            }
            // Watchdog: emit [error] and [stalled] posts
            for (name, reason) in newly_failed {
                let snippet: String = reason.chars().take(500).collect();
                group.post_board(
                    "watchdog",
                    "watchdog",
                    "general",
                    "error",
                    format!(
                        "@coordinator 成员 @{name} 异常结束（{snippet}）。请检查其会话输出，或使用 oint_swarm respawn / resume 恢复。"
                    ),
                    &[],
                    &[],
                );
                dirty = true;
            }
            for name in newly_stalled {
                group.post_board(
                    "watchdog",
                    "watchdog",
                    "general",
                    "stalled",
                    format!(
                        "@coordinator 成员 @{name} 已超过 15 分钟无新进展，可能卡住，请查看其会话状态或介入处理。"
                    ),
                    &[],
                    &[],
                );
                dirty = true;
            }
        }

        // 2. Delegation task lifecycle (oint_delegate)
        for index in 0..group.tasks.len() {
            if !matches!(group.tasks[index].status.as_str(), "running" | "waiting") {
                continue;
            }
            let child = group.tasks[index].child_session_id.clone();
            if is_running(self, &child) {
                continue;
            }
            if recover_delegated_task(&self.store, &mut group.tasks[index], true)? {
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
                let result = self
                    .store
                    .turn_output(&task.turn)
                    .map_err(|error| error.to_string())?;
                task.result =
                    include_failure_detail(result, self.failures.get(&child).map(String::as_str));
                task.finished_at = Some(now());
                dirty = true;
            }
            if terminal(&group.tasks[index].status) && group.tasks[index].notify {
                let task = &group.tasks[index];
                let result = task.result.clone();
                let notification = format!(
                    "[Oint 子智能体结果 / internal completion]\n这不是用户消息。使用结果继续原任务，不要重复已经给出的答案或复述回执。\n任务 {} · {}\n{}\n{}",
                    task.task_id, task.status, task.task, result
                );
                group.send(&child, &task.parent.clone(), notification, "receipt");
                group.tasks[index].notify = false;
                dirty = true;
            }
        }

        // 3. Watchdog: emit [idle] when all active workers returned to waiting with no pending wakes
        if swarm_active
            && let Some(swarm) = &group.swarm
            && swarm.had_busy_worker
            && !is_running(self, &group.root)
        {
            let active_members: Vec<&Agent> = group
                .agents
                .iter()
                .filter(|a| a.member && !a.stopped)
                .collect();
            let all_parked = !active_members.is_empty()
                && active_members
                    .iter()
                    .all(|a| matches!(a.status.as_str(), "waiting" | "failed"));
            let any_pending_member_wake = active_members.iter().any(|a| {
                group
                    .posts
                    .iter()
                    .any(|p| p.seq > a.last_woken_seq && p.mentions.iter().any(|id| id == &a.id))
            });
            let coordinator_already_mentioned = group.posts.iter().any(|p| {
                p.seq > swarm.coordinator_woken_seq && p.mentions.iter().any(|id| id == &group.root)
            });
            if all_parked
                && !any_pending_member_wake
                && !coordinator_already_mentioned
                && swarm.idle_notified_seq < group.next_seq.max(1)
            {
                let latest = group.next_seq;
                if let Some(swarm_mut) = &mut group.swarm {
                    swarm_mut.had_busy_worker = false;
                }
                let post = group.post_board(
                    "watchdog",
                    "watchdog",
                    "general",
                    "idle",
                    format!(
                        "@coordinator 所有活跃蜂群成员已回到待命状态（看板最新 #{latest}），请决定下一步派发、验收或收尾。"
                    ),
                    &[],
                    &[],
                );
                if let Some(swarm_mut) = &mut group.swarm {
                    swarm_mut.idle_notified_seq = post.seq;
                }
                dirty = true;
            }
        }

        if dirty {
            commit(self, group.clone(), None)?;
        }

        // 4. Dispatch queued oint_delegate tasks
        for index in 0..group.tasks.len() {
            if group.tasks[index].status != "queued" {
                continue;
            }
            let task = group.tasks[index].clone();
            if !group.allowed(&task.child_session_id)
                || is_running(self, &task.child_session_id)
                || self.active_turn_count() >= MAX_CONNECTIONS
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

        // 5. Deliver oint_delegate completion receipts via mailbox
        for index in 0..group.mailbox.len() {
            let letter = group.mailbox[index].clone();
            if letter.delivered
                || !letter.error.is_empty()
                || !letter.turn.is_empty()
                || !group.allowed(&letter.to)
                || is_running(self, &letter.to)
                || self.active_turn_count() >= MAX_CONNECTIONS
            {
                continue;
            }
            let prompt = if letter.kind == "receipt" {
                letter.text.clone()
            } else {
                format!(
                    "[Oint 蜂群通知 / swarm notice]\n来自 {}\n{}",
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

        // 6. Coalesced Swarm Wakeup & Park Guard (members first, then coordinator)
        if swarm_active {
            let member_ids: Vec<String> = group
                .agents
                .iter()
                .filter(|a| a.member && !a.stopped)
                .map(|a| a.id.clone())
                .collect();
            for member_id in member_ids {
                if is_running(self, &member_id) || self.active_turn_count() >= MAX_CONNECTIONS {
                    continue;
                }
                let Some(agent_snapshot) = group.find(&member_id).cloned() else {
                    continue;
                };
                let has_wake_mention = group.posts.iter().any(|p| {
                    p.seq > agent_snapshot.last_woken_seq
                        && p.mentions.iter().any(|id| id == &member_id)
                });
                if !has_wake_mention {
                    continue;
                }
                let latest_seq = group.next_seq;
                let unread: Vec<&BoardPost> = group
                    .posts
                    .iter()
                    .filter(|p| p.seq > agent_snapshot.last_read_seq)
                    .collect();
                let start = unread.len().saturating_sub(30);
                let prompt = teams::build_wake_prompt(
                    &group,
                    &member_id,
                    agent_snapshot.last_woken_seq == 0,
                    &unread[start..],
                );
                let wake_req = format!("swarm-wake-{}-{latest_seq}", member_id);
                if let Some(agent_mut) = group.find_mut(&member_id) {
                    agent_mut.last_woken_seq = latest_seq;
                    agent_mut.last_read_seq = latest_seq;
                    agent_mut.last_activity_at = now();
                    agent_mut.failed_notified = false;
                    agent_mut.stalled_notified = false;
                }
                commit(self, group.clone(), None)?;
                match self.submit_text(&member_id, &wake_req, &prompt, Default::default()) {
                    Ok(turn) => {
                        if let Some(agent_mut) = group.find_mut(&member_id) {
                            agent_mut.status = if terminal(&turn.status) {
                                "waiting".into()
                            } else {
                                "running".into()
                            };
                        }
                        if let Some(swarm_mut) = &mut group.swarm {
                            swarm_mut.had_busy_worker = true;
                        }
                    }
                    Err(error) => {
                        self.failures.insert(member_id.clone(), error);
                        if let Some(agent_mut) = group.find_mut(&member_id) {
                            agent_mut.status = "failed".into();
                        }
                    }
                }
                commit(self, group.clone(), None)?;
            }

            // Coordinator coalesced wakeup
            let root_id = group.root.clone();
            if !is_running(self, &root_id)
                && self.active_turn_count() < MAX_CONNECTIONS
                && let Some(swarm_snapshot) = group.swarm.clone()
            {
                let has_coord_wake = group.posts.iter().any(|p| {
                    p.seq > swarm_snapshot.coordinator_woken_seq
                        && p.mentions.iter().any(|id| id == &root_id)
                });
                if has_coord_wake {
                    let latest_seq = group.next_seq;
                    let unread: Vec<&BoardPost> = group
                        .posts
                        .iter()
                        .filter(|p| p.seq > swarm_snapshot.coordinator_read_seq)
                        .collect();
                    let start = unread.len().saturating_sub(30);
                    let prompt =
                        teams::build_wake_prompt(&group, &root_id, false, &unread[start..]);
                    let wake_req = format!("swarm-wake-coord-{latest_seq}");
                    if let Some(swarm_mut) = &mut group.swarm {
                        swarm_mut.coordinator_woken_seq = latest_seq;
                        swarm_mut.coordinator_read_seq = latest_seq;
                    }
                    commit(self, group.clone(), None)?;
                    if let Err(error) =
                        self.submit_text(&root_id, &wake_req, &prompt, Default::default())
                    {
                        self.error = Some(format!("唤醒协调者失败：{error}"));
                        self.changed();
                    }
                }
            }
        }

        Ok(())
    }

    fn active_turn_count(&self) -> usize {
        self.connections
            .values()
            .filter(|connection| connection.turn.is_some())
            .count()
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
