mod branch;
pub mod command;
pub mod integrate;
mod parse;
pub mod project_task;
pub mod repo;
pub mod status_diff;
pub mod worktree;

#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeStats {
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFile {
    pub path: String,
    pub old_path: String,
    pub index: String,
    pub worktree: String,
    pub conflicted: bool,
    pub staged: Option<ChangeStats>,
    pub changes: Option<ChangeStats>,
    pub combined: Option<ChangeStats>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOverview {
    pub branch: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
    pub detached: bool,
    pub unborn: bool,
    pub truncated: bool,
    pub files: Vec<ChangeFile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchItem {
    pub name: String,
    pub kind: String,
    pub current: bool,
    pub upstream: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchesView {
    pub local: Vec<GitBranchItem>,
    pub remote: Vec<GitBranchItem>,
    pub tags: Vec<GitBranchItem>,
}

pub use integrate::{
    BoardIntegration, MergeOutcome, abort_integration_merge, board_integration_branch_name,
    cleanup_board_integration, cleanup_module_worktree, commit_worktree_changes,
    create_module_worktree, ensure_board_integration, merge_board_into_baseline,
    module_branch_name, record_stage_snapshot, squash_merge_into_integration,
};
pub use repo::{RepoProbe, init_repository, probe};
pub use status_diff::{
    DiffSummary, branches, checkout, commit, create_branch, diff_summary_between, overview, patch,
    stage, stage_all, sync, worktree_diff_summary,
};
pub use worktree::{WorktreeHandle, create_worktree, path_text, remove_worktree, target_path};
