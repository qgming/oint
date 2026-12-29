use serde::{Deserialize, Serialize};

/// Maximum number of message summaries returned by a single keyset page.
pub const MAX_PAGE_ITEMS: usize = 100;
/// Message summaries contain at most this many UTF-8 bytes of their prefix.
pub const MAX_PREVIEW_BYTES: usize = 16 * 1024;
/// Maximum bytes returned by either range-read API, independent of object size.
pub const MAX_READ_BYTES: usize = 1024 * 1024;
pub const MAX_INPUT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_DELTA_BYTES: usize = 1024 * 1024;
pub const MAX_BLOB_BYTES: usize = 256 * 1024 * 1024;
pub const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_MESSAGE_ATTACHMENTS: usize = 4096;
pub const MAX_MESSAGE_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_PENDING_APPROVALS: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub revision: u64,
    pub projects: Vec<Project>,
    pub sessions: Vec<Session>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub icon: String,
}

macro_rules! configuration_enum {
    ($name:ident { $($variant:ident => $value:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        pub enum $name { $(#[serde(rename = $value)] $variant),+ }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $value),+ }
            }

            pub fn parse(value: &str) -> crate::Result<Self> {
                match value {
                    $($value => Ok(Self::$variant),)+
                    _ => Err(crate::Error::InvalidInput(
                        format!("unknown {}: {value}", stringify!($name)),
                    )),
                }
            }

            pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
                Self::parse(value).map_err(|error| rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    std::io::Error::new(std::io::ErrorKind::InvalidData, error.to_string()).into(),
                ))
            }
        }
    };
}

configuration_enum!(BackendId {
    Claude => "claude",
    Codex => "codex",
    Pi => "pi",
    Antigravity => "antigravity",
    OpenCode => "opencode",
    Omp => "omp",
    Fixture => "fixture",
});

impl BackendId {
    pub fn execution_mode(self) -> ExecutionMode {
        match self {
            Self::Fixture => ExecutionMode::Fixture,
            _ => ExecutionMode::Native,
        }
    }

    pub const NATIVE: [Self; 6] = [
        Self::Claude,
        Self::Codex,
        Self::Pi,
        Self::Antigravity,
        Self::OpenCode,
        Self::Omp,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PermissionMode {
    #[serde(rename = "ask-for-approval")]
    AskForApproval,
    #[serde(rename = "auto-edit")]
    AutoEdit,
    #[serde(rename = "full-access")]
    FullAccess,
}

impl PermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AskForApproval => "ask-for-approval",
            Self::AutoEdit => "auto-edit",
            Self::FullAccess => "full-access",
        }
    }

    pub fn parse(value: &str) -> crate::Result<Self> {
        match value {
            "ask-for-approval" => Ok(Self::AskForApproval),
            "auto-edit" => Ok(Self::AutoEdit),
            "full-access" => Ok(Self::FullAccess),
            _ => Err(crate::Error::InvalidInput(format!(
                "unknown PermissionMode: {value}"
            ))),
        }
    }

    pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
        Self::parse(value).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                std::io::Error::new(std::io::ErrorKind::InvalidData, error.to_string()).into(),
            )
        })
    }
}

configuration_enum!(ExecutionMode { Native => "native", Fixture => "fixture" });
configuration_enum!(LaunchMode { Direct => "direct", Magpie => "magpie" });
configuration_enum!(SessionMode { Default => "default", Persistent => "persistent" });

