use super::*;

impl Protocol {
    pub(super) fn codex_interrupt(
        &mut self,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        let native_id = self
            .active
            .as_ref()
            .ok_or(ProtocolError::MissingTurn)?
            .native_id
            .clone();
        let Some(native_id) = native_id else {
            return Ok(());
        };
        let id = self.request(Request::Cancel)?;
        if let Some(active) = self.active.as_mut() {
            active.cancel_sent = true;
        }
        out.outbound.push(json!({"id":id,"method":"turn/interrupt","params":{"threadId":self.session_id,"turnId":native_id}}));
        Ok(())
    }
    pub(super) fn codex_approval(
        &self,
        approval: &Approval,
        decision: &ApprovalDecision,
    ) -> Result<Value, ProtocolError> {
        let result = decisions::codex_decision(approval, decision)?;
        Ok(json!({"id":approval.wire_id,"result":result}))
    }
    pub(super) fn ingest_codex(&mut self, value: Value) -> Result<ProtocolOutput, ProtocolError> {
        let mut out = ProtocolOutput::default();
        if self.child_prompt_response(&value, &mut out) {
            return Ok(out);
        }
        if let Some(error) = value.get("error") {
            return Err(remote_error(error));
        }
        if let Some(method) = string(&value, "method") {
            let mut params = value.get("params").cloned().unwrap_or(Value::Null);
            if method == "initialized" {
                return Ok(out);
            }
            if let Some(thread) = string(&params, "threadId")
                && self.session_id().is_some_and(|current| current != thread)
            {
                if let Some(id) = value.get("id") {
                    out.outbound.push(
                        json!({"id":id,"error":{"code":-32602,"message":"Unexpected thread"}}),
                    );
                }
                self.codex_child(thread, &value, &mut out);
                return Ok(out);
            }
            if method == "serverRequest/resolved" {
                self.withdraw(&params["requestId"], &mut out);
                return Ok(out);
            }
            if method == "item/tool/call" {
                self.codex_tool_request(&value, &params, &mut out)?;
                return Ok(out);
            }
            if matches!(
                method,
                "item/commandExecution/requestApproval"
                    | "item/fileChange/requestApproval"
                    | "item/permissions/requestApproval"
                    | "item/tool/requestUserInput"
                    | "mcpServer/elicitation/request"
            ) {
                if !params.is_object() {
                    return Err(ProtocolError::Malformed("Codex request params"));
                }
                if self.active.is_none()
                    || matches!((self.turn_id(), string(&params, "turnId")), (Some(current), Some(incoming)) if current != incoming)
                {
                    out.outbound.push(json!({"id":value["id"],"error":{"code":-32602,"message":"Unexpected turn"}}));
                    return Ok(out);
                }
                let (kind, options) = match method {
                    "item/permissions/requestApproval" => {
                        ("permissions", decisions::permission_scopes())
                    }
                    "item/tool/requestUserInput" => ("question", vec![]),
                    "mcpServer/elicitation/request" => ("elicitation", vec![]),
                    _ => ("decision", decisions::codex_options(&mut params)),
                };
                self.register(
                    value
                        .get("id")
                        .cloned()
                        .ok_or(ProtocolError::Malformed("Codex request id"))?,
                    kind.into(),
                    method.into(),
                    params,
                    options,
                    &mut out,
                )?;
                return Ok(out);
            }
            if let Some(id) = value.get("id") {
                out.outbound.push(
                    json!({"id":id,"error":{"code":-32601,"message":"Unsupported client method"}}),
                );
                return Ok(out);
            }
            let native_turn = params
                .pointer("/turn/id")
                .and_then(Value::as_str)
                .or_else(|| string(&params, "turnId"));
            if let (Some(current), Some(incoming)) = (self.turn_id(), native_turn)
                && current != incoming
            {
                return Ok(out);
            }
            if method == "turn/completed" && self.active.is_some() {
                let turn = params.get("turn").unwrap_or(&params);
                let status = string(turn, "status").unwrap_or_default();
                self.settle(
                    match status {
                        "interrupted" | "cancelled" => TurnStatus::Cancelled,
                        "failed" | "error" => TurnStatus::Error,
                        "completed" => TurnStatus::Completed,
                        _ => TurnStatus::Interrupted,
                    },
                    turn.pointer("/error/message")
                        .and_then(Value::as_str)
                        .or_else(|| string(turn, "error"))
                        .map(str::to_owned),
                    &mut out,
                )?;
                return Ok(out);
            }
            if method == "item/agentMessage/delta" || method == "item/assistantMessage/delta" {
                if let (Some(active), Some(id)) = (&mut self.active, string(&params, "itemId")) {
                    active.streamed_blocks.insert(id.into());
                }
                self.text(
                    string(&params, "delta").unwrap_or_default(),
                    string(&params, "itemId").map(str::to_owned),
                    &mut out,
                );
                return Ok(out);
            }
            if method == "item/reasoning/summaryTextDelta" || method == "item/reasoning/textDelta" {
                let summary = method == "item/reasoning/summaryTextDelta";
                let added = self.active.as_mut().and_then(|active| {
                    active.reasoning.delta(
                        string(&params, "itemId").unwrap_or_default(),
                        if summary { "summary" } else { "content" },
                        params[if summary {
                            "summaryIndex"
                        } else {
                            "contentIndex"
                        }]
                        .as_u64()
                        .unwrap_or_default(),
                        string(&params, "delta").unwrap_or_default(),
                    )
                });
                if let Some((text, source)) = added {
                    self.reasoning(&text, Some(source), &mut out);
                }
                return Ok(out);
            }
            if method == "item/commandExecution/outputDelta"
                || method == "item/fileChange/outputDelta"
            {
                let id = string(&params, "itemId").unwrap_or_default();
                let delta = string(&params, "delta").unwrap_or_default();
                if let Some(active) = self.active.as_mut() {
                    if active.finished_tools.contains(id) {
                        return Ok(out);
                    }
                    active
                        .tool_outputs
                        .entry(id.into())
                        .or_default()
                        .push_str(delta);
                }
                self.tool(
                    NativeEvent::ToolUpdate {
                        call_id: id.into(),
                        name: Some(
                            if method.contains("commandExecution") {
                                "shell"
                            } else {
                                "file_change"
                            }
                            .into(),
                        ),
                        input: None,
                        output: Some(delta.into()),
                        status: "running".into(),
                        append_output: true,
                    },
                    &mut out,
                );
                return Ok(out);
            }
            if method == "item/started" || method == "item/completed" {
                let item = params.get("item").unwrap_or(&params);
                let item_type = string(item, "type").unwrap_or_default();
                if item_type == "contextCompaction" {
                    let Some(id) = string(item, "id").filter(|id| !id.is_empty()) else {
                        return Ok(out);
                    };
                    self.compaction(
                        id,
                        Some(if method == "item/completed" {
                            "completed"
                        } else {
                            "running"
                        }),
                        None,
                        false,
                        &mut out,
                    );
                    return Ok(out);
                }
                if item_type == "reasoning" && method == "item/completed" {
                    let parts = self
                        .active
                        .as_mut()
                        .map(|active| active.reasoning.complete(item))
                        .unwrap_or_default();
                    for (text, source) in parts {
                        self.reasoning(&text, Some(source), &mut out);
                    }
                    return Ok(out);
                }
                if [
                    "commandExecution",
                    "fileChange",
                    "mcpToolCall",
                    "toolCall",
                    "dynamicToolCall",
                    "collabAgentToolCall",
                    "subAgentActivity",
                    "webSearch",
                    "imageView",
                    "imageGeneration",
                ]
                .contains(&item_type)
                {
                    let id = string(item, "id")
                        .or_else(|| string(&params, "itemId"))
                        .unwrap_or_default();
                    let complete = method == "item/completed";
                    let output = if let Some(active) = self.active.as_mut() {
                        if active.finished_tools.contains(id) {
                            return Ok(out);
                        }
                        let streamed = active.tool_outputs.get(id).map(String::as_str);
                        let output = tool_output(item, streamed);
                        if complete {
                            active.finished_tools.insert(id.into());
                            active.tool_outputs.remove(id);
                        }
                        output
                    } else {
                        tool_output(item, None)
                    };
                    let mut input = tool_input(item);
                    if matches!(item_type, "collabAgentToolCall" | "subAgentActivity")
                        && let Some(active) = self.active.as_mut()
                    {
                        let mut incoming: Value = serde_json::from_str(&input).unwrap_or_default();
                        if let Some(previous) = active
                            .tool_inputs
                            .get(id)
                            .and_then(|input| serde_json::from_str::<Value>(input).ok())
                        {
                            for field in [
                                "prompt",
                                "task",
                                "message",
                                "content",
                                "model",
                                "reasoningEffort",
                            ] {
                                if incoming.get(field).is_none_or(|value| {
                                    value.is_null() || value.as_str() == Some("")
                                }) && let Some(value) = previous.get(field)
                                {
                                    incoming[field] = value.clone();
                                }
                            }
                        }
                        input = incoming.to_string();
                        if complete {
                            active.tool_inputs.remove(id);
                        } else {
                            active.tool_inputs.insert(id.into(), input.clone());
                        }
                    }
                    self.tool(
                        NativeEvent::ToolUpdate {
                            call_id: id.into(),
                            name: Some(tool_name(item)),
                            input: Some(input),
                            output,
                            status: tool_status(item, complete).into(),
                            append_output: false,
                        },
                        &mut out,
                    );
                    return Ok(out);
                }
            }
            if method == "item/completed" && string(&params["item"], "type") == Some("agentMessage")
            {
                let item = &params["item"];
                if let (Some(active), Some(id)) = (&mut self.active, string(item, "id"))
                    && active.streamed_blocks.insert(id.into())
                {
                    self.text(
                        string(item, "text").unwrap_or_default(),
                        Some(id.into()),
                        &mut out,
                    );
                }
                return Ok(out);
            }
            out.events.push(NativeEvent::Unknown { value });
            return Ok(out);
        }
        if let Some(id) = value.get("id") {
            let request = self.take_response(id)?;
            let result = value.get("result").cloned().unwrap_or(Value::Null);
            match request {
                Request::Init => {
                    out.outbound
                        .push(json!({"method":"initialized","params":{}}));
                    self.ready(result, &mut out);
                }
                Request::Start => {
                    self.start_pending = false;
                    self.started = true;
                    let session = result
                        .pointer("/thread/id")
                        .and_then(Value::as_str)
                        .or_else(|| string(&result, "threadId"))
                        .ok_or(ProtocolError::Malformed(
                            "Codex thread/start result missing thread id",
                        ))?;
                    if self
                        .session_id()
                        .is_some_and(|original| original != session)
                    {
                        return Err(ProtocolError::Malformed("Codex resume thread mismatch"));
                    }
                    self.session(session, &mut out);
                }
                Request::Turn => {
                    if let Some(turn) = result
                        .pointer("/turn/id")
                        .and_then(Value::as_str)
                        .or_else(|| string(&result, "turnId"))
                    {
                        if let Some(active) = self.active.as_mut() {
                            active.native_id = Some(turn.into());
                        }
                        out.events.push(NativeEvent::TurnStarted {
                            turn_id: Some(turn.into()),
                        });
                        if self
                            .active
                            .as_ref()
                            .is_some_and(|active| active.cancel_requested && !active.cancel_sent)
                        {
                            self.codex_interrupt(&mut out)?;
                        }
                    } else {
                        return Err(ProtocolError::Malformed("Codex turn/start missing id"));
                    }
                }
                Request::Cancel => {}
                _ => return Err(ProtocolError::UncorrelatedResponse),
            }
        } else {
            out.events.push(NativeEvent::Unknown { value });
        }
        Ok(out)
    }
}

