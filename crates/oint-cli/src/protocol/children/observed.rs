use super::*;

impl Protocol {
    pub(in crate::protocol) fn track_child_tool(
        &mut self,
        event: &NativeEvent,
        out: &mut ProtocolOutput,
    ) {
        let NativeEvent::ToolUpdate {
            call_id,
            name,
            input,
            output,
            status,
            ..
        } = event
        else {
            return;
        };
        if self.backend == Backend::Pi
            || self.backend == Backend::Claude
                && name
                    .as_deref()
                    .is_some_and(|tool| !matches!(tool, "Agent" | "Task" | "SendMessage"))
        {
            return;
        }
        if self.backend == Backend::Codex
            && !input.as_deref().is_some_and(|text| {
                text.contains("collabAgentToolCall") || text.contains("subAgentActivity")
            })
        {
            return;
        }
        let args: Value = input
            .as_deref()
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        let result: Value = output
            .as_deref()
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        let tool = name.as_deref().unwrap_or_default();
        if self.backend == Backend::Claude && tool == "SendMessage" {
            let kind = string(&args, "type").unwrap_or("message");
            let instruction = instruction_text(&args, &["content", "message", "prompt", "text"]);
            let recipient = string(&args, "recipient").unwrap_or_default();
            let recipients = self
                .children
                .iter()
                .filter(|&(id, child)| {
                    (matches!(kind, "message" | "broadcast")
                        && !instruction.is_empty()
                        && (kind == "broadcast"
                            || !recipient.is_empty()
                                && (id == recipient
                                    || child.info.title == recipient
                                    || child.claude_agent_id == recipient
                                    || child.protocol.session_id() == Some(recipient))))
                })
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            for id in recipients {
                if let Some(child) = self.children.get_mut(&id)
                    && child.parent_instruction_sources.insert(call_id.clone())
                {
                    child.pending_instruction_echo = Some(instruction.clone());
                }
                self.child(
                    &id,
                    ChildUpdate {
                        instruction: instruction.clone(),
                        instruction_source_id: call_id.clone(),
                        ..ChildUpdate::default()
                    },
                    out,
                );
            }
        }
        if self.backend == Backend::Claude
            && matches!(tool, "Agent" | "Task")
            && args["subagent_type"] != "main-session"
        {
            let instruction = instruction_text(&args, &["prompt", "description"]);
            if !instruction.is_empty() {
                self.child(
                    call_id,
                    ChildUpdate {
                        title: string(&args, "name")
                            .filter(|text| !text.is_empty())
                            .or_else(|| string(&args, "description"))
                            .or_else(|| string(&args, "subagent_type"))
                            .unwrap_or_default()
                            .into(),
                        instruction,
                        initial_instruction: string(&args, "prompt")
                            .is_some_and(|text| !text.is_empty())
                            && !string(&args, "resume").is_some_and(|text| !text.is_empty()),
                        parent_tool_id: call_id.clone(),
                        model: string(&args, "model").unwrap_or_default().into(),
                        status: Some(
                            if status == "error" {
                                "failed"
                            } else {
                                "running"
                            }
                            .into(),
                        ),
                        ..ChildUpdate::default()
                    },
                    out,
                );
            }
        }
        if self.backend == Backend::Claude
            && name.is_none()
            && status != "running"
            && let Some(id) = self
                .children
                .iter()
                .find_map(|(id, child)| (child.info.parent_tool_id == *call_id).then(|| id.clone()))
        {
            self.child(
                &id,
                ChildUpdate {
                    status: Some(
                        if status == "completed" {
                            "completed"
                        } else {
                            "failed"
                        }
                        .into(),
                    ),
                    events: child_report_events(&result, call_id),
                    ..ChildUpdate::default()
                },
                out,
            );
        }
        if matches!(self.backend, Backend::OpenCode | Backend::Antigravity) {
            let child_tool = tool.eq_ignore_ascii_case("think")
                || tool.eq_ignore_ascii_case("task")
                || tool.eq_ignore_ascii_case("subagent");
            let known = self.children.iter().find_map(|(id, child)| {
                (child.info.parent_tool_id == *call_id).then(|| id.clone())
            });
            let agent = string(&args, "agent")
                .filter(|text| !text.is_empty())
                .or_else(|| string(&args, "subagent_type").filter(|text| !text.is_empty()))
                .unwrap_or_default();
            let child_id = result
                .pointer("/metadata/sessionID")
                .or_else(|| result.pointer("/metadata/sessionId"))
                .or_else(|| result.get("sessionID"))
                .or_else(|| result.get("sessionId"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .or_else(|| string(&args, "sessionID").filter(|id| !id.is_empty()))
                .or_else(|| string(&args, "sessionId").filter(|id| !id.is_empty()))
                .or_else(|| string(&args, "session_id").filter(|id| !id.is_empty()))
                .or_else(|| string(&args, "childSessionId").filter(|id| !id.is_empty()))
                .or_else(|| string(&args, "task_id").filter(|id| !id.is_empty()))
                .or_else(|| string(&args, "taskId").filter(|id| !id.is_empty()));
            let instruction = instruction_text(
                &args,
                &["prompt", "message", "content", "task", "description"],
            );
            let send_tool = matches!(
                tool.rsplit(['.', '/'])
                    .next()
                    .unwrap_or(tool)
                    .to_ascii_lowercase()
                    .as_str(),
                "send_message"
                    | "sendmessage"
                    | "send_input"
                    | "sendinput"
                    | "followup_task"
                    | "followuptask"
            ) && child_id.is_some_and(|id| self.children.contains_key(id));
            if (known.is_some()
                || send_tool
                || (child_tool || !agent.is_empty())
                    && (!agent.is_empty() || !instruction.is_empty()))
                && let Some(id) = child_id.or(known.as_deref())
            {
                let initial_instruction =
                    !self.children.contains_key(id) && !instruction.is_empty();
                let child_status = (!send_tool)
                    .then(|| {
                        result
                            .pointer("/metadata/status")
                            .and_then(Value::as_str)
                            .and_then(child_status)
                            .or_else(|| child_status(status))
                    })
                    .flatten();
                let completed = child_status
                    .as_deref()
                    .is_some_and(|status| !matches!(status, "running" | "starting"));
                if send_tool
                    && !instruction.is_empty()
                    && let Some(child) = self.children.get_mut(id)
                    && child.parent_instruction_sources.insert(call_id.clone())
                {
                    child.pending_instruction_echo = Some(instruction.clone());
                }
                self.child(
                    id,
                    ChildUpdate {
                        title: string(&args, "description")
                            .filter(|text| !text.is_empty())
                            .or_else(|| (!agent.is_empty()).then_some(agent))
                            .unwrap_or_default()
                            .into(),
                        instruction,
                        initial_instruction,
                        instruction_source_id: call_id.clone(),
                        parent_tool_id: if send_tool {
                            String::new()
                        } else {
                            call_id.clone()
                        },
                        status: child_status,
                        events: if completed {
                            child_report_events(&result, call_id)
                        } else {
                            Vec::new()
                        },
                        ..ChildUpdate::default()
                    },
                    out,
                );
            }
        }
        let mut merged = result.clone();
        let item = if result["type"].is_string() {
            for field in ["prompt", "task", "message", "content", "model"] {
                if merged
                    .get(field)
                    .is_none_or(|value| value.is_null() || value.as_str() == Some(""))
                    && let Some(value) = args.get(field)
                {
                    merged[field] = value.clone();
                }
            }
            &merged
        } else {
            &args
        };
        if self.backend != Backend::Codex {
            return;
        }
        if item["type"] == "subAgentActivity"
            && let Some(id) = string(item, "agentThreadId")
        {
            let kind = string(item, "kind").unwrap_or_default();
            let instruction = instruction_text(
                item,
                match kind {
                    "started" => ["prompt", "task", "description", "content"].as_slice(),
                    "interacted" => ["message", "prompt", "task", "content", "text"].as_slice(),
                    _ => [].as_slice(),
                },
            );
            let report = if result["type"] == "subAgentActivity" {
                &result
            } else {
                item
            };
            let message = if kind == "completed" {
                ["result", "message", "content"]
                    .iter()
                    .find_map(|field| string(report, field).filter(|text| !text.is_empty()))
                    .unwrap_or_default()
            } else {
                ""
            };
            self.child(
                id,
                ChildUpdate {
                    title: string(item, "agentPath")
                        .or_else(|| string(item, "name"))
                        .unwrap_or_default()
                        .into(),
                    instruction: instruction.clone(),
                    initial_instruction: kind == "started" && !instruction.is_empty(),
                    instruction_source_id: if !instruction.is_empty() {
                        call_id.clone()
                    } else {
                        String::new()
                    },
                    parent_tool_id: call_id.clone(),
                    model: string(item, "model").unwrap_or_default().into(),
                    status: match string(item, "kind") {
                        Some("started") => Some("running".into()),
                        Some("completed" | "interrupted") => {
                            string(item, "kind").map(str::to_owned)
                        }
                        _ => None,
                    },
                    events: if message.is_empty() {
                        Vec::new()
                    } else {
                        vec![NativeEvent::TextDelta {
                            text: message.into(),
                            source_id: Some(format!("{call_id}:result")),
                        }]
                    },
                    ..ChildUpdate::default()
                },
                out,
            );
            let should_read = match kind {
                "started" | "interacted" => instruction.is_empty(),
                "completed" => self
                    .children
                    .get(id)
                    .is_some_and(|child| child.info.instruction.is_empty()),
                _ => false,
            };
            if should_read {
                self.read_child_prompt(id, (kind == "interacted").then_some(call_id), out);
            }
        }
        if item["type"] == "collabAgentToolCall" {
            let states = item["agentsStates"].as_object();
            let mut ids: HashSet<&str> = item["receiverThreadIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            if let Some(states) = states {
                ids.extend(states.keys().map(String::as_str));
            }
            for id in ids {
                let spawn_prompt = codex_child_spawn_prompt(item, id);
                let initial_instruction = !self.children.contains_key(id) && spawn_prompt.is_some();
                let instruction = spawn_prompt.clone().unwrap_or_else(|| {
                    instruction_text(item, &["prompt", "message", "content", "task"])
                });
                let state = states
                    .and_then(|states| states.get(id))
                    .unwrap_or(&Value::Null);
                let message = string(state, "message").unwrap_or_default();
                let tool = string(item, "tool").unwrap_or_default();
                let send_tool = codex_is_send_tool(tool);
                let spawn_tool = codex_is_spawn_tool(tool);
                let child_has_instruction = self
                    .children
                    .get(id)
                    .is_some_and(|child| !child.info.instruction.is_empty());
                self.child(
                    id,
                    ChildUpdate {
                        title: string(item, "agentPath")
                            .or_else(|| string(item, "name"))
                            .unwrap_or_default()
                            .into(),
                        instruction: instruction.clone(),
                        initial_instruction,
                        parent_tool_id: call_id.clone(),
                        model: string(item, "model").unwrap_or_default().into(),
                        status: child_status(string(state, "status").unwrap_or("running")),
                        events: if message.is_empty() {
                            Vec::new()
                        } else {
                            vec![NativeEvent::TextDelta {
                                text: message.into(),
                                source_id: Some(format!("{call_id}:result")),
                            }]
                        },
                        ..ChildUpdate::default()
                    },
                    out,
                );
                if instruction.is_empty() && (send_tool || spawn_tool && !child_has_instruction) {
                    self.read_child_prompt(id, send_tool.then_some(call_id), out);
                }
            }
        }
    }

    pub(super) fn claude_child_task(&mut self, value: &Value, out: &mut ProtocolOutput) -> bool {
        if value["type"] != "system" {
            return false;
        }
        let subtype = string(value, "subtype").unwrap_or_default();
        if !matches!(
            subtype,
            "task_started" | "task_progress" | "task_updated" | "task_notification"
        ) {
            return false;
        }
        let task = if subtype == "task_updated" {
            value.get("patch").unwrap_or(value)
        } else {
            value
        };
        let parent = string(value, "tool_use_id")
            .or_else(|| string(task, "tool_use_id"))
            .unwrap_or_default();
        let task_id = string(value, "task_id").unwrap_or_default();
        let known = self.children.iter().find_map(|(id, child)| {
            (id == task_id
                || !task_id.is_empty() && child.claude_agent_id == task_id
                || !parent.is_empty() && child.info.parent_tool_id == parent)
                .then(|| id.clone())
        });
        let agent = matches!(string(task, "task_type"), Some("local_agent" | "subagent"))
            || task.get("subagent_type").is_some();
        if task["subagent_type"] == "main-session"
            || task["skip_transcript"] == true
            || task["ambient"] == true
            || known.is_none() && !agent
        {
            return false;
        }
        let id = known.unwrap_or_else(|| task_id.into());
        let status = child_status(
            string(task, "status").unwrap_or(if subtype == "task_started" {
                "running"
            } else {
                ""
            }),
        );
        let report = if subtype == "task_notification" {
            string(task, "summary")
                .or_else(|| string(task, "result"))
                .or_else(|| string(task, "output"))
                .unwrap_or_default()
        } else {
            ""
        };
        let child_report =
            if subtype == "task_notification" && status.as_deref() == Some("completed") {
                report
            } else {
                ""
            };
        self.child(
            &id,
            ChildUpdate {
                title: string(task, "description")
                    .or_else(|| string(task, "agent_name"))
                    .or_else(|| string(task, "subagent_type"))
                    .unwrap_or_default()
                    .into(),
                instruction: string(task, "prompt").unwrap_or_default().into(),
                initial_instruction: subtype == "task_started"
                    && string(task, "prompt").is_some_and(|text| !text.is_empty()),
                parent_tool_id: parent.into(),
                parent_id: string(task, "parent_task_id").unwrap_or_default().into(),
                status: status.clone(),
                events: if child_report.is_empty() {
                    Vec::new()
                } else {
                    vec![NativeEvent::TextDelta {
                        text: child_report.into(),
                        source_id: Some(format!("{task_id}:notification")),
                    }]
                },
                ..ChildUpdate::default()
            },
            out,
        );
        // If this `task_notification` belongs to a parent `Agent` / `Task` tool call
        // (i.e. `parent_tool_id` is non-empty), update that parent timeline tool row
        // from `running` to its terminal status and attach the completion summary.
        // Standalone `task_started` / `task_notification` items without a parent tool
        // emit only `ChildSessionUpdate` so observed background shells never fabricate
        // parent timeline rows.
        if subtype == "task_notification" {
            let parent_tool_id = if !parent.is_empty() {
                parent.to_owned()
            } else {
                self.children
                    .get(&id)
                    .map(|child| child.info.parent_tool_id.clone())
                    .unwrap_or_default()
            };
            if !parent_tool_id.is_empty() {
                let agent_name: Option<String> = self
                    .children
                    .get(&id)
                    .map(|child| child.info.title.as_str())
                    .filter(|t| !t.is_empty())
                    .or_else(|| string(task, "agent_name"))
                    .or_else(|| string(task, "description"))
                    .and_then(oint_subagent::non_empty);
                let tool_status = match status.as_deref() {
                    Some("completed") => "completed",
                    Some("cancelled" | "interrupted") => "cancelled",
                    Some("failed" | "error") => "error",
                    _ => "completed",
                };
                let meta = oint_subagent::ToolMeta::Agent(oint_subagent::AgentActivityMeta {
                    source: Some(oint_subagent::AgentSource::NativeClaude),
                    child_session_id: oint_subagent::non_empty(&id),
                    agent_name: agent_name.clone(),
                    call_id: oint_subagent::non_empty(&parent_tool_id),
                    backend: Some("claude".into()),
                    result_preview: oint_subagent::bounded_preview(report, 2048),
                    is_async: Some(true),
                    ..Default::default()
                })
                .to_json();
                self.tool_session_scoped(
                    NativeEvent::ToolUpdate {
                        call_id: parent_tool_id.clone(),
                        name: None,
                        input: None,
                        output: (!report.is_empty()).then(|| report.to_owned()),
                        status: tool_status.into(),
                        append_output: false,
                        meta,
                    },
                    out,
                );
                if !report.is_empty() {
                    let received_call_id = format!("{parent_tool_id}:received");
                    let received_meta =
                        oint_subagent::ToolMeta::Agent(oint_subagent::AgentActivityMeta {
                            action: Some(oint_subagent::AgentAction::Received),
                            source: Some(oint_subagent::AgentSource::NativeClaude),
                            child_session_id: oint_subagent::non_empty(&id),
                            agent_name: agent_name.clone(),
                            call_id: Some(received_call_id.clone()),
                            backend: Some("claude".into()),
                            result_preview: oint_subagent::bounded_preview(report, 2048),
                            is_async: Some(true),
                            ..Default::default()
                        })
                        .to_json();
                    let received_input = serde_json::json!({
                        "childSessionId": id,
                        "agentName": agent_name.as_deref().unwrap_or_default(),
                        "parentToolId": parent_tool_id,
                    })
                    .to_string();
                    self.tool_session_scoped(
                        NativeEvent::ToolUpdate {
                            call_id: received_call_id,
                            name: Some("subagent_result".into()),
                            input: Some(received_input),
                            output: Some(report.to_owned()),
                            status: tool_status.into(),
                            append_output: false,
                            meta: received_meta,
                        },
                        out,
                    );
                }
            }
        }
        true
    }
}

pub(super) fn codex_child_spawn_prompts(thread: &Value, child_id: &str) -> Vec<(String, String)> {
    thread["turns"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|turn| turn["items"].as_array().into_iter().flatten())
        .filter_map(|item| {
            let kind = string(item, "type")?;
            let prompt = match kind {
                "subAgentActivity"
                    if string(item, "kind") == Some("started")
                        && string(item, "agentThreadId") == Some(child_id) =>
                {
                    codex_spawn_prompt(item)?
                }
                "collabAgentToolCall"
                    if codex_is_spawn_tool(string(item, "tool").unwrap_or_default())
                        && item["receiverThreadIds"].as_array().is_some_and(|ids| {
                            ids.iter().any(|id| id.as_str() == Some(child_id))
                        }) =>
                {
                    codex_spawn_prompt(item)?
                }
                _ => return None,
            };
            let source = string(item, "id").filter(|id| !id.is_empty() && id.len() <= 512)?;
            Some((source.into(), prompt))
        })
        .collect()
}

pub(super) fn codex_child_send_prompts(thread: &Value, child_id: &str) -> Vec<(String, String)> {
    thread["turns"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|turn| turn["items"].as_array().into_iter().flatten())
        .filter_map(|item| {
            let kind = string(item, "type")?;
            let matched = match kind {
                "subAgentActivity" => {
                    string(item, "kind") == Some("interacted")
                        && string(item, "agentThreadId") == Some(child_id)
                }
                "collabAgentToolCall" => {
                    codex_is_send_tool(string(item, "tool").unwrap_or_default())
                        && item["receiverThreadIds"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(child_id)))
                }
                _ => false,
            };
            if !matched {
                return None;
            }
            let prompt = instruction_text(item, &["message", "prompt", "task", "content", "text"]);
            let source = string(item, "id").filter(|id| !id.is_empty() && id.len() <= 512)?;
            (!prompt.is_empty()).then(|| (source.into(), prompt))
        })
        .collect()
}

fn codex_child_spawn_prompt(item: &Value, child_id: &str) -> Option<String> {
    if item["type"] != "collabAgentToolCall"
        || !codex_is_spawn_tool(string(item, "tool").unwrap_or_default())
        || !item["receiverThreadIds"]
            .as_array()
            .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(child_id)))
    {
        return None;
    }
    codex_spawn_prompt(item)
}

