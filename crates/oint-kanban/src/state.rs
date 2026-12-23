use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_EVENTS: usize = 120;
pub const MAX_BOARD_STATE_BYTES: usize = 4 * 1024 * 1024;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleDiffSummary {
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleWorktree {
    pub worktree_path: String,
    pub branch: String,
    pub base_commit: String,
    pub cwd: String,
    pub git_root: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanGitState {
    pub enabled: bool,
    pub git_root: String,
    pub baseline_branch: String,
    pub baseline_commit: String,
    pub integration_dir_id: String,
    pub integration_branch: String,
    pub integration_worktree: String,
    pub integration_cwd: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanModule {
    pub id: String,
    #[serde(default)]
    pub key: String,
    pub session_id: String,
    pub title: String,
    pub prompt: String,
    pub cli: String,
    #[serde(default)]
    pub model: String,
    /// "worktree" (default) or "shared"
    #[serde(default = "default_workspace")]
    pub workspace: String,
    #[serde(default)]
    pub readonly: bool,
    /// "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "merge_conflict" | "merged"
    #[serde(default = "default_module_status")]
    pub status: String,
    #[serde(default)]
    pub blocked_by: Vec<String>,
    #[serde(default)]
    pub worktree: Option<ModuleWorktree>,
    #[serde(default)]
    pub dispatched: bool,
    #[serde(default)]
    pub dispatch_count: u32,
    #[serde(default)]
    pub active_turn_id: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub conflict_files: Vec<String>,
    #[serde(default)]
    pub diff: Option<ModuleDiffSummary>,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_workspace() -> String {
    "worktree".into()
}

fn default_module_status() -> String {
    "queued".into()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanStage {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    /// "pending" | "active" | "merging" | "merge_conflict" | "awaiting_gate" | "completed" | "failed"
    #[serde(default = "default_stage_status")]
    pub status: String,
    #[serde(default)]
    pub check_command: String,
    #[serde(default)]
    pub pause_gate: bool,
    #[serde(default)]
    pub handoff_brief: String,
    #[serde(default)]
    pub snapshot_ref: String,
    #[serde(default)]
    pub modules: Vec<KanbanModule>,
}

fn default_stage_status() -> String {
    "pending".into()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanEvent {
    pub id: String,
    pub kind: String,
    pub message: String,
    #[serde(default)]
    pub stage_id: String,
    #[serde(default)]
    pub module_id: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOrchestratorNote {
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanBoard {
    pub id: String,
    pub project_id: String,
    pub orchestrator_session_id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// "planning" | "awaiting_confirmation" | "running" | "paused" | "completed" | "merged" | "archived"
    #[serde(default = "default_board_status")]
    pub status: String,
    #[serde(default = "default_auto_flow")]
    pub auto_flow: bool,
    #[serde(default)]
    pub pause_reason: String,
    #[serde(default)]
    pub git: Option<KanbanGitState>,
    #[serde(default)]
    pub stages: Vec<KanbanStage>,
    #[serde(default)]
    pub events: Vec<KanbanEvent>,
    #[serde(default)]
    pub pending_notes: Vec<PendingOrchestratorNote>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_board_status() -> String {
    "planning".into()
}

fn default_auto_flow() -> bool {
    true
}

impl KanbanBoard {
    pub fn push_event(
        &mut self,
        kind: impl Into<String>,
        message: impl Into<String>,
        stage_id: impl Into<String>,
        module_id: impl Into<String>,
    ) {
        self.events.push(KanbanEvent {
            id: oint_core::Workbench::kanban_id(),
            kind: kind.into(),
            message: message.into(),
            stage_id: stage_id.into(),
            module_id: module_id.into(),
            created_at: now_ms(),
        });
        if self.events.len() > MAX_EVENTS {
            let drain = self.events.len() - MAX_EVENTS;
            self.events.drain(..drain);
        }
        self.updated_at = now_ms();
    }

    pub fn queue_orchestrator_note(&mut self, text: impl Into<String>) {
        if self.pending_notes.len() >= 16 {
            self.pending_notes.remove(0);
        }
        self.pending_notes.push(PendingOrchestratorNote {
            id: oint_core::Workbench::kanban_id(),
            text: text.into(),
        });
    }

    pub fn restore_after_restart(&mut self) {
        if self.status == "running" {
            for stage in &mut self.stages {
                if stage.status == "merging" {
                    stage.status = "active".into();
                }
                for module in &mut stage.modules {
                    if matches!(module.status.as_str(), "running" | "awaiting_approval") {
                        module.status = "failed".into();
                        module.error = "工作台重启导致模块执行中断，可点击重试恢复".into();
                        module.active_turn_id = None;
                    }
                }
            }
            self.status = "paused".into();
            self.pause_reason = "工作台已重启，请检查模块状态后恢复流转".into();
        }
    }

    pub fn find_module(&self, id_or_key: &str) -> Option<(usize, usize)> {
        for (si, stage) in self.stages.iter().enumerate() {
            for (mi, module) in stage.modules.iter().enumerate() {
                if module.id == id_or_key
                    || module.session_id == id_or_key
                    || (!module.key.is_empty() && module.key == id_or_key)
                {
                    return Some((si, mi));
                }
            }
        }
        None
    }

    pub fn find_stage(&self, stage_id: &str) -> Option<usize> {
        self.stages.iter().position(|stage| stage.id == stage_id)
    }

    pub fn owns_session(&self, session_id: &str) -> bool {
        self.orchestrator_session_id == session_id
            || self
                .stages
                .iter()
                .any(|stage| stage.modules.iter().any(|m| m.session_id == session_id))
    }

    pub fn module_cwd(&self, session_id: &str) -> Option<&str> {
        if self.orchestrator_session_id == session_id {
            return self
                .git
                .as_ref()
                .filter(|g| g.enabled && !g.integration_cwd.is_empty())
                .map(|g| g.integration_cwd.as_str());
        }
        for stage in &self.stages {
            for module in &stage.modules {
                if module.session_id == session_id {
                    if let Some(wt) = &module.worktree
                        && !wt.cwd.is_empty()
                    {
                        return Some(wt.cwd.as_str());
                    }
                    return self
                        .git
                        .as_ref()
                        .filter(|g| g.enabled && !g.integration_cwd.is_empty())
                        .map(|g| g.integration_cwd.as_str());
                }
            }
        }
        None
    }

    pub fn short_id(&self) -> String {
        self.id
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric())
            .take(8)
            .collect()
    }
}

pub fn board_needs_pump(board: &KanbanBoard) -> bool {
    if board.status == "running" || !board.pending_notes.is_empty() {
        return true;
    }
    board.stages.iter().any(|stage| {
        stage.status == "active"
            && stage.modules.iter().any(|module| {
                module.dispatched
                    && !matches!(
                        module.status.as_str(),
                        "completed" | "merged" | "failed" | "merge_conflict"
                    )
            })
    })
}
