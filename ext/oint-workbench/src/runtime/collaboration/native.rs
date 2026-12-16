use super::{
    Group, GroupStore, Workbench,
    state::{now, uid},
};
use oint_cli::{NativeEvent, protocol::ChildUpdate};
use serde::{Deserialize, Serialize};

#[cfg(test)]
mod tests;

const MAX_AGENTS: usize = 128;
const MAX_MESSAGES: usize = 512;
const MAX_FIELD_BYTES: usize = 64 * 1024;
const MAX_HISTORY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeAgent {
    id: String,
    owner: String,
    backend: String,
    model: String,
    parent_id: String,
    parent_tool_id: String,
    name: String,
    instruction: String,
    status: String,
    started_at: u64,
    updated_at: u64,
    truncated: bool,
    messages: Vec<NativeMessage>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeMessage {
    id: String,
    source: String,
    role: String,
    created_at: u64,
    text: String,
    tool_name: String,
    tool_status: String,
    tool_input: String,
    version: u64,
}

fn bounded(value: &str, max: usize) -> &str {
    &value[..value.floor_char_boundary(max)]
}

impl NativeAgent {
    fn running(&self) -> bool {
        matches!(
            self.status.as_str(),
            "running" | "starting" | "waiting" | "paused"
        )
    }

    pub(super) fn interrupt(&mut self) -> bool {
        if !self.running() {
            return false;
        }
        self.status = "interrupted".into();
        self.updated_at = now();
        true
    }

    fn update(&mut self, update: ChildUpdate) {
        self.updated_at = now();
        for (field, value, limit) in [
            (&mut self.name, update.title, 1_024),
            (&mut self.instruction, update.instruction, 16_384),
            (&mut self.parent_tool_id, update.parent_tool_id, 512),
            (&mut self.parent_id, update.parent_id, 512),
            (&mut self.model, update.model, 512),
        ] {
            if !value.is_empty() {
                self.truncated |= value.len() > limit;
                *field = bounded(&value, limit).into();
            }
        }
        if let Some(status) = update.status {
            self.status = status;
        }
        for event in update.events {
            match event {
                NativeEvent::TextDelta { text, source_id } => {
                    self.append("assistant", text, source_id)
                }
                NativeEvent::ReasoningDelta { text, source_id } => {
                    self.append("reasoning", text, source_id)
                }
                NativeEvent::ToolUpdate {
                    call_id,
                    name,
                    input,
                    output,
                    status,
                    append_output,
                } => {
                    let id = bounded(&call_id, 512);
                    let position = self
                        .messages
                        .iter()
                        .position(|message| message.role == "tool" && message.source == id);
                    let message = match position {
                        Some(position) => &mut self.messages[position],
                        None => self.create("tool", id),
                    };
                    if let Some(name) = name.filter(|name| !name.is_empty()) {
                        message.tool_name = bounded(&name, 512).into();
                    }
                    if let Some(input) = input {
                        message.tool_input = input;
                    }
                    if let Some(output) = output {
                        if append_output {
                            message.text.push_str(&output);
                        } else {
                            message.text = output;
                        }
                    }
                    message.tool_status = status;
                    message.version += 1;
                    let too_large = message.text.len() > MAX_FIELD_BYTES
                        || message.tool_input.len() > MAX_FIELD_BYTES;
                    message
                        .text
                        .truncate(message.text.floor_char_boundary(MAX_FIELD_BYTES));
                    message
                        .tool_input
                        .truncate(message.tool_input.floor_char_boundary(MAX_FIELD_BYTES));
                    self.truncated |= too_large;
                }
                NativeEvent::TurnCompleted {
                    status:
                        oint_cli::TurnStatus::Error
                        | oint_cli::TurnStatus::Denied
                        | oint_cli::TurnStatus::Interrupted,
                    detail: Some(error),
                } => self.append("error", error, None),
                _ => {}
            }
        }
    }

    fn create(&mut self, role: &str, source: &str) -> &mut NativeMessage {
        if self.messages.len() >= MAX_MESSAGES {
            self.messages.remove(0);
            self.truncated = true;
        }
        self.messages.push(NativeMessage {
            id: uid(),
            source: source.into(),
            role: role.into(),
            created_at: now(),
            ..NativeMessage::default()
        });
        self.messages.last_mut().expect("message inserted")
    }

    fn append(&mut self, role: &str, text: String, source: Option<String>) {
        if text.is_empty() {
            return;
        }
        let source = bounded(source.as_deref().unwrap_or_default(), 512);
        let report = source.ends_with(":result") || source.ends_with(":notification");
        if report
            && self
                .messages
                .iter()
                .any(|message| message.role == role && message.text.trim() == text.trim())
        {
            return;
        }
        let compatible = self
            .messages
            .last()
            .is_some_and(|message| message.role == role && message.source == source);
        let message = if compatible {
            self.messages.last_mut().expect("last message exists")
        } else {
            self.create(role, source)
        };
        if report {
            message.text.clear();
        }
        let available = MAX_FIELD_BYTES.saturating_sub(message.text.len());
        message.text.push_str(bounded(&text, available));
        message.version += 1;
        self.truncated |= text.len() > available;
    }
}

impl GroupStore {
    pub(in crate::runtime) fn record_native(
        &mut self,
        store: &Workbench,
        owner: &str,
        backend: &str,
        id: &str,
        update: ChildUpdate,
    ) -> Result<(), String> {
        let root = self.root_of(owner);
        let mut group = self.snapshot(&root).unwrap_or_else(|| Group {
            root,
            ..Group::default()
        });
        if id.is_empty() || id.len() > 512 {
            return Err("原生子代理标识无效".into());
        }
        let agents = &mut group.native_agents;
        let position = agents
            .iter()
            .position(|agent| agent.owner == owner && agent.backend == backend && agent.id == id);
        let position = if let Some(position) = position {
            position
        } else {
            if agents.len() >= MAX_AGENTS {
                return Err("原生子代理数量已达到上限".into());
            }
            agents.push(NativeAgent {
                id: id.into(),
                owner: owner.into(),
                backend: backend.into(),
                name: id.into(),
                started_at: now(),
                status: "running".into(),
                ..NativeAgent::default()
            });
            agents.len() - 1
        };
        agents[position].update(update);
        let mut size = serde_json::to_vec(&agents)
            .map_err(|error| error.to_string())?
            .len();
        while size > MAX_HISTORY_BYTES {
            let Some(agent) = agents
                .iter_mut()
                .filter(|agent| !agent.messages.is_empty())
                .min_by_key(|agent| agent.messages[0].created_at)
            else {
                break;
            };
            let removed = agent.messages.remove(0);
            agent.truncated = true;
            size = size.saturating_sub(
                serde_json::to_vec(&removed)
                    .map_err(|error| error.to_string())?
                    .len(),
            );
        }
        self.commit(store, group, None)
    }

    pub(in crate::runtime) fn interrupt_native(
        &mut self,
        store: &Workbench,
        owner: &str,
    ) -> Result<(), String> {
        let Some(mut group) = self.snapshot(&self.root_of(owner)) else {
            return Ok(());
        };
        let mut changed = false;
        for agent in group
            .native_agents
            .iter_mut()
            .filter(|agent| agent.owner == owner)
        {
            changed |= agent.interrupt();
        }
        if changed {
            self.commit(store, group, None)?;
        }
        Ok(())
    }
}
