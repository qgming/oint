use super::*;

mod observed;
mod requests;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildUpdate {
    pub title: String,
    pub instruction: String,
    #[serde(default)]
    pub initial_instruction: bool,
    #[serde(default)]
    pub instruction_source_id: String,
    pub parent_tool_id: String,
    pub parent_id: String,
    pub model: String,
    pub status: Option<String>,
    pub events: Vec<NativeEvent>,
}

pub(super) struct Child {
    pub(super) protocol: Box<Protocol>,
    pub(super) info: ChildUpdate,
    pub(super) claude_agent_id: String,
    parent_instruction_sources: HashSet<String>,
    pending_instruction_echo: Option<String>,
    instruction_echo_ids: HashSet<String>,
    pending_input: Option<ChildInput>,
    input_sequence: u64,
    prompt_read_attempts: u8,
    prompt_read_interaction: String,
    parent_prompt_checked: bool,
    confirmed_prompt_reads: HashSet<String>,
}

struct ChildInput {
    text: String,
    source_id: String,
}

impl Protocol {
    fn child(&mut self, id: &str, mut update: ChildUpdate, out: &mut ProtocolOutput) {
        if id.is_empty()
            || id.len() > 512
            || self.children.len() >= MAX_PENDING && !self.children.contains_key(id)
        {
            return;
        }
        update.initial_instruction &= !update.instruction.is_empty();
        if !update.instruction.is_empty()
            && update.instruction_source_id.is_empty()
            && !update.parent_tool_id.is_empty()
        {
            update
                .instruction_source_id
                .clone_from(&update.parent_tool_id);
        }
        if update.initial_instruction && update.instruction_source_id.is_empty() {
            update.instruction_source_id = "initial-instruction".into();
        }
        let backend = self.backend;
        let child = self.children.entry(id.into()).or_insert_with(|| {
            let mut protocol = Protocol::new(backend, ProtocolOptions::default());
            protocol.session_id = Some(id.into());
            protocol.active = Some(Active::default());
            Child {
                protocol: Box::new(protocol),
                info: ChildUpdate::default(),
                claude_agent_id: String::new(),
                parent_instruction_sources: HashSet::new(),
                pending_instruction_echo: None,
                instruction_echo_ids: HashSet::new(),
                pending_input: None,
                input_sequence: 0,
                prompt_read_attempts: 0,
                prompt_read_interaction: String::new(),
                parent_prompt_checked: false,
                confirmed_prompt_reads: HashSet::new(),
            }
        });
        if !update.instruction.is_empty() {
            let initial_source = update.initial_instruction
                && (update.instruction_source_id.is_empty()
                    || !child
                        .parent_instruction_sources
                        .contains(&update.instruction_source_id));
            if initial_source {
                child
                    .parent_instruction_sources
                    .insert(update.instruction_source_id.clone());
                child.pending_instruction_echo = Some(update.instruction.clone());
            }
            if (update.instruction_source_id.is_empty()
                || update.instruction_source_id == "initial-instruction"
                || !update.parent_tool_id.is_empty()
                    && update.instruction_source_id == update.parent_tool_id)
                && child
                    .parent_instruction_sources
                    .insert(update.instruction_source_id.clone())
            {
                child.pending_instruction_echo = Some(update.instruction.clone());
            }
            update.initial_instruction &= initial_source;
            child
                .info
                .instruction_source_id
                .clone_from(&update.instruction_source_id);
        }
        for (target, source) in [
            (&mut child.info.title, &update.title),
            (&mut child.info.instruction, &update.instruction),
            (&mut child.info.parent_tool_id, &update.parent_tool_id),
            (&mut child.info.parent_id, &update.parent_id),
            (&mut child.info.model, &update.model),
        ] {
            if !source.is_empty() {
                target.clone_from(source);
            }
        }
        if update.status.is_some() {
            child.info.status.clone_from(&update.status);
        }
        update.title.clone_from(&child.info.title);
        update.instruction.clone_from(&child.info.instruction);
        update.parent_tool_id.clone_from(&child.info.parent_tool_id);
        update.parent_id.clone_from(&child.info.parent_id);
        update.model.clone_from(&child.info.model);
        out.events.push(NativeEvent::ChildSessionUpdate {
            session_id: id.into(),
            update,
        });
    }

