use super::*;

impl Protocol {
    pub(super) fn claude_approval(
        &self,
        approval: &Approval,
        decision: &ApprovalDecision,
    ) -> Result<Value, ProtocolError> {
        let response = match decision {
            ApprovalDecision::Allow => {
                json!({"behavior":"allow","updatedInput":approval.input["input"]})
            }
            ApprovalDecision::Deny | ApprovalDecision::Cancel => {
                json!({"behavior":"deny","message":"User declined the request"})
            }
            ApprovalDecision::Respond(answers) => {
                let mut input = approval.input["input"].clone();
                let questions = input["questions"]
                    .as_array()
                    .ok_or(ProtocolError::InvalidApproval)?;
                if answers.len() != questions.len() {
                    return Err(ProtocolError::InvalidApproval);
                }
                let mut replies = json!({});
                for (question, answer) in questions.iter().zip(answers) {
                    let key = string(question, "question")
                        .or_else(|| string(question, "header"))
                        .ok_or(ProtocolError::InvalidApproval)?;
                    replies[key] = json!(answer.join(", "));
                }
                input["answers"] = replies;
                json!({"behavior":"allow","updatedInput":input})
            }
            ApprovalDecision::Select(_) | ApprovalDecision::Elicit(_) => {
                return Err(ProtocolError::InvalidApproval);
            }
        };
        Ok(
            json!({"type":"control_response","response":{"subtype":"success","request_id":approval.wire_id,"response":response}}),
        )
    }

