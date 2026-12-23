use super::*;

pub const DEFAULT_INDEX_MAX_FILE_BYTES: u64 = 512 * 1024;
pub const MIN_INDEX_MAX_FILE_BYTES: u64 = 16 * 1024;
pub const MAX_INDEX_MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_EXTRA_IGNORES: usize = 64;
const MAX_IGNORE_PATTERN_LEN: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectIndexConfigRecord {
    pub project_id: String,
    pub enabled: bool,
    pub auto_sync: bool,
    pub extra_ignores: Vec<String>,
    pub max_file_bytes: u64,
    pub updated_at: i64,
}

impl ProjectIndexConfigRecord {
    pub fn default_for(project_id: impl Into<String>) -> Self {
        Self {
            project_id: project_id.into(),
            enabled: true,
            auto_sync: true,
            extra_ignores: Vec::new(),
            max_file_bytes: DEFAULT_INDEX_MAX_FILE_BYTES,
            updated_at: 0,
        }
    }
}

pub(super) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_index_configs (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            enabled INTEGER NOT NULL DEFAULT 1,
            auto_sync INTEGER NOT NULL DEFAULT 1,
            extra_ignores TEXT NOT NULL DEFAULT '',
            max_file_bytes INTEGER NOT NULL DEFAULT 524288,
            updated_at INTEGER NOT NULL DEFAULT 0
        );",
    )?;
    Ok(())
}

fn encode_ignores(patterns: &[String]) -> Result<String> {
    if patterns.len() > MAX_EXTRA_IGNORES {
        return Err(Error::LimitExceeded(format!(
            "extra ignore patterns exceed {MAX_EXTRA_IGNORES}"
        )));
    }
    let mut cleaned = Vec::with_capacity(patterns.len());
    for raw in patterns {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > MAX_IGNORE_PATTERN_LEN {
            return Err(Error::InvalidInput(format!(
                "ignore pattern exceeds {MAX_IGNORE_PATTERN_LEN} bytes"
            )));
        }
        if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains('\0') {
            return Err(Error::InvalidInput(
                "ignore pattern cannot contain control characters".into(),
            ));
        }
        cleaned.push(trimmed.to_owned());
    }
    Ok(cleaned.join("\n"))
}

fn decode_ignores(raw: &str) -> Vec<String> {
    raw.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

impl Workbench {
    pub fn project_index_config(&self, project_id: &str) -> Result<ProjectIndexConfigRecord> {
        validate_id(project_id, "project id")?;
        let connection = self.lock_connection()?;
        if !exists(
            &connection,
            "SELECT 1 FROM projects WHERE id = ?1",
            [project_id],
        )? {
            return Err(Error::NotFound(format!("project {project_id}")));
        }
        let record = connection
            .query_row(
                "SELECT project_id, enabled, auto_sync, extra_ignores, max_file_bytes, updated_at
                 FROM project_index_configs
                 WHERE project_id = ?1",
                [project_id],
                |row| {
                    let raw_ignores: String = row.get(3)?;
                    let max_bytes: i64 = row.get(4)?;
                    Ok(ProjectIndexConfigRecord {
                        project_id: row.get(0)?,
                        enabled: row.get::<_, i64>(1)? != 0,
                        auto_sync: row.get::<_, i64>(2)? != 0,
                        extra_ignores: decode_ignores(&raw_ignores),
                        max_file_bytes: (max_bytes.max(0) as u64)
                            .clamp(MIN_INDEX_MAX_FILE_BYTES, MAX_INDEX_MAX_FILE_BYTES),
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()?;
        Ok(record.unwrap_or_else(|| ProjectIndexConfigRecord::default_for(project_id)))
    }

    pub fn set_project_index_config(
        &self,
        project_id: &str,
        enabled: bool,
        auto_sync: bool,
        extra_ignores: &[String],
        max_file_bytes: u64,
    ) -> Result<ProjectIndexConfigRecord> {
        validate_id(project_id, "project id")?;
        let encoded = encode_ignores(extra_ignores)?;
        let clamped_bytes =
            max_file_bytes.clamp(MIN_INDEX_MAX_FILE_BYTES, MAX_INDEX_MAX_FILE_BYTES);
        let timestamp = now_millis();
        let connection = self.lock_connection()?;
        if !exists(
            &connection,
            "SELECT 1 FROM projects WHERE id = ?1",
            [project_id],
        )? {
            return Err(Error::NotFound(format!("project {project_id}")));
        }
        connection.execute(
            "INSERT INTO project_index_configs(project_id, enabled, auto_sync, extra_ignores, max_file_bytes, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(project_id) DO UPDATE SET
                 enabled = excluded.enabled,
                 auto_sync = excluded.auto_sync,
                 extra_ignores = excluded.extra_ignores,
                 max_file_bytes = excluded.max_file_bytes,
                 updated_at = excluded.updated_at",
            params![
                project_id,
                if enabled { 1i64 } else { 0i64 },
                if auto_sync { 1i64 } else { 0i64 },
                encoded,
                clamped_bytes as i64,
                timestamp,
            ],
        )?;
        Ok(ProjectIndexConfigRecord {
            project_id: project_id.to_owned(),
            enabled,
            auto_sync,
            extra_ignores: decode_ignores(&encoded),
            max_file_bytes: clamped_bytes,
            updated_at: timestamp,
        })
    }
}