    fn child_frame(
        &mut self,
        id: &str,
        mut frame: Value,
        info: ChildUpdate,
        out: &mut ProtocolOutput,
    ) {
        self.child(id, info, out);
        let Some(child) = self.children.get_mut(id) else {
            return;
        };
        let native = &mut child.protocol;
        if let Some(object) = frame.as_object_mut() {
            object.remove("parent_tool_use_id");
            object.remove("agent_id");
        }
        if frame["method"] == "turn/started" || native.active.is_none() {
            native.active = Some(Active::default());
        }
        let parsed = match native.ingest(frame) {
            Ok(parsed) => parsed,
            Err(error) => {
                self.child(
                    id,
                    ChildUpdate {
                        status: Some("failed".into()),
                        events: vec![NativeEvent::TurnCompleted {
                            status: TurnStatus::Error,
                            detail: Some(error.to_string()),
                        }],
                        ..ChildUpdate::default()
                    },
                    out,
                );
                return;
            }
        };
        let mut update = ChildUpdate::default();
        for event in parsed.events {
            if let NativeEvent::TurnCompleted { status, .. } = &event {
                update.status = Some(
                    match status {
                        TurnStatus::Completed => "completed",
                        TurnStatus::Cancelled => "cancelled",
                        TurnStatus::Error | TurnStatus::Denied => "failed",
                        TurnStatus::Interrupted => "interrupted",
                    }
                    .into(),
                );
            }
            if matches!(
                event,
                NativeEvent::TextDelta { .. }
                    | NativeEvent::ReasoningDelta { .. }
                    | NativeEvent::ToolUpdate { .. }
                    | NativeEvent::TurnCompleted { .. }
            ) {
                update.events.push(event);
            }
        }
        if !update.events.is_empty() {
            self.child(id, update, out);
        }
    }

    fn child_input(&mut self, id: &str, text: String, source: &str) -> ChildUpdate {
        if text.is_empty() {
            return ChildUpdate::default();
        }
        let Some(child) = self.children.get_mut(id) else {
            return ChildUpdate::default();
        };
        let echoed = !source.is_empty() && child.instruction_echo_ids.contains(source)
            || child
                .pending_instruction_echo
                .take()
                .is_some_and(|instruction| instruction == text);
        if echoed {
            if !source.is_empty() {
                child.instruction_echo_ids.insert(source.into());
            }
            return ChildUpdate::default();
        }
        let source_id = if source.is_empty() || source.len() > 512 {
            child.input_sequence = child.input_sequence.saturating_add(1);
            format!("native-user-{}", child.input_sequence)
        } else {
            source.into()
        };
        ChildUpdate {
            instruction: text,
            instruction_source_id: source_id,
            ..ChildUpdate::default()
        }
    }

    fn flush_child_input(&mut self, id: &str, out: &mut ProtocolOutput) {
        let input = self
            .children
            .get_mut(id)
            .and_then(|child| child.pending_input.take());
        if let Some(input) = input {
            let update = self.child_input(id, input.text, &input.source_id);
            self.child(id, update, out);
        }
    }

