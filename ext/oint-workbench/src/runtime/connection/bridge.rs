use super::*;

impl Actor {
    pub(in crate::runtime) fn pump_bridge(&mut self) {
        let sessions: Vec<_> = self.connections.keys().cloned().collect();
        for session in sessions {
            for _ in 0..32 {
                let request = self
                    .connections
                    .get(&session)
                    .filter(|connection| !connection.broken)
                    .and_then(|connection| connection.bridge.as_ref())
                    .and_then(|bridge| bridge.try_recv().ok());
                let Some(request) = request else { break };
                match request {
                    BridgeRequest::ToolCall {
                        request_id,
                        name,
                        input,
                        reply,
                    } => {
                        self.bridge_tool(&session, request_id, name, input, reply);
                    }
                    BridgeRequest::Ready { backend, token } => {
                        let result = self
                            .connections
                            .get_mut(&session)
                            .ok_or("CLI 连接已失效。".to_owned())
                            .and_then(|connection| connection.permission_ready(&backend, &token));
                        if let Err(error) = result {
                            if self
                                .connections
                                .get(&session)
                                .is_some_and(Connection::retrying)
                            {
                                self.retry_failed_connection(&session, &error);
                            } else {
                                self.fail(&session, error);
                            }
                            break;
                        }
                        // The bridge handshake is complete. A transient store
                        // error while clearing the marker must not fail the CLI.
                        let _ = self.complete_context_handoff(&session);
                    }
                    BridgeRequest::Permission {
                        request_id,
                        kind,
                        title,
                        input,
                        reply,
                    } => {
                        if let Err(error) = self.bridge_permission(
                            &session,
                            request_id,
                            kind,
                            title,
                            input,
                            reply.clone(),
                        ) {
                            let _ = reply.send(Err(error.clone()));
                            self.fail(&session, error);
                            break;
                        }
                    }
                }
            }
        }
    }

    fn bridge_permission(
        &mut self,
        session: &str,
        request_id: String,
        kind: String,
        title: String,
        input: Value,
        reply: Sender<Result<Value, String>>,
    ) -> Result<(), String> {
        let connection = self
            .connections
            .get_mut(session)
            .ok_or("CLI 连接已失效。")?;
        if connection.cancelling || connection.turn.is_none() {
            let _ = reply.send(Ok(serde_json::json!({"allow":false})));
            return Ok(());
        }
        let turn = connection
            .turn
            .as_deref()
            .ok_or("权限请求不属于活动轮次。")?;
        if !connection.accepting_requests() {
            return Err("CLI 尚未通过权限门控验证。".into());
        }
        if kind != "permission" || input["tool_name"].as_str().is_none_or(str::is_empty) {
            return Err("原生权限请求缺少真实工具身份。".into());
        }
        let request_id = format!("bridge:{request_id}");
        if connection.bridge_approvals.contains_key(&request_id) {
            return Err("原生 CLI 重复请求同一权限身份。".into());
        }
        if let Some(decision) = super::super::policy::automatic(
            connection.configuration.permission_mode,
            &connection.cwd,
            &kind,
            &title,
            &input,
            &[],
        ) {
            return reply
                .send(Ok(
                    serde_json::json!({"allow":decision == ApprovalDecision::Allow}),
                ))
                .map_err(|_| "原生权限请求已经取消。".into());
        }
        if connection.approvals.len() >= 128 {
            return Err("等待审批的原生操作过多。".into());
        }
        let summary = super::super::approval::summary(&kind, &title, &input);
        let request =
            super::super::approval::PendingApproval::new(request_id.clone(), &kind, &input, vec![]);
        let approval = self
            .store
            .request_approval(turn, &request_id, &summary)
            .map_err(|error| error.to_string())?;
        connection.bridge_approvals.insert(request_id, reply);
        connection.approvals.insert(approval.id, request);
        self.session_changed(session);
        Ok(())
    }
}
