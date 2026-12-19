use super::*;

pub(crate) const MAX_IMAGE_BYTES: usize = 512 * 1024;

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_icons (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            icon TEXT NOT NULL CHECK(length(CAST(icon AS BLOB)) BETWEEN 1 AND 96)
        );",
    )?;
    Ok(())
}

pub(crate) fn is_legacy(icon: &str) -> bool {
    matches!(icon, "folder" | "code" | "terminal" | "git" | "briefcase")
}

pub(crate) fn validate(icon: &str) -> Result<()> {
    if is_legacy(icon)
        || matches!(
            icon,
            "oint" | "claude" | "codex" | "pi" | "antigravity" | "opencode"
        )
    {
        return Ok(());
    }
    if let Some(hash) = icon.strip_prefix("image:") {
        return validate_hash(hash);
    }
    Err(Error::InvalidInput("unsupported project icon".into()))
}

pub(crate) fn validate_image(connection: &Connection, icon: &str) -> Result<()> {
    let Some(hash) = icon.strip_prefix("image:") else {
        return Ok(());
    };
    let size: Option<i64> = connection
        .query_row("SELECT size FROM blobs WHERE hash = ?1", [hash], |row| {
            row.get(0)
        })
        .optional()?;
    match size {
        Some(size) if size > 0 && size <= MAX_IMAGE_BYTES as i64 => Ok(()),
        Some(_) => Err(Error::LimitExceeded("project image exceeds 512 KiB".into())),
        None => Err(Error::BlobMissing(hash.into())),
    }
}
