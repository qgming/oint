use super::*;
use oint_cli::NativeEvent;
use serde_json::json;

pub(super) enum ToolReply {
    Bridge(mpsc::Sender<Result<Value, String>>),
    Native,
}

pub(super) struct ActiveSleep {
    started: Instant,
    requested: Duration,
    reason: String,
}

pub(super) struct PendingTool {
    session: String,
    turn: String,
    request: String,
    reply: ToolReply,
    result: oneshot::Receiver<Result<String, String>>,
    deadline: Instant,
    waker: Option<mpsc::Sender<&'static str>>,
    sleep: Option<ActiveSleep>,
}

impl Actor {
    pub(super) fn bridge_tool(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        input: Value,
        reply: mpsc::Sender<Result<Value, String>>,
    ) {
        self.accept_native_tool(
            session,
            request_id,
            name,
            input,
            ToolReply::Bridge(reply),
            true,
        );
    }

    pub(super) fn native_tool(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        input: Value,
    ) {
        self.accept_native_tool(session, request_id, name, input, ToolReply::Native, false);
    }

    pub(super) fn native_tool_approved(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        input: Value,
    ) {
        self.accept_native_tool(session, request_id, name, input, ToolReply::Native, true);
    }

    fn accept_native_tool(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        input: Value,
        reply: ToolReply,
        skip_approval: bool,
    ) {
        let turn = self
            .connections
            .get(session)
            .filter(|connection| connection.accepting_requests())
            .and_then(|connection| connection.turn.clone());
        let Some(turn) = turn else {
            self.complete_native_tool(
                session,
                &request_id,
                reply,
                Err("调用会话已停止或没有活动轮次。".into()),
            );
            return;
        };
        if !input.is_object()
            || input.to_string().len() > 256 * 1024
            || self.native_tools.len() >= 128
        {
            self.complete_native_tool(
                session,
                &request_id,
                reply,
                Err("工具请求格式无效或请求队列已满。".into()),
            );
            return;
        }
        let persistent = self.connections[session].configuration.session_mode
            == oint_core::SessionMode::Persistent;
        let routed = self
            .store
            .get_preferences()
            .map_err(|error| format!("无法读取 Agent 工具设置，已阻止自动调用：{error}"))
            .and_then(|preferences| {
                let access = self.tool_access(session, persistent, &preferences)?;
                let backends = connection::enabled_collaboration_backends(self.catalog.as_ref());
                let route = toolbox::route(&access, &backends, name, input)?;
                Ok((preferences, access, route))
            });
        let (preferences, access, name, mut input) = match routed {
            Ok((preferences, access, toolbox::Route::Call(name, input))) => {
                (preferences, access, name, input)
            }
            Ok((_, _, toolbox::Route::Discovery(payload))) => {
                self.complete_native_tool(session, &request_id, reply, Ok(payload.to_string()));
                return;
            }
            Err(error) => {
                self.complete_native_tool(session, &request_id, reply, Err(error));
                return;
            }
        };
        if matches!(reply, ToolReply::Native) && !skip_approval {
            let permission = self.connections[session].configuration.permission_mode;
            let cwd = self.connections[session].cwd.clone();
            let request = json!({"tool_name": name, "tool_input": input});
            let automatic =
                super::policy::automatic(permission, &cwd, "permission", &name, &request, &[]);
            if automatic.is_none() {
                let summary = super::approval::summary("permission", &name, &request);
                let native_id = format!("oint-host:{turn}:{request_id}");
                let approval = match self.store.request_approval(&turn, &native_id, &summary) {
                    Ok(approval) => approval,
                    Err(error) => {
                        self.complete_native_tool(
                            session,
                            &request_id,
                            reply,
                            Err(format!("无法创建工具审批：{error}")),
                        );
                        return;
                    }
                };
                if let Some(connection) = self.connections.get_mut(session) {
                    connection.approvals.insert(
                        approval.id.clone(),
                        super::approval::PendingApproval::new(
                            native_id,
                            "permission",
                            &request,
                            vec![],
                        ),
                    );
                    connection
                        .pending_host_tools
                        .insert(approval.id, (request_id, name, input));
                }
                self.session_changed(session);
                return;
            } else if automatic != Some(oint_cli::ApprovalDecision::Allow) {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err("原生工具调用被权限策略拒绝。".into()),
                );
                return;
            }
        }
        if name == "oint_clock" {
            let checkpoint = access
                .automatic()
                .then(|| self.store.load_progress(session))
                .transpose();
            let result = checkpoint
                .map_err(|error| error.to_string())
                .and_then(|progress| {
                    let checkpoint = progress
                        .filter(|progress| !progress.conflict)
                        .and_then(|progress| progress.effective_checkpoint());
                    persistent::handle_clock(
                        self.connections[session].persistent.as_ref(),
                        checkpoint.as_ref(),
                    )
                });
            self.complete_native_tool(session, &request_id, reply, result);
            return;
        }
        if matches!(name.as_str(), "oint_checkpoint" | "oint_todo") {
            let result = if name == "oint_todo" {
                persistent::handle_todo(&self.store, session, &input, access.automatic())
            } else {
                persistent::handle_checkpoint(&self.store, session, &input)
            };
            if result.is_ok()
                && input["action"] != "read"
                && input.as_object().is_some_and(|fields| !fields.is_empty())
            {
                self.session_changed(session);
            }
            self.complete_native_tool(session, &request_id, reply, result);
            return;
        }
        if name == "oint_kanban" {
            let result = self.handle_kanban_tool(session, input);
            self.complete_native_tool(session, &request_id, reply, result);
            return;
        }
        if name == "oint_sleep" {
            let (duration, reason) = match super::persistent::parse_sleep_request(&input) {
                Ok(parsed) => parsed,
                Err(error) => {
                    self.complete_native_tool(session, &request_id, reply, Err(error));
                    return;
                }
            };
            let budget_remaining = self
                .connections
                .get(session)
                .and_then(|connection| connection.persistent.as_ref())
                .map(|state| state.snapshot().budget_remaining_seconds)
                .unwrap_or(super::persistent::DEFAULT_BUDGET_SECONDS);
            let sleep_reason = reason.clone();
            let (waker_tx, waker_rx) = mpsc::channel::<&'static str>();
            let (sender, result) = oneshot::channel();
            let started = Instant::now();
            let spawned = std::thread::Builder::new()
                .name("oint-sleep-worker".into())
                .spawn(move || {
                    let woken_by = match waker_rx.recv_timeout(duration) {
                        Ok(source) => Some(source),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(mpsc::RecvTimeoutError::Disconnected) => Some("disconnected"),
                    };
                    let elapsed = started.elapsed();
                    let remaining = budget_remaining.saturating_sub(elapsed.as_secs());
                    let _ = sender.send(super::persistent::format_sleep_result(
                        woken_by, duration, elapsed, &reason, remaining,
                    ));
                });
            if let Err(error) = spawned {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("无法启动定时等待任务：{error}")),
                );
                return;
            }
            self.native_tools.push(PendingTool {
                session: session.into(),
                turn,
                request: request_id,
                reply,
                result,
                deadline: Instant::now() + duration + Duration::from_secs(15),
                waker: Some(waker_tx),
                sleep: Some(ActiveSleep {
                    started,
                    requested: duration,
                    reason: sleep_reason,
                }),
            });
            return;
        }
        if name == "oint_code_index" {
            let project_id = match self.store.get_session(session) {
                Ok(Some(record)) if !record.project_id.is_empty() => record.project_id,
                Ok(_) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err("当前会话未绑定项目，无法使用代码索引工具。".into()),
                    );
                    return;
                }
                Err(error) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err(format!("无法读取会话项目信息：{error}")),
                    );
                    return;
                }
            };
            let root = match self.store.project_path(&project_id) {
                Ok(path) => path,
                Err(error) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err(format!("无法定位项目目录：{error}")),
                    );
                    return;
                }
            };
            let cfg_record = match self.store.project_index_config(&project_id) {
                Ok(cfg) => cfg,
                Err(error) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err(format!("无法读取项目索引配置：{error}")),
                    );
                    return;
                }
            };
            let access = match self.code_index.access(&project_id) {
                Ok(path) => path,
                Err(error) => {
                    self.complete_native_tool(session, &request_id, reply, Err(error));
                    return;
                }
            };
            let config = oint_index::ProjectIndexConfig {
                enabled: cfg_record.enabled,
                auto_sync: cfg_record.auto_sync,
                extra_ignores: cfg_record.extra_ignores,
                max_file_bytes: cfg_record.max_file_bytes,
            };
            let default_max_chars = super::code_index::preferred_max_chars(&preferences);
            let timeout = super::code_index::tool_timeout(&input);
            let (sender, result) = oneshot::channel();
            let wake = self.wake.clone();
            let input = input.clone();
            let spawned = std::thread::Builder::new()
                .name("oint-code-index-tool".into())
                .spawn(move || {
                    let out = super::code_index::execute_agent_tool(
                        &root,
                        &access,
                        &config,
                        input,
                        default_max_chars,
                    );
                    let _ = sender.send(out);
                    wake.wake();
                });
            if let Err(error) = spawned {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("无法启动代码索引查询线程：{error}")),
                );
                return;
            }
            self.native_tools.push(PendingTool {
                session: session.into(),
                turn,
                request: request_id,
                reply,
                result,
                deadline: Instant::now() + timeout,
                waker: None,
                sleep: None,
            });
            return;
        }
        if name == "oint_search" {
            let (sender, result) = oneshot::channel();
            let input = input.clone();
            let spawned = std::thread::Builder::new()
                .name("oint-search-worker".into())
                .spawn(move || {
                    let _ = sender.send(super::web_search::start(input, preferences));
                });
            if let Err(error) = spawned {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("无法启动网络搜索任务：{error}")),
                );
                return;
            }
            self.native_tools.push(PendingTool {
                session: session.into(),
                turn,
                request: request_id,
                reply,
                result,
                deadline: Instant::now() + Duration::from_secs(24),
                waker: None,
                sleep: None,
            });
            return;
        }
        if name == "oint_fetch" {
            let (sender, result) = oneshot::channel();
            let input = input.clone();
            let spawned = std::thread::Builder::new()
                .name("oint-fetch-worker".into())
                .spawn(move || {
                    let _ = sender.send(super::web_search::fetch_page(input, preferences));
                });
            if let Err(error) = spawned {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("无法启动网页读取任务：{error}")),
                );
                return;
            }
            self.native_tools.push(PendingTool {
                session: session.into(),
                turn,
                request: request_id,
                reply,
                result,
                deadline: Instant::now() + Duration::from_secs(24),
                waker: None,
                sleep: None,
            });
            return;
        }
        if name == "oint_skills" {
            let action = input
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let result = self.skills.handle_tool(&input);
            if result.is_ok()
                && matches!(
                    action.as_str(),
                    "create" | "update" | "delete" | "enable" | "disable"
                )
            {
                self.catalog_changed();
            }
            self.complete_native_tool(session, &request_id, reply, result);
            return;
        }
        if !matches!(
            name.as_str(),
            "oint_delegate" | "oint_swarm" | "oint_board_post" | "oint_board_read"
        ) {
            self.complete_native_tool(
                session,
                &request_id,
                reply,
                Err("协作工具不可用、请求格式无效或请求队列已满。".into()),
            );
            return;
        }
        input["requestId"] = json!(format!("{turn}:{request_id}"));
        let timeout = if name == "oint_delegate" && input["action"] == "capabilities" {
            100
        } else {
            50
        };
        let (sender, result) = oneshot::channel();
        self.handle_collaboration(session.into(), name, input, sender);
        self.native_tools.push(PendingTool {
            session: session.into(),
            turn,
            request: request_id,
            reply,
            result,
            deadline: Instant::now() + Duration::from_secs(timeout),
            waker: None,
            sleep: None,
        });
    }

    pub(super) fn active_sleep(&self, session: &str) -> Option<(u64, u64, String)> {
        self.native_tools.iter().find_map(|tool| {
            if tool.session != session {
                return None;
            }
            let sleep = tool.sleep.as_ref()?;
            let requested = sleep.requested.as_secs().max(1);
            let remaining = sleep
                .requested
                .saturating_sub(sleep.started.elapsed())
                .as_secs();
            Some((requested, remaining, sleep.reason.clone()))
        })
    }

    pub(super) fn has_active_native_tools(&self, session: &str) -> bool {
        self.native_tools.iter().any(|tool| tool.session == session)
    }

    pub(super) fn wake_session_tools(&mut self, session: &str, reason: &'static str) {
        for tool in &mut self.native_tools {
            if tool.session == session
                && let Some(waker) = tool.waker.take()
            {
                let _ = waker.send(reason);
            }
        }
    }

    pub(super) fn wake_all_tools(&mut self, reason: &'static str) {
        for tool in &mut self.native_tools {
            if let Some(waker) = tool.waker.take() {
                let _ = waker.send(reason);
            }
        }
    }

    pub(super) fn pump_native_tools(&mut self) {
        let mut pending = Vec::new();
        for mut tool in std::mem::take(&mut self.native_tools) {
            let active = self
                .connections
                .get(&tool.session)
                .is_some_and(|connection| {
                    connection.accepting_requests()
                        && connection.turn.as_deref() == Some(tool.turn.as_str())
                });
            let outcome = if !active {
                if let Some(waker) = tool.waker.take() {
                    let _ = waker.send("stopped");
                }
                Some(Err("调用会话的轮次已结束；协作请求不会自动重放。".into()))
            } else if Instant::now() >= tool.deadline {
                if let Some(waker) = tool.waker.take() {
                    let _ = waker.send("timeout");
                }
                Some(Err(
                    "协作请求已超时；外部结果可能仍在执行，请使用原任务 ID 查询。".into(),
                ))
            } else {
                match tool.result.try_recv() {
                    Ok(value) => Some(value),
                    Err(oneshot::error::TryRecvError::Empty) => None,
                    Err(oneshot::error::TryRecvError::Closed) => {
                        Some(Err("协作请求连接已关闭，结果未确认。".into()))
                    }
                }
            };
            if let Some(result) = outcome {
                self.complete_native_tool(&tool.session, &tool.request, tool.reply, result);
            } else {
                pending.push(tool);
            }
        }
        self.native_tools = pending;
    }

    pub(super) fn complete_native_tool(
        &mut self,
        session: &str,
        request: &str,
        reply: ToolReply,
        result: Result<String, String>,
    ) {
        match reply {
            ToolReply::Bridge(reply) => {
                let is_error = result.is_err();
                let text = result.unwrap_or_else(|error| error);
                let _ = reply.send(Ok(
                    json!({"content":[{"type":"text","text":text}],"isError":is_error}),
                ));
            }
            ToolReply::Native => {
                let Some(connection) = self.connections.get_mut(session) else {
                    return;
                };
                let protocol = match &mut connection.driver {
                    connection::Driver::Native { protocol, .. } => protocol,
                    #[cfg(test)]
                    connection::Driver::Fixture => return,
                };
                match protocol.tool_result(request, result) {
                    Ok(output) => {
                        for frame in output.outbound {
                            if let Err(error) = connection.process.send_control(frame) {
                                self.failures
                                    .insert(session.into(), format!("协作结果投递未确认：{error}"));
                                self.session_changed(session);
                                break;
                            }
                        }
                    }
                    Err(oint_cli::ProtocolError::UncorrelatedResponse) => {}
                    Err(error) => {
                        self.failures.insert(
                            session.into(),
                            format!("协作结果不属于当前原生请求：{error}"),
                        );
                        self.session_changed(session);
                    }
                }
            }
        }
    }
}