fn codex_is_spawn_tool(tool: &str) -> bool {
    matches!(
        tool.rsplit(['.', '/']).next().unwrap_or(tool),
        "spawn_agent" | "spawnAgent"
    )
}

fn codex_is_send_tool(tool: &str) -> bool {
    matches!(
        tool.rsplit(['.', '/']).next().unwrap_or(tool),
        "send_input"
            | "sendInput"
            | "send_message"
            | "sendMessage"
            | "followup_task"
            | "followupTask"
    )
}

fn codex_spawn_prompt(item: &Value) -> Option<String> {
    let prompt = instruction_text(item, &["prompt", "task", "description", "content"]);
    (!prompt.is_empty()).then_some(prompt)
}

fn child_report_events(result: &Value, call_id: &str) -> Vec<NativeEvent> {
    let text = child_report_text(result);
    if text.is_empty() {
        Vec::new()
    } else {
        vec![NativeEvent::TextDelta {
            text,
            source_id: Some(format!("{call_id}:result")),
        }]
    }
}

fn child_report_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(content) => content
            .iter()
            .map(child_report_text)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(_) => {
            if string(value, "type").is_some_and(|kind| !matches!(kind, "text" | "content")) {
                return String::new();
            }
            ["text", "content", "output", "result", "message", "summary"]
                .iter()
                .filter_map(|field| value.get(field))
                .map(child_report_text)
                .find(|text| !text.is_empty())
                .unwrap_or_default()
        }
        _ => String::new(),
    }
}
