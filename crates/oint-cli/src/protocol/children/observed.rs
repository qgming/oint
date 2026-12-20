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
                    .is_some_and(|tool| !matches!(tool, "Agent" | "Task"))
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
        if self.backend == Backend::Claude
            && matches!(tool, "Agent" | "Task")
            && args["subagent_type"] != "main-session"
        {
            let instruction = string(&args, "prompt")
                .or_else(|| string(&args, "description"))
                .unwrap_or_default();
            if !instruction.is_empty() {
                self.child(
                    call_id,
                    ChildUpdate {
                        title: string(&args, "description")
                            .or_else(|| string(&args, "subagent_type"))
                            .unwrap_or_default()
                            .into(),
                        instruction: instruction.into(),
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
                .or_else(|| string(&args, "task_id").filter(|id| !id.is_empty()));
            if (known.is_some()
                || (child_tool || !agent.is_empty())
                    && (!agent.is_empty() || string(&args, "prompt").is_some()))
                && let Some(id) = child_id.or(known.as_deref())
            {
                let child_status = result
                    .pointer("/metadata/status")
                    .and_then(Value::as_str)
                    .and_then(child_status)
                    .or_else(|| child_status(status));
                let completed = child_status
                    .as_deref()
                    .is_some_and(|status| !matches!(status, "running" | "starting"));
                self.child(
                    id,
                    ChildUpdate {
                        title: string(&args, "description")
                            .filter(|text| !text.is_empty())
                            .or_else(|| (!agent.is_empty()).then_some(agent))
                            .unwrap_or_default()
                            .into(),
                        instruction: string(&args, "prompt")
                            .filter(|text| !text.is_empty())
                            .or_else(|| string(&args, "description"))
                            .unwrap_or_default()
                            .into(),
                        parent_tool_id: call_id.clone(),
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
        let item = if result["type"].is_string() {
            &result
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
            let instruction = match kind {
                "started" => ["prompt", "task", "description", "content"].as_slice(),
                "interacted" => ["message", "content"].as_slice(),
                _ => [].as_slice(),
            }
            .iter()
            .find_map(|field| string(item, field).filter(|text| !text.is_empty()))
            .unwrap_or_default();
            let message = if kind == "completed" {
                ["result", "message", "content"]
                    .iter()
                    .find_map(|field| string(item, field).filter(|text| !text.is_empty()))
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
                    instruction: instruction.into(),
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
                let state = states
                    .and_then(|states| states.get(id))
                    .unwrap_or(&Value::Null);
                let message = string(state, "message").unwrap_or_default();
                self.child(
                    id,
                    ChildUpdate {
                        instruction: string(item, "prompt")
                            .or_else(|| string(item, "message"))
                            .unwrap_or_default()
                            .into(),
                        parent_tool_id: call_id.clone(),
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
            (id == task_id || !parent.is_empty() && child.info.parent_tool_id == parent)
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
        let report = if subtype == "task_notification" && status.as_deref() == Some("completed") {
            string(task, "summary").unwrap_or_default()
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
                parent_tool_id: parent.into(),
                parent_id: string(task, "parent_task_id").unwrap_or_default().into(),
                status,
                events: if report.is_empty() {
                    Vec::new()
                } else {
                    vec![NativeEvent::TextDelta {
                        text: report.into(),
                        source_id: Some(format!("{task_id}:notification")),
                    }]
                },
                ..ChildUpdate::default()
            },
            out,
        );
        true
    }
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
