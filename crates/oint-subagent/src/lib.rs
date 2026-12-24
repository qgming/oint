//! Unified subagent protocol metadata, session-scoped compaction tracking,
//! native CLI subagent lifecycle normalization, and managed delegation policies.

pub mod compaction;
pub mod delegation;
pub mod lifecycle;
pub mod meta;

pub use compaction::{
    CompactionEmission, CompactionTracker, codex_compaction_summary, codex_raw_compaction_summary,
};
pub use delegation::{
    ActionReceipt, Delegation, DeliveryResolution, SendMode, delegate_meta, resolve_send_mode,
};
pub use lifecycle::{
    ClaudeToolResultAnalysis, acp_subagent_meta, analyze_claude_tool_result,
    claude_agent_dispatch_meta, claude_send_message_meta, claude_task_notification_meta,
    codex_collab_meta, normalize_child_status,
};
pub use meta::{
    AgentAction, AgentActivityMeta, AgentSource, CompactionMeta, DeliveryMode, ToolMeta,
    bounded_preview, non_empty,
};
