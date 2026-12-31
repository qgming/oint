//! UI wire types belong to this bridge, not to the storage or transport crates.
use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommandView {
    pub name: String,
    pub description: String,
    pub argument_hint: String,
    pub insert_text: String,
    pub source: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommandCatalogView {
    pub commands: Vec<CommandView>,
    pub supported: bool,
    pub notice: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SkillView {
    pub id: String,
    pub name: String,
    pub description: String,
    pub builtin: bool,
    pub enabled: bool,
    pub files: Vec<String>,
}

impl From<super::runtime::skills::SkillSummary> for SkillView {
    fn from(value: super::runtime::skills::SkillSummary) -> Self {
        Self {
            id: value.id,
            name: value.name,
            description: value.description,
            builtin: value.builtin,
            enabled: value.enabled,
            files: value.files,
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SkillFileView {
    pub skill: SkillView,
    pub path: String,
    pub content: String,
}

impl From<super::runtime::skills::SkillDocument> for SkillFileView {
    fn from(value: super::runtime::skills::SkillDocument) -> Self {
        Self {
            skill: value.skill.into(),
            path: value.path,
            content: value.content,
        }
    }
}

impl From<oint_cli::commands::CommandCatalog> for CommandCatalogView {
    fn from(value: oint_cli::commands::CommandCatalog) -> Self {
        Self {
            commands: value
                .commands
                .into_iter()
                .map(|command| CommandView {
                    name: command.name,
                    description: command.description,
                    argument_hint: command.argument_hint,
                    insert_text: command.insert_text,
                    source: command.source,
                })
                .collect(),
            supported: value.supported,
            notice: value.notice,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct BackendView {
    pub id: String,
    pub label: String,
    pub enabled: bool,
    pub available: bool,
    pub configured_path: String,
    pub executable_path: String,
    pub status: String,
    pub error: String,
    pub default_model: String,
    pub default_reasoning_effort: String,
    pub models: Vec<ModelView>,
    pub launch_mode: String,
    pub magpie_executable: String,
    pub detected_magpie_path: String,
}

#[derive(Clone, Debug, JsObject, Serialize, Deserialize)]
pub struct ModelView {
    pub id: String,
    pub label: String,
    pub description: String,
    pub aliases: Vec<String>,
    pub reasoning_efforts: Vec<String>,
    pub default_reasoning_effort: String,
}

#[derive(Clone, Debug, JsObject, Serialize, Deserialize)]
pub struct ModelCatalogView {
    pub models: Vec<ModelView>,
    pub default_model: String,
    pub default_reasoning_effort: String,
}

impl From<oint_cli::models::ModelCatalog> for ModelCatalogView {
    fn from(value: oint_cli::models::ModelCatalog) -> Self {
        Self {
            models: value
                .models
                .into_iter()
                .map(|model| ModelView {
                    id: model.id,
                    label: model.label,
                    description: model.description,
                    aliases: model.aliases,
                    reasoning_efforts: model.reasoning_efforts,
                    default_reasoning_effort: model.default_reasoning_effort,
                })
                .collect(),
            default_model: value.default_model,
            default_reasoning_effort: value.default_reasoning_effort,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct AgentCatalog {
    pub backends: Vec<BackendView>,
    pub default_backend: String,
    pub default_permission_mode: String,
    #[prop(ts = "\"native\"")]
    pub execution_mode: String,
}

#[derive(Clone, Debug, JsObject)]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    pub path: String,
    pub icon: String,
}
impl From<oint_core::Project> for ProjectView {
    fn from(value: oint_core::Project) -> Self {
        Self {
            id: value.id,
            name: value.name,
            path: value.path,
            icon: value.icon,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct SessionView {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub backend: String,
    pub model: String,
    pub reasoning_effort: String,
    pub permission_mode: String,
    pub execution_mode: String,
    pub session_mode: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub archived: bool,
    pub collaboration_root_id: Option<String>,
    pub owner_kind: Option<String>,
    pub owner_id: Option<String>,
    pub notice: Option<String>,
}
impl From<oint_core::Session> for SessionView {
    fn from(value: oint_core::Session) -> Self {
        Self {
            id: value.id,
            project_id: value.project_id,
            title: value.title,
            backend: value.backend.as_str().into(),
            model: value.model,
            reasoning_effort: value.reasoning_effort,
            permission_mode: value.permission_mode.as_str().into(),
            execution_mode: value.execution_mode.as_str().into(),
            session_mode: value.session_mode.as_str().into(),
            status: value.status.as_str().into(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            archived: value.archived,
            collaboration_root_id: None,
            owner_kind: None,
            owner_id: None,
            notice: None,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct AttachmentView {
    pub id: String,
    pub name: String,
    pub media_type: String,
    pub size: u64,
    pub hash: String,
}
impl From<oint_core::MessageAttachment> for AttachmentView {
    fn from(value: oint_core::MessageAttachment) -> Self {
        Self {
            id: value.id,
            name: value.name,
            media_type: value.media_type,
            size: value.size,
            hash: value.hash,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct MessageView {
    pub id: String,
    pub sequence: i64,
    pub role: String,
    pub created_at: i64,
    pub turn_id: String,
    pub turn_started_at: Option<i64>,
    pub turn_finished_at: Option<i64>,
    pub backend: String,
    pub turn_status: String,
    pub tool_name: String,
    pub tool_status: String,
    pub tool_input: String,
    pub tool_input_bytes: i64,
    pub tool_call_id: String,
    pub tool_completed_at: Option<i64>,
    pub tool_meta: String,
    pub content_version: i64,
    pub text: String,
    pub text_bytes: u64,
    pub text_truncated: bool,
    pub attachments: Vec<AttachmentView>,
}
impl From<oint_core::Message> for MessageView {
    fn from(value: oint_core::Message) -> Self {
        Self {
            id: value.id,
            sequence: value.sequence,
            role: value.role,
            created_at: value.created_at,
            turn_id: value.turn_id,
            turn_started_at: value.turn_started_at,
            turn_finished_at: value.turn_finished_at,
            backend: value.backend,
            turn_status: value.turn_status,
            tool_name: value.tool_name,
            tool_status: value.tool_status,
            tool_input: value.tool_input,
            tool_input_bytes: value.tool_input_bytes,
            tool_call_id: value.tool_call_id,
            tool_completed_at: value.tool_completed_at,
            tool_meta: value.tool_meta,
            content_version: value.content_version,
            text: value.text,
            text_bytes: value.text_bytes,
            text_truncated: value.text_truncated,
            attachments: value.attachments.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct ApprovalChoice {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, JsObject)]
pub struct ApprovalQuestion {
    pub id: String,
    pub label: String,
    pub description: String,
    pub options: Vec<ApprovalChoice>,
    pub required: bool,
    pub multiple: bool,
    pub secret: bool,
    pub initial: String,
    pub initial_values: Option<Vec<String>>,
    pub field: Option<ApprovalField>,
}

#[derive(Clone, Debug, JsObject)]
pub struct ApprovalField {
    pub kind: String,
    pub has_options: bool,
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub min_length: Option<f64>,
    pub max_length: Option<f64>,
    pub min_items: Option<f64>,
    pub max_items: Option<f64>,
    pub format: Option<String>,
}

#[derive(Clone, Debug, JsObject)]
pub struct ApprovalAnswer {
    pub choice: String,
    pub answers: Vec<String>,
    pub form_answers: Vec<Option<Vec<String>>>,
}

#[derive(Clone, Debug, JsObject)]
pub struct ApprovalView {
    pub id: String,
    pub session_id: String,
    pub source_name: String,
    pub turn_id: String,
    pub summary: String,
    pub choices: Vec<ApprovalChoice>,
    pub questions: Vec<ApprovalQuestion>,
    pub form: bool,
    pub form_errors: Vec<String>,
    pub url: String,
}

impl From<oint_core::AgentSettings> for AgentCatalog {
    fn from(value: oint_core::AgentSettings) -> Self {
        let backends = value
            .backends
            .into_iter()
            .filter(|backend| backend.id != oint_core::BackendId::Fixture)
            .map(|backend| {
                let id = backend.id.as_str().to_owned();
                let label = match id.as_str() {
                    "claude" => "Claude",
                    "codex" => "Codex",
                    "pi" => "Pi",
                    "antigravity" => "Antigravity",
                    "opencode" => "OpenCode",
                    "omp" => "Oh My Pi",
                    _ => "Unknown",
                };
                BackendView {
                    id,
                    label: label.into(),
                    enabled: backend.enabled,
                    // Passive discovery is filled by the runtime after metadata-only checks.
                    available: false,
                    configured_path: backend.configured_path,
                    executable_path: String::new(),
                    status: "unavailable".into(),
                    error: String::new(),
                    default_model: backend.default_model,
                    default_reasoning_effort: String::new(),
                    models: Vec::new(),
                    launch_mode: backend.launch_mode.as_str().into(),
                    magpie_executable: backend.magpie_executable,
                    detected_magpie_path: String::new(),
                }
            })
            .collect();
        Self {
            backends,
            default_backend: value.default_backend.as_str().into(),
            default_permission_mode: value.default_permission_mode.as_str().into(),
            execution_mode: "native".into(),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct PreferenceView {
    pub key: String,
    pub value: String,
}
impl From<(String, String)> for PreferenceView {
    fn from((key, value): (String, String)) -> Self {
        Self { key, value }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct SessionChangeStamp {
    pub session_id: String,
    pub sequence: u32,
}

#[derive(Clone, Debug, JsObject)]
pub struct ProjectBoardChangeStamp {
    pub project_id: String,
    pub sequence: u32,
}

#[derive(Clone, Debug, JsObject)]
pub struct ChangeStamp {
    pub runtime_id: String,
    pub sequence: u32,
    pub workspace_sequence: u32,
    pub catalog_sequence: u32,
    pub index_sequence: u32,
    pub global_sequence: u32,
    pub preference_sequence: u32,
    pub session_change_overflow_sequence: u32,
    pub session_content_overflow_sequence: u32,
    pub project_board_overflow_sequence: u32,
    pub session_sequences: Vec<SessionChangeStamp>,
    pub session_content_sequences: Vec<SessionChangeStamp>,
    pub project_board_sequences: Vec<ProjectBoardChangeStamp>,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverviewView {
    pub runtime_id: String,
    pub sequence: u32,
    pub workspace_sequence: u32,
    pub revision: u64,
    pub projects: Vec<ProjectView>,
    pub sessions: Vec<SessionView>,
    pub owned_sessions: Vec<SessionView>,
    pub board_notices: Vec<crate::project_board_dto::BoardNoticeView>,
    pub collaboration: Vec<CollaborationMembershipView>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, JsObject)]
pub struct CollaborationMembershipView {
    pub root_id: String,
    pub session_id: String,
    pub name: String,
    pub backend: String,
    pub member: bool,
    pub stopped: bool,
    pub status: String,
}

#[derive(Clone, Debug, JsObject)]
pub struct DirtySequenceView {
    pub sequence: i64,
    pub revision: u32,
}

#[derive(Clone, Debug, JsObject)]
pub struct SessionPage {
    pub runtime_id: String,
    pub sequence: u32,
    pub session_id: String,
    pub items: Vec<MessageView>,
    pub next_before: Option<i64>,
    pub approvals: Vec<ApprovalView>,
    pub active_turn_id: Option<String>,
    pub last_status: Option<String>,
    pub error: Option<String>,
    pub collaboration_state: Option<crate::collaboration_dto::CollaborationStateView>,
    pub tokens_per_second: Option<f64>,
    pub tokens_per_second_estimated: Option<bool>,
    pub cache_rate: Option<f64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_read_tokens: Option<u64>,
    pub cached_write_tokens: Option<u64>,
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
    pub context_estimated: Option<bool>,
    pub dirty_sequences: Vec<DirtySequenceView>,
}

#[derive(Clone, Debug, JsObject)]
pub struct NativeTranscriptMessageView {
    pub id: String,
    pub sequence: i64,
    pub source: String,
    pub role: String,
    pub created_at: i64,
    pub text: String,
    pub text_bytes: u64,
    pub text_truncated: bool,
    pub tool_name: String,
    pub tool_status: String,
    pub tool_input: String,
    pub tool_input_bytes: u64,
    pub content_version: i64,
}

impl From<oint_core::NativeTranscriptMessage> for NativeTranscriptMessageView {
    fn from(value: oint_core::NativeTranscriptMessage) -> Self {
        Self {
            id: value.id,
            sequence: value.sequence,
            source: value.source,
            role: value.role,
            created_at: value.created_at,
            text: value.text,
            text_bytes: value.text_bytes,
            text_truncated: value.text_truncated,
            tool_name: value.tool_name,
            tool_status: value.tool_status,
            tool_input: value.tool_input,
            tool_input_bytes: value.tool_input_bytes,
            content_version: value.content_version,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct NativeTranscriptPageView {
    pub items: Vec<NativeTranscriptMessageView>,
    pub next_before: Option<i64>,
}

#[derive(Clone, Debug, JsObject)]
pub struct TurnView {
    pub id: String,
    pub replayed: bool,
    pub status: String,
}
impl From<oint_core::Turn> for TurnView {
    fn from(value: oint_core::Turn) -> Self {
        Self {
            id: value.id,
            replayed: value.replayed,
            status: value.status.as_str().into(),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct SessionTodoItemView {
    pub id: String,
    pub content: String,
    pub status: String,
}

#[derive(Clone, Debug, JsObject)]
pub struct PersistentCheckpointView {
    pub goal: String,
    pub status: String,
    pub completed: Vec<String>,
    pub next_steps: Vec<String>,
    pub notes: String,
    pub revision: i64,
    pub updated_at: i64,
    pub updated_at_utc: String,
}

#[derive(Clone, Debug, JsObject)]
pub struct PersistentStatusView {
    pub session_mode: String,
    pub active: bool,
    pub session_elapsed_seconds: u64,
    pub turn_elapsed_seconds: u64,
    pub budget_seconds: u64,
    pub budget_remaining_seconds: u64,
    pub budget_deadline_utc: String,
    pub compaction_count: u32,
    pub sleeping: bool,
    pub sleep_requested_seconds: u64,
    pub sleep_remaining_seconds: u64,
    pub sleep_reason: String,
    pub checkpoint_enabled: bool,
    pub checkpoint_conflict: bool,
    pub checkpoint_stale: bool,
    pub todos_recorded: bool,
    pub checkpoint: Option<PersistentCheckpointView>,
    pub todos: Vec<SessionTodoItemView>,
}
