use super::*;

pub(super) fn status(value: &str) -> &'static str {
    match value {
        "completed" | "success" | "succeeded" => "completed",
        "failed" | "error" | "declined" => "error",
        "cancelled" | "canceled" => "cancelled",
        "interrupted" => "interrupted",
        _ => "running",
    }
}

impl Protocol {
    pub fn tool_result(
        &mut self,
        request_id: &str,
        result: Result<String, String>,
    ) -> Result<ProtocolOutput, ProtocolError> {
        let wire_id = self
            .tool_requests
            .remove(request_id)
            .ok_or(ProtocolError::UncorrelatedResponse)?;
        let success = result.is_ok();
        let text = result.unwrap_or_else(|error| error);
        Ok(ProtocolOutput::frame(json!({
            "id":wire_id,
            "result":{"contentItems":[{"type":"inputText","text":text}],"success":success}
        })))
    }

    pub(super) fn codex_tool_request(
        &mut self,
        value: &Value,
        params: &Value,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        let wire_id = value
            .get("id")
            .cloned()
            .ok_or(ProtocolError::Malformed("Codex tool request id"))?;
        let name = string(params, "tool")
            .or_else(|| string(params, "name"))
            .unwrap_or_default();
        if self
            .active
            .as_ref()
            .is_none_or(|active| active.cancel_requested)
            || self.options.bridge.is_none()
            || !matches!(
                name,
                "oint_tools"
                    | "oint_skills"
                    | "oint_code_index"
                    | "oint_delegate"
                    | "oint_swarm"
                    | "oint_board_post"
                    | "oint_board_read"
                    | "oint_kanban"
                    | "oint_search"
                    | "oint_fetch"
                    | "oint_todo"
                    | "oint_clock"
                    | "oint_sleep"
                    | "oint_checkpoint"
            )
            || matches!((self.turn_id(), string(params, "turnId")), (Some(current), Some(incoming)) if current != incoming)
        {
            out.outbound.push(json!({"id":wire_id,"error":{"code":-32602,"message":"Inactive turn or unavailable Oint tool"}}));
            return Ok(());
        }
        if self
            .tool_requests
            .values()
            .any(|pending| pending == &wire_id)
        {
            return Err(ProtocolError::DuplicateRequest);
        }
        if self.tool_requests.len() >= MAX_PENDING {
            return Err(ProtocolError::PendingLimit);
        }
        let input = match params.get("arguments") {
            Some(Value::String(text)) => serde_json::from_str(text)
                .map_err(|_| ProtocolError::Malformed("Codex tool arguments"))?,
            Some(input) if input.is_object() => input.clone(),
            None => json!({}),
            _ => return Err(ProtocolError::Malformed("Codex tool arguments")),
        };
        let request_id = self.id();
        self.tool_requests.insert(request_id.clone(), wire_id);
        out.events.push(NativeEvent::HostToolRequested {
            request_id,
            name: name.into(),
            input,
        });
        Ok(())
    }
}
