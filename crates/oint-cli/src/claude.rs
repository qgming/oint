use std::collections::VecDeque;

use super::*;

const MAX_CLAUDE_TRACKED_MESSAGES: usize = 8;

#[derive(Default)]
pub(super) struct ClaudeUsage {
    message_id: Option<String>,
    model: Option<String>,
    emitted: bool,
    input: Option<u64>,
    output: Option<u64>,
    cache_read: Option<u64>,
    cache_write: Option<u64>,
    stream_finished: bool,
}

impl ClaudeUsage {
    fn new(message: &Value) -> Self {
        let mut usage = Self {
            message_id: string(message, "id").map(str::to_owned),
            model: string(message, "model").map(str::to_owned),
            ..Self::default()
        };
        usage.merge_input(&message["usage"]);
        usage
    }

    fn merge_input(&mut self, usage: &Value) {
        self.input = usage["input_tokens"].as_u64().or(self.input);
        self.cache_read = usage["cache_read_input_tokens"]
            .as_u64()
            .or(self.cache_read);
        self.cache_write = usage["cache_creation_input_tokens"]
            .as_u64()
            .or(self.cache_write);
    }

    fn merge_final(&mut self, usage: &Value) {
        self.merge_input(usage);
        self.output = usage["output_tokens"].as_u64().or(self.output);
    }

    fn emit(&mut self, out: &mut ProtocolOutput) {
        if self.emitted || self.model.as_deref() == Some("<synthetic>") {
            return;
        }
        let input_tokens = inclusive_input(self.input, self.cache_read, self.cache_write);
        if [input_tokens, self.output, self.cache_read, self.cache_write]
            .iter()
            .all(Option::is_none)
        {
            return;
        }
        self.emitted = true;
        out.events.push(NativeEvent::TokenUsage {
            input_tokens,
            output_tokens: self.output,
            cached_read_tokens: self.cache_read,
            cached_write_tokens: self.cache_write,
            context_used: input_tokens
                .and_then(|input| input.checked_add(self.output.unwrap_or_default())),
            context_size: None,
            context_estimated: true,
            turn_total: false,
        });
    }

    fn emit_context_size(&self, result: &Value, out: &mut ProtocolOutput) {
        let Some(models) = result["modelUsage"].as_object() else {
            return;
        };
        let model_usage = match self.model.as_deref() {
            Some(model) => models.get(model),
            None if models.len() == 1 => models.values().next(),
            None => None,
        };
        if let Some(size) = model_usage
            .and_then(|usage| usage["contextWindow"].as_u64())
            .filter(|size| *size > 0)
        {
            out.events.push(NativeEvent::TokenUsage {
                input_tokens: None,
                output_tokens: None,
                cached_read_tokens: None,
                cached_write_tokens: None,
                context_used: None,
                context_size: Some(size),
                context_estimated: false,
                turn_total: false,
            });
        }
    }
}

type TrackedBlock = (Option<u64>, String, bool);
type TrackedBlockMap = HashMap<String, Vec<TrackedBlock>>;

#[derive(Default)]
pub(super) struct ClaudeBlocks {
    text_order: VecDeque<String>,
    text: TrackedBlockMap,
    thinking_order: VecDeque<String>,
    thinking: TrackedBlockMap,
}

impl ClaudeBlocks {
    pub(super) fn record_stream_text(&mut self, message_id: &str, block_index: u64, delta: &str) {
        Self::record_stream(
            &mut self.text_order,
            &mut self.text,
            message_id,
            block_index,
            delta,
        );
    }

