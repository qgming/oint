use super::children::instruction_text;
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
            if method == "thread/tokenUsage/updated" {
                if self
                    .session_id()
                    .is_some_and(|session| string(&params, "threadId") == Some(session))
                {
                    codex_token_usage(&params["tokenUsage"], &mut out);
                }
                return Ok(out);
            }
            if method == "rawResponseItem/completed" || method == "rawResponse/completed" {
                if method == "rawResponseItem/completed" {
                    self.codex_raw_compaction(&params, &mut out);
                    self.codex_raw_collab(&params, &mut out);
                }
                return Ok(out);
            }
            if method == "turn/completed" && self.active.is_some() {
                let turn = params.get("turn").unwrap_or(&params);
                let status = string(turn, "status").unwrap_or_default();
                let detail = codex_turn_detail(turn);
                self.settle(
                    match status {
                        "interrupted" | "cancelled" => TurnStatus::Cancelled,
                        "failed" | "error" if codex_turn_is_incomplete(turn) => {
                            TurnStatus::Interrupted
                        }
                        "failed" | "error" => TurnStatus::Error,
                        "incomplete" => TurnStatus::Interrupted,
                        "completed" if codex_turn_is_incomplete(turn) => TurnStatus::Interrupted,
                        "completed" => TurnStatus::Completed,
                        _ => TurnStatus::Interrupted,
                    },
                    detail,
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
                        meta: None,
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
                    let started = method == "item/started";
                    let summary = oint_subagent::codex_compaction_summary(item);
                    if started {
                        self.compaction.begin(id);
                    }
                    let meta = oint_subagent::CompactionMeta {
                        compaction_id: Some(id.to_owned()),
                        backend: Some("codex".into()),
                        ..Default::default()
                    };
                    self.compaction_with_meta(
                        id,
                        Some(if !started { "completed" } else { "running" }),
                        summary,
                        false,
                        meta,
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
                    if self
                        .active
                        .as_ref()
                        .is_some_and(|active| active.finished_tools.contains(id))
                    {
                        return Ok(out);
                    }
                    let collab = matches!(item_type, "collabAgentToolCall" | "subAgentActivity");
                    let merged_item = if collab {
                        self.active.as_ref().map_or_else(
                            || item.clone(),
                            |active| {
                                merge_codex_collab_item(
                                    item,
                                    active.collab_items.get(id),
                                    active.raw_collab_inputs.get(id),
                                )
                            },
                        )
                    } else {
                        item.clone()
                    };
                    let streamed = self
                        .active
                        .as_ref()
                        .and_then(|active| active.tool_outputs.get(id).map(String::as_str));
                    let output = tool_output(&merged_item, streamed);
                    let status = tool_status(&merged_item, complete);
                    if complete && let Some(active) = self.active.as_mut() {
                        active.finished_tools.insert(id.into());
                        active.tool_outputs.remove(id);
                    }
                    let input = tool_input(&merged_item);
                    if collab && let Some(active) = self.active.as_mut() {
                        if complete {
                            active.tool_inputs.remove(id);
                        } else {
                            active.tool_inputs.insert(id.into(), input.clone());
                        }
                        if active.collab_items.contains_key(id)
                            || active.collab_items.len() < MAX_PENDING
                        {
                            active.collab_items.insert(id.into(), merged_item.clone());
                        }
                        if active.collab_statuses.contains_key(id)
                            || active.collab_statuses.len() < MAX_PENDING
                        {
                            active.collab_statuses.insert(id.into(), status.into());
                        }
                    }
                    let meta = collab
                        .then(|| oint_subagent::codex_collab_meta(id, &merged_item))
                        .flatten();
                    self.tool(
                        NativeEvent::ToolUpdate {
                            call_id: id.into(),
                            name: Some(tool_name(&merged_item)),
                            input: Some(input),
                            output,
                            status: status.into(),
                            append_output: false,
                            meta,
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

    fn codex_raw_collab(&mut self, params: &Value, out: &mut ProtocolOutput) {
        let raw = params.get("item").unwrap_or(&Value::Null);
        let Some(tool) = codex_raw_collab_tool(raw) else {
            return;
        };
        let Some(call_id) = string(raw, "call_id")
            .or_else(|| string(raw, "id"))
            .filter(|id| !id.is_empty() && id.len() <= 512)
        else {
            return;
        };
        let payload = codex_raw_collab_payload(raw, &tool);
        let Some(active) = self.active.as_mut() else {
            return;
        };
        if active.raw_collab_inputs.get(call_id) == Some(&payload) {
            return;
        }
        if !active.raw_collab_inputs.contains_key(call_id)
            && active.raw_collab_inputs.len() >= MAX_PENDING
        {
            return;
        }
        active
            .raw_collab_inputs
            .insert(call_id.into(), payload.clone());
        let Some(previous) = active.collab_items.get(call_id).cloned() else {
            return;
        };
        let merged = merge_codex_collab_item(&previous, None, Some(&payload));
        if merged == previous {
            return;
        }
        let status = active
            .collab_statuses
            .get(call_id)
            .cloned()
            .unwrap_or_else(|| {
                tool_status(&merged, active.finished_tools.contains(call_id)).into()
            });
        if active.collab_items.contains_key(call_id) || active.collab_items.len() < MAX_PENDING {
            active.collab_items.insert(call_id.into(), merged.clone());
        }
        if active.collab_statuses.contains_key(call_id)
            || active.collab_statuses.len() < MAX_PENDING
        {
            active
                .collab_statuses
                .insert(call_id.into(), status.clone());
        }
        let input = tool_input(&merged);
        let output = tool_output(&merged, None);
        let meta = oint_subagent::codex_collab_meta(call_id, &merged);
        self.tool(
            NativeEvent::ToolUpdate {
                call_id: call_id.into(),
                name: Some(tool_name(&merged)),
                input: Some(input),
                output,
                status,
                append_output: false,
                meta,
            },
            out,
        );
    }

    fn codex_raw_compaction(&mut self, params: &Value, out: &mut ProtocolOutput) {
        let Some(item) = params.get("item") else {
            return;
        };
        let Some(summary) = oint_subagent::codex_raw_compaction_summary(item) else {
            return;
        };
        let kind = string(item, "type").unwrap_or_default();
        let explicit = matches!(
            kind,
            "compaction" | "context_compaction" | "contextCompaction" | "summary"
        );
        let emission = self
            .compaction
            .record_raw_summary(summary, explicit, Some("codex"));
        self.emit_compaction(emission, out);
    }
}

fn codex_token_usage(usage: &Value, out: &mut ProtocolOutput) {
    // Codex exposes session totals separately. Its context display uses the
    // most recent call's totalTokens. Its inputTokens already includes cache reads.
    let last = &usage["last"];
    let input_tokens = last["inputTokens"].as_u64();
    let output_tokens = last["outputTokens"].as_u64();
    let cached_read_tokens = last["cachedInputTokens"].as_u64();
    let cached_write_tokens = last["cacheWriteInputTokens"].as_u64();
    let context_used = last["totalTokens"].as_u64();
    let context_size = usage["modelContextWindow"]
        .as_u64()
        .filter(|size| *size > 0);
    if [
        input_tokens,
        output_tokens,
        cached_read_tokens,
        cached_write_tokens,
        context_used,
        context_size,
    ]
    .iter()
    .any(Option::is_some)
    {
        out.events.push(NativeEvent::TokenUsage {
            input_tokens,
            output_tokens,
            cached_read_tokens,
            cached_write_tokens,
            context_used,
            context_size,
            context_estimated: false,
            turn_total: false,
        });
    }
}

fn codex_turn_detail(turn: &Value) -> Option<String> {
    let error = turn.get("error");
    let message = error
        .and_then(|error| error.get("message").and_then(Value::as_str))
        .or_else(|| error.and_then(Value::as_str))
        .or_else(|| turn.get("message").and_then(Value::as_str));
    let reason = codex_turn_reason(turn);

    match (message, reason) {
        (Some(message), Some(reason)) if !message.contains(reason) => {
            Some(format!("{message} (reason: {reason})"))
        }
        (Some(message), _) => Some(message.to_owned()),
        (None, Some(reason))
            if turn.get("status").and_then(Value::as_str) == Some("incomplete")
                || reason.eq_ignore_ascii_case("max_output_tokens") =>
        {
            Some(format!("Incomplete response returned, reason: {reason}"))
        }
        (None, Some(reason)) => Some(reason.to_owned()),
        (None, None) => None,
    }
}

fn codex_turn_is_incomplete(turn: &Value) -> bool {
    if string(turn, "status") == Some("incomplete") {
        return true;
    }
    let error = turn.get("error");
    let has_incomplete_details = [
        turn.get("incomplete_details"),
        turn.get("incompleteDetails"),
        error.and_then(|error| error.get("incomplete_details")),
        error.and_then(|error| error.get("incompleteDetails")),
    ]
    .into_iter()
    .flatten()
    .any(|details| !details.is_null());
    if has_incomplete_details {
        return true;
    }
    if codex_turn_reason(turn).is_some_and(|reason| {
        let reason = reason.to_ascii_lowercase();
        reason.contains("max_output_tokens") || reason.contains("incomplete")
    }) {
        return true;
    }
    codex_turn_detail(turn).is_some_and(|detail| {
        let detail = detail.to_ascii_lowercase();
        detail.contains("max_output_tokens") || detail.contains("incomplete response returned")
    })
}

fn codex_turn_reason(turn: &Value) -> Option<&str> {
    let error = turn.get("error");
    [
        turn.get("incomplete_details"),
        turn.get("incompleteDetails"),
        error.and_then(|error| error.get("incomplete_details")),
        error.and_then(|error| error.get("incompleteDetails")),
    ]
    .into_iter()
    .flatten()
    .find_map(|details| details.get("reason").and_then(Value::as_str))
    .or_else(|| turn.get("incomplete_reason").and_then(Value::as_str))
    .or_else(|| turn.get("incompleteReason").and_then(Value::as_str))
    .or_else(|| error.and_then(|error| error.get("incomplete_reason").and_then(Value::as_str)))
    .or_else(|| error.and_then(|error| error.get("incompleteReason").and_then(Value::as_str)))
    .or_else(|| error.and_then(|error| error.get("reason").and_then(Value::as_str)))
    .or_else(|| turn.get("failure_reason").and_then(Value::as_str))
    .or_else(|| turn.get("failureReason").and_then(Value::as_str))
    .or_else(|| error.and_then(|error| error.get("failure_reason").and_then(Value::as_str)))
    .or_else(|| error.and_then(|error| error.get("failureReason").and_then(Value::as_str)))
    .or_else(|| turn.get("reason").and_then(Value::as_str))
}

fn codex_raw_collab_tool(item: &Value) -> Option<String> {
    if string(item, "type") != Some("function_call") {
        return None;
    }
    let name = string(item, "name")?.trim();
    if name.is_empty() || codex_collab_operation(name).is_none() {
        return None;
    }
    let namespace = string(item, "namespace")
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if namespace == "mcp"
        || namespace.starts_with("mcp_")
        || namespace.starts_with("mcp.")
        || namespace.starts_with("mcp-")
    {
        return None;
    }
    Some(name.to_owned())
}

fn codex_raw_collab_payload(item: &Value, tool: &str) -> Value {
    let mut fields = match item.get("arguments") {
        Some(Value::Object(fields)) => fields.clone(),
        Some(Value::String(arguments)) => serde_json::from_str::<Value>(arguments)
            .ok()
            .and_then(|parsed| match parsed {
                Value::Object(fields) => Some(fields),
                Value::String(nested) => serde_json::from_str::<Value>(&nested)
                    .ok()
                    .and_then(|value| value.as_object().cloned()),
                _ => None,
            })
            .unwrap_or_default(),
        _ => serde_json::Map::new(),
    };
    if fields.get("tool").is_none_or(json_value_empty) {
        fields.insert("tool".into(), json!(tool));
    }
    if fields.get("reasoningEffort").is_none_or(json_value_empty)
        && let Some(value) = fields
            .get("reasoning_effort")
            .filter(|value| !json_value_empty(value))
            .cloned()
    {
        fields.insert("reasoningEffort".into(), value);
    }
    Value::Object(fields)
}

fn merge_codex_collab_item(
    current: &Value,
    previous: Option<&Value>,
    raw: Option<&Value>,
) -> Value {
    let mut merged = current.clone();
    if let Some(previous) = previous {
        fill_json_missing(&mut merged, previous);
    }
    if let Some(raw) = raw {
        fill_json_missing(&mut merged, raw);
    }
    if !merged.is_object() {
        return merged;
    }
    let item_type = string(&merged, "type").unwrap_or_default().to_owned();
    let kind = string(&merged, "kind").unwrap_or_default().to_owned();
    let tool = string(&merged, "tool").unwrap_or_default().to_owned();
    let task_name = string(&merged, "task_name").unwrap_or_default().to_owned();
    let reasoning_effort = merged
        .get("reasoning_effort")
        .filter(|value| !json_value_empty(value))
        .cloned();
    let mut prompt = String::new();
    let mut content = String::new();
    let mut message = String::new();
    let mut name = String::new();
    match (item_type.as_str(), kind.as_str()) {
        ("subAgentActivity", "started") => {
            prompt = instruction_text(&merged, &["prompt", "task", "description", "content"]);
            if prompt.is_empty() {
                prompt = instruction_text(
                    &merged,
                    &[
                        "message",
                        "prompt",
                        "task",
                        "description",
                        "content",
                        "text",
                    ],
                );
            }
            content.clone_from(&prompt);
            if name.is_empty() {
                name.clone_from(&task_name);
            }
        }
        ("subAgentActivity", "interacted") => {
            content = instruction_text(&merged, &["message", "prompt", "task", "content", "text"]);
            message.clone_from(&content);
        }
        ("collabAgentToolCall", _) => match codex_collab_operation(&tool) {
            Some("spawn") => {
                prompt = instruction_text(
                    &merged,
                    &[
                        "prompt",
                        "task",
                        "description",
                        "content",
                        "message",
                        "text",
                    ],
                );
                content.clone_from(&prompt);
                if name.is_empty() {
                    name.clone_from(&task_name);
                }
            }
            Some("send") => {
                content =
                    instruction_text(&merged, &["message", "prompt", "task", "content", "text"]);
                message.clone_from(&content);
            }
            _ => {}
        },
        _ => {}
    }
    let object = merged.as_object_mut().expect("collab item object");
    if object.get("reasoningEffort").is_none_or(json_value_empty)
        && let Some(value) = reasoning_effort
    {
        object.insert("reasoningEffort".into(), value);
    }
    for (field, value) in [
        ("prompt", prompt),
        ("content", content),
        ("message", message),
        ("name", name),
    ] {
        if !value.is_empty() && object.get(field).is_none_or(json_value_empty) {
            object.insert(field.into(), json!(value));
        }
    }
    merged
}

fn codex_collab_operation(tool: &str) -> Option<&'static str> {
    let base = tool
        .rsplit(['.', '/'])
        .next()
        .unwrap_or(tool)
        .to_ascii_lowercase();
    match base.as_str() {
        "spawn_agent" | "spawnagent" => Some("spawn"),
        "send_message" | "sendmessage" | "send_input" | "sendinput" | "followup_task"
        | "followuptask" => Some("send"),
        _ => None,
    }
}

fn fill_json_missing(target: &mut Value, source: &Value) {
    let (Some(target), Some(source)) = (target.as_object_mut(), source.as_object()) else {
        return;
    };
    for (field, value) in source {
        if target.get(field).is_none_or(json_value_empty) && !json_value_empty(value) {
            target.insert(field.clone(), value.clone());
        }
    }
}

fn json_value_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(fields) => fields.is_empty(),
        _ => false,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_token_usage_uses_latest_breakdown_and_context_window() {
        let mut protocol = Protocol::new(
            Backend::Codex,
            ProtocolOptions {
                native_cli_version: Some("0.178.0".into()),
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        protocol.session_id = Some("thread".into());
        let output = protocol
            .ingest_codex(json!({
                "method": "thread/tokenUsage/updated",
                "params": {
                    "threadId": "thread",
                    "turnId": "turn",
                    "tokenUsage": {
                        "total": {"totalTokens": 900, "inputTokens": 700, "cachedInputTokens": 500, "outputTokens": 200},
                        "last": {"totalTokens": 180, "inputTokens": 100, "cachedInputTokens": 60, "cacheWriteInputTokens": 10, "outputTokens": 80, "reasoningOutputTokens": 20},
                        "modelContextWindow": 4096
                    }
                }
            }))
            .unwrap();
        assert!(matches!(
            output.events.as_slice(),
            [NativeEvent::TokenUsage {
                input_tokens: Some(100),
                output_tokens: Some(80),
                cached_read_tokens: Some(60),
                cached_write_tokens: Some(10),
                context_used: Some(180),
                context_size: Some(4096),
                context_estimated: false,
                ..
            }]
        ));
    }

    #[test]
    fn codex_token_usage_ignores_a_different_thread() {
        let mut protocol = Protocol::new(
            Backend::Codex,
            ProtocolOptions {
                native_cli_version: Some("0.178.0".into()),
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        protocol.session_id = Some("thread".into());
        let output = protocol
            .ingest_codex(json!({
                "method": "thread/tokenUsage/updated",
                "params": {"threadId": "other", "tokenUsage": {"last": {"totalTokens": 1}}}
            }))
            .unwrap();
        assert!(output.events.is_empty());
    }
}