#[allow(clippy::derivable_impls)]
impl Default for SessionMode {
    fn default() -> Self {
        Self::Default
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistentCheckpoint {
    pub session_id: String,
    pub goal: String,
    pub status: String,
    pub completed: Vec<String>,
    pub next_steps: Vec<String>,
    pub notes: String,
    pub revision: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTodoItem {
    pub id: String,
    pub content: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTodoList {
    pub session_id: String,
    pub items: Vec<SessionTodoItem>,
    pub revision: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CheckpointUpdate {
    pub goal: Option<String>,
    pub status: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionProgress {
    pub todos: Option<SessionTodoList>,
    pub checkpoint: Option<PersistentCheckpoint>,
    pub conflict: bool,
    pub checkpoint_stale: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendSettings {
    pub id: BackendId,
    pub enabled: bool,
    pub configured_path: String,
    pub default_model: String,
    pub launch_mode: LaunchMode,
    pub magpie_executable: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    pub backends: Vec<BackendSettings>,
    pub default_backend: BackendId,
    pub default_permission_mode: PermissionMode,
}

/// Immutable configuration copied when a turn starts, including on replay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnConfiguration {
    pub backend: BackendId,
    pub model: String,
    pub reasoning_effort: String,
    pub permission_mode: PermissionMode,
    pub execution_mode: ExecutionMode,
    pub session_mode: SessionMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_id: String,
    pub title: String,
    /// Selected configuration, not evidence that a native CLI executed.
    pub backend: BackendId,
    pub model: String,
    pub reasoning_effort: String,
    pub permission_mode: PermissionMode,
    pub execution_mode: ExecutionMode,
    pub session_mode: SessionMode,
    pub status: SessionStatus,
    pub created_at: i64,
    pub updated_at: i64,
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub sequence: i64,
    pub session_id: String,
    pub role: String,
    /// A bounded, valid UTF-8 prefix. Use read_message_text for the whole body.
    pub text: String,
    pub text_bytes: u64,
    pub text_truncated: bool,
    pub created_at: i64,
    pub turn_id: String,
    pub turn_started_at: Option<i64>,
    pub turn_finished_at: Option<i64>,
    pub turn_status: String,
    pub backend: String,
    pub tool_call_id: String,
    pub tool_name: String,
    pub tool_status: String,
    pub tool_input: String,
    pub tool_input_bytes: i64,
    pub tool_completed_at: Option<i64>,
    pub tool_meta: String,
    pub content_version: i64,
    pub attachments: Vec<MessageAttachment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageAttachment {
    pub id: String,
    pub name: String,
    pub media_type: String,
    pub size: u64,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    /// Each page is chronological; pages themselves walk from newest to oldest.
    pub items: Vec<Message>,
    /// Pass this exclusive sequence to fetch the next, older page.
    pub next_before: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTranscriptMessage {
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTranscriptPage {
    pub items: Vec<NativeTranscriptMessage>,
    pub next_before: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTranscriptImportMessage {
    pub id: String,
    pub source: String,
    pub role: String,
    pub created_at: i64,
    pub text: String,
    pub tool_name: String,
    pub tool_status: String,
    pub tool_input: String,
    pub version: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub id: String,
    pub session_id: String,
    pub status: TurnStatus,
    pub command_id: String,
    pub configuration: TurnConfiguration,
    /// True when start_turn returned an existing command. Do not dispatch it again.
    pub replayed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub turn_id: String,
    pub session_id: String,
    pub summary: String,
    pub state: ApprovalState,
}

macro_rules! status_enum {
    ($name:ident { $($variant:ident => $value:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($variant),+ }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $value),+ }
            }

            pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
                match value {
                    $($value => Ok(Self::$variant),)+
                    _ => Err(rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            format!("invalid {}: {value}", stringify!($name)),
                        ).into(),
                    )),
                }
            }
        }
    };
}

status_enum!(SessionStatus {
    Idle => "idle",
    Running => "running",
    AwaitingApproval => "awaitingApproval",
    Interrupted => "interrupted",
});

status_enum!(TurnStatus {
    Running => "running",
    AwaitingApproval => "awaitingApproval",
    Completed => "completed",
    Failed => "failed",
    Cancelled => "cancelled",
    Interrupted => "interrupted",
});

impl TurnStatus {
    pub fn is_terminal(self) -> bool {
        !matches!(self, Self::Running | Self::AwaitingApproval)
    }
}

status_enum!(ApprovalState {
    Pending => "pending",
    Allowed => "allowed",
    Denied => "denied",
    Cancelled => "cancelled",
});