    fn queue_child_input(&mut self, id: &str, text: &str, source: &str, out: &mut ProtocolOutput) {
        if text.is_empty() {
            return;
        }
        if self.children.get(id).is_some_and(|child| {
            child
                .pending_input
                .as_ref()
                .is_some_and(|input| !source.is_empty() && input.source_id != source)
        }) {
            self.flush_child_input(id, out);
        }
        let Some(child) = self.children.get_mut(id) else {
            return;
        };
        let input = child.pending_input.get_or_insert_with(|| ChildInput {
            text: String::new(),
            source_id: source.into(),
        });
        if text.len() > (32 * 1024 * 1024usize).saturating_sub(input.text.len()) {
            child.pending_input = None;
            self.child(
                id,
                ChildUpdate {
                    status: Some("failed".into()),
                    events: vec![NativeEvent::TurnCompleted {
                        status: TurnStatus::Error,
                        detail: Some("Native child input exceeds 32 MiB".into()),
                    }],
                    ..ChildUpdate::default()
                },
                out,
            );
            return;
        }
        input.text.push_str(text);
    }

    pub(super) fn claude_child(&mut self, value: &Value, out: &mut ProtocolOutput) -> bool {
        let parent = string(value, "parent_tool_use_id").unwrap_or_default();
        let agent = string(value, "agent_id").unwrap_or_default();
        if parent.is_empty() && agent.is_empty() {
            return self.claude_child_task(value, out);
        }
        if !matches!(
            string(value, "type"),
            Some("stream_event" | "assistant" | "user" | "result")
        ) && !(value["type"] == "system"
            && matches!(
                string(value, "subtype"),
                Some("init" | "commands_changed" | "status" | "compact_boundary")
            ))
        {
            return false;
        }
        let id = self
            .children
            .iter()
            .find_map(|(id, child)| {
                (!parent.is_empty() && child.info.parent_tool_id == parent
                    || !agent.is_empty()
                        && (id == agent
                            || child.claude_agent_id == agent
                            || child.protocol.session_id() == Some(agent)))
                .then(|| id.clone())
            })
            .unwrap_or_else(|| {
                if agent.is_empty() {
                    parent.into()
                } else {
                    agent.into()
                }
            });
        let mut info = ChildUpdate {
            title: string(value, "task_description")
                .or_else(|| string(value, "subagent_type"))
                .unwrap_or_default()
                .into(),
            instruction: if value["type"] == "system" && value["subtype"] == "init" {
                string(value, "initial_prompt")
                    .filter(|text| !text.is_empty())
                    .or_else(|| string(value, "task_prompt"))
                    .filter(|text| !text.is_empty())
                    .or_else(|| string(value, "prompt"))
                    .unwrap_or_default()
                    .into()
            } else {
                String::new()
            },
            initial_instruction: value["type"] == "system"
                && value["subtype"] == "init"
                && ["initial_prompt", "task_prompt", "prompt"]
                    .iter()
                    .any(|field| string(value, field).is_some_and(|text| !text.is_empty())),
            parent_tool_id: parent.into(),
            model: if value["type"] == "system" && value["subtype"] == "init" {
                string(value, "model").unwrap_or_default().into()
            } else {
                String::new()
            },
            ..ChildUpdate::default()
        };
        if value["type"] == "user"
            && !["isCompactSummary", "is_compact_summary"]
                .iter()
                .any(|key| value.get(key).and_then(Value::as_bool) == Some(true))
        {
            let text = child_text(&value["message"]["content"]);
            if !text.is_empty() {
                self.child(&id, info, out);
                let source = string(&value["message"], "id")
                    .or_else(|| string(value, "uuid"))
                    .unwrap_or_default();
                info = self.child_input(&id, text, source);
            }
        }
        self.child_frame(&id, value.clone(), info, out);
        if !agent.is_empty()
            && agent.len() <= 512
            && let Some(child) = self.children.get_mut(&id)
        {
            child.claude_agent_id = agent.into();
        }
        true
    }

