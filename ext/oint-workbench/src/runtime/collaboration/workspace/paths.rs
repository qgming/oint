use std::{
    fs,
    path::{Path, PathBuf},
};

fn identifier(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

pub(super) fn target_path(data: &Path, child: &str) -> Result<PathBuf, String> {
    if !data.is_absolute() || !identifier(child) {
        return Err("worktree 标识或数据目录无效".into());
    }
    let data = data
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

pub(super) fn path_text(path: &Path) -> Result<String, String> {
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