fn tool_name(item: &Value) -> String {
    match string(item, "type").unwrap_or_default() {
        "commandExecution" => "shell".into(),
        "fileChange" => "file_change".into(),
        "mcpToolCall" => format!(
            "{} / {}",
            string(item, "server").unwrap_or_default(),
            string(item, "tool").unwrap_or_default()
        ),
        "subAgentActivity" => match string(item, "kind").unwrap_or_default() {
            "started" => "spawn_agent",
            "interacted" => "send_message",
            "interrupted" => "interrupt_agent",
            "completed" => "subagent_result",
            _ => "subagent_activity",
        }
        .into(),
        item_type => string(item, "tool").unwrap_or(item_type).into(),
    }
}

fn tool_input(item: &Value) -> String {
    match string(item, "type").unwrap_or_default() {
        "commandExecution" => json!({"command":item["command"],"cwd":item["cwd"]}).to_string(),
        "collabAgentToolCall" => {
            let mut input = item.clone();
            let content = super::children::instruction_text(
                item,
                &["message", "prompt", "task", "content", "text"],
            );
            if !content.is_empty() {
                input["content"] = json!(content);
            }
            input.to_string()
        }
        "subAgentActivity" => {
            let name = string(item, "agentPath")
                .or_else(|| string(item, "name"))
                .unwrap_or_default();
            let kind = string(item, "kind").unwrap_or_default();
            let content = match kind {
                "started" => ["prompt", "task", "description", "content"].as_slice(),
                "interacted" => {
                    ["message", "prompt", "task", "summary", "content", "text"].as_slice()
                }
                "completed" => ["result", "message", "content", "summary"].as_slice(),
                _ => ["message", "content"].as_slice(),
            }
            .iter()
            .find_map(|field| string(item, field).filter(|text| !text.is_empty()))
            .map(str::to_owned)
            .unwrap_or_else(|| {
                super::children::instruction_text(
                    item,
                    &["message", "prompt", "task", "content", "text"],
                )
            });
            let mut input = item.clone();
            input["name"] = json!(name);
            input["content"] = json!(content);
            if kind == "completed"
                && !input
                    .get("completedAtMs")
                    .and_then(Value::as_f64)
                    .is_some_and(|timestamp| {
                        timestamp > 0.0
                            && timestamp.fract() == 0.0
                            && timestamp <= 9_007_199_254_740_991.0
                    })
            {
                input["completedAtMs"] = json!(completion_timestamp_ms());
            }
            input.to_string()
        }
        "webSearch" => item.to_string(),
        "imageView" => json!({"path":item["path"]}).to_string(),
        "imageGeneration" => {
            let mut input = json!({});
            for (source, target) in [
                ("savedPath", "path"),
                ("revisedPrompt", "revisedPrompt"),
                ("inputImages", "inputImages"),
            ] {
                if let Some(value) = item.get(source).filter(|value| !value.is_null()) {
                    input[target] = value.clone();
                }
            }
            input.to_string()
        }
        _ => item
            .get("arguments")
            .or_else(|| item.get("changes"))
            .or_else(|| item.get("input"))
            .cloned()
            .unwrap_or_else(|| json!({}))
            .to_string(),
    }
}

