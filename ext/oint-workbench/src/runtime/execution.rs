use super::*;
use oint_cli::NativeEvent;

impl Actor {
    pub(super) fn submit(
        &mut self,
        session: &str,
        command: &str,
        text: &str,
        options: connection::Dispatch,
    ) -> Result<TurnView, String> {
        if text.trim().is_empty() || text.len() > MAX_INPUT {
            return Err("输入不能为空且不能超过 64 KiB".into());
        }
        if command.is_empty() || command.len() > 256 {
            return Err("commandId 无效".into());
        }
        let turn = self
            .store
            .start_turn(session, command, text)
            .map_err(|e| e.to_string())?;
        if turn.replayed {
            return Ok(turn.into());
        }
        self.changed();
        self.last.remove(session);
        let id = turn.id.clone();
        self.failures.remove(session);
        let sent = self
            .connection(session, &turn.configuration)
            .and_then(|connection| connection.begin(&id, text, options));
        if let Err(error) = sent {
            if let Some(connection) = self.connections.get_mut(session) {
                connection.broken = true;
                let _ = connection.process.dispose();
                connection.turn = None;
            }
            self.store
                .finish_turn(&id, TurnStatus::Interrupted)
                .map_err(|e| e.to_string())?;
            self.failures.insert(session.into(), error.clone());
            self.last.insert(session.into(), "interrupted".into());
            self.changed();
            return Err(error);
        }
        Ok(turn.into())
    }

    pub(super) fn cancel(&mut self, session: &str, turn: &str) -> Result<bool, String> {
        let connection = self.connections.get_mut(session).ok_or("无活动连接")?;
        if connection.turn.as_deref() != Some(turn) {
            return Err("取消请求已过期，不属于当前轮次".into());
        }
        self.cancel_collaboration(session)?;
        let connection = self.connections.get_mut(session).ok_or("无活动连接")?;
        let result = connection
            .cancel()
            .and_then(|events| self.events(session, events));
        if let Err(error) = result {
            self.fail(session, error.clone());
            return Err(error);
        }
        Ok(true)
    }

    pub(super) fn approve(
        &mut self,
        session: &str,
        approval: &str,
        turn: &str,
        answer: ApprovalAnswer,
    ) -> Result<bool, String> {
        let connection = self.connections.get_mut(session).ok_or("审批连接已失效")?;
        if connection.turn.as_deref() != Some(turn) {
            return Err("审批不属于当前轮次".into());
        }
        let request = connection
            .approvals
            .get(approval)
            .ok_or("审批已失效或已回答")?;
        let (decision, allow) = request.resolve(answer)?;
        let request_id = request.request_id.clone();
        // A successful persistent one-shot decision is required before external send.
        self.store
            .answer_approval(approval, turn, allow)
            .map_err(|e| e.to_string())?;
        connection.approvals.remove(approval);
        let result = connection.approve(&request_id, decision);
        self.changed();
        if let Err(error) = result {
            self.fail(session, format!("审批发送结果未知: {error}"));
            return Err("审批发送结果未知；不会自动重放".into());
        }
        Ok(true)
    }

