use super::GitOverview;

pub(super) fn parse(header: &str) -> Result<GitOverview, String> {
    let initial = header
        .strip_prefix("No commits yet on ")
        .or_else(|| header.strip_prefix("Initial commit on "));
    let source = initial.unwrap_or(header);
    let (reference, tracking) = match source.rsplit_once(" [") {
        Some((reference, tracking)) => (
            reference,
            tracking
                .strip_suffix("]")
                .ok_or("无法识别 Git 分支同步状态")?,
        ),
        None => (source, ""),
    };
    let (name, upstream) = reference.split_once("...").unwrap_or((reference, ""));
    let detached = name == "HEAD (no branch)" || name == "(no branch)";
    if name.is_empty() {
        return Err("Git 分支名称为空".into());
    }
    let mut result = GitOverview {
        branch: if detached { "HEAD" } else { name }.into(),
        upstream: upstream.into(),
        ahead: 0,
        behind: 0,
        detached,
        unborn: initial.is_some(),
        truncated: false,
        files: Vec::new(),
    };
    for value in tracking.split(", ").filter(|value| !value.is_empty()) {
        if let Some(count) = value.strip_prefix("ahead ") {
            result.ahead = count.parse().map_err(|_| "无效的 Git 领先提交数量")?;
        } else if let Some(count) = value.strip_prefix("behind ") {
            result.behind = count.parse().map_err(|_| "无效的 Git 落后提交数量")?;
        } else if value != "gone" {
            return Err("无法识别 Git 分支同步状态".into());
        }
    }
    Ok(result)
}