    pub(super) fn reconcile_assistant_text<'a>(
        &mut self,
        message_id: &str,
        text: &'a str,
    ) -> Option<&'a str> {
        Self::reconcile_assistant(&mut self.text_order, &mut self.text, message_id, text)
    }

    pub(super) fn record_stream_thinking(
        &mut self,
        message_id: &str,
        block_index: u64,
        delta: &str,
    ) {
        Self::record_stream(
            &mut self.thinking_order,
            &mut self.thinking,
            message_id,
            block_index,
            delta,
        );
    }

    pub(super) fn reconcile_assistant_thinking<'a>(
        &mut self,
        message_id: &str,
        text: &'a str,
    ) -> Option<&'a str> {
        Self::reconcile_assistant(
            &mut self.thinking_order,
            &mut self.thinking,
            message_id,
            text,
        )
    }

    fn tracked_entries<'a>(
        order: &mut VecDeque<String>,
        map: &'a mut TrackedBlockMap,
        message_id: &str,
    ) -> &'a mut Vec<TrackedBlock> {
        if !map.contains_key(message_id) {
            while order.len() >= MAX_CLAUDE_TRACKED_MESSAGES {
                if let Some(evicted) = order.pop_front() {
                    map.remove(&evicted);
                }
            }
            order.push_back(message_id.to_owned());
            map.insert(message_id.to_owned(), Vec::new());
        }
        map.get_mut(message_id).expect("inserted message entry")
    }

    fn record_stream(
        order: &mut VecDeque<String>,
        map: &mut TrackedBlockMap,
        message_id: &str,
        block_index: u64,
        delta: &str,
    ) {
        if delta.is_empty() {
            return;
        }
        let entries = Self::tracked_entries(order, map, message_id);
        if let Some((_, existing, finalized)) = entries
            .iter_mut()
            .find(|(idx, _, _)| *idx == Some(block_index))
        {
            existing.push_str(delta);
            *finalized = false;
        } else {
            entries.push((Some(block_index), delta.to_owned(), false));
        }
    }

    fn reconcile_assistant<'a>(
        order: &mut VecDeque<String>,
        map: &mut TrackedBlockMap,
        message_id: &str,
        text: &'a str,
    ) -> Option<&'a str> {
        if text.is_empty() {
            return None;
        }
        let entries = Self::tracked_entries(order, map, message_id);
        if let Some((_, _, finalized)) =
            entries.iter_mut().find(|(_, existing, _)| existing == text)
        {
            *finalized = true;
            return None;
        }
        if let Some((_, existing, finalized)) = entries.iter_mut().find(|(idx, existing, done)| {
            idx.is_some() && !*done && !existing.is_empty() && text.starts_with(existing.as_str())
        }) {
            let suffix = &text[existing.len()..];
            *existing = text.to_owned();
            *finalized = true;
            return (!suffix.is_empty()).then_some(suffix);
        }
        if let Some((_, _, finalized)) = entries
            .iter_mut()
            .find(|(idx, existing, done)| idx.is_some() && !*done && existing.starts_with(text))
        {
            *finalized = true;
            return None;
        }
        entries.push((None, text.to_owned(), true));
        Some(text)
    }
}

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
                    if self.active.is_none() {
                        return Ok(out);
                    }
                    let id = self
                        .compaction
                        .active_id()
                        .map(str::to_owned)
                        .unwrap_or_else(|| self.id());
                    self.compaction.begin(&id);
                    let meta = oint_subagent::CompactionMeta {
                        compaction_id: Some(id.clone()),
                        trigger: Some("auto".into()),
                        backend: Some("claude".into()),
                        ..Default::default()
                    };
                    self.compaction_with_meta(&id, Some("running"), None, false, meta, &mut out);
                }
                if string(&value, "subtype") == Some("compact_boundary") {
                    let id = self
                        .compaction
                        .take_boundary_id()
                        .or_else(|| string(&value, "uuid").map(str::to_owned))
                        .unwrap_or_else(|| self.id());
                    let compact_meta = value.get("compact_metadata").unwrap_or(&Value::Null);
                    let meta = oint_subagent::CompactionMeta {
                        compaction_id: Some(id.clone()),
                        trigger: string(compact_meta, "trigger")
                            .or_else(|| string(&value, "trigger"))
                            .map(str::to_owned),
                        tokens_before: compact_meta
                            .get("pre_tokens")
                            .or_else(|| compact_meta.get("preTokens"))
                            .and_then(Value::as_u64),
                        backend: Some("claude".into()),
                        ..Default::default()
                    };
                    self.compaction_with_meta(&id, Some("completed"), None, false, meta, &mut out);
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
                            active.claude_usage.emit(&mut out);
                            active.claude_usage = ClaudeUsage::new(&event["message"]);
                            active.native_id = event
                                .pointer("/message/id")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                            active.tool_blocks.clear();
                            active.tool_names.clear();
                            active.tool_inputs.clear();
                            out.events.push(NativeEvent::ModelResponseStarted);
                        }
                        out.events.push(NativeEvent::TurnStarted {
                            turn_id: self.turn_id().map(str::to_owned),
                        });
                    }
                    "message_delta" => {
                        if let Some(active) = self.active.as_mut() {
                            let update = &event["usage"];
                            let usage = &mut active.claude_usage;
                            usage.merge_input(update);
                            usage.output = update["output_tokens"].as_u64().or(usage.output);
                        }
                    }
                    "message_stop" => {
                        if let Some(active) = self.active.as_mut() {
                            // Claude emits the authoritative aggregate usage on
                            // the final assistant frame or result. Keep this
                            // boundary so a placeholder message_delta count
                            // cannot be published as the final output count.
                            active.claude_usage.stream_finished = true;
                        }
                    }
                    "content_block_delta" => {
                        let delta_kind =
                            string(event.pointer("/delta").unwrap_or(&Value::Null), "type");
                        let delta = event.pointer("/delta/text").and_then(Value::as_str);
                        let block_index = event.get("index").and_then(Value::as_u64).unwrap_or(0);
                        let message_id = self
                            .active
                            .as_ref()
                            .and_then(|active| active.native_id.clone())
                            .or_else(|| self.turn_id().map(str::to_owned))
                            .unwrap_or_default();
                        let source = self
                            .active
                            .as_ref()
                            .map(|_| claude_block_id(&message_id, block_index));
                        if delta_kind == Some("thinking_delta") {
                            let thinking = event
                                .pointer("/delta/thinking")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            if let Some(active) = self.active.as_mut() {
                                active.claude_blocks.record_stream_thinking(
                                    &message_id,
                                    block_index,
                                    thinking,
                                );
                            }
                            self.reasoning(thinking, source, &mut out);
                        } else if delta_kind == Some("input_json_delta") {
                            let index = event
                                .get("index")
                                .and_then(Value::as_u64)
                                .map(|i| i.to_string())
                                .unwrap_or_default();
                            let partial = event
                                .pointer("/delta/partial_json")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            let update = if let Some(active) = self.active.as_mut() {
                                let value = active.tool_inputs.entry(index.clone()).or_default();
                                value.push_str(partial);
                                active.tool_blocks.get(&index).map(|call_id| {
                                    (
                                        call_id.clone(),
                                        active.tool_names.get(&index).cloned(),
                                        value.clone(),
                                    )
                                })
                            } else {
                                None
                            };
                            if let Some((call_id, name, input)) = update {
                                self.tool(
                                    NativeEvent::ToolUpdate {
                                        call_id,
                                        name,
                                        input: Some(input),
                                        output: None,
                                        status: "running".into(),
                                        append_output: true,
                                        meta: None,
                                    },
                                    &mut out,
                                );
                            }
                        } else if delta_kind == Some("text_delta") {
                            let text = delta.unwrap_or_default();
                            if let Some(active) = self.active.as_mut() {
                                active.claude_blocks.record_stream_text(
                                    &message_id,
                                    block_index,
                                    text,
                                );
                            }
                            let message_source = self
                                .active
                                .as_ref()
                                .and_then(|active| active.native_id.clone());
                            self.text(text, message_source, &mut out);
                        }
                    }
                    "content_block_start" => {
                        let block = event.get("content_block").unwrap_or(&Value::Null);
                        if string(block, "type") == Some("tool_use") {
                            if let Some(active) = self.active.as_mut()
                                && let Some(index) = event.get("index").and_then(Value::as_u64)
                            {
                                let key = index.to_string();
                                if let Some(name) = string(block, "name") {
                                    active.tool_names.insert(key.clone(), name.to_owned());
                                }
                                active.tool_blocks.insert(
                                    key.clone(),
                                    string(block, "id").unwrap_or_default().into(),
                                );
                                active.tool_inputs.entry(key).or_default();
                            }
                            let call_id = string(block, "id").unwrap_or_default();
                            let name = string(block, "name").map(str::to_owned);
                            let input_val = block.get("input").filter(|v| !v.is_null());
                            let input = input_val.map(Value::to_string).or_else(|| {
                                event
                                    .get("index")
                                    .and_then(Value::as_u64)
                                    .and_then(|index| {
                                        self.active.as_ref().and_then(|active| {
                                            active.tool_inputs.get(&index.to_string())
                                        })
                                    })
                                    .filter(|input| !input.is_empty())
                                    .cloned()
                            });
                            let meta =
                                self.claude_tool_use_meta(call_id, name.as_deref(), input_val);
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: call_id.into(),
                                    name,
                                    input,
                                    output: None,
                                    status: "running".into(),
                                    append_output: false,
                                    meta,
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
                        if string(block, "type") == Some("text") {
                            let text = string(block, "text").unwrap_or_default();
                            let pending = self.active.as_mut().and_then(|active| {
                                active
                                    .claude_blocks
                                    .reconcile_assistant_text(&id, text)
                                    .map(str::to_owned)
                            });
                            if let Some(pending) = pending {
                                self.text(&pending, Some(id.clone()), &mut out);
                            }
                        }
                        if string(block, "type") == Some("thinking") {
                            let thinking = string(block, "thinking").unwrap_or_default();
                            let pending = self.active.as_mut().and_then(|active| {
                                active
                                    .claude_blocks
                                    .reconcile_assistant_thinking(&id, thinking)
                                    .map(str::to_owned)
                            });
                            if let Some(pending) = pending {
                                self.reasoning(&pending, Some(source), &mut out);
                            }
                        }
                        if string(block, "type") == Some("tool_use") {
                            let call_id = string(block, "id").unwrap_or_default();
                            let index_key = index.to_string();
                            let cached = self.active.as_ref().map(|active| {
                                (
                                    active.tool_names.get(&index_key),
                                    active.tool_inputs.get(&index_key),
                                )
                            });
                            let name = string(block, "name").map(str::to_owned).or_else(|| {
                                cached
                                    .as_ref()
                                    .and_then(|(name, _)| name.map(|name| name.to_owned()))
                            });
                            let input_val = block.get("input").filter(|value| !value.is_null());
                            let input = input_val.map(Value::to_string).or_else(|| {
                                cached.as_ref().and_then(|(_, input)| {
                                    input.filter(|input| !input.is_empty()).cloned()
                                })
                            });
                            let meta =
                                self.claude_tool_use_meta(call_id, name.as_deref(), input_val);
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: call_id.into(),
                                    name,
                                    input,
                                    output: None,
                                    status: "running".into(),
                                    append_output: false,
                                    meta,
                                },
                                &mut out,
                            );
                        }
                    }
                }
                let message = &value["message"];
                if message["usage"].is_object()
                    && let Some(active) = self.active.as_mut()
                {
                    let usage = &mut active.claude_usage;
                    if usage.message_id.as_deref() == string(message, "id") {
                        if usage.stream_finished {
                            usage.merge_final(&message["usage"]);
                            usage.emit(&mut out);
                        } else if !usage.emitted && usage.output.is_none() {
                            // Per-block assistant frames repeat the usage from
                            // message_start. The final output count arrives in
                            // the assistant frame after message_stop.
                            usage.merge_input(&message["usage"]);
                        }
                        if usage.model.is_none() {
                            usage.model = string(message, "model").map(str::to_owned);
                        }
                    } else if active
                        .native_id
                        .as_deref()
                        .is_none_or(|current| current == id)
                    {
                        usage.emit(&mut out);
                        *usage = ClaudeUsage::new(message);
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
                            .compaction
                            .latest_id()
                            .map(str::to_owned)
                            .or_else(|| string(&value, "uuid").map(str::to_owned))
                            .unwrap_or_else(|| self.id());
                        let meta = oint_subagent::CompactionMeta {
                            compaction_id: Some(id.clone()),
                            backend: Some("claude".into()),
                            ..Default::default()
                        };
                        self.compaction_with_meta(
                            &id,
                            Some("completed"),
                            Some(summary),
                            false,
                            meta,
                            &mut out,
                        );
                    }
                    return Ok(out);
                }
                let top_level_result = value.get("tool_use_result");
                if let Some(blocks) = value.pointer("/message/content").and_then(Value::as_array) {
                    for block in blocks {
                        if string(block, "type") == Some("tool_result") {
                            let call_id = string(block, "tool_use_id").unwrap_or_default();
                            let is_error =
                                block.get("is_error").and_then(Value::as_bool) == Some(true);
                            let analysis = oint_subagent::analyze_claude_tool_result(
                                block,
                                top_level_result,
                                is_error,
                            );
                            let is_child_tool = self
                                .children
                                .values()
                                .any(|child| child.info.parent_tool_id == call_id);
                            if let Some(agent_id) = &analysis.agent_id {
                                for child in self.children.values_mut() {
                                    if child.info.parent_tool_id == call_id
                                        && child.claude_agent_id.is_empty()
                                    {
                                        child.claude_agent_id = agent_id.clone();
                                    }
                                }
                            }
                            let meta = (is_child_tool
                                || analysis.agent_id.is_some()
                                || analysis.is_async_launched)
                                .then(|| {
                                    oint_subagent::ToolMeta::Agent(
                                        oint_subagent::AgentActivityMeta {
                                            source: Some(oint_subagent::AgentSource::NativeClaude),
                                            child_session_id: analysis.agent_id.clone(),
                                            call_id: oint_subagent::non_empty(call_id),
                                            backend: Some("claude".into()),
                                            result_preview: analysis
                                                .output_text
                                                .as_deref()
                                                .filter(|_| !analysis.is_async_launched)
                                                .and_then(|s| {
                                                    oint_subagent::bounded_preview(s, 2048)
                                                }),
                                            is_async: analysis.is_async_launched.then_some(true),
                                            ..Default::default()
                                        },
                                    )
                                    .to_json()
                                })
                                .flatten();
                            self.tool(
                                NativeEvent::ToolUpdate {
                                    call_id: call_id.into(),
                                    name: None,
                                    input: None,
                                    output: block
                                        .get("content")
                                        .map(Value::to_string)
                                        .or_else(|| analysis.output_text.clone()),
                                    status: analysis.status,
                                    append_output: false,
                                    meta,
                                },
                                &mut out,
                            );
                        }
                    }
                }
            }
            "result" => {
                if let Some(active) = self.active.as_mut() {
                    active.claude_usage.emit(&mut out);
                    active.claude_usage.emit_context_size(&value, &mut out);
                }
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

    fn claude_tool_use_meta(
        &self,
        call_id: &str,
        name: Option<&str>,
        input: Option<&Value>,
    ) -> Option<String> {
        let args = input?;
        match name? {
            "Agent" | "Task"
                if args.get("subagent_type").and_then(Value::as_str) != Some("main-session") =>
            {
                let is_async = args.get("run_in_background").and_then(Value::as_bool) == Some(true);
                oint_subagent::claude_agent_dispatch_meta(call_id, args, None, is_async)
            }
            "SendMessage" => {
                let recipient = string(args, "recipient").unwrap_or_default();
                let resolved = (!recipient.is_empty())
                    .then(|| {
                        self.children.iter().find_map(|(id, child)| {
                            (id == recipient
                                || child.info.title == recipient
                                || child.claude_agent_id == recipient
                                || child.protocol.session_id() == Some(recipient))
                            .then_some(id.as_str())
                        })
                    })
                    .flatten();
                oint_subagent::claude_send_message_meta(call_id, args, resolved)
            }
            _ => None,
        }
    }
}