    pub(super) fn codex_child(&mut self, id: &str, value: &Value, out: &mut ProtocolOutput) {
        if self.children.contains_key(id) && value.get("id").is_none() {
            let mut update = ChildUpdate::default();
            let item = &value["params"]["item"];
            if value["method"] == "item/completed" && item["type"] == "userMessage" {
                update.instruction = string(item, "text")
                    .filter(|text| !text.is_empty())
                    .or_else(|| item["content"].as_str())
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        item["content"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|content| {
                                if matches!(
                                    string(content, "type"),
                                    Some("text" | "inputText" | "input_text")
                                ) {
                                    string(content, "text")
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                    });
                if !update.instruction.is_empty() {
                    let source = string(item, "id").unwrap_or_default();
                    let child = self.children.get_mut(id).expect("known child");
                    let echoed = !source.is_empty() && child.instruction_echo_ids.contains(source)
                        || child
                            .pending_instruction_echo
                            .take()
                            .is_some_and(|instruction| instruction == update.instruction);
                    if echoed {
                        if !source.is_empty() {
                            child.instruction_echo_ids.insert(source.into());
                        }
                        update.instruction.clear();
                    } else {
                        update.instruction_source_id = source.into();
                        if !source.is_empty()
                            && source.len() <= 512
                            && let Some(child) = self.children.get_mut(id)
                        {
                            child.confirmed_prompt_reads.insert(source.into());
                        }
                    }
                }
            }
            self.child_frame(id, value.clone(), update, out);
        }
    }

    pub(in crate::protocol) fn read_child_prompt(
        &mut self,
        id: &str,
        interaction: Option<&str>,
        out: &mut ProtocolOutput,
    ) {
        if self.backend != Backend::Codex {
            return;
        }
        if self.pending.values().any(|request| match request {
            Request::ChildRead(child) | Request::ChildParentRead { id: child, .. } => child == id,
            _ => false,
        }) {
            return;
        }
        let Some(child) = self.children.get_mut(id) else {
            return;
        };
        if let Some(interaction) = interaction.filter(|source| !source.is_empty())
            && child.prompt_read_interaction != interaction
        {
            child.prompt_read_interaction = interaction.into();
            child.prompt_read_attempts = 0;
            child.parent_prompt_checked = false;
        }
        if child.prompt_read_attempts >= 2 {
            return;
        }
        if let Ok(request) = self.request(Request::ChildRead(id.into())) {
            self.children
                .get_mut(id)
                .expect("known child")
                .prompt_read_attempts += 1;
            out.outbound.push(json!({"id":request,"method":"thread/read","params":{"threadId":id,"includeTurns":true}}));
        }
    }

    pub(in crate::protocol) fn child_prompt_response(
        &mut self,
        value: &Value,
        out: &mut ProtocolOutput,
    ) -> bool {
        if value.get("method").is_some()
            || value.get("result").is_none() && value.get("error").is_none()
        {
            return false;
        }
        let Some(request) = value.get("id").and_then(Value::as_str) else {
            return false;
        };
        if !matches!(
            self.pending.get(request),
            Some(Request::ChildRead(_) | Request::ChildParentRead { .. })
        ) {
            return false;
        }
        let request = self.pending.remove(request).expect("known child read");
        let thread = &value["result"]["thread"];
        match request {
            Request::ChildRead(id) => {
                let Some(parent) = self.session_id().map(str::to_owned) else {
                    return true;
                };
                if !self.children.contains_key(&id) {
                    return true;
                }
                if value.get("error").is_some()
                    || string(thread, "id") != Some(id.as_str())
                    || spawned_child_parent(thread) != Some(parent.as_str())
                    || string(thread, "parentThreadId").is_some_and(|id| id != parent)
                {
                    return true;
                }
                let prompt_already_known = self.children.get(&id).is_some_and(|child| {
                    let source = &child.info.instruction_source_id;
                    !child.info.instruction.is_empty()
                        && !source.is_empty()
                        && child.parent_instruction_sources.contains(source)
                        && (child.prompt_read_interaction.is_empty()
                            || child.prompt_read_interaction == *source)
                });
                if prompt_already_known {
                    return true;
                }
                let initial_prompts = observed::codex_child_spawn_prompts(thread, &id);
                let initial_texts: HashSet<_> = initial_prompts
                    .iter()
                    .map(|(_, prompt)| prompt.clone())
                    .collect();
                for (source, prompt) in initial_prompts {
                    let already_known = self.children.get_mut(&id).is_some_and(|child| {
                        if child.confirmed_prompt_reads.contains(&source) {
                            return true;
                        }
                        let from_parent = !child.info.instruction_source_id.is_empty()
                            && child
                                .parent_instruction_sources
                                .contains(&child.info.instruction_source_id);
                        from_parent && child.info.instruction == prompt
                    });
                    if already_known {
                        if let Some(child) = self.children.get_mut(&id) {
                            child.confirmed_prompt_reads.insert(source);
                        }
                        continue;
                    }
                    if let Some(child) = self.children.get_mut(&id) {
                        child.confirmed_prompt_reads.insert(source.clone());
                    }
                    self.child(
                        &id,
                        ChildUpdate {
                            instruction: prompt,
                            instruction_source_id: source,
                            initial_instruction: true,
                            ..ChildUpdate::default()
                        },
                        out,
                    );
                }
                if let Some(child) = self.children.get_mut(&id) {
                    let from_parent = !child.info.instruction_source_id.is_empty()
                        && child
                            .parent_instruction_sources
                            .contains(&child.info.instruction_source_id);
                    let known_instruction = child.info.instruction.clone();
                    for (source, prompt) in codex_prompt_items(thread) {
                        if initial_texts.contains(&prompt)
                            || from_parent && prompt == known_instruction
                        {
                            child.confirmed_prompt_reads.insert(source);
                        }
                    }
                }
                let Some(child) = self.children.get(&id) else {
                    return true;
                };
                let inputs: Vec<_> = codex_prompt_items(thread)
                    .filter(|(source, _)| !child.confirmed_prompt_reads.contains(source))
                    .collect();
                let missing_parent_instruction = !child.info.parent_tool_id.is_empty()
                    && !child.parent_prompt_checked
                    && !child
                        .parent_instruction_sources
                        .contains(&child.info.parent_tool_id);
                if (!inputs.is_empty() || missing_parent_instruction)
                    && let Ok(request) = self.request(Request::ChildParentRead {
                        id: id.clone(),
                        inputs,
                    })
                {
                    if let Some(child) = self.children.get_mut(&id) {
                        child.parent_prompt_checked = true;
                    }
                    out.outbound.push(json!({"id":request,"method":"thread/read","params":{"threadId":parent,"includeTurns":true}}));
                }
            }
            Request::ChildParentRead { id, inputs } => {
                if value.get("error").is_some()
                    || !self.children.contains_key(&id)
                    || string(thread, "id") != self.session_id()
                    || !thread["turns"].is_array()
                {
                    return true;
                }
                let inherited: HashSet<_> = codex_prompt_items(thread).collect();
                let initial_prompts = observed::codex_child_spawn_prompts(thread, &id);
                for (source, prompt) in initial_prompts {
                    if !self
                        .children
                        .get_mut(&id)
                        .expect("known child")
                        .confirmed_prompt_reads
                        .insert(source.clone())
                    {
                        continue;
                    }
                    self.child(
                        &id,
                        ChildUpdate {
                            instruction: prompt,
                            instruction_source_id: source,
                            initial_instruction: true,
                            ..ChildUpdate::default()
                        },
                        out,
                    );
                }
                let sent_prompts = observed::codex_child_send_prompts(thread, &id);
                let mut sent_input_counts = HashMap::new();
                for (source, prompt) in &sent_prompts {
                    if !self
                        .children
                        .get(&id)
                        .expect("known child")
                        .confirmed_prompt_reads
                        .contains(source)
                    {
                        *sent_input_counts.entry(prompt.clone()).or_insert(0_usize) += 1;
                    }
                }
                for (source, prompt) in &sent_prompts {
                    let child = self.children.get_mut(&id).expect("known child");
                    if !child.confirmed_prompt_reads.insert(source.clone())
                        || child.parent_instruction_sources.contains(source)
                    {
                        continue;
                    }
                    self.child(
                        &id,
                        ChildUpdate {
                            instruction: prompt.clone(),
                            instruction_source_id: source.clone(),
                            parent_tool_id: source.clone(),
                            ..ChildUpdate::default()
                        },
                        out,
                    );
                }
                for (source, content) in inputs {
                    if inherited.contains(&(source.clone(), content.clone()))
                        || !self
                            .children
                            .get_mut(&id)
                            .expect("known child")
                            .confirmed_prompt_reads
                            .insert(source.clone())
                    {
                        continue;
                    }
                    if let Some(remaining) = sent_input_counts.get_mut(&content)
                        && *remaining > 0
                    {
                        *remaining -= 1;
                        continue;
                    }
                    if let Some((dispatch_source, _)) =
                        observed::codex_child_spawn_prompts(thread, &id)
                            .into_iter()
                            .find(|(_, prompt)| prompt == &content)
                    {
                        self.children
                            .get_mut(&id)
                            .expect("known child")
                            .confirmed_prompt_reads
                            .insert(source);
                        if self
                            .children
                            .get_mut(&id)
                            .expect("known child")
                            .confirmed_prompt_reads
                            .insert(dispatch_source.clone())
                        {
                            self.child(
                                &id,
                                ChildUpdate {
                                    instruction: content,
                                    instruction_source_id: dispatch_source,
                                    initial_instruction: true,
                                    ..ChildUpdate::default()
                                },
                                out,
                            );
                        }
                        continue;
                    }
                    let update = self.child_input(&id, content, &source);
                    if !update.instruction.is_empty() {
                        self.child(&id, update, out);
                    }
                }
            }
            _ => unreachable!(),
        }
        true
    }

    pub(super) fn acp_child(&mut self, value: &Value, out: &mut ProtocolOutput) -> bool {
        let params = &value["params"];
        let explicit = value["method"] == "opencode/session/child_update";
        if value.get("id").is_some() || !explicit && value["method"] != "session/update" {
            return false;
        }
        if explicit
            && (self.session_id().is_none() || string(params, "rootSessionId") != self.session_id())
        {
            return true;
        }
        let metadata = params
            .pointer("/update/_meta/opencode~1child-session")
            .unwrap_or(&Value::Null);
        let call = params
            .pointer("/update/toolCallId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let prefixed = self
            .children
            .keys()
            .find(|id| call.starts_with(&format!("{id}:")))
            .map(String::as_str);
        let id = if explicit {
            string(params, "childSessionId")
        } else {
            string(metadata, "id")
                .or(prefixed)
                .or_else(|| string(params, "sessionId"))
        }
        .unwrap_or_default()
        .to_owned();
        if id.is_empty() || self.session_id() == Some(&id) {
            return false;
        }
        let parent = if explicit {
            string(params, "parentSessionId")
        } else {
            string(metadata, "parentID")
        }
        .unwrap_or_default();
        let owned = self.children.contains_key(&id)
            || self.session_id() == Some(parent)
            || self.children.contains_key(parent);
        if !owned && !explicit {
            return true;
        }
        let mut info = ChildUpdate {
            parent_id: parent.into(),
            title: string(params, "title")
                .or_else(|| string(metadata, "title"))
                .unwrap_or_default()
                .into(),
            instruction: string(params, "prompt")
                .or_else(|| string(metadata, "prompt"))
                .unwrap_or_default()
                .into(),
            initial_instruction: explicit
                && matches!(string(params, "type"), Some("created" | "status"))
                && string(params, "prompt")
                    .or_else(|| string(metadata, "prompt"))
                    .is_some_and(|text| !text.is_empty()),
            parent_tool_id: string(params, "parentToolId")
                .or_else(|| string(metadata, "parentToolId"))
                .unwrap_or_default()
                .into(),
            ..ChildUpdate::default()
        };
        if !info.instruction.is_empty() && info.parent_tool_id.is_empty() {
            info.instruction_source_id = "initial-instruction".into();
        }
        let update = &params["update"];
        if string(update, "sessionUpdate").or_else(|| string(update, "type"))
            == Some("user_message_chunk")
        {
            self.child(&id, info, out);
            let text = child_text(update.get("content").unwrap_or(update));
            let source = string(update, "messageId")
                .or_else(|| string(&update["_meta"], "messageId"))
                .unwrap_or_default();
            self.queue_child_input(&id, &text, source, out);
            return true;
        }
        self.flush_child_input(&id, out);
        if explicit && params["type"] == "status" {
            let mut update = info;
            update.status = child_status(string(params, "status").unwrap_or_default());
            if let Some(error) = string(params, "error")
                .or_else(|| params.pointer("/error/message").and_then(Value::as_str))
                .filter(|text| !text.is_empty())
            {
                update.events.push(NativeEvent::TurnCompleted {
                    status: TurnStatus::Error,
                    detail: Some(error.into()),
                });
            }
            self.child(&id, update, out);
        } else {
            let mut update = params["update"].clone();
            if let Some(object) = update.as_object_mut() {
                object.remove("_meta");
            }
            self.child_frame(
                &id,
                json!({"method":"session/update","params":{"sessionId":id,"update":update}}),
                info,
                out,
            );
        }
        true
    }
}

fn spawned_child_parent(thread: &Value) -> Option<&str> {
    let source = &thread["source"];
    ["subAgent", "subagent"].iter().find_map(|kind| {
        ["thread_spawn", "threadSpawn"].iter().find_map(|spawn| {
            let source = &source[*kind][*spawn];
            string(source, "parent_thread_id").or_else(|| string(source, "parentThreadId"))
        })
    })
}

fn codex_prompt_items(thread: &Value) -> impl Iterator<Item = (String, String)> + '_ {
    thread["turns"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|turn| turn["items"].as_array().into_iter().flatten())
        .filter(|item| item["type"] == "userMessage")
        .filter_map(|item| {
            let source = string(item, "id").filter(|id| !id.is_empty() && id.len() <= 512)?;
            let text = string(item, "text")
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| child_text(&item["content"]));
            (!text.is_empty()).then(|| (source.into(), text))
        })
}

