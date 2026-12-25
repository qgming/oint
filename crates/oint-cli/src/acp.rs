use super::*;

#[path = "acp/antigravity.rs"]
mod antigravity;

impl Protocol {
    pub(super) fn acp_start(&mut self, cwd: &str) -> Result<ProtocolOutput, ProtocolError> {
        let mut params = json!({"cwd":cwd,"mcpServers":self.options.mcp_servers});
        let method = if let Some(session) = &self.session_id {
            params["sessionId"] = json!(session);
            let caps = &self.capabilities["agentCapabilities"];
            if caps
                .pointer("/sessionCapabilities/resume")
                .is_some_and(Value::is_object)
            {
                "session/resume"
            } else if caps["loadSession"] == true {
                "session/load"
            } else {
                return Err(ProtocolError::UnsupportedResume);
            }
        } else {
            "session/new"
        };
        let id = self.request(Request::Start)?;
        self.start_pending = true;
        Ok(ProtocolOutput::frame(
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        ))
    }
    fn acp_model(&mut self, result: &Value, out: &mut ProtocolOutput) -> Result<(), ProtocolError> {
        if self.options.model.is_empty() {
            return self.acp_effort(result, out);
        }
        let option = antigravity::model_option(result);
        if let Some(gateway) = &self.gateway {
            antigravity::verify_model(result, &gateway.name, false)?;
        }
        let (method, params) = if let Some(option) = option {
            (
                "session/set_config_option",
                json!({"sessionId":self.session_id,"configId":option["id"],"value":self.options.model}),
            )
        } else if result["models"].is_object() {
            (
                "session/set_model",
                json!({"sessionId":self.session_id,"modelId":self.options.model}),
            )
        } else {
            return Err(ProtocolError::InvalidInput(
                "CLI does not advertise model selection",
            ));
        };
        let id = self.request(Request::Model)?;
        out.outbound
            .push(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        Ok(())
    }
    fn acp_effort(
        &mut self,
        result: &Value,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        let option = result["configOptions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|option| {
                option["type"] == "select"
                    && (option["category"] == "thought_level" || option["id"] == "thought_level")
            });
        let effort = if !self.options.reasoning_effort.is_empty() {
            self.options.reasoning_effort.clone()
        } else {
            self.started = true;
            return Ok(());
        };
        let option = option
            .filter(|option| acp_contains(&option["options"], &effort))
            .ok_or(ProtocolError::InvalidInput(
                "CLI does not advertise the selected reasoning effort",
            ))?;
        if option["currentValue"] == effort {
            self.started = true;
            return Ok(());
        }
        let id = self.request(Request::Effort)?;
        out.outbound.push(
            json!({"jsonrpc":"2.0","id":id,"method":"session/set_config_option",
            "params":{"sessionId":self.session_id,"configId":option["id"],"value":effort}}),
        );
        Ok(())
    }
    pub(super) fn acp_approval(
        &self,
        approval: &Approval,
        decision: &ApprovalDecision,
    ) -> Result<Value, ProtocolError> {
        let value = match decision {
            ApprovalDecision::Allow | ApprovalDecision::Deny => {
                let kind = if *decision == ApprovalDecision::Allow {
                    "allow_once"
                } else {
                    "reject_once"
                };
                if let Some(option) = approval
                    .options
                    .iter()
                    .find(|option| option.kind.as_deref() == Some(kind))
                {
                    json!({"outcome":{"outcome":"selected","optionId":option.id}})
                } else {
                    json!({"outcome":{"outcome":"cancelled"}})
                }
            }
            ApprovalDecision::Select(id)
                if approval.options.iter().any(|option| option.id == *id) =>
            {
                json!({"outcome":{"outcome":"selected","optionId":id}})
            }
            ApprovalDecision::Select(_) => return Err(ProtocolError::InvalidApproval),
            ApprovalDecision::Cancel => json!({"outcome":{"outcome":"cancelled"}}),
            ApprovalDecision::Respond(_) | ApprovalDecision::Elicit(_) => {
                return Err(ProtocolError::InvalidApproval);
            }
        };
        Ok(json!({"jsonrpc":"2.0","id":approval.wire_id,"result":value}))
    }
    pub(super) fn ingest_acp(&mut self, value: Value) -> Result<ProtocolOutput, ProtocolError> {
        let mut out = ProtocolOutput::default();
        if let Some(method) = string(&value, "method") {
            let params = value.get("params").cloned().unwrap_or(Value::Null);
            if self.acp_child_permission_request(&value, &mut out) {
                return Ok(out);
            }
            if method == "session/update"
                && self.start_pending
                && self.session_id().is_none()
                && let Some(session) = string(&params, "sessionId")
                && let Some(catalog) = crate::commands::acp(&params["update"])
            {
                self.pending_commands = Some((session.to_owned(), catalog));
                return Ok(out);
            }
            if self.acp_child(&value, &mut out) {
                return Ok(out);
            }
            if let Some(session) = string(&params, "sessionId")
                && self.session_id() != Some(session)
            {
                if let Some(id) = value.get("id") {
                    out.outbound.push(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"Unexpected session"}}));
                }
            } else if method == "session/request_permission" {
                let options = params
                    .get("options")
                    .and_then(Value::as_array)
                    .map(|xs| {
                        xs.iter()
                            .filter_map(|x| {
                                Some(PermissionOption {
                                    id: x.get("optionId")?.as_str()?.into(),
                                    label: x
                                        .get("name")
                                        .and_then(Value::as_str)
                                        .unwrap_or_default()
                                        .into(),
                                    kind: x.get("kind").and_then(Value::as_str).map(str::to_owned),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                self.register(
                    value
                        .get("id")
                        .cloned()
                        .ok_or(ProtocolError::Malformed("ACP permission id"))?,
                    "decision".into(),
                    params
                        .pointer("/toolCall/title")
                        .and_then(Value::as_str)
                        .unwrap_or("ACP permission")
                        .into(),
                    params,
                    options,
                    &mut out,
                )?;
            } else if let Some(id) = value.get("id") {
                out.outbound.push(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client method"}}));
            } else if method == "session/update" {
                self.acp_update(&params, &mut out);
            } else {
                out.events.push(NativeEvent::Unknown { value });
            }
            return Ok(out);
        }
        if let Some(error) = value.get("error") {
            if self.backend == Backend::Antigravity {
                return Err(self.antigravity_error(error));
            }
            return Err(remote_error(error));
        }
        if let Some(id) = value.get("id") {
            let request = self.take_response(id)?;
            let result = value.get("result").cloned().unwrap_or(Value::Null);
            match request {
                Request::Init if self.gateway.is_some() => {
                    self.authenticate_magpie(result, &mut out)?
                }
                Request::Init => self.ready(result, &mut out),
                Request::Authenticate => {
                    if value.get("result").is_none() {
                        return Err(ProtocolError::Malformed(
                            "missing ACP authentication result",
                        ));
                    }
                    let capabilities = std::mem::take(&mut self.capabilities);
                    self.ready(capabilities, &mut out);
                }
                Request::Start => {
                    self.start_pending = false;
                    if let Some(session) = string(&result, "sessionId")
                        && self
                            .session_id()
                            .is_some_and(|previous| previous != session)
                    {
                        return Err(ProtocolError::Malformed("ACP resume session mismatch"));
                    }
                    let session = string(&result, "sessionId")
                        .map(str::to_owned)
                        .or_else(|| self.session_id.clone())
                        .ok_or(ProtocolError::MissingSession)?;
                    self.session(&session, &mut out);
                    self.acp_model(&result, &mut out)?;
                }
                Request::Model => {
                    if let Some(gateway) = &self.gateway
                        && (result.get("configOptions").is_some() || result.get("models").is_some())
                    {
                        antigravity::verify_model(&result, &gateway.name, true)?;
                    }
                    self.acp_effort(&result, &mut out)?;
                }
                Request::Effort => {
                    self.started = true;
                }
                Request::Turn => {
                    if let Some(stop) = string(&result, "stopReason") {
                        let (status, detail) = match stop {
                            "cancelled" => (TurnStatus::Cancelled, Some(stop.to_owned())),
                            "end_turn" => (TurnStatus::Completed, Some(stop.to_owned())),
                            "length" | "max_tokens" | "max_output_tokens" | "incomplete" => (
                                TurnStatus::Interrupted,
                                Some(format!(
                                    "Incomplete response returned, reason: max_output_tokens (ACP stopReason: {stop})"
                                )),
                            ),
                            _ => (TurnStatus::Error, Some(stop.to_owned())),
                        };
                        self.settle(status, detail, &mut out)?;
                    } else {
                        return Err(ProtocolError::Malformed("ACP prompt missing stopReason"));
                    }
                }
                Request::Cancel => {
                    if self.active.is_some() {
                        self.settle(TurnStatus::Cancelled, None, &mut out)?;
                    }
                }
                Request::PiClear => {}
                Request::PiAbort => {
                    return Err(ProtocolError::InvalidState(
                        "Pi abort response routed to ACP backend",
                    ));
                }
                Request::Commands => {
                    return Err(ProtocolError::InvalidState(
                        "command response routed to ACP backend",
                    ));
                }
                Request::ChildRead(_) | Request::ChildParentRead { .. } => {
                    return Err(ProtocolError::InvalidState(
                        "child read response routed to ACP backend",
                    ));
                }
            }
        } else {
            out.events.push(NativeEvent::Unknown { value });
        }
        Ok(out)
    }
    fn acp_update(&mut self, params: &Value, out: &mut ProtocolOutput) {
        let update = params.get("update").unwrap_or(params);
        let kind = string(update, "sessionUpdate")
            .or_else(|| string(update, "type"))
            .unwrap_or_default();
        if kind == "compaction_update" {
            let Some(id) = string(update, "compactionId").filter(|id| !id.is_empty()) else {
                return;
            };
            if self.start_pending {
                return;
            }
            let emission =
                self.compaction
                    .record_acp_update(id, update, Some(self.backend.as_str()));
            self.emit_compaction(emission, out);
        } else if kind == "compaction_summary_chunk" {
            let Some(id) = string(update, "compactionId").filter(|id| !id.is_empty()) else {
                return;
            };
            if self.start_pending {
                return;
            }
            let content = update.get("content").unwrap_or(&Value::Null);
            let text = (string(content, "type") == Some("text"))
                .then(|| string(content, "text").map(str::to_owned))
                .flatten();
            let emission = self
                .compaction
                .record_acp_chunk(id, text, Some(self.backend.as_str()));
            self.emit_compaction(emission, out);
        } else if let Some(catalog) = crate::commands::acp(update) {
            self.commands_changed(catalog, out);
        } else if kind == "agent_message_chunk" {
            let content = update.get("content").unwrap_or(update);
            self.text(
                content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                None,
                out,
            );
        } else if kind == "agent_thought_chunk" {
            let content = update.get("content").unwrap_or(update);
            self.reasoning(
                content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                None,
                out,
            );
        } else if kind == "tool_call" || kind == "tool_call_update" {
            let id = string(update, "toolCallId")
                .or_else(|| string(update, "id"))
                .unwrap_or_default();
            let mut name = string(update, "name")
                .or_else(|| string(update, "title"))
                .or_else(|| string(update, "kind"))
                .map(str::to_owned);
            let mut input = update
                .get("rawInput")
                .or_else(|| update.get("input"))
                .filter(|value| {
                    !value.is_null()
                        && !(value.is_string() && value.as_str().unwrap_or_default().is_empty())
                })
                .map(Value::to_string);
            let status = tools::status(string(update, "status").unwrap_or("running"));
            if let Some(active) = self.active.as_mut() {
                if let Some(value) = &name {
                    if active.tool_blocks.contains_key(id) || active.tool_blocks.len() < MAX_PENDING
                    {
                        active.tool_blocks.insert(id.into(), value.clone());
                    }
                } else {
                    name = active.tool_blocks.get(id).cloned();
                }
                if let Some(value) = &input {
                    if active.tool_inputs.contains_key(id) || active.tool_inputs.len() < MAX_PENDING
                    {
                        let merged = merge_prompt_inputs(
                            active.tool_inputs.get(id).map(String::as_str),
                            value,
                        );
                        active.tool_inputs.insert(id.into(), merged.clone());
                        input = Some(merged);
                    }
                } else {
                    input = active.tool_inputs.get(id).cloned();
                }
                if status != "running" {
                    active.tool_blocks.remove(id);
                    active.tool_inputs.remove(id);
                }
            }
            let output = match (update.get("rawOutput"), update.get("content")) {
                (Some(raw), Some(content)) => {
                    let mut combined = if raw.is_object() {
                        raw.clone()
                    } else {
                        json!({"output": raw})
                    };
                    combined["content"] = content.clone();
                    Some(combined.to_string())
                }
                (Some(output), None) | (None, Some(output)) => Some(output.to_string()),
                (None, None) => None,
            };
            let args_val = input
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or(Value::Null);
            let result_val = output
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or(Value::Null);
            let meta = name.as_deref().and_then(|tool_name| {
                oint_subagent::acp_subagent_meta(
                    self.backend.as_str(),
                    id,
                    tool_name,
                    &args_val,
                    &result_val,
                )
            });
            self.tool(
                NativeEvent::ToolUpdate {
                    call_id: id.into(),
                    name,
                    input,
                    output,
                    status: status.into(),
                    append_output: false,
                    meta,
                },
                out,
            );
        }
    }
}

fn merge_prompt_inputs(previous: Option<&str>, incoming: &str) -> String {
    let Some(previous) = previous.and_then(|value| serde_json::from_str::<Value>(value).ok())
    else {
        return incoming.to_owned();
    };
    let Ok(mut incoming_value) = serde_json::from_str::<Value>(incoming) else {
        return incoming.to_owned();
    };
    let (Some(previous_fields), Some(incoming_fields)) =
        (previous.as_object(), incoming_value.as_object_mut())
    else {
        return incoming.to_owned();
    };
    for (key, value) in previous_fields {
        if incoming_fields
            .get(key)
            .is_none_or(|candidate| candidate.is_null() || candidate.as_str() == Some(""))
            && matches!(key.as_str(), "prompt" | "task" | "message" | "content")
        {
            incoming_fields.insert(key.clone(), value.clone());
        }
    }
    incoming_value.to_string()
}

fn acp_contains(options: &Value, value: &str) -> bool {
    options.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            if item["options"].is_array() {
                acp_contains(&item["options"], value)
            } else {
                item["value"] == value
            }
        })
    })
}