    pub(super) fn pump(&mut self) {
        self.pump_bridge();
        let sessions: Vec<_> = self.connections.keys().cloned().collect();
        for session in sessions {
            let started = Instant::now();
            let mut buffered = Vec::new();
            let mut failure = None;
            for frame_index in 0..64 {
                if frame_index > 0 && started.elapsed() >= Duration::from_millis(2) {
                    break;
                }
                let (broken, expired) = match self.connections.get(&session) {
                    Some(connection) => (
                        connection.broken,
                        connection.deadline.is_some_and(|at| Instant::now() >= at),
                    ),
                    None => break,
                };
                if broken {
                    break;
                }
                if expired {
                    let waiting = self.connections[&session].pending.is_some();
                    failure = Some(
                        if waiting {
                            "CLI 初始化超时"
                        } else {
                            "停止超时，已请求清理进程"
                        }
                        .into(),
                    );
                    break;
                }
                let event = self
                    .connections
                    .get(&session)
                    .expect("session was checked above")
                    .process
                    .recv_timeout(Duration::ZERO);
                match event {
                    Ok(ProcessEvent::Frame(value)) => {
                        if let Err(error) = self.frame(&session, value, &mut buffered) {
                            failure = Some(error);
                            break;
                        }
                    }
                    Ok(ProcessEvent::Exited { .. } | ProcessEvent::StdoutClosed) => {
                        let diagnostic = self.connections[&session].process.stderr_tail();
                        let detail = diagnostic
                            .lines()
                            .last()
                            .unwrap_or_default()
                            .chars()
                            .take(320)
                            .collect::<String>();
                        failure = Some(format!("CLI 连接关闭。{detail}"));
                        break;
                    }
                    Err(ProcessError::Timeout) => break,
                    Err(error) => {
                        failure = Some(format!("本地协议错误: {error}"));
                        break;
                    }
                }
            }
            if !buffered.is_empty() {
                if let Err(error) = self.events(&session, buffered) {
                    failure = Some(error);
                }
            }
            if let Some(error) = failure {
                self.fail(&session, error);
            }
        }
    }
    fn frame(
        &mut self,
        session: &str,
        value: Value,
        buffered: &mut Vec<NativeEvent>,
    ) -> Result<(), String> {
        let connection = self.connections.get_mut(session).ok_or("会话连接已关闭")?;
        let events = connection.frame(value)?;
        super::stream::extend(buffered, events);
        let retained = usize::from(buffered.last().is_some_and(super::stream::is_stream));
        let flush = buffered.len().saturating_sub(retained);
        if flush > 0 {
            let ready = buffered.drain(..flush).collect();
            self.events(session, ready)?;
        }
        self.connections
            .get_mut(session)
            .ok_or("会话连接已关闭")?
            .dispatch_pending()
    }

