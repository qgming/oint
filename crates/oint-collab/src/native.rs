use crate::state::now;
use oint_cli::{NativeEvent, protocol::ChildUpdate};
use oint_core::Workbench;
use serde::{Deserialize, Serialize};

pub const MAX_NATIVE_AGENTS: usize = 128;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAgent {
    pub id: String,
    pub owner: String,
    pub backend: String,
    pub model: String,
    pub parent_id: String,
    pub parent_tool_id: String,
    pub name: String,
    pub instruction: String,
    pub status: String,
    pub started_at: u64,
    pub updated_at: u64,
    pub truncated: bool,
    #[serde(default, skip_serializing)]
    pub messages: Vec<LegacyNativeMessage>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyNativeMessage {
    pub id: String,
    pub source: String,
    pub role: String,
    pub created_at: u64,
    pub text: String,
    pub tool_name: String,
    pub tool_status: String,
    pub tool_input: String,
    pub version: u64,
}

fn bounded(value: &str, max: usize) -> &str {
    &value[..value.floor_char_boundary(max)]
}

impl NativeAgent {
    pub fn running(&self) -> bool {
        matches!(
            self.status.as_str(),
            "running" | "starting" | "waiting" | "paused"
        )
    }

    pub fn interrupt(&mut self) -> bool {
        if !self.running() {
            return false;
        }
        self.status = "interrupted".into();
        self.updated_at = now();
        true
    }

    pub fn update(&mut self, update: &ChildUpdate) {
        self.updated_at = now();
        for (field, value, limit) in [
            (&mut self.name, update.title.as_str(), 1_024),
            (
                &mut self.parent_tool_id,
                update.parent_tool_id.as_str(),
                512,
            ),
            (&mut self.parent_id, update.parent_id.as_str(), 512),
            (&mut self.model, update.model.as_str(), 512),
        ] {
            if !value.is_empty() {
                self.truncated |= value.len() > limit;
                *field = bounded(value, limit).into();
            }
        }
        if !update.instruction.is_empty() {
            self.instruction = bounded(&update.instruction, 16_384).into();
        }
        if let Some(status) = &update.status {
            self.status.clone_from(status);
        }
    }

    pub fn import_messages(&mut self, store: &Workbench) -> Result<bool, String> {
        if self.messages.is_empty() {
            return Ok(false);
        }
        let messages = self
            .messages
            .iter()
            .map(|message| oint_core::NativeTranscriptImportMessage {
                id: message.id.clone(),
                source: message.source.clone(),
                role: message.role.clone(),
                created_at: message.created_at as i64,
                text: message.text.clone(),
                tool_name: message.tool_name.clone(),
                tool_status: message.tool_status.clone(),
                tool_input: message.tool_input.clone(),
                version: message.version as i64,
            })
            .collect::<Vec<_>>();
        store
            .import_native_transcript(&self.owner, &self.backend, &self.id, &messages)
            .map_err(|error| error.to_string())?;
        self.messages.clear();
        Ok(true)
    }

    pub fn record_update(&self, store: &Workbench, update: &ChildUpdate) -> Result<(), String> {
        if !update.instruction.is_empty() {
            let source = if !update.instruction_source_id.is_empty() {
                update.instruction_source_id.as_str()
            } else if self.instruction == update.instruction {
                "initial-instruction"
            } else {
                "instruction"
            };
            let result = if update.initial_instruction {
                store.append_native_initial_instruction(
                    &self.owner,
                    &self.backend,
                    &self.id,
                    source,
                    &update.instruction,
                    !update.instruction_source_id.is_empty(),
                )
            } else {
                store.append_native_transcript(
                    &self.owner,
                    &self.backend,
                    &self.id,
                    source,
                    "user",
                    &update.instruction,
                    false,
                    !update.instruction_source_id.is_empty(),
                )
            };
            result.map_err(|error| error.to_string())?;
        }
        if update
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::PermissionRequested { .. }))
        {
            store
                .append_native_transcript(
                    &self.owner,
                    &self.backend,
                    &self.id,
                    "interaction-required",
                    "assistant",
                    "需要主会话处理子智能体权限或用户输入请求。",
                    false,
                    true,
                )
                .map_err(|error| error.to_string())?;
        }
        if update
            .status
            .as_deref()
            .is_some_and(|status| matches!(status, "waiting" | "awaitingApproval" | "paused"))
        {
            store
                .append_native_transcript(
                    &self.owner,
                    &self.backend,
                    &self.id,
                    "interaction-required",
                    "assistant",
                    "子智能体正在等待用户交互。",
                    false,
                    true,
                )
                .map_err(|error| error.to_string())?;
        }
        for event in &update.events {
            match event {
                NativeEvent::TextDelta { text, source_id } => {
                    let report = source_id.as_deref().is_some_and(|source| {
                        source.ends_with(":result") || source.ends_with(":notification")
                    });
                    store
                        .append_native_transcript(
                            &self.owner,
                            &self.backend,
                            &self.id,
                            source_id.as_deref().unwrap_or_default(),
                            "assistant",
                            text,
                            !report,
                            report,
                        )
                        .map_err(|error| error.to_string())?;
                }
                NativeEvent::ReasoningDelta { text, source_id } => store
                    .append_native_transcript(
                        &self.owner,
                        &self.backend,
                        &self.id,
                        source_id.as_deref().unwrap_or_default(),
                        "reasoning",
                        text,
                        true,
                        false,
                    )
                    .map_err(|error| error.to_string())?,
                NativeEvent::ToolUpdate {
                    call_id,
                    name,
                    input,
                    output,
                    status,
                    append_output,
                    ..
                } => store
                    .update_native_tool(
                        &self.owner,
                        &self.backend,
                        &self.id,
                        call_id,
                        name.as_deref(),
                        input.as_deref(),
                        output.as_deref(),
                        status,
                        *append_output,
                    )
                    .map_err(|error| error.to_string())?,
                NativeEvent::TurnCompleted {
                    status:
                        oint_cli::TurnStatus::Error
                        | oint_cli::TurnStatus::Denied
                        | oint_cli::TurnStatus::Interrupted,
                    detail: Some(error),
                } => store
                    .append_native_transcript(
                        &self.owner,
                        &self.backend,
                        &self.id,
                        "",
                        "error",
                        error,
                        false,
                        true,
                    )
                    .map_err(|error| error.to_string())?,
                _ => {}
            }
        }
        let abnormal = update
            .status
            .as_deref()
            .is_some_and(|status| matches!(status, "interrupted" | "failed" | "error"))
            || update.events.iter().any(|event| {
                matches!(
                    event,
                    NativeEvent::TurnCompleted {
                        status: oint_cli::TurnStatus::Error
                            | oint_cli::TurnStatus::Denied
                            | oint_cli::TurnStatus::Interrupted,
                        ..
                    }
                )
            });
        let has_error_detail = update.events.iter().any(|event| {
            matches!(event, NativeEvent::TurnCompleted { detail: Some(error), .. } if !error.is_empty())
        });
        if abnormal && !has_error_detail {
            store
                .append_native_transcript(
                    &self.owner,
                    &self.backend,
                    &self.id,
                    "abnormal-stop",
                    "error",
                    "子智能体异常终止，未能正常完成。",
                    false,
                    true,
                )
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}
