use super::{Actor, Group, state::Agent};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[cfg(test)]
use oint_git::command::git;
#[cfg(test)]
use std::fs;

#[cfg(test)]
use oint_git::target_path;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workspace {
    pub mode: String,
    pub branch: String,
    pub base_commit: String,
    pub git_root: String,
}

fn create_in(project_path: &Path, data_dir: &Path, agent: &mut Agent) -> Result<(), String> {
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

pub(super) fn create(actor: &Actor, agent: &mut Agent) -> Result<(), String> {
    let project = PathBuf::from(&agent.cwd);
    create_in(&project, actor.store.data_dir(), agent)
}

fn validate_cleanup(data_dir: &Path, agent: &Agent) -> Result<Option<PathBuf>, String> {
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

fn cleanup_in(data_dir: &Path, agent: &Agent) -> Result<(), String> {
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

pub(super) fn cleanup(actor: &Actor, agent: &Agent) -> Result<(), String> {
    cleanup_in(actor.store.data_dir(), agent)
}

pub(super) fn validate_group_cleanup(actor: &Actor, group: &Group) -> Result<(), String> {
    for agent in &group.agents {
        validate_cleanup(actor.store.data_dir(), agent)?;
    }
    Ok(())
}

pub(super) fn cleanup_group(actor: &Actor, group: &Group) -> Result<(), String> {
    for agent in group.agents.iter().rev() {
        cleanup_in(actor.store.data_dir(), agent)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
