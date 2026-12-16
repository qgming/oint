mod branch;
pub(crate) mod command;
mod parse;
#[cfg(test)]
mod tests;

use command::git;
use nsh_core::prelude::*;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, JsObject)]
pub struct ChangeStats {
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
}

#[derive(Clone, Debug, JsObject)]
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

#[derive(Clone, Debug, JsObject)]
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

fn status(root: &Path) -> Result<GitOverview, String> {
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

fn selected(root: &Path, path: &str) -> Result<(ChangeFile, bool), String> {
    if path.is_empty()
        || path.len() > 4096
        || path.contains('\0')
        || !Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("项目相对路径无效".into());
    }
    let snapshot = status(root)?;
    let file = snapshot
        .files
        .into_iter()
        .find(|item| item.path == path)
        .ok_or("文件状态已更改，请刷新列表。")?;
    Ok((file, snapshot.unborn))
}

pub fn patch(root: PathBuf, path: String, mode: String) -> Result<String, String> {
    let (file, unborn) = selected(&root, &path)?;
    if file.conflicted {
        return Err("请先在项目中解决合并冲突。".into());
    }
    if file.index == "?" && matches!(mode.as_str(), "changes" | "combined") {
        let preview = crate::files::read_file(root, path)?;
        if preview.kind != "text" {
            return Err("二进制文件无法显示文本差异。".into());
        }
        if preview.truncated {
            return Err("未跟踪文件超过 256 KiB，请在文件面板预览。".into());
        }
        if preview.text.is_empty() {
            return Ok(String::new());
        }
        let mut patch = format!(
            "--- /dev/null\n+++ b/{}\n@@ -0,0 +1,{} @@\n",
            file.path.replace(['\r', '\n'], " "),
            preview.text.lines().count()
        );
        for line in preview.text.lines() {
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
