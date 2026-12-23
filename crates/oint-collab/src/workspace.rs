use crate::state::{Agent, Group};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub mode: String,
    pub branch: String,
    pub base_commit: String,
    pub git_root: String,
}

pub fn create_in(project_path: &Path, data_dir: &Path, agent: &mut Agent) -> Result<(), String> {
    let branch = format!("oint/agent-{}", agent.id);
    let handle = oint_git::create_worktree(project_path, data_dir, &agent.id, &branch, "HEAD")?;
    agent.cwd = handle.cwd;
    agent.workspace = Some(Workspace {
        mode: "worktree".into(),
        branch: handle.branch,
        base_commit: handle.base_commit,
        git_root: handle.git_root,
    });
    Ok(())
}

pub fn validate_cleanup(data_dir: &Path, agent: &Agent) -> Result<Option<PathBuf>, String> {
    let Some(workspace) = &agent.workspace else {
        return Ok(None);
    };
    if workspace.mode != "worktree" || workspace.branch != format!("oint/agent-{}", agent.id) {
        return Err("worktree 状态无效，不会执行清理".into());
    }
    oint_git::worktree::validate_cleanup(
        data_dir,
        &agent.id,
        &workspace.branch,
        &agent.cwd,
        &workspace.git_root,
        &format!("子智能体 {}", agent.name),
    )
}

pub fn cleanup_in(data_dir: &Path, agent: &Agent) -> Result<(), String> {
    let Some(workspace) = &agent.workspace else {
        return Ok(());
    };
    if workspace.mode != "worktree" || workspace.branch != format!("oint/agent-{}", agent.id) {
        return Err("worktree 状态无效，不会执行清理".into());
    }
    oint_git::remove_worktree(
        data_dir,
        &agent.id,
        &workspace.branch,
        &workspace.base_commit,
        &agent.cwd,
        &workspace.git_root,
        &format!("子智能体 {}", agent.name),
        false,
    )
}

pub fn validate_group_cleanup_in(data_dir: &Path, group: &Group) -> Result<(), String> {
    for agent in &group.agents {
        validate_cleanup(data_dir, agent)?;
    }
    Ok(())
}

pub fn cleanup_group_in(data_dir: &Path, group: &Group) -> Result<(), String> {
    for agent in group.agents.iter().rev() {
        cleanup_in(data_dir, agent)?;
    }
    Ok(())
}