pub(super) fn tool_enabled(preferences: &[(String, String)], tool: &str) -> bool {
    preferences
        .iter()
        .find(|(key, _)| key == &format!("builtinTool.{tool}"))
        .is_none_or(|(_, value)| value != "false")
}

pub(super) fn take_host_tools(
    events: Vec<NativeEvent>,
) -> (Vec<NativeEvent>, Vec<(String, String, Value)>) {
    let mut native = Vec::new();
    let mut tools = Vec::new();
    for event in events {
        match event {
            NativeEvent::HostToolRequested {
                request_id,
                name,
                input,
            } => tools.push((request_id, name, input)),
            event => native.push(event),
        }
    }
    (native, tools)
}

#[cfg(test)]
mod tests {
    use super::tool_enabled;

    #[test]
    fn builtin_tools_default_on_and_independently_respect_saved_preferences() {
        assert!(tool_enabled(&[], "oint_delegate"));
        assert!(tool_enabled(&[], "oint_swarm"));
        assert!(tool_enabled(&[], "oint_board_post"));
        assert!(tool_enabled(&[], "oint_board_read"));
        let preferences = vec![("builtinTool.oint_delegate".into(), "false".into())];
        assert!(!tool_enabled(&preferences, "oint_delegate"));
        assert!(tool_enabled(&preferences, "oint_swarm"));
        let preferences = vec![
            ("builtinTool.oint_delegate".into(), "true".into()),
            ("builtinTool.oint_swarm".into(), "false".into()),
            ("builtinTool.oint_board_post".into(), "false".into()),
        ];
        assert!(tool_enabled(&preferences, "oint_delegate"));
        assert!(!tool_enabled(&preferences, "oint_swarm"));
        assert!(!tool_enabled(&preferences, "oint_board_post"));
        assert!(tool_enabled(&preferences, "oint_board_read"));
    }
}
