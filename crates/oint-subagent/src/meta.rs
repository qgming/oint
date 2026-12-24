use serde::{Deserialize, Serialize};

/// Canonical action kind for any subagent or swarm timeline tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAction {
    Dispatch,
    Sent,
    Received,
    Status,
    Control,
    Other,
}

impl AgentAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dispatch => "dispatch",
            Self::Sent => "sent",
            Self::Received => "received",
            Self::Status => "status",
            Self::Control => "control",
            Self::Other => "other",
        }
    }
}

/// Canonical source of a subagent or swarm tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSource {
    NativeClaude,
    NativeCodex,
    NativeAcp,
    ManagedDelegate,
    ManagedSwarm,
}

/// Message delivery mode when sending mid-run instructions to a subagent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryMode {
    Queue,
    Steer,
    FollowUp,
}

/// Authoritative structured metadata persisted in `message_tools.meta_json` for
/// subagent, delegation, and swarm/board tool rows. Because `meta_json` is stored
/// in a dedicated column, it is never lost when `tool_input` or `text` exceeds
/// the 16 KiB preview boundary.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivityMeta {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<AgentAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<AgentSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_mode: Option<DeliveryMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub degraded_from: Option<DeliveryMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_async: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mentions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_seq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_names: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swarm_action: Option<String>,
}

/// Authoritative structured metadata persisted in `message_tools.meta_json` for
/// `context_compaction` tool rows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionMeta {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compaction_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_before: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_after: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_summary: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
}

/// Discriminated union serialized into `message_tools.meta_json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)]
pub enum ToolMeta {
    Agent(AgentActivityMeta),
    Compaction(CompactionMeta),
}

impl ToolMeta {
    pub fn to_json(&self) -> Option<String> {
        serde_json::to_string(self).ok()
    }
}

/// Bounded UTF-8 preview helper for metadata fields so `meta_json` stays compact
/// and never approaches the 16 KiB SQLite column cap.
pub fn bounded_preview(text: &str, max_bytes: usize) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() <= max_bytes {
        return Some(trimmed.to_owned());
    }
    let mut end = max_bytes;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    Some(trimmed[..end].to_owned())
}

pub fn non_empty(text: &str) -> Option<String> {
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}