fn completion_timestamp_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .clamp(1, 9_007_199_254_740_991) as u64
}

fn tool_output(item: &Value, streamed: Option<&str>) -> Option<String> {
    match string(item, "type").unwrap_or_default() {
        "collabAgentToolCall" | "subAgentActivity" | "imageGeneration" | "webSearch" => {
            Some(item.to_string())
        }
        "mcpToolCall" if item.get("error").is_some_and(|error| !error.is_null()) => {
            Some(json!({"result":item["result"],"error":item["error"]}).to_string())
        }
        "commandExecution" => {
            let output = string(item, "aggregatedOutput").or(streamed);
            let mut result = json!({});
            if let Some(output) = output {
                result["aggregatedOutput"] = json!(output);
            }
            for field in ["exitCode", "durationMs"] {
                if item[field].is_number() {
                    result[field] = item[field].clone();
                }
            }
            (!result.as_object().is_none_or(|fields| fields.is_empty())).then(|| result.to_string())
        }
        _ => item
            .get("aggregatedOutput")
            .or_else(|| item.get("output"))
            .or_else(|| item.get("result"))
            .or_else(|| item.get("contentItems"))
            .filter(|value| !value.is_null())
            .map(|value| {
                value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string())
            })
            .or_else(|| streamed.map(str::to_owned)),
    }
}

fn tool_status(item: &Value, complete: bool) -> &'static str {
    if !complete {
        return "running";
    }
    match string(item, "status").unwrap_or_default() {
        "interrupted" | "cancelled" | "canceled" => "interrupted",
        "failed" | "declined" | "error" => "error",
        _ if item["success"] == false
            || item.get("error").is_some_and(|value| !value.is_null()) =>
        {
            "error"
        }
        _ if item["exitCode"].as_i64().is_some_and(|code| code != 0) => "error",
        _ => "completed",
    }
}
