use crate::{ChangeFile, GitBranchItem, GitBranchesView, GitOverview, command::git, parse};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_UNTRACKED_PATCH_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummary {
    pub files_changed: u32,
    pub added: u32,
    pub removed: u32,
    pub files: Vec<String>,
}

pub(crate) fn status(root: &Path) -> Result<GitOverview, String> {
    let prefix = git(root, &["rev-parse", "--show-prefix"])?;
    let raw = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "-b",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "--",
            ".",
        ],
    )?;
    parse::status(&raw, prefix.trim_end_matches(['\r', '\n']))
}

fn diff(root: &Path, mode: &str, paths: &[&str]) -> Result<String, String> {
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--relative",
        "--ignore-submodules=all",
    ];
    match mode {
        "combined" => args.push("HEAD"),
        "staged" => args.push("--cached"),
        "changes" => (),
        _ => return Err("差异范围无效".into()),
    }
    if paths.is_empty() {
        args.extend(["--numstat", "-z", "--", "."]);
    } else {
        args.push("--");
        args.extend_from_slice(paths);
    }
    git(root, &args)
}

pub fn overview(root: PathBuf) -> Result<GitOverview, String> {
    let mut result = status(&root)?;
    if result.files.is_empty() {
        return Ok(result);
    }
    let mut staged = parse::stats(&diff(&root, "staged", &[])?)?;
    let mut changes = parse::stats(&diff(&root, "changes", &[])?)?;
    let mut combined = if result.unborn {
        Default::default()
    } else {
        parse::stats(&diff(&root, "combined", &[])?)?
    };
    for file in &mut result.files {
        file.staged = staged.remove(&file.path);
        file.changes = changes.remove(&file.path);
        file.combined = combined.remove(&file.path);
        if result.unborn && file.worktree == " " {
            file.combined = file.staged.clone();
        }
    }
    Ok(result)
}

pub(crate) fn validate_path(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.len() > 4096
        || path.contains('\0')
        || !Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("项目相对路径无效".into());
    }
    Ok(())
}

fn selected(root: &Path, path: &str) -> Result<(ChangeFile, bool), String> {
    validate_path(path)?;
    let snapshot = status(root)?;
    let file = snapshot
        .files
        .into_iter()
        .find(|item| item.path == path)
        .ok_or("文件状态已更改，请刷新列表。")?;
    Ok((file, snapshot.unborn))
}

fn read_untracked_text(root: &Path, relative: &str) -> Result<String, String> {
    let base = root
        .canonicalize()
        .map_err(|error| format!("无法打开项目目录：{error}"))?;
    let target = base.join(relative);
    let resolved = target
        .canonicalize()
        .map_err(|error| format!("无法读取文件：{error}"))?;
    if !resolved.starts_with(&base) {
        return Err("项目相对路径无效".into());
    }
    let file = File::open(&resolved).map_err(|error| format!("无法读取文件：{error}"))?;
    let mut bytes = Vec::new();
    file.take((MAX_UNTRACKED_PATCH_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法读取文件：{error}"))?;
    if bytes.len() > MAX_UNTRACKED_PATCH_BYTES {
        return Err("未跟踪文件超过 256 KiB，请在文件面板预览。".into());
    }
    if bytes.contains(&0) {
        return Err("二进制文件无法显示文本差异。".into());
    }
    String::from_utf8(bytes).map_err(|_| "二进制文件无法显示文本差异。".into())
}

pub fn patch(root: PathBuf, path: String, mode: String) -> Result<String, String> {
    let (file, unborn) = selected(&root, &path)?;
    if file.conflicted {
        return Err("请先在项目中解决合并冲突。".into());
    }
    if file.index == "?" && matches!(mode.as_str(), "changes" | "combined") {
        let text = read_untracked_text(&root, &path)?;
        if text.is_empty() {
            return Ok(String::new());
        }
        let mut patch = format!(
            "--- /dev/null\n+++ b/{}\n@@ -0,0 +1,{} @@\n",
            file.path.replace(['\r', '\n'], " "),
            text.lines().count()
        );
        for line in text.lines() {
            patch.push('+');
            patch.push_str(line);
            patch.push('\n');
        }
        return Ok(patch);
    }
    let mut paths = vec![path.as_str()];
    if !file.old_path.is_empty() && mode != "changes" {
        paths.push(&file.old_path);
    }
    if unborn && mode == "combined" {
        let staged = diff(&root, "staged", &paths)?;
        let changes = diff(&root, "changes", &paths)?;
        return Ok(staged + &changes);
    }
    diff(&root, &mode, &paths)
}

pub fn stage(root: PathBuf, path: String, value: bool) -> Result<GitOverview, String> {
    let (file, unborn) = selected(&root, &path)?;
    if file.conflicted {
        return Err("请先在项目中解决合并冲突。".into());
    }
    let mut args = if value {
        if file.worktree == " " {
            return Err("工作区文件状态已更改，请刷新。".into());
        }
        vec!["add", "--"]
    } else {
        if matches!(file.index.as_str(), " " | "?") {
            return Err("暂存区文件状态已更改，请刷新。".into());
        }
        if unborn {
            vec!["rm", "--cached", "--"]
        } else {
            vec!["restore", "--staged", "--"]
        }
    };
    args.push(&file.path);
    if !file.old_path.is_empty()
        && ((!value && file.index == "R") || (value && file.worktree == "R"))
    {
        args.push(&file.old_path);
    }
    git(&root, &args)?;
    overview(root).map_err(|error| format!("已更新暂存区，刷新失败。{error}"))
}

pub fn stage_all(root: PathBuf, value: bool) -> Result<GitOverview, String> {
    let snapshot = status(&root)?;
    if value {
        git(&root, &["add", "-A", "--", "."])?;
    } else if snapshot.unborn {
        git(&root, &["rm", "-r", "--cached", "--", "."])?;
    } else {
        git(&root, &["restore", "--staged", "--", "."])?;
    }
    overview(root)
}

pub fn commit(root: PathBuf, message: String, amend: bool) -> Result<GitOverview, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() || trimmed.len() > 32 * 1024 {
        return Err("提交信息不能为空且不能超过 32 KiB".into());
    }
    let mut args = vec!["commit"];
    if amend {
        args.push("--amend");
    }
    args.push("-m");
    args.push(trimmed);
    git(&root, &args)?;
    overview(root)
}

pub fn branches(root: PathBuf) -> Result<GitBranchesView, String> {
    let raw = git(
        &root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%09%(refname:short)%09%(HEAD)%09%(upstream:short)%09%(committerdate:unix)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    let mut local = Vec::new();
    let mut remote = Vec::new();
    let mut tags = Vec::new();
    for line in raw.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 5 {
            continue;
        }
        let full = parts[0];
        let name = parts[1].to_owned();
        if name.is_empty() || name.ends_with("/HEAD") {
            continue;
        }
        let current = parts[2].trim() == "*";
        let upstream = parts[3].trim().to_owned();
        let updated_at = parts[4].trim().parse::<i64>().unwrap_or(0) * 1000;
        if full.starts_with("refs/heads/") {
            local.push(GitBranchItem {
                name,
                kind: "local".into(),
                current,
                upstream,
                updated_at,
            });
        } else if full.starts_with("refs/remotes/") {
            remote.push(GitBranchItem {
                name,
                kind: "remote".into(),
                current: false,
                upstream: String::new(),
                updated_at,
            });
        } else if full.starts_with("refs/tags/") {
            tags.push(GitBranchItem {
                name,
                kind: "tag".into(),
                current: false,
                upstream: String::new(),
                updated_at,
            });
        }
    }
    Ok(GitBranchesView {
        local,
        remote,
        tags,
    })
}

pub(crate) fn validate_ref_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 256
        || name.starts_with('-')
        || name.chars().any(char::is_control)
        || name.contains("..")
    {
        return Err("无效的 Git 分支或标签名称".into());
    }
    Ok(())
}

