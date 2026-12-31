use crate::{ChangeFile, ChangeStats, GitOverview, branch};
use std::collections::HashMap;

pub(crate) const MAX_FILES: usize = 500;

pub(crate) fn status(raw: &str, prefix: &str) -> Result<GitOverview, String> {
    let mut records = raw.split_terminator('\0');
    let header = records
        .next()
        .and_then(|line| line.strip_prefix("## "))
        .ok_or("无法识别 Git 状态")?;
    let mut overview = branch::parse(header)?;
    while let Some(record) = records.next() {
        let flags = record
            .get(..2)
            .filter(|part| part.is_ascii())
            .ok_or("无效的 Git 状态码")?;
        let relative = record.get(3..).ok_or("无效的 Git 路径")?;
        let old = if flags.contains(['R', 'C']) {
            records
                .next()
                .ok_or("缺少原始 Git 路径")?
                .strip_prefix(prefix)
                .unwrap_or_default()
        } else {
            ""
        };
        let Some(path) = relative.strip_prefix(prefix) else {
            continue;
        };
        if overview.files.len() == MAX_FILES {
            overview.truncated = true;
            break;
        }
        let (index, worktree) = flags.split_at(1);
        overview.files.push(ChangeFile {
            path: path.into(),
            old_path: old.into(),
            index: index.into(),
            worktree: worktree.into(),
            conflicted: matches!(flags, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU"),
            staged: None,
            changes: None,
            combined: None,
        });
    }
    Ok(overview)
}

pub(crate) fn stats(raw: &str) -> Result<HashMap<String, ChangeStats>, String> {
    let mut result = HashMap::new();
    let mut records = raw.split_terminator('\0');
    while let Some(record) = records.next() {
        let mut parts = record.splitn(3, '\t');
        let added = parts.next().ok_or("缺少新增行数")?;
        let removed = parts.next().ok_or("缺少删除行数")?;
        let mut path = parts.next().ok_or("缺少差异路径")?;
        if path.is_empty() {
            records.next().ok_or("缺少重命名前的路径")?;
            path = records.next().ok_or("缺少重命名后的路径")?;
        }
        let binary = added == "-" || removed == "-";
        let count = |value: &str| {
            if binary {
                Ok(0)
            } else {
                value.parse::<u32>().map_err(|_| "无效的差异行数")
            }
        };
        result.insert(
            path.to_owned(),
            ChangeStats {
                added: count(added)?,
                removed: count(removed)?,
                binary,
            },
        );
    }
    Ok(result)
}
