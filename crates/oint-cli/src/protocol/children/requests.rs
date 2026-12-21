use super::*;

const UNSUPPORTED_CHILD_REQUEST: &str =
    "该原生子智能体的权限或交互请求暂不支持，Oint 已安全拒绝；请在子智能体详情中查看。";

impl Protocol {
    pub(crate) fn claude_child_request(&mut self, value: &Value, out: &mut ProtocolOutput) -> bool {
        let kind = string(value, "type").unwrap_or_default();
        if !matches!(
            kind,
            "control_request" | "control_cancel_request" | "control_response"
        ) {
            return false;
        }
        let parent = string(value, "parent_tool_use_id").unwrap_or_default();
        let agent = string(value, "agent_id").unwrap_or_default();
        if parent.is_empty() && agent.is_empty() {
            return false;
        }
        let child_id = self.children.iter().find_map(|(id, child)| {
            (!parent.is_empty() && child.info.parent_tool_id == parent
                || !agent.is_empty()
                    && (id == agent
                        || child.claude_agent_id == agent
                        || child.protocol.session_id() == Some(agent)))
            .then(|| id.clone())
        });
        if let Some(child_id) = child_id {
            self.record_unsupported_child_interaction(&child_id, kind, out);
        }
        match kind {
            "control_request" => out.outbound.push(json!({
                "type": "control_response",
                "response": {
                    "subtype": "error",
                    "request_id": value.get("request_id").cloned().unwrap_or(Value::Null),
                    "error": UNSUPPORTED_CHILD_REQUEST
                }
            })),
            "control_cancel_request" | "control_response" => {}
            _ => unreachable!(),
        }
        true
    }

    pub(crate) fn acp_child_permission_request(
        &mut self,
        value: &Value,
        out: &mut ProtocolOutput,
    ) -> bool {
        if value["method"] != "session/request_permission" {
            return false;
        }
        let params = &value["params"];
        let current = self.session_id();
        let session = string(params, "sessionId");
        let metadata = [
            &params["_meta"]["opencode/child-session"],
            &params["toolCall"]["_meta"]["opencode/child-session"],
        ]
        .into_iter()
        .find(|metadata| metadata.is_object());
        let tool_call_id = string(params, "toolCallId")
            .or_else(|| string(&params["toolCall"], "toolCallId"))
            .or_else(|| string(&params["toolCall"], "id"))
            .unwrap_or_default();
        let prefixed_child = self
            .children
            .keys()
            .find(|id| {
                tool_call_id.starts_with(&format!("{}:", id))
                    || tool_call_id.starts_with(&format!("{}-", id))
            })
            .cloned();
        let metadata_id = metadata.and_then(|metadata| string(metadata, "id"));
        let foreign_session = session.is_some() && session != current;
        let scoped_as_child = metadata.is_some() || prefixed_child.is_some() || foreign_session;
        if !scoped_as_child {
            return false;
        }
        let requested_parent = metadata.and_then(|metadata| string(metadata, "parentID"));
        let requested_id = metadata_id
            .map(str::to_owned)
            .or(prefixed_child)
            .or_else(|| {
                foreign_session
                    .then_some(session)
                    .flatten()
                    .map(str::to_owned)
            });
        let owned_id = requested_id.filter(|id| {
            self.children.get(id).is_some_and(|child| {
                requested_parent
                    .is_none_or(|parent| parent.is_empty() || child.info.parent_id == parent)
            })
        });
        if let Some(child_id) = owned_id {
            self.record_unsupported_child_interaction(&child_id, "session/request_permission", out);
        }
        out.outbound.push(json!({
            "jsonrpc": "2.0",
            "id": value.get("id").cloned().unwrap_or(Value::Null),
            "error": {
                "code": -32601,
                "message": UNSUPPORTED_CHILD_REQUEST
            }
        }));
        true
    }

    fn record_unsupported_child_interaction(
        &mut self,
        child_id: &str,
        kind: &str,
        out: &mut ProtocolOutput,
    ) {
        self.child(
            child_id,
            ChildUpdate {
                events: vec![NativeEvent::TextDelta {
                    text: format!("{UNSUPPORTED_CHILD_REQUEST} ({kind})"),
                    source_id: Some(format!("unsupported-child-interaction:{kind}")),
                }],
                ..ChildUpdate::default()
            },
            out,
        );
    }
}
