use nsh_core::prelude::*;

#[derive(Clone, Debug, JsObject)]
pub struct KanbanDiffSummaryView {
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, JsObject)]
pub struct KanbanModuleView {
    pub id: String,
    pub key: String,
    pub stage_id: String,
    pub session_id: String,
    pub title: String,
    pub prompt: String,
    pub cli: String,
    pub model: String,
    pub workspace: String,
    pub readonly: bool,
    pub status: String,
    pub blocked_by: Vec<String>,
    pub worktree_branch: String,
    pub worktree_cwd: String,
    pub summary: String,
    pub error: String,
    pub conflict_files: Vec<String>,
    pub swarm_active: bool,
    pub swarm_member_count: u32,
    pub diff: Option<KanbanDiffSummaryView>,
    pub updated_at: u64,
}

#[derive(Clone, Debug, JsObject)]
pub struct KanbanStageView {
    pub id: String,
    pub index: u32,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub check_command: String,
    pub pause_gate: bool,
    pub handoff_brief: String,
    pub snapshot_ref: String,
    pub modules: Vec<KanbanModuleView>,
}

#[derive(Clone, Debug, JsObject)]
pub struct KanbanEventView {
    pub id: String,
    pub kind: String,
    pub message: String,
    pub stage_id: String,
    pub module_id: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, JsObject)]
pub struct KanbanBoardView {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub project_path: String,
    pub orchestrator_session_id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub auto_flow: bool,
    pub pause_reason: String,
    pub git_enabled: bool,
    pub baseline_branch: String,
    pub baseline_commit: String,
    pub integration_branch: String,
    pub integration_cwd: String,
    pub stages: Vec<KanbanStageView>,
    pub events: Vec<KanbanEventView>,
    pub created_at: u64,
    pub updated_at: u64,
}
