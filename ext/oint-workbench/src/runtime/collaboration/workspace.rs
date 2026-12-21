use super::{Actor, Group, state::Agent};
use crate::git::command::git;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

mod paths;
use paths::{path_text, target_path};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workspace {
    pub mode: String,
    pub branch: String,
    pub base_commit: String,
    pub git_root: String,
}

fn worktree_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let null = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let mut parameters = vec!["-c", null, "-c", "submodule.recurse=false"];
    parameters.extend_from_slice(args);
    git(root, &parameters)
}

fn create_in(project_path: &Path, data_dir: &Path, agent: &mut Agent) -> Result<(), String> {
    let project = project_path
        .canonicalize()
        .map_err(|error| format!("无法打开子智能体工作目录：{error}"))?;
    let root = git(&project, &["rev-parse", "--show-toplevel"])?;
    let root = Path::new(root.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let prefix = project
        .strip_prefix(&root)
        .map_err(|_| "项目目录不在 Git 仓库中")?;
    let base = git(&project, &["rev-parse", "--verify", "HEAD"])?;
    let base = base.trim().to_owned();
    if !matches!(base.len(), 40 | 64) || !base.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Git 未返回有效的 HEAD 提交，无法创建 worktree".into());
    }
    if !prefix.as_os_str().is_empty() {
        let directory = prefix
            .to_str()
            .ok_or("项目路径不是有效 UTF-8 文本")?
            .replace('\\', "/");
        if !git(&root, &["cat-file", "-t", &format!("{base}:{directory}")])
            .is_ok_and(|kind| kind.trim() == "tree")
        {
            return Err(
                "项目子目录未包含在 Git HEAD 中，无法创建隔离 worktree；请先提交项目目录".into(),
            );
        }
    }
    let target = target_path(data_dir, &agent.id)?;
    fs::create_dir_all(target.parent().ok_or("worktree 根目录无效")?)
        .map_err(|error| format!("无法创建 worktree 根目录：{error}"))?;
    let target = target_path(data_dir, &agent.id)?;
    if fs::symlink_metadata(&target).is_ok() {
        return Err("worktree 目录已存在，不会覆盖已有内容".into());
    }
    let branch = format!("oint/agent-{}", agent.id);
    let target_text = path_text(&target)?;
    worktree_git(
        &root,
        &["worktree", "add", "-b", &branch, &target_text, &base],
    )
    .map_err(|error| format!("创建 worktree 结果未确认，不会自动重试。{error}"))?;
    let cwd = target
        .join(prefix)
        .canonicalize()
        .map_err(|error| format!("worktree 未包含项目目录：{error}"))?;
    let resolved = target.canonicalize().map_err(|error| error.to_string())?;
    if !cwd.starts_with(&resolved)
        || !resolved.starts_with(target.parent().ok_or("worktree 根目录无效")?)
    {
        return Err("worktree 路径不在预期目录内".into());
    }
    agent.cwd = path_text(&cwd)?;
    agent.workspace = Some(Workspace {
        mode: "worktree".into(),
        branch,
        base_commit: base,
        git_root: path_text(&root)?,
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
    let target = target_path(data_dir, &agent.id)?;
    if fs::symlink_metadata(&target)
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(None);
    }
    let resolved = target.canonicalize().map_err(|error| error.to_string())?;
    if resolved != target
        || !Path::new(&agent.cwd)
            .canonicalize()
            .is_ok_and(|cwd| cwd.starts_with(&target))
    {
        return Err("worktree 目录已被替换，不会执行清理".into());
    }
    let branch = git(&target, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    if branch.trim() != workspace.branch {
        return Err("worktree 分支已改变，请手动管理该目录".into());
    }
    let changes = git(
        &target,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    if !changes.is_empty() {
        return Err(format!(
            "子智能体 {} 的 worktree 含有未提交更改，请先保存或提交；不会强制删除",
            agent.name
        ));
    }
    let root = Path::new(&workspace.git_root)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let common = git(
        &target,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let expected = git(
        &root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let common = Path::new(common.trim())
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let expected = Path::new(expected.trim())
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if common != expected {
        return Err("worktree 不属于原 Git 仓库，不会执行清理".into());
    }
    Ok(Some(target))
}

fn cleanup_in(data_dir: &Path, agent: &Agent) -> Result<(), String> {
    let Some(target) = validate_cleanup(data_dir, agent)? else {
        return Ok(());
    };
    let workspace = agent.workspace.as_ref().ok_or("worktree 状态缺失")?;
    let root = Path::new(&workspace.git_root);
    worktree_git(root, &["worktree", "remove", &path_text(&target)?])?;
    let commit = git(root, &["rev-parse", "--verify", &workspace.branch])?;
    if commit.trim() == workspace.base_commit {
        worktree_git(root, &["branch", "-d", &workspace.branch])?;
    }
    Ok(())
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