    pub(super) fn events(&mut self, session: &str, events: Vec<NativeEvent>) -> Result<(), String> {
        let events = super::stream::coalesce(events);
        let (events, host_tools) = super::native_tools::take_host_tools(events);
        let connection = self.connections.get_mut(session).ok_or("连接不存在")?;
        let mut changed = false;
        let mut catalog_changed = false;
        for event in events {
            let turn = connection.turn.as_deref().ok_or("CLI 事件缺少对应轮次");
            match event {
                NativeEvent::CommandsChanged { catalog } => {
                    connection.commands = Some(catalog.into());
                    catalog_changed = true;
                    continue;
                }
                NativeEvent::SessionStarted { session_id } => {
                    self.store
                        .bind_native_context(session, connection.configuration.backend, &session_id)
                        .map_err(|error| error.to_string())?;
                }
                NativeEvent::TextDelta { text, .. } => {
                    self.store
                        .append_text(turn?, &text)
                        .map_err(|error| error.to_string())?;
                }
                NativeEvent::ReasoningDelta { text, .. } => {
                    self.store
                        .append_reasoning(turn?, &text)
                        .map_err(|error| error.to_string())?;
                }
                NativeEvent::ChildSessionUpdate { session_id, update } => {
                    self.groups.record_native(
                        &self.store,
                        session,
                        connection.configuration.backend.as_str(),
                        &session_id,
                        update,
                    )?;
                }
                NativeEvent::ToolUpdate {
                    call_id,
                    name,
                    input,
                    output,
                    status,
                    append_output,
                } => {
                    self.store
                        .update_tool(
                            turn?,
                            oint_core::ToolUpdate {
                                call_id: &call_id,
                                name: name.as_deref(),
                                input: input.as_deref(),
                                output: output.as_deref(),
                                status: Some(&status),
                                append_output,
                            },
                        )
                        .map_err(|error| error.to_string())?;
                }
                NativeEvent::PermissionRequested {
                    request_id,
                    title,
                    input,
                    kind,
                    options,
                } => {
                    // Unified policies are enforced at the native request boundary.  Never
                    // auto-answer questions: those requests must remain visible to the user.
                    if let Some(decision) = super::policy::automatic(
                        connection.configuration.permission_mode,
                        &connection.cwd,
                        &kind,
                        &title,
                        &input,
                        &options,
                    ) {
                        connection
                            .approve(&request_id, decision)
                            .map_err(|error| format!("自动权限决策发送失败：{error}"))?;
                        changed = true;
                        continue;
                    }
                    let summary = super::approval::summary(&kind, &title, &input);
                    let request =
                        super::approval::PendingApproval::new(request_id, &kind, &input, options);
                    let approval = self
                        .store
                        .request_approval(turn?, &request.request_id, &summary)
                        .map_err(|error| error.to_string())?;
                    connection.approvals.insert(approval.id, request);
                }
                NativeEvent::PermissionRevoked { request_id } => {
                    if let Some(id) = connection.approvals.iter().find_map(|(key, value)| {
                        (value.request_id == request_id).then(|| key.clone())
                    }) {
                        self.store
                            .revoke_approval(&id, turn?)
                            .map_err(|error| error.to_string())?;
                        connection.approvals.remove(&id);
                    }
                }
                NativeEvent::TurnCompleted { status, detail } => {
                    use oint_cli::TurnStatus as NativeStatus;
                    let terminal = match status {
                        NativeStatus::Completed => TurnStatus::Completed,
                        NativeStatus::Cancelled => TurnStatus::Cancelled,
                        NativeStatus::Denied | NativeStatus::Error => TurnStatus::Failed,
                        NativeStatus::Interrupted => TurnStatus::Interrupted,
                    };
                    if let Some(detail) = detail.as_deref()
                        && matches!(terminal, TurnStatus::Failed | TurnStatus::Interrupted)
                    {
                        self.store
                            .append_error(turn?, detail)
                            .map_err(|error| error.to_string())?;
                    }
                    self.store
                        .finish_turn(turn?, terminal)
                        .map_err(|error| error.to_string())?;
                    if matches!(terminal, TurnStatus::Failed | TurnStatus::Interrupted) {
                        self.failures.insert(
                            session.into(),
                            detail.unwrap_or_else(|| "CLI 执行失败，请检查模型与登录状态".into()),
                        );
                    }
                    connection.turn = None;
                    connection.deadline = None;
                    connection.approvals.clear();
                    connection.revoke_bridge_approvals();
                    self.last.insert(session.into(), terminal.as_str().into());
                }
                _ => continue,
            }
            changed = true;
        }
        if changed {
            self.changed();
        }
        if catalog_changed {
            self.catalog_changed();
        }
        for (request, name, input) in host_tools {
            self.native_tool(session, request, name, input);
        }
        Ok(())
    }
    pub(super) fn fail(&mut self, session: &str, mut error: String) {
        if let Err(reason) = self.groups.interrupt_native(&self.store, session) {
            error.push_str(&format!("；保存原生子代理状态失败: {reason}"));
        }
        let turn = if let Some(connection) = self.connections.get_mut(session) {
            connection.broken = true;
            connection.pending = None;
            connection.revoke_bridge_approvals();
            if let Some(bridge) = &mut connection.bridge {
                bridge.close();
            }
            if let Err(reason) = connection.process.dispose() {
                error.push_str(&format!("。进程回收失败 {reason}"));
            }
            connection.approvals.clear();
            connection.turn.take()
        } else {
            None
        };
        if let Some(ref turn) = turn {
            if let Err(reason) = self.store.append_error(turn, &error) {
                error.push_str(&format!("；持久化错误详情失败: {reason}"));
            }
            if let Err(e) = self.store.finish_turn(turn, TurnStatus::Interrupted) {
                self.failures
                    .insert(session.into(), format!("{error}；持久化中断失败: {e}"));
                self.changed();
                return;
            }
            self.last.insert(session.into(), "interrupted".into());
        }
        if turn.is_some() {
            self.failures.insert(session.into(), error);
        }
        self.changed();
    }
    pub(super) fn shutdown(&mut self) -> Result<(), String> {
        let mut errors = Vec::new();
        let sessions: Vec<_> = self.connections.keys().cloned().collect();
        for session in sessions {
            let turn = self
                .connections
                .get_mut(&session)
                .and_then(|connection| connection.turn.take());
            if let Some(turn) = turn
                && let Err(error) = self.store.finish_turn(&turn, TurnStatus::Interrupted)
            {
                errors.push(error.to_string());
            }
            if let Some(connection) = self.connections.get_mut(&session) {
                connection.approvals.clear();
                connection.revoke_bridge_approvals();
                if let Some(bridge) = &mut connection.bridge {
                    bridge.close();
                }

                if let Err(error) = connection.process.dispose() {
                    errors.push(format!("{session}: {error}"));
                }
            }
        }
        if errors.is_empty() {
            self.connections.clear();
            self.groups.restore_and_persist(&self.store)?;
            Ok(())
        } else {
            self.error = Some(errors.join("\n"));
            self.changed();
            Err(errors.join("\n"))
        }
    }
}