fn claude_block_id(message_id: &str, index: u64) -> String {
    format!("{message_id}:{index}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready_claude() -> Protocol {
        let mut protocol = Protocol::new(
            Backend::Claude,
            ProtocolOptions {
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        let init = protocol.initialize().unwrap();
        let request_id = init.outbound[0]["request_id"].clone();
        protocol
            .ingest(json!({
                "type": "control_response",
                "response": { "subtype": "success", "request_id": request_id, "response": {} }
            }))
            .unwrap();
        let cwd = std::env::temp_dir();
        protocol.start(cwd.to_str().unwrap()).unwrap();
        protocol.prompt("hello").unwrap();
        protocol
    }

    fn collect_text(outputs: &[ProtocolOutput]) -> String {
        outputs
            .iter()
            .flat_map(|out| out.events.iter())
            .filter_map(|event| match event {
                NativeEvent::TextDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    fn collect_reasoning(outputs: &[ProtocolOutput]) -> String {
        outputs
            .iter()
            .flat_map(|out| out.events.iter())
            .filter_map(|event| match event {
                NativeEvent::ReasoningDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn per_block_assistant_after_thinking_and_text_streams_does_not_duplicate() {
        let mut protocol = ready_claude();
        let outputs = vec![
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "message_start", "message": { "id": "msg_1" } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "Step 1" } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_1", "content": [{ "type": "thinking", "thinking": "Step 1" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "Final " } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "answer" } }
                }))
                .unwrap(),
            // Live Claude Code emits each content block in a 1-element assistant frame (enumerate index 0 != stream index 1)
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_1", "content": [{ "type": "text", "text": "Final answer" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "result",
                    "subtype": "success",
                    "result": "Final answer"
                }))
                .unwrap(),
        ];

        assert_eq!(collect_reasoning(&outputs), "Step 1");
        assert_eq!(collect_text(&outputs), "Final answer");
    }

    #[test]
    fn interleaved_thinking_and_partial_stream_suffix_reconcile_without_duplication() {
        let mut protocol = ready_claude();
        let outputs = vec![
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "message_start", "message": { "id": "msg_2" } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Hello " } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": { "type": "content_block_delta", "index": 1, "delta": { "type": "thinking_delta", "thinking": "Verify" } }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_2", "content": [{ "type": "thinking", "thinking": "Verify" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_2", "content": [{ "type": "text", "text": "Hello world" }] }
                }))
                .unwrap(),
            // Duplicate replay should emit nothing
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_2", "content": [{ "type": "text", "text": "Hello world" }] }
                }))
                .unwrap(),
        ];

        assert_eq!(collect_reasoning(&outputs), "Verify");
        assert_eq!(collect_text(&outputs), "Hello world");
    }

    #[test]
    fn unstreamed_assistant_frames_emit_distinct_blocks_and_dedupe_replays() {
        let mut protocol = ready_claude();
        let outputs = vec![
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_3", "content": [{ "type": "thinking", "thinking": "Plan" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_3", "content": [{ "type": "text", "text": "Part A" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_3", "content": [{ "type": "text", "text": "Part B" }] }
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": { "id": "msg_3", "content": [{ "type": "text", "text": "Part A" }] }
                }))
                .unwrap(),
        ];

        assert_eq!(collect_reasoning(&outputs), "Plan");
        assert_eq!(collect_text(&outputs), "Part APart B");
    }

    #[test]
    fn streamed_assistant_usage_is_emitted_once_from_final_frame() {
        let mut protocol = ready_claude();
        protocol
            .ingest(json!({
                "type": "stream_event",
                "event": {"type": "message_start", "message": {"id": "usage-msg", "model": "claude-test"}}
            }))
            .unwrap();
        protocol
            .ingest(json!({
                "type": "stream_event",
                "event": {"type": "message_delta", "usage": {"input_tokens": 4, "output_tokens": 2}}
            }))
            .unwrap();
        protocol
            .ingest(json!({
                "type": "stream_event",
                "event": {"type": "message_stop"}
            }))
            .unwrap();
        let final_frame = protocol
            .ingest(json!({
                "type": "assistant",
                "message": {"id": "usage-msg", "model": "claude-test", "usage": {"input_tokens": 4, "output_tokens": 3}, "content": []}
            }))
            .unwrap();
        assert!(final_frame.events.iter().any(|event| matches!(
            event,
            NativeEvent::TokenUsage {
                input_tokens: Some(4),
                output_tokens: Some(3),
                ..
            }
        )));
    }

    #[test]
    fn native_plan_tool_name_and_input_survive_either_stream_event_order() {
        let mut protocol = ready_claude();
        protocol
            .ingest(json!({
                "type": "stream_event",
                "event": {"type": "message_start", "message": {"id": "plan-message"}}
            }))
            .unwrap();

        let name_first = [
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "name-first", "name": "TodoWrite", "input": {}}}
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": "{\"todos\":[{\"content\":\"One\",\"status\":\"completed\"}]}"}}
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": {"id": "plan-message", "content": [{"type": "tool_use", "id": "name-first", "name": "TodoWrite", "input": {"todos": [{"content": "One", "status": "completed"}]}}]}
                }))
                .unwrap(),
        ];
        assert!(name_first.iter().flat_map(|out| &out.events).any(|event| matches!(event,
            NativeEvent::ToolUpdate { call_id, name: Some(name), input: Some(input), status, .. }
                if call_id == "name-first" && name == "TodoWrite" && input.contains("One") && status == "running"
        )));
        let completed = protocol
            .ingest(json!({
                "type": "user",
                "message": {"content": [{"type": "tool_result", "tool_use_id": "name-first", "content": "Saved"}]}
            }))
            .unwrap();
        assert!(completed.events.iter().any(|event| matches!(event,
            NativeEvent::ToolUpdate { call_id, status, .. }
                if call_id == "name-first" && status == "completed"
        )));

        let input_first = [
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": "{\"todos\":[{\"content\":\"Two\",\"status\":\"in_progress\"}]}"}}
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "stream_event",
                    "event": {"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": "input-first", "name": "TodoWrite", "input": null}}
                }))
                .unwrap(),
            protocol
                .ingest(json!({
                    "type": "assistant",
                    "message": {"id": "plan-message", "content": [{"type": "tool_use", "id": "input-first", "name": "TodoWrite", "input": {"todos": [{"content": "Two", "status": "in_progress"}]}}]}
                }))
                .unwrap(),
        ];
        assert!(input_first.iter().flat_map(|out| &out.events).any(|event| matches!(event,
            NativeEvent::ToolUpdate { call_id, name: Some(name), input: Some(input), status, .. }
                if call_id == "input-first" && name == "TodoWrite" && input.contains("Two") && status == "running"
        )));
    }
}
