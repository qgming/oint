use crate::{
    command::{git, git_raw, worktree_git, worktree_git_raw},
    repo::{commit_with_fallback_identity, probe},
    status_diff::{DiffSummary, diff_summary_between, validate_ref_name},
    worktree::{WorktreeHandle, create_worktree, path_text, remove_worktree, target_path},
};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardIntegration {
    pub git_root: String,
    pub baseline_branch: String,
    pub baseline_commit: String,
    pub integration_branch: String,
    pub integration_worktree: String,
    pub integration_cwd: String,
    pub integration_dir_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MergeOutcome {
    NoChanges,
    Merged {
        commit: String,
        summary: DiffSummary,
    },
    Conflict {
        files: Vec<String>,
        details: String,
    },
}

fn short_id(id: &str) -> String {
    id.chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_lowercase()
}

pub fn board_integration_branch_name(board_id: &str) -> String {
    format!("oint/board-{}", short_id(board_id))
}

pub fn module_branch_name(board_id: &str, module_id: &str) -> String {
    format!("oint/b-{}/m-{}", short_id(board_id), short_id(module_id))
}

pub fn integration_dir_id(board_id: &str) -> String {
    format!("board-{}", short_id(board_id))
}

pub fn module_dir_id(board_id: &str, module_id: &str) -> String {
    format!("b-{}-m-{}", short_id(board_id), short_id(module_id))
}

/// Ensures a board has its own integration branch (`oint/board-<id>`) and dedicated
/// integration worktree under `<data_dir>/worktrees/board-<id>`, leaving the user's
/// primary working tree untouched.
pub fn ensure_board_integration(
    project_path: &Path,
    data_dir: &Path,
    board_id: &str,
) -> Result<BoardIntegration, String> {
    let info = probe(project_path)?;
    if !info.is_git_repo {
        return Err("当前项目目录尚未初始化 Git 仓库".into());
    }
    if info.unborn || info.head_commit.is_empty() {
        return Err("当前 Git 仓库还没有初始提交，无法创建看板集成分支".into());
    }
    let branch = board_integration_branch_name(board_id);
    let dir_id = integration_dir_id(board_id);
    let target = target_path(data_dir, &dir_id)?;
    let handle = if target.exists() {
        let resolved = target.canonicalize().map_err(|error| error.to_string())?;
        let cwd = if info.subproject_prefix.is_empty() {
            resolved.clone()
        } else {
            resolved
                .join(&info.subproject_prefix)
                .canonicalize()
                .map_err(|error| error.to_string())?
        };
        WorktreeHandle {
            worktree_path: path_text(&resolved)?,
            cwd: path_text(&cwd)?,
            branch: branch.clone(),
            base_commit: info.head_commit.clone(),
            git_root: info.git_root.clone(),
        }
    } else {
        create_worktree(project_path, data_dir, &dir_id, &branch, &info.head_commit)?
    };
    Ok(BoardIntegration {
        git_root: handle.git_root,
        baseline_branch: info.branch,
        baseline_commit: info.head_commit,
        integration_branch: handle.branch,
        integration_worktree: handle.worktree_path,
        integration_cwd: handle.cwd,
        integration_dir_id: dir_id,
    })
}

/// Creates a per-module worktree branched off the current tip of `integration_branch`.
pub fn create_module_worktree(
    project_path: &Path,
    data_dir: &Path,
    board_id: &str,
    module_id: &str,
    integration_branch: &str,
) -> Result<WorktreeHandle, String> {
    let branch = module_branch_name(board_id, module_id);
    let dir_id = module_dir_id(board_id, module_id);
    create_worktree(project_path, data_dir, &dir_id, &branch, integration_branch)
}

/// Stages and commits any uncommitted changes in a module worktree.
/// Returns `Ok(true)` if a new commit was created, `Ok(false)` if clean.
pub fn commit_worktree_changes(worktree_path: &Path, message: &str) -> Result<bool, String> {
    let dirty = git(
        worktree_path,
        &["status", "--porcelain=v1", "--untracked-files=all"],
    )?;
    if dirty.trim().is_empty() {
        return Ok(false);
    }
    worktree_git(worktree_path, &["add", "-A", "--", "."])?;
    commit_with_fallback_identity(worktree_path, &[], message)?;
    Ok(true)
}

/// Squash-merges `source_branch` into `integration_worktree` with a single clean commit.
pub fn squash_merge_into_integration(
    integration_worktree: &Path,
    source_branch: &str,
    commit_message: &str,
) -> Result<MergeOutcome, String> {
    validate_ref_name(source_branch)?;
    let before = git(integration_worktree, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned();
    let merge = worktree_git_raw(
        integration_worktree,
        &["merge", "--squash", "--no-commit", source_branch],
    )?;
    if !merge.success {
        let conflict_out = git_raw(
            integration_worktree,
            &["diff", "--name-only", "--diff-filter=U"],
        )?;
        let files: Vec<String> = conflict_out
            .stdout
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        let details = if merge.stderr.trim().is_empty() {
            merge.stdout.trim().to_owned()
        } else {
            merge.stderr.trim().to_owned()
        };
        if !files.is_empty() || details.contains("CONFLICT") {
            return Ok(MergeOutcome::Conflict { files, details });
        }
        return Err(format!("阶段合并失败：{details}"));
    }

    let staged = git(integration_worktree, &["diff", "--cached", "--name-only"])?;
    if staged.trim().is_empty() {
        return Ok(MergeOutcome::NoChanges);
    }
    commit_with_fallback_identity(integration_worktree, &[], commit_message)?;
    let after = git(integration_worktree, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned();
    let summary = diff_summary_between(integration_worktree, &before, &after)?;
    Ok(MergeOutcome::Merged {
        commit: after,
        summary,
    })
}

/// Resets an in-progress conflicted squash merge in the integration worktree cleanly.
pub fn abort_integration_merge(integration_worktree: &Path) -> Result<(), String> {
    let _ = worktree_git_raw(integration_worktree, &["merge", "--abort"]);
    worktree_git(integration_worktree, &["reset", "--hard", "HEAD"])?;
    worktree_git(integration_worktree, &["clean", "-fd"])?;
    Ok(())
}

/// Creates a lightweight internal stage snapshot ref (`refs/oint/boards/<id>/stage-<n>`).
pub fn record_stage_snapshot(
    git_root: &Path,
    board_id: &str,
    stage_index: u32,
    commit: &str,
) -> Result<String, String> {
    validate_ref_name(commit)?;
    let ref_name = format!(
        "refs/oint/boards/{}/stage-{}",
        short_id(board_id),
        stage_index
    );
    git(git_root, &["update-ref", &ref_name, commit])?;
    Ok(ref_name)
}

/// Merges the board's integration branch back into the user's primary repository.
pub fn merge_board_into_baseline(
    project_path: &Path,
    integration_branch: &str,
    squash: bool,
    commit_message: &str,
) -> Result<MergeOutcome, String> {
    validate_ref_name(integration_branch)?;
    let info = probe(project_path)?;
    if !info.is_git_repo || info.unborn {
        return Err("主仓库状态无效，无法合入看板分支".into());
    }
    let root = Path::new(&info.git_root);
    let dirty = git(root, &["status", "--porcelain=v1", "--untracked-files=no"])?;
    if !dirty.trim().is_empty() {
        return Err("主工作区有未提交的修改，请先提交或暂存后再合入看板改动".into());
    }
    if squash {
        squash_merge_into_integration(root, integration_branch, commit_message)
    } else {
        let before = git(root, &["rev-parse", "--verify", "HEAD"])?
            .trim()
            .to_owned();
        let merge = worktree_git_raw(
            root,
            &["merge", "--no-ff", "-m", commit_message, integration_branch],
        )?;
        if !merge.success {
            let conflict_out = git_raw(root, &["diff", "--name-only", "--diff-filter=U"])?;
            let files: Vec<String> = conflict_out
                .stdout
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect();
            let details = if merge.stderr.trim().is_empty() {
                merge.stdout.trim().to_owned()
            } else {
                merge.stderr.trim().to_owned()
            };
            return Ok(MergeOutcome::Conflict { files, details });
        }
        let after = git(root, &["rev-parse", "--verify", "HEAD"])?
            .trim()
            .to_owned();
        if before == after {
            return Ok(MergeOutcome::NoChanges);
        }
        let summary = diff_summary_between(root, &before, &after)?;
        Ok(MergeOutcome::Merged {
            commit: after,
            summary,
        })
    }
}

/// Safely removes a module worktree after it has been merged into the integration branch.
pub fn cleanup_module_worktree(
    data_dir: &Path,
    board_id: &str,
    module_id: &str,
    handle: &WorktreeHandle,
    delete_branch: bool,
) -> Result<(), String> {
    let dir_id = module_dir_id(board_id, module_id);
    remove_worktree(
        data_dir,
        &dir_id,
        &handle.branch,
        &handle.base_commit,
        &handle.cwd,
        &handle.git_root,
        module_id,
        delete_branch,
    )
}

/// Cleans up the board's integration worktree (and optionally deletes its integration branch).
pub fn cleanup_board_integration(
    data_dir: &Path,
    integration: &BoardIntegration,
    delete_branch: bool,
) -> Result<(), String> {
    remove_worktree(
        data_dir,
        &integration.integration_dir_id,
        &integration.integration_branch,
        &integration.baseline_commit,
        &integration.integration_cwd,
        &integration.git_root,
        "看板集成工作区",
        delete_branch,
    )
}
