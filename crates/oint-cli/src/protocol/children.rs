use super::*;

mod observed;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildUpdate {
    pub title: String,
    pub instruction: String,
    #[serde(default)]
    pub instruction_source_id: String,
    pub parent_tool_id: String,
    pub parent_id: String,
    pub model: String,
    pub status: Option<String>,
    pub events: Vec<NativeEvent>,
}

pub(super) struct Child {
    protocol: Box<Protocol>,
    info: ChildUpdate,
}

impl Protocol {
    fn child(&mut self, id: &str, mut update: ChildUpdate, out: &mut ProtocolOutput) {
        if id.is_empty()
            || id.len() > 512
            || self.children.len() >= MAX_PENDING && !self.children.contains_key(id)
        {
            return;
        }
        if !update.instruction.is_empty() && !update.parent_tool_id.is_empty() {
            update
                .instruction_source_id
                .clone_from(&update.parent_tool_id);
        }
        let backend = self.backend;
        let child = self.children.entry(id.into()).or_insert_with(|| {
            let mut protocol = Protocol::new(backend, ProtocolOptions::default());
            protocol.session_id = Some(id.into());
            protocol.active = Some(Active::default());
            Child {
                protocol: Box::new(protocol),
                info: ChildUpdate::default(),
            }
        });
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

    pub(super) fn claude_child(&mut self, value: &Value, out: &mut ProtocolOutput) -> bool {
        let parent = string(value, "parent_tool_use_id").unwrap_or_default();
        let agent = string(value, "agent_id").unwrap_or_default();
        if parent.is_empty() && agent.is_empty() {
            return self.claude_child_task(value, out);
        }
        if !matches!(
            string(value, "type"),
            Some("stream_event" | "assistant" | "user" | "result")
        ) {
            return false;
        }
        let id = self
            .children
            .iter()
            .find_map(|(id, child)| {
                (!parent.is_empty() && child.info.parent_tool_id == parent).then(|| id.clone())
            })
            .unwrap_or_else(|| {
                if agent.is_empty() {
                    parent.into()
                } else {
                    agent.into()
                }
            });
        self.child_frame(
            &id,
            value.clone(),
            ChildUpdate {
                title: string(value, "task_description")
                    .or_else(|| string(value, "subagent_type"))
                    .unwrap_or_default()
                    .into(),
                parent_tool_id: parent.into(),
                ..ChildUpdate::default()
            },
            out,
        );
        true
    }

    pub(super) fn codex_child(&mut self, id: &str, value: &Value, out: &mut ProtocolOutput) {
        if self.children.contains_key(id) && value.get("id").is_none() {
            self.child_frame(id, value.clone(), ChildUpdate::default(), out);
        }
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
        let info = ChildUpdate {
            parent_id: parent.into(),
            title: string(params, "title")
                .or_else(|| string(metadata, "title"))
                .unwrap_or_default()
                .into(),
            ..ChildUpdate::default()
        };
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
