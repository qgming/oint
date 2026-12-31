use crate::{
    command::{git, worktree_git},
    status_diff::validate_ref_name,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeHandle {
    pub worktree_path: String,
    pub cwd: String,
    pub branch: String,
    pub base_commit: String,
    pub git_root: String,
}

fn valid_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn valid_slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 96
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        && !value.starts_with('-')
}

pub fn target_path(data_dir: &Path, child: &str) -> Result<PathBuf, String> {
    if !data_dir.is_absolute() || !(valid_uuid(child) || valid_slug(child)) {
        return Err("worktree 标识或数据目录无效".into());
    }
    let data = data_dir
        .canonicalize()
        .map_err(|error| format!("无法打开工作台数据目录：{error}"))?;
    let root = data.join("worktrees");
    match fs::symlink_metadata(&root) {
        Ok(_) if root.canonicalize().map_err(|error| error.to_string())? != root => {
            return Err("worktree 根目录已被替换，不能操作该目录".into());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法打开 worktree 根目录：{error}")),
        _ => {}
    }
    let target = root.join(child);
    if target.parent() != Some(root.as_path()) || !target.starts_with(&data) {
        return Err("worktree 目录必须位于工作台数据目录中".into());
    }
    Ok(target)
}

pub fn path_text(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or("worktree 路径不是有效的 UTF-8 文本")?;
    if cfg!(windows)
        && let Some(unc) = text.strip_prefix(r"\\?\UNC\")
    {
        return Ok(format!(r"\\{unc}"));
    }
    Ok(text
        .strip_prefix(r"\\?\")
        .filter(|path| Path::new(path).is_absolute())
        .unwrap_or(text)
        .to_owned())
}

pub fn create_worktree(
    project_path: &Path,
    data_dir: &Path,
    dir_id: &str,
    branch: &str,
    base_ref: &str,
) -> Result<WorktreeHandle, String> {
    validate_ref_name(branch)?;
    validate_ref_name(base_ref)?;
    let project = project_path
        .canonicalize()
        .map_err(|error| format!("无法打开工作目录：{error}"))?;
    let root = git(&project, &["rev-parse", "--show-toplevel"])?;
    let root = Path::new(root.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let prefix = project
        .strip_prefix(&root)
        .map_err(|_| "项目目录不在 Git 仓库中")?;
    let base = git(&root, &["rev-parse", "--verify", base_ref])?;
    let base = base.trim().to_owned();
    if !matches!(base.len(), 40 | 64) || !base.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Git 未返回有效的基线提交，无法创建 worktree".into());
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
                "项目子目录未包含在 Git 提交中，无法创建隔离 worktree；请先提交项目目录".into(),
            );
        }
    }
    let target = target_path(data_dir, dir_id)?;
    fs::create_dir_all(target.parent().ok_or("worktree 根目录无效")?)
        .map_err(|error| format!("无法创建 worktree 根目录：{error}"))?;
    let target = target_path(data_dir, dir_id)?;
    if fs::symlink_metadata(&target).is_ok() {
        return Err("worktree 目录已存在，不会覆盖已有内容".into());
    }
    let target_text = path_text(&target)?;
    worktree_git(
        &root,
        &["worktree", "add", "-b", branch, &target_text, &base],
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
    Ok(WorktreeHandle {
        worktree_path: path_text(&resolved)?,
        cwd: path_text(&cwd)?,
        branch: branch.to_owned(),
        base_commit: base,
        git_root: path_text(&root)?,
    })
}

pub(crate) fn validate_identity(
    data_dir: &Path,
    dir_id: &str,
    expected_branch: &str,
    cwd: &str,
    git_root: &str,
) -> Result<Option<PathBuf>, String> {
    let target = target_path(data_dir, dir_id)?;
    if fs::symlink_metadata(&target)
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(None);
    }
    let resolved = target.canonicalize().map_err(|error| error.to_string())?;
    if resolved != target
        || !Path::new(cwd)
            .canonicalize()
            .is_ok_and(|path| path.starts_with(&target))
    {
        return Err("worktree 目录已被替换，不会执行清理".into());
    }
    let branch = git(&target, &["symbolic-ref", "--quiet", "HEAD"])?;
    if branch.trim() != format!("refs/heads/{expected_branch}") {
        return Err("worktree 分支已改变，请手动管理该目录".into());
    }
    let root = Path::new(git_root)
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

pub fn validate_cleanup(
    data_dir: &Path,
    dir_id: &str,
    expected_branch: &str,
    cwd: &str,
    git_root: &str,
    label: &str,
) -> Result<Option<PathBuf>, String> {
    let Some(target) = validate_identity(data_dir, dir_id, expected_branch, cwd, git_root)? else {
        return Ok(None);
    };
    let changes = git(
        &target,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    if !changes.is_empty() {
        return Err(format!(
            "{label} 的 worktree 含有未提交更改，请先保存或提交；不会强制删除"
        ));
    }
    Ok(Some(target))
}

#[allow(clippy::too_many_arguments)]
pub fn remove_worktree(
    data_dir: &Path,
    dir_id: &str,
    branch: &str,
    base_commit: &str,
    cwd: &str,
    git_root: &str,
    label: &str,
    delete_branch: bool,
) -> Result<(), String> {
    let Some(target) = validate_cleanup(data_dir, dir_id, branch, cwd, git_root, label)? else {
        return Ok(());
    };
    let root = Path::new(git_root);
    worktree_git(root, &["worktree", "remove", &path_text(&target)?])?;
    if delete_branch {
        let _ = worktree_git(root, &["branch", "-D", branch]);
    } else if let Ok(commit) = git(root, &["rev-parse", "--verify", branch])
        && commit.trim() == base_commit
    {
        worktree_git(root, &["branch", "-d", branch])?;
    }
    Ok(())
}