pub fn checkout(root: PathBuf, name: String, kind: String) -> Result<GitOverview, String> {
    validate_ref_name(&name)?;
    match kind.as_str() {
        "local" => {
            git(&root, &["checkout", &name])?;
        }
        "remote" => {
            git(&root, &["checkout", "--track", &name])
                .or_else(|_| git(&root, &["checkout", "--detach", &name]))?;
        }
        "tag" => {
            git(&root, &["checkout", "--detach", &name])?;
        }
        _ => return Err("不支持的 Git 引用类型".into()),
    }
    overview(root)
}

pub fn create_branch(root: PathBuf, name: String) -> Result<GitOverview, String> {
    validate_ref_name(&name)?;
    git(&root, &["checkout", "-b", &name])?;
    overview(root)
}

pub fn sync(root: PathBuf, action: String) -> Result<GitOverview, String> {
    match action.as_str() {
        "fetch" => {
            git(&root, &["fetch", "--prune"])?;
        }
        "pull" => {
            git(&root, &["pull", "--ff-only"])?;
        }
        "push" => {
            git(&root, &["push"])?;
        }
        _ => return Err("不支持的 Git 同步操作".into()),
    }
    overview(root)
}

/// Computes diff summary (`files_changed`, `added`, `removed`, file list) between `base_ref` and `target_ref`.
pub fn diff_summary_between(
    root: &Path,
    base_ref: &str,
    target_ref: &str,
) -> Result<DiffSummary, String> {
    validate_ref_name(base_ref)?;
    validate_ref_name(target_ref)?;
    let range = format!("{base_ref}..{target_ref}");
    let raw = git(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--ignore-submodules=all",
            "--numstat",
            "-z",
            &range,
        ],
    )?;
    let map = parse::stats(&raw)?;
    let mut files: Vec<String> = map.keys().cloned().collect();
    files.sort();
    let mut added = 0u32;
    let mut removed = 0u32;
    for stat in map.values() {
        added = added.saturating_add(stat.added);
        removed = removed.saturating_add(stat.removed);
    }
    Ok(DiffSummary {
        files_changed: files.len() as u32,
        added,
        removed,
        files,
    })
}

/// Computes diff summary of working tree + index relative to `base_ref` (or HEAD).
pub fn worktree_diff_summary(worktree_path: &Path, base_ref: &str) -> Result<DiffSummary, String> {
    validate_ref_name(base_ref)?;
    let raw = git(
        worktree_path,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--ignore-submodules=all",
            "--numstat",
            "-z",
            base_ref,
        ],
    )?;
    let mut map = parse::stats(&raw)?;
    // Also count untracked files so live cards reflect newly created files.
    let untracked = git(
        worktree_path,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    for path in untracked.split_terminator('\0') {
        if !path.is_empty() && !map.contains_key(path) {
            map.insert(
                path.to_owned(),
                crate::ChangeStats {
                    added: 0,
                    removed: 0,
                    binary: false,
                },
            );
        }
    }
    let mut files: Vec<String> = map.keys().cloned().collect();
    files.sort();
    let mut added = 0u32;
    let mut removed = 0u32;
    for stat in map.values() {
        added = added.saturating_add(stat.added);
        removed = removed.saturating_add(stat.removed);
    }
    Ok(DiffSummary {
        files_changed: files.len() as u32,
        added,
        removed,
        files,
    })
}