fn child_text(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.into();
    }
    if let Some(blocks) = content.as_array() {
        return blocks
            .iter()
            .filter_map(|block| {
                matches!(
                    string(block, "type"),
                    Some("text" | "inputText" | "input_text")
                )
                .then(|| string(block, "text"))
                .flatten()
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    if string(content, "type")
        .is_none_or(|kind| matches!(kind, "text" | "inputText" | "input_text"))
    {
        return string(content, "text").unwrap_or_default().into();
    }
    String::new()
}

pub(in crate::protocol) fn instruction_text(value: &Value, fields: &[&str]) -> String {
    let read = |value: &Value| {
        fields
            .iter()
            .filter_map(|field| value.get(field))
            .map(child_text)
            .find(|text| !text.is_empty())
    };
    if let Some(text) = read(value) {
        return text;
    }
    for field in ["input", "arguments"] {
        let Some(input) = value.get(field) else {
            continue;
        };
        let parsed = input
            .as_str()
            .and_then(|text| serde_json::from_str::<Value>(text).ok());
        if let Some(text) = read(parsed.as_ref().unwrap_or(input)) {
            return text;
        }
        let text = if parsed.is_some() {
            String::new()
        } else {
            child_text(input)
        };
        if !text.is_empty() {
            return text;
        }
    }
    String::new()
}

fn child_status(value: &str) -> Option<String> {
    match value {
        "created" | "pendingInit" | "starting" => Some("starting".into()),
        "in_progress" | "running" | "busy" => Some("running".into()),
        "completed" | "failed" | "interrupted" | "cancelled" | "paused" | "stopped" => {
            Some(value.into())
        }
        "error" | "errored" | "notFound" => Some("failed".into()),
        "killed" => Some("stopped".into()),
        _ => None,
    }
}
