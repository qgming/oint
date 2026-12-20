use super::*;

impl Protocol {
    pub(super) fn pi_approval(
        &self,
        approval: &Approval,
        decision: &ApprovalDecision,
    ) -> Result<Value, ProtocolError> {
        let value = match decision {
            ApprovalDecision::Allow => json!({"confirmed":true}),
            ApprovalDecision::Deny => json!({"confirmed":false}),
            ApprovalDecision::Cancel => json!({"cancelled":true}),
            ApprovalDecision::Select(option) => json!({"value":option}),
            ApprovalDecision::Respond(answers) if answers.len() == 1 && answers[0].len() == 1 => {
                json!({"value":answers[0][0]})
            }
            _ => return Err(ProtocolError::InvalidApproval),
        };
        let mut frame = json!({"type":"extension_ui_response","id":approval.wire_id});
        if let Some(object) = value.as_object() {
            for (key, value) in object {
                frame[key] = value.clone();
            }
        }
        Ok(frame)
    }
    pub(super) fn ingest_pi(&mut self, value: Value) -> Result<ProtocolOutput, ProtocolError> {
        let mut out = ProtocolOutput::default();
        match string(&value, "type").unwrap_or_default() {
            "compaction_start" => {
                let id = self
                    .active
                    .as_ref()
                    .and_then(|active| active.compaction_id.clone())
                    .unwrap_or_else(|| self.id());
                if let Some(active) = self.active.as_mut() {
                    active.compaction_id = Some(id.clone());
                }
                self.compaction(&id, Some("running"), None, false, &mut out);
            }
            "compaction_end" => {
                let id = self
                    .active
                    .as_mut()
                    .and_then(|active| active.compaction_id.take())
                    .unwrap_or_else(|| self.id());
                let aborted = value.get("aborted").and_then(Value::as_bool) == Some(true);
                let result = value.get("result").filter(|result| result.is_object());
                self.compaction(
                    &id,
                    Some(if aborted {
                        "cancelled"
                    } else if result.is_some() {
                        "completed"
                    } else {
                        "error"
                    }),
                    result
                        .and_then(|result| string(result, "summary"))
                        .or_else(|| string(&value, "errorMessage"))
                        .map(str::to_owned),
                    false,
                    &mut out,
                );
            }
            "response" => {
                let request = self.take_response(&value["id"])?;
                if value.get("success") == Some(&Value::Bool(false)) {
                    return Err(remote_error(&value));
                }
                if request == Request::Init && string(&value, "command") == Some("get_state") {
                    let data = value.get("data").cloned().unwrap_or(Value::Null);
                    let session = data
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .ok_or(ProtocolError::Malformed("Pi session ID missing"))?;
                    if self
                        .session_id()
                        .is_some_and(|previous| previous != session)
                    {
                        return Err(ProtocolError::Malformed("Pi resume session mismatch"));
                    }
                    self.ready(data, &mut out);
                    self.session(&session, &mut out);
                }
                if request == Request::Turn && self.active.is_some() {
                    if value.pointer("/data/disposition").and_then(Value::as_str) == Some("handled")
                    {
                        self.settle(TurnStatus::Completed, None, &mut out)?;
                        return Ok(out);
                    }
                    out.events.push(NativeEvent::TurnStarted {
                        turn_id: self.turn_id().map(str::to_owned),
                    });
                }
            }
            "agent_start" => out.events.push(NativeEvent::TurnStarted {
                turn_id: self.turn_id().map(str::to_owned),
            }),
            "message_start" => {
                if let Some(active) = &mut self.active {
                    active.has_text = false;
                    active.has_reasoning = false;
                }
            }
            "message_update" => {
                let event = value.get("assistantMessageEvent").unwrap_or(&value);
                if string(event, "type") == Some("text_delta") {
                    self.text(string(event, "delta").unwrap_or_default(), None, &mut out);
                } else if string(event, "type") == Some("thinking_delta") {
                    self.reasoning(string(event, "delta").unwrap_or_default(), None, &mut out);
                }
            }
            "tool_execution_start" | "tool_execution_update" | "tool_execution_end" => {
                let typ = string(&value, "type").unwrap_or_default();
                self.tool(
                    NativeEvent::ToolUpdate {
                        call_id: string(&value, "toolCallId").unwrap_or_default().into(),
                        name: string(&value, "toolName").map(str::to_owned),
                        input: value.get("args").map(Value::to_string),
                        output: value
                            .get("result")
                            .or_else(|| value.get("partialResult"))
                            .map(Value::to_string),
                        status:
                            if typ == "tool_execution_start" || typ == "tool_execution_update" {
                                "running"
                            } else if value.get("isError").and_then(Value::as_bool) == Some(true) {
                                "error"
                            } else {
                                "completed"
                            }
                            .into(),
                        append_output: false,
                    },
                    &mut out,
                );
            }
            "message_end" if string(&value["message"], "role") == Some("assistant") => {
                let message = &value["message"];
                if let Some(active) = self.active.as_mut() {
                    active.failure = match string(message, "stopReason") {
                        Some("error") => Some(
                            string(message, "errorMessage")
                                .unwrap_or("Pi 模型请求失败")
                                .into(),
                        ),
                        _ => string(message, "errorMessage").map(str::to_owned),
                    };
                }
                if let Some(blocks) = message["content"].as_array() {
                    let streamed_text = self.active.as_ref().is_some_and(|active| active.has_text);
                    let streamed_reasoning = self
                        .active
                        .as_ref()
                        .is_some_and(|active| active.has_reasoning);
                    for block in blocks {
                        if string(block, "type") == Some("text") && !streamed_text {
                            self.text(string(block, "text").unwrap_or_default(), None, &mut out);
                        } else if string(block, "type") == Some("thinking") && !streamed_reasoning {
                            self.reasoning(
                                string(block, "thinking").unwrap_or_default(),
                                None,
                                &mut out,
                            );
                        }
                    }
                }
                if let Some(active) = self.active.as_mut() {
                    active.has_text = false;
                    active.has_reasoning = false;
                }
            }
            "agent_settled" if self.active.is_some() => {
                let failure = self
                    .active
                    .as_mut()
                    .and_then(|active| active.failure.take());
                let status = if value.get("aborted").and_then(Value::as_bool) == Some(true)
                    || self
                        .active
                        .as_ref()
                        .is_some_and(|active| active.cancel_requested)
                {
                    TurnStatus::Cancelled
                } else if failure.is_some() {
                    TurnStatus::Error
                } else {
                    TurnStatus::Completed
                };
                self.settle(status, failure, &mut out)?;
            }
            "extension_ui_request" => {
                let kind = match string(&value, "method") {
                    Some("confirm") => "permission",
                    Some("select") => "select",
                    Some("input" | "editor") => "question",
                    _ => return Ok(out),
                };
                let options = value["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|label| PermissionOption {
                        id: label.into(),
                        label: label.into(),
                        kind: Some("select".into()),
                    })
                    .collect();
                let wire = value
                    .get("id")
                    .cloned()
                    .ok_or(ProtocolError::Malformed("Pi extension request id"))?;
                self.register(
                    wire,
                    kind.into(),
                    string(&value, "title").unwrap_or("Pi 请求输入").into(),
                    value,
                    options,
                    &mut out,
                )?;
            }
            _ => out.events.push(NativeEvent::Unknown { value }),
        }
        Ok(out)
    }
}
