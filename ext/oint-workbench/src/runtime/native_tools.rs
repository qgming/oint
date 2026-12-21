use super::*;
use oint_cli::NativeEvent;
use serde_json::json;

pub(super) enum ToolReply {
    Bridge(mpsc::Sender<Result<Value, String>>),
    Native,
}

pub(super) struct PendingTool {
    session: String,
    turn: String,
    request: String,
    reply: ToolReply,
    result: oneshot::Receiver<Result<String, String>>,
    deadline: Instant,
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
        self.accept_native_tool(session, request_id, name, input, ToolReply::Bridge(reply));
    }

    pub(super) fn native_tool(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        input: Value,
    ) {
        self.accept_native_tool(session, request_id, name, input, ToolReply::Native);
    }

    fn accept_native_tool(
        &mut self,
        session: &str,
        request_id: String,
        name: String,
        mut input: Value,
        reply: ToolReply,
    ) {
        let tool_enabled = self
            .store
            .get_preferences()
            .map(|preferences| tool_enabled(&preferences, &name));
        match tool_enabled {
            Ok(true) => {}
            Ok(false) => {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("Agent 自动调用工具 {name} 已在设置中关闭。")),
                );
                return;
            }
            Err(error) => {
                self.complete_native_tool(
                    session,
                    &request_id,
                    reply,
                    Err(format!("无法读取 Agent 工具设置，已阻止自动调用：{error}")),
                );
                return;
            }
        }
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
        if name == "oint_search" {
            let preferences = match self.store.get_preferences() {
                Ok(preferences) => preferences,
                Err(error) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err(format!("无法读取网络搜索设置：{error}")),
                    );
                    return;
                }
            };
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
            });
            return;
        }
        if name == "oint_fetch" {
            let preferences = match self.store.get_preferences() {
                Ok(preferences) => preferences,
                Err(error) => {
                    self.complete_native_tool(
                        session,
                        &request_id,
                        reply,
                        Err(format!("无法读取网页读取设置：{error}")),
                    );
                    return;
                }
            };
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
            });
            return;
        }
        if !matches!(name.as_str(), "oint_delegate" | "oint_team") {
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
        });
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
                Some(Err("调用会话的轮次已结束；协作请求不会自动重放。".into()))
            } else if Instant::now() >= tool.deadline {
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

    fn complete_native_tool(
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

fn tool_enabled(preferences: &[(String, String)], tool: &str) -> bool {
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
        assert!(tool_enabled(&[], "oint_team"));
        let preferences = vec![("builtinTool.oint_delegate".into(), "false".into())];
        assert!(!tool_enabled(&preferences, "oint_delegate"));
        assert!(tool_enabled(&preferences, "oint_team"));
        let preferences = vec![
            ("builtinTool.oint_delegate".into(), "true".into()),
            ("builtinTool.oint_team".into(), "false".into()),
        ];
        assert!(tool_enabled(&preferences, "oint_delegate"));
        assert!(!tool_enabled(&preferences, "oint_team"));
    }
}
