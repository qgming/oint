use crate::{
    command::{git, git_raw, worktree_git},
    worktree::path_text,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoProbe {
    pub is_git_repo: bool,
    pub unborn: bool,
    pub git_root: String,
    pub branch: String,
    pub head_commit: String,
    pub subproject_prefix: String,
}

pub fn probe(project_path: &Path) -> Result<RepoProbe, String> {
    let project = project_path
        .canonicalize()
        .map_err(|error| format!("无法打开项目目录：{error}"))?;
    let top = git_raw(&project, &["rev-parse", "--show-toplevel"])?;
    if !top.success {
        return Ok(RepoProbe::default());
    }
    let root = Path::new(top.stdout.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let prefix = project
        .strip_prefix(&root)
        .map_err(|_| "项目目录不在 Git 仓库中")?;
    let subproject_prefix = prefix
        .to_str()
        .ok_or("项目路径不是有效 UTF-8 文本")?
        .replace('\\', "/");

    let head = git_raw(&project, &["rev-parse", "--verify", "HEAD"])?;
    let unborn = !head.success;
    let head_commit = if unborn {
        String::new()
    } else {
        head.stdout.trim().to_owned()
    };
    let branch_raw = git_raw(&project, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let branch = if branch_raw.success {
        branch_raw.stdout.trim().to_owned()
    } else if unborn {
        String::new()
    } else {
        "HEAD".into()
    };
    Ok(RepoProbe {
        is_git_repo: true,
        unborn,
        git_root: path_text(&root)?,
        branch,
        head_commit,
        subproject_prefix,
    })
}

pub(crate) fn commit_with_fallback_identity(
    root: &Path,
    extra_args: &[&str],
    message: &str,
) -> Result<String, String> {
    let has_name = git_raw(root, &["config", "--get", "user.name"])
        .is_ok_and(|out| out.success && !out.stdout.trim().is_empty());
    let has_email = git_raw(root, &["config", "--get", "user.email"])
        .is_ok_and(|out| out.success && !out.stdout.trim().is_empty());
    let mut args = Vec::new();
    if !has_name {
        args.extend(["-c", "user.name=Oint"]);
    }
    if !has_email {
        args.extend(["-c", "user.email=oint@local"]);
    }
    args.push("commit");
    args.extend_from_slice(extra_args);
    args.extend(["-m", message]);
    worktree_git(root, &args)
}

/// Initializes a Git repository at `project_path` if needed, and optionally ensures
/// an initial commit exists so `git worktree add` works immediately.
pub fn init_repository(
    project_path: &Path,
    create_initial_commit: bool,
) -> Result<RepoProbe, String> {
    let project = project_path
        .canonicalize()
        .map_err(|error| format!("无法打开项目目录：{error}"))?;
    let status = probe(&project)?;
    if !status.is_git_repo {
        git(&project, &["init", "--quiet"])?;
    }
    let after_init = probe(&project)?;
    if after_init.unborn && create_initial_commit {
        let has_files = !git(
            &project,
            &["status", "--porcelain=v1", "--untracked-files=all"],
        )?
        .trim()
        .is_empty();
        if has_files {
            worktree_git(&project, &["add", "-A", "--", "."])?;
            commit_with_fallback_identity(&project, &[], "chore: initial commit")?;
        } else {
            commit_with_fallback_identity(&project, &["--allow-empty"], "chore: initial commit")?;
        }
    }
    probe(&project)
}