    pub(super) fn ingest_claude(&mut self, value: Value) -> Result<ProtocolOutput, ProtocolError> {
        let mut out = ProtocolOutput::default();
        if self.claude_child_request(&value, &mut out) {
            return Ok(out);
        }
        if self.claude_child(&value, &mut out) {
            return Ok(out);
        }
        let typ = string(&value, "type").unwrap_or_default();
        match typ {
            "control_response" => {
                let response = value
                    .get("response")
                    .ok_or(ProtocolError::Malformed("control_response.response"))?;
                if string(response, "subtype") == Some("error") {
                    return Err(remote_error(response));
                }
                let wire_id = response
                    .get("request_id")
                    .or_else(|| value.get("request_id"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let request = self.take_response(&wire_id)?;
                if request == Request::Init {
                    self.ready(response["response"].clone(), &mut out);
                }
            }
            "control_cancel_request" => self.withdraw(&value["request_id"], &mut out),
            "control_request" => {
                let request = value
                    .get("request")
                    .cloned()
                    .ok_or(ProtocolError::Malformed("control_request.request"))?;
                let subtype = string(&request, "subtype").unwrap_or_default();
                if matches!(subtype, "can_use_tool" | "permission") {
                    let kind = if string(&request, "tool_name") == Some("AskUserQuestion") {
                        "question"
                    } else {
                        "permission"
                    };
                    let wire_id = value
                        .get("request_id")
                        .cloned()
                        .ok_or(ProtocolError::Malformed("control_request.request_id"))?;
                    self.register(
                        wire_id,
                        kind.into(),
                        string(&request, "tool_name")
                            .unwrap_or("Claude permission")
                            .into(),
                        request,
                        Vec::new(),
                        &mut out,
                    )?;
                } else {
                    out.outbound.push(json!({"type":"control_response","response":{"subtype":"error","request_id":value["request_id"],"error":"Unsupported host request"}}));
                }
            }
            "system" => {
                if string(&value, "subtype") == Some("status")
                    && string(&value, "status") == Some("compacting")
                {
                    let id = self
                        .active
                        .as_ref()
                        .and_then(|active| active.compaction_id.clone())
                        .unwrap_or_else(|| self.id());
                    if let Some(active) = self.active.as_mut() {
                        if active.compaction_id.is_none() {
                            active.compaction_completed_id = None;
                        }
                        active.compaction_id = Some(id.clone());
                    }
                    self.compaction(&id, Some("running"), None, false, &mut out);
                }
                if string(&value, "subtype") == Some("compact_boundary") {
                    let id = self
                        .active
                        .as_mut()
                        .and_then(|active| active.compaction_id.take())
                        .or_else(|| string(&value, "uuid").map(str::to_owned))
                        .unwrap_or_else(|| self.id());
                    if let Some(active) = self.active.as_mut() {
                        active.compaction_completed_id = Some(id.clone());
                    }
                    self.compaction(&id, Some("completed"), None, false, &mut out);
                }
                if matches!(string(&value, "subtype"), Some("init" | "commands_changed"))
                    && string(&value, "session_id").is_none_or(|session| {
                        self.session_id().is_none_or(|current| current == session)
                    })
                    && let Some(catalog) =
                        crate::commands::claude_update(&value, self.commands.as_ref())
                {
                    self.commands_changed(catalog, &mut out);
                }
                if string(&value, "subtype") == Some("init")
                    && let Some(session) = string(&value, "session_id")
                {
                    self.session(session, &mut out);
                }
            }
            "stream_event" => {
                let event = value.get("event").unwrap_or(&value);
                match string(event, "type").unwrap_or_default() {
                    "message_start" => {
                        if let Some(active) = self.active.as_mut() {
                            active.native_id = event
                                .pointer("/message/id")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                            active.tool_blocks.clear();
                            active.tool_inputs.clear();
                        }
                        out.events.push(NativeEvent::TurnStarted {
                            turn_id: self.turn_id().map(str::to_owned),
                        });
                    }
                    "content_block_delta" => {
                        let delta_kind =
                            string(event.pointer("/delta").unwrap_or(&Value::Null), "type");
                        let delta = event.pointer("/delta/text").and_then(Value::as_str);
                        let source = self.active.as_ref().map(|active| {
                            claude_block_id(
                                active.native_id.as_deref().unwrap_or_default(),
                                event
                                    .get("index")
                                    .and_then(Value::as_u64)
                                    .unwrap_or_default(),
                            )
                        });
                        if delta_kind == Some("thinking_delta") {
                            if let Some(active) = self.active.as_mut()
                                && let Some(source) = &source
                            {
                                active.reasoning.streamed_blocks.insert(source.clone());
                            }
                            self.reasoning(
                                event
                                    .pointer("/delta/thinking")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default(),
                                source,
                                &mut out,
                            );
                        } else if delta_kind == Some("input_json_delta") {
                            let index = event
                                .get("index")
                                .and_then(Value::as_u64)
                                .map(|i| i.to_string())
                                .unwrap_or_default();
                            let id = self
                                .active
                                .as_ref()
                                .and_then(|active| active.tool_blocks.get(&index))
                                .cloned()
                                .unwrap_or_else(|| index.clone());
                            let partial = event
                                .pointer("/delta/partial_json")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            let input = if let Some(active) = self.active.as_mut() {
                                let value = active.tool_inputs.entry(index.clone()).or_default();
                                value.push_str(partial);
                                Some(value.clone())
                            } else {
                                Some(partial.to_owned())
                            };
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: id,
                                    name: None,
                                    input,
                                    output: None,
                                    status: "running".into(),
                                    append_output: true,
                                },
                                &mut out,
                            );
                        } else if delta_kind == Some("text_delta") {
                            if let Some(active) = self.active.as_mut()
                                && let Some(source) = &source
                            {
                                active.streamed_blocks.insert(source.clone());
                            }
                            let message_source = self
                                .active
                                .as_ref()
                                .and_then(|active| active.native_id.clone());
                            self.text(delta.unwrap_or_default(), message_source, &mut out);
                        }
                    }
                    "content_block_start" => {
                        let block = event.get("content_block").unwrap_or(&Value::Null);
                        if string(block, "type") == Some("tool_use") {
                            if let Some(active) = self.active.as_mut()
                                && let Some(index) = event.get("index").and_then(Value::as_u64)
                            {
                                let key = index.to_string();
                                active.tool_blocks.insert(
                                    key.clone(),
                                    string(block, "id").unwrap_or_default().into(),
                                );
                                active.tool_inputs.insert(key, String::new());
                            }
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: string(block, "id").unwrap_or_default().into(),
                                    name: string(block, "name").map(str::to_owned),
                                    input: block
                                        .get("input")
                                        .filter(|v| !v.is_null())
                                        .map(|v| v.to_string()),
                                    output: None,
                                    status: "running".into(),
                                    append_output: false,
                                },
                                &mut out,
                            );
                        }
                    }
                    _ => {}
                }
            }
            "assistant" => {
                let id = value
                    .pointer("/message/id")
                    .and_then(Value::as_str)
                    .or_else(|| self.turn_id())
                    .unwrap_or_default()
                    .to_owned();
                if let Some(blocks) = value.pointer("/message/content").and_then(Value::as_array) {
                    for (index, block) in blocks.iter().enumerate() {
                        let source = claude_block_id(&id, index as u64);
                        if string(block, "type") == Some("text")
                            && self
                                .active
                                .as_mut()
                                .is_some_and(|active| active.streamed_blocks.insert(source.clone()))
                        {
                            self.text(
                                string(block, "text").unwrap_or_default(),
                                Some(id.clone()),
                                &mut out,
                            );
                        }
                        if string(block, "type") == Some("thinking")
                            && self.active.as_mut().is_some_and(|active| {
                                active.reasoning.streamed_blocks.insert(source.clone())
                            })
                        {
                            self.reasoning(
                                string(block, "thinking").unwrap_or_default(),
                                Some(source),
                                &mut out,
                            );
                        }
                        if string(block, "type") == Some("tool_use") {
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: string(block, "id").unwrap_or_default().into(),
                                    name: string(block, "name").map(str::to_owned),
                                    input: block.get("input").map(Value::to_string),
                                    output: None,
                                    status: "running".into(),
                                    append_output: false,
                                },
                                &mut out,
                            );
                        }
                    }
                }
            }
            "user" => {
                if ["isCompactSummary", "is_compact_summary"]
                    .iter()
                    .any(|key| value.get(key).and_then(Value::as_bool) == Some(true))
                {
                    let content = value.pointer("/message/content");
                    let summary = match content {
                        Some(Value::String(text)) => Some(text.clone()),
                        Some(Value::Array(blocks)) => {
                            let texts: Vec<_> = blocks
                                .iter()
                                .filter(|block| string(block, "type") == Some("text"))
                                .filter_map(|block| string(block, "text"))
                                .collect();
                            (!texts.is_empty()).then(|| texts.join("\n"))
                        }
                        _ => None,
                    };
                    if let Some(summary) = summary {
                        let id = self
                            .active
                            .as_ref()
                            .and_then(|active| {
                                active
                                    .compaction_id
                                    .clone()
                                    .or_else(|| active.compaction_completed_id.clone())
                            })
                            .or_else(|| string(&value, "uuid").map(str::to_owned))
                            .unwrap_or_else(|| self.id());
                        if let Some(active) = self.active.as_mut() {
                            if active.compaction_completed_id.is_none() {
                                active.compaction_id = Some(id.clone());
                            }
                            active.compaction_completed_id = Some(id.clone());
                        }
                        self.compaction(&id, Some("completed"), Some(summary), false, &mut out);
                    }
                    return Ok(out);
                }
                if let Some(blocks) = value.pointer("/message/content").and_then(Value::as_array) {
                    for block in blocks {
                        if string(block, "type") == Some("tool_result") {
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: string(block, "tool_use_id")
                                        .unwrap_or_default()
                                        .into(),
                                    name: None,
                                    input: None,
                                    output: block.get("content").map(Value::to_string),
                                    status: if block.get("is_error").and_then(Value::as_bool)
                                        == Some(true)
                                    {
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
                    }
                }
            }
            "result" => {
                let status = if self
                    .active
                    .as_ref()
                    .is_some_and(|active| active.cancel_requested)
                {
                    TurnStatus::Cancelled
                } else if value.get("is_error").and_then(Value::as_bool) == Some(true) {
                    TurnStatus::Error
                } else {
                    match string(&value, "subtype").unwrap_or_default() {
                        "cancelled" | "interrupted" => TurnStatus::Cancelled,
                        "success" => TurnStatus::Completed,
                        _ => TurnStatus::Error,
                    }
                };
                if status == TurnStatus::Completed
                    && self.active.as_ref().is_some_and(|active| !active.has_text)
                {
                    self.text(string(&value, "result").unwrap_or_default(), None, &mut out);
                }
                self.settle(
                    status,
                    value
                        .get("result")
                        .and_then(Value::as_str)
                        .or_else(|| value.pointer("/errors/0").and_then(Value::as_str))
                        .map(str::to_owned),
                    &mut out,
                )?;
            }
            _ => out.events.push(NativeEvent::Unknown { value }),
        }
        Ok(out)
    }
}

fn claude_block_id(message_id: &str, index: u64) -> String {
    format!("{message_id}:{index}")
}
