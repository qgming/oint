use super::*;

impl Protocol {
    // Pi messages do not always expose an ID. Keep a generated source until the
    // next message_start, and remember a native ID supplied only by later frames.
    fn pi_message_source(
        &mut self,
        message: &Value,
        start: bool,
        out: &mut ProtocolOutput,
    ) -> Option<String> {
        let native_id = string(message, "id").filter(|id| !id.is_empty());
        let active = self.active.as_mut()?;
        if let Some(native_id) = native_id {
            let source = format!("pi-native:{native_id}");
            if active.streamed_blocks.contains(&source) {
                return Some(source);
            }
        }
        if let Some(source) = &active.pi_message_source
            && ((!start
                && (native_id.is_none()
                    || active.pi_message_id.as_deref() == native_id
                    || active.pi_message_id.is_none() && !active.streamed_blocks.contains(source)))
                || start && native_id.is_some() && active.pi_message_id.as_deref() == native_id)
        {
            if active.pi_message_id.is_none() {
                active.pi_message_id = native_id.map(str::to_owned);
            }
            return Some(source.clone());
        }
        let source = native_id
            .map(|id| format!("pi-native:{id}"))
            .unwrap_or_else(|| format!("pi-message:{}", self.id()));
        let active = self.active.as_mut()?;
        active.pi_message_source = Some(source.clone());
        active.pi_message_id = native_id.map(str::to_owned);
        active.has_text = false;
        active.has_reasoning = false;
        if start {
            active.pi_last_usage = None;
            active.pi_usage_message_id = None;
            out.events.push(NativeEvent::ModelResponseStarted);
        }
        Some(source)
    }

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
            // Pi renamed its automatic-only events when manual compaction
            // joined the same lifecycle. Both versions carry the full result
            // on the matching end event.
            "compaction_start" | "auto_compaction_start" => {
                if self.active.is_none() {
                    return Ok(out);
                }
                let typ = string(&value, "type").unwrap_or_default();
                let id = self
                    .compaction
                    .active_id()
                    .map(str::to_owned)
                    .unwrap_or_else(|| self.id());
                self.compaction.begin(&id);
                let meta = oint_subagent::CompactionMeta {
                    compaction_id: Some(id.clone()),
                    trigger: Some(
                        if typ.starts_with("auto_") {
                            "auto"
                        } else {
                            "manual"
                        }
                        .into(),
                    ),
                    backend: Some("pi".into()),
                    ..Default::default()
                };
                self.compaction_with_meta(&id, Some("running"), None, false, meta, &mut out);
            }
            "compaction_end" | "auto_compaction_end" => {
                let typ = string(&value, "type").unwrap_or_default();
                let id = match self.compaction.active_id().map(str::to_owned) {
                    Some(active) => self.compaction.take_active_or(active),
                    None if self.active.is_some() => self.id(),
                    None => return Ok(out),
                };
                let aborted = value.get("aborted").and_then(Value::as_bool) == Some(true);
                let result = value.get("result").filter(|result| result.is_object());
                let meta = oint_subagent::CompactionMeta {
                    compaction_id: Some(id.clone()),
                    trigger: Some(
                        if typ.starts_with("auto_") {
                            "auto"
                        } else {
                            "manual"
                        }
                        .into(),
                    ),
                    tokens_before: result.and_then(|r| {
                        r.get("tokensBefore")
                            .or_else(|| r.get("tokens_before"))
                            .and_then(Value::as_u64)
                    }),
                    tokens_after: result.and_then(|r| {
                        r.get("tokensAfter")
                            .or_else(|| r.get("tokens_after"))
                            .and_then(Value::as_u64)
                    }),
                    backend: Some("pi".into()),
                    ..Default::default()
                };
                self.compaction_with_meta(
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
                    meta,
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
                if request == Request::PiSessionStats {
                    let context = value.pointer("/data/contextUsage");
                    let context_used = context.and_then(|usage| usage["tokens"].as_u64());
                    let context_size = context
                        .and_then(|usage| usage["contextWindow"].as_u64())
                        .filter(|size| *size > 0);
                    if context_used.is_some() || context_size.is_some() {
                        out.events.push(NativeEvent::TokenUsage {
                            input_tokens: None,
                            output_tokens: None,
                            cached_read_tokens: None,
                            cached_write_tokens: None,
                            context_used,
                            context_size,
                            context_estimated: false,
                            turn_total: false,
                        });
                    }
                }
            }
            "agent_start" => out.events.push(NativeEvent::TurnStarted {
                turn_id: self.turn_id().map(str::to_owned),
            }),
            "message_start" => {
                let message = &value["message"];
                if string(message, "role").is_none_or(|role| role == "assistant") {
                    self.pi_message_source(message, true, &mut out);
                }
            }
            "message_update" => {
                let event = value.get("assistantMessageEvent").unwrap_or(&value);
                if let Some(usage) = value.get("usage").filter(|usage| usage.is_object())
                    && let Some(active) = self.active.as_mut()
                {
                    active.pi_last_usage = Some(usage.clone());
                }
                let source = self.pi_message_source(&value["message"], false, &mut out);
                if source.as_ref().is_some_and(|source| {
                    self.active
                        .as_ref()
                        .is_some_and(|active| active.streamed_blocks.contains(source))
                }) {
                    return Ok(out);
                }
                if string(event, "type") == Some("text_delta") {
                    self.text(string(event, "delta").unwrap_or_default(), source, &mut out);
                } else if string(event, "type") == Some("thinking_delta") {
                    self.reasoning(string(event, "delta").unwrap_or_default(), source, &mut out);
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
                        meta: None,
                    },
                    &mut out,
                );
            }
            "message_end" if string(&value["message"], "role") == Some("assistant") => {
                let message = &value["message"];
                let source = self.pi_message_source(message, false, &mut out);
                let usage_key = string(message, "id")
                    .map(str::to_owned)
                    .or_else(|| source.clone());
                let usage = message
                    .get("usage")
                    .filter(|usage| usage.is_object())
                    .cloned()
                    .or_else(|| {
                        value
                            .get("usage")
                            .filter(|usage| usage.is_object())
                            .cloned()
                    })
                    .or_else(|| {
                        self.active
                            .as_ref()
                            .and_then(|active| active.pi_last_usage.clone())
                    });
                let should_emit_usage = self.active.as_ref().is_some_and(|active| {
                    usage_key.as_deref() != active.pi_usage_message_id.as_deref()
                });
                if should_emit_usage {
                    if let Some(usage) = usage.as_ref() {
                        emit_pi_usage(usage, &mut out);
                    }
                    if let Some(active) = self.active.as_mut() {
                        active.pi_usage_message_id = usage_key;
                    }
                }
                if let Some(active) = self.active.as_mut() {
                    active.pi_last_usage = None;
                }
                let failure = match string(message, "stopReason") {
                    Some("error") => Some(
                        string(message, "errorMessage")
                            .unwrap_or("Pi 模型请求失败")
                            .into(),
                    ),
                    Some(stop @ ("length" | "max_tokens" | "max_output_tokens" | "incomplete")) => {
                        Some(format!(
                            "Incomplete response returned, reason: max_output_tokens (Pi stopReason: {stop}){}",
                            string(message, "errorMessage")
                                .map(|detail| format!(". {detail}"))
                                .unwrap_or_default()
                        ))
                    }
                    _ => string(message, "errorMessage").map(str::to_owned),
                };
                if failure.is_some()
                    && let Some(active) = self.active.as_mut()
                {
                    active.failure = failure.clone();
                }
                if source.as_ref().is_some_and(|source| {
                    self.active
                        .as_ref()
                        .is_some_and(|active| active.streamed_blocks.contains(source))
                }) {
                    return Ok(out);
                }
                if let Some(blocks) = message["content"].as_array() {
                    let streamed_text = self.active.as_ref().is_some_and(|active| active.has_text);
                    let streamed_reasoning = self
                        .active
                        .as_ref()
                        .is_some_and(|active| active.has_reasoning);
                    for block in blocks {
                        if string(block, "type") == Some("text") && !streamed_text {
                            self.text(
                                string(block, "text").unwrap_or_default(),
                                source.clone(),
                                &mut out,
                            );
                        } else if string(block, "type") == Some("thinking") && !streamed_reasoning {
                            self.reasoning(
                                string(block, "thinking").unwrap_or_default(),
                                source.clone(),
                                &mut out,
                            );
                        }
                    }
                }
                if let Some(active) = self.active.as_mut() {
                    active.failure = failure;
                    if let Some(source) = source {
                        active.streamed_blocks.insert(source);
                    }
                    if let Some(id) = &active.pi_message_id {
                        active.streamed_blocks.insert(format!("pi-native:{id}"));
                    }
                }
            }
            "agent_settled" if self.active.is_some() => {
                let stats_id = self.request(Request::PiSessionStats)?;
                out.outbound.push(json!({
                    "type": "get_session_stats",
                    "id": stats_id,
                }));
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
                } else if failure.as_deref().is_some_and(|detail| {
                    detail.starts_with("Incomplete response returned, reason: max_output_tokens")
                }) {
                    TurnStatus::Interrupted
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

fn emit_pi_usage(usage: &Value, out: &mut ProtocolOutput) {
    let input_tokens = usage["input"].as_u64();
    let output_tokens = usage["output"].as_u64();
    let cached_read_tokens = usage["cacheRead"].as_u64();
    let cached_write_tokens = usage["cacheWrite"].as_u64();
    if input_tokens.is_some()
        || output_tokens.is_some()
        || cached_read_tokens.is_some()
        || cached_write_tokens.is_some()
    {
        out.events.push(NativeEvent::TokenUsage {
            input_tokens: input_tokens.map(|tokens| {
                tokens
                    .saturating_add(cached_read_tokens.unwrap_or_default())
                    .saturating_add(cached_write_tokens.unwrap_or_default())
            }),
            output_tokens,
            cached_read_tokens,
            cached_write_tokens,
            context_used: None,
            context_size: None,
            context_estimated: false,
            turn_total: false,
        });
    }
}

#[cfg(test)]
#[path = "pi/tests.rs"]
mod tests;
