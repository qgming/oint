//! Persistent, single-writer core for the NSH Oint workbench.
//!
//! The crate deliberately owns no CLI adapter and has no NSH dependency.  A
//! `Workbench` owns one SQLite connection and serializes every mutation through
//! a mutex.  Large objects live in a content-addressed directory next to the
//! database; callers read them in bounded ranges.

#[path = "model.rs"]
mod model;

pub use model::{
    AgentSettings, Approval, ApprovalState, BackendId, BackendSettings, CheckpointUpdate,
    ExecutionMode, LaunchMode, MAX_ATTACHMENT_BYTES, MAX_BLOB_BYTES, MAX_DELTA_BYTES,
    MAX_INPUT_BYTES, MAX_MESSAGE_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENTS, MAX_PAGE_ITEMS,
    MAX_PENDING_APPROVALS, MAX_PREVIEW_BYTES, MAX_READ_BYTES, Message, MessageAttachment,
    MessagePage, NativeTranscriptImportMessage, NativeTranscriptMessage, NativeTranscriptPage,
    Overview, PermissionMode, PersistentCheckpoint, Project, Session, SessionMode, SessionProgress,
    SessionStatus, SessionTodoItem, SessionTodoList, Turn, TurnConfiguration, TurnStatus,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::fmt;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

mod agent_settings;
mod attachments;
mod code_index;
pub use code_index::{
    DEFAULT_INDEX_MAX_FILE_BYTES, MAX_INDEX_MAX_FILE_BYTES, MIN_INDEX_MAX_FILE_BYTES,
    ProjectIndexConfigRecord,
};
mod collaboration;
pub use collaboration::Participant;
mod kanban;
pub use kanban::{
    BoardActivity, BoardLane, BoardTask, BoardTaskRunPatch, BoardTaskWorkspace,
    OwnedSessionBinding, OwnedSessionSpec, ProjectBoard, ProjectBoardAction, ProjectBoardTaskPatch,
    ProjectBoardTaskSpec,
};
mod native_context;
pub use native_context::{NativeContextHistory, NativeContextMessage};
mod blobs;
mod native_transcript;
mod persistent;
mod project_icons;
mod schema;
mod timeline;
mod turns;

pub use timeline::{TimelineEvent, ToolUpdate};

const SCHEMA_VERSION: u32 = 6;
const DEFAULT_MODEL: &str = "";
const DEFAULT_PERMISSION_MODE: PermissionMode = PermissionMode::AskForApproval;
pub const DEFAULT_SESSION_TITLE: &str = "新会话";
const DB_FILE: &str = "workbench.sqlite3";
const BLOB_DIR: &str = "blobs";
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PREFERENCE_KEY_BYTES: usize = 64;
const MAX_PREFERENCE_VALUE_BYTES: usize = 16 * 1024;
const MAX_PREFERENCES: usize = 64;

/// Result type returned by the core API.
pub type Result<T> = std::result::Result<T, Error>;

/// Errors intentionally distinguish caller conflicts and an incompatible database
/// from ordinary SQLite and operating-system failures.
#[derive(Debug)]
pub enum Error {
    Sqlite(rusqlite::Error),
    Io(io::Error),
    InvalidInput(String),
    NotFound(String),
    Conflict(String),
    InvalidState(String),
    LimitExceeded(String),
    SchemaMismatch { expected: u32, found: String },
    Integrity(String),
    BlobMissing(String),
    Busy(String),
    Poisoned,
}

impl Error {
    /// Stable machine-readable category for a host bridge.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Sqlite(_) => "sqlite",
            Self::Io(_) => "io",
            Self::InvalidInput(_) => "invalidInput",
            Self::NotFound(_) => "notFound",
            Self::Conflict(_) => "conflict",
            Self::InvalidState(_) => "invalidState",
            Self::LimitExceeded(_) => "limitExceeded",
            Self::SchemaMismatch { .. } => "schemaMismatch",
            Self::Integrity(_) => "integrity",
            Self::BlobMissing(_) => "blobMissing",
            Self::Busy(_) => "busy",
            Self::Poisoned => "poisoned",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sqlite(error) => write!(f, "sqlite error: {error}"),
            Self::Io(error) => write!(f, "io error: {error}"),
            Self::InvalidInput(message) => write!(f, "invalid input: {message}"),
            Self::NotFound(message) => write!(f, "not found: {message}"),
            Self::Conflict(message) => write!(f, "conflict: {message}"),
            Self::InvalidState(message) => write!(f, "invalid state: {message}"),
            Self::LimitExceeded(message) => write!(f, "limit exceeded: {message}"),
            Self::SchemaMismatch { expected, found } => {
                write!(f, "unsupported schema version {found}; expected {expected}")
            }
            Self::Integrity(message) => write!(f, "integrity error: {message}"),
            Self::BlobMissing(hash) => write!(f, "blob is missing: {hash}"),
            Self::Busy(message) => write!(f, "busy: {message}"),
            Self::Poisoned => f.write_str("workbench lock is poisoned"),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        if let rusqlite::Error::SqliteFailure(code, _) = &error
            && matches!(
                code.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            )
        {
            return Self::Busy(error.to_string());
        }
        Self::Sqlite(error)
    }
}

struct Inner {
    data_dir: PathBuf,
    blob_dir: PathBuf,
    connection: Mutex<Connection>,
    // Kept after the connection so it is released only once SQLite is closed.
    _directory_lock: File,
}

/// The durable workbench.  It is cheap to put behind `Arc` and is safe to share
/// between NSH bridge calls; mutations are serialized by its single connection.
pub struct Workbench {
    inner: Inner,
}

impl Workbench {
    /// Opens or creates a data directory.  Existing databases must have exactly
    /// the schema version understood by this crate.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        fs::create_dir_all(path.as_ref())?;
        let data_dir = fs::canonicalize(path.as_ref())?;
        let directory_lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(data_dir.join("workbench.lock"))?;
        match directory_lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                return Err(Error::Busy(
                    "data directory is already owned by a Workbench".into(),
                ));
            }
            Err(TryLockError::Error(error)) => return Err(Error::Io(error)),
        }
        let blob_dir = data_dir.join(BLOB_DIR);
        fs::create_dir_all(&blob_dir)?;
        let db_path = data_dir.join(DB_FILE);
        let connection = Connection::open(db_path)?;
        connection.busy_timeout(BUSY_TIMEOUT)?;
        connection.set_prepared_statement_cache_capacity(64);
        // Check and migrate schemas before enabling WAL or foreign keys.
        schema::initialize_or_check_schema(&connection)?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA recursive_triggers = OFF;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -16384;
             PRAGMA mmap_size = 67108864;",
        )?;
        schema::recover_active_work(&connection)?;
        Ok(Self {
            inner: Inner {
                data_dir,
                blob_dir,
                connection: Mutex::new(connection),
                _directory_lock: directory_lock,
            },
        })
    }

    /// Returns the database location, useful to a host for diagnostics.
    pub fn data_dir(&self) -> &Path {
        &self.inner.data_dir
    }

    pub fn overview(&self) -> Result<Overview> {
        let connection = self.lock_connection()?;
        let revision = connection
            .prepare_cached("SELECT value FROM meta WHERE key = 'revision'")?
            .query_row([], |row| row.get::<_, String>(0))?
            .parse::<u64>()
            .map_err(|error| Error::Integrity(format!("invalid revision: {error}")))?;
        let mut projects_stmt = connection.prepare_cached(
            "SELECT projects.id, projects.name, projects.path, COALESCE(project_icons.icon, projects.icon)
             FROM projects LEFT JOIN project_icons ON project_icons.project_id = projects.id
             ORDER BY projects.created_at ASC, projects.id ASC",
        )?;
        let projects = projects_stmt
            .query_map([], |row| {
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    path: row.get(2)?,
                    icon: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut sessions_stmt = connection.prepare_cached(
            "SELECT id, project_id, title, backend, model, permission_mode, execution_mode, status, created_at, updated_at, archived, reasoning_effort, session_mode
             FROM sessions WHERE id NOT IN (SELECT session_id FROM internal_session_history)
             ORDER BY created_at ASC, id ASC",
        )?;
        let sessions = sessions_stmt
            .query_map([], session_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Overview {
            revision,
            projects,
            sessions,
        })
    }

    pub fn get_session(&self, id: &str) -> Result<Option<Session>> {
        validate_id(id, "session id")?;
        let connection = self.lock_connection()?;
        load_session(&connection, id)
    }

    pub fn get_project(&self, id: &str) -> Result<Option<Project>> {
        validate_id(id, "project id")?;
        let connection = self.lock_connection()?;
        let mut stmt = connection.prepare_cached(
            "SELECT projects.id, projects.name, projects.path, COALESCE(project_icons.icon, projects.icon)
             FROM projects LEFT JOIN project_icons ON project_icons.project_id = projects.id
             WHERE projects.id = ?1",
        )?;
        Ok(stmt
            .query_row([id], |row| {
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    path: row.get(2)?,
                    icon: row.get(3)?,
                })
            })
            .optional()?)
    }

    pub fn latest_turn_for_session(&self, session_id: &str) -> Result<Option<Turn>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        let turn_id = connection
            .prepare_cached(
                "SELECT turn_id FROM messages
                 WHERE session_id = ?1 AND role = 'user' AND turn_id IS NOT NULL
                 ORDER BY sequence DESC LIMIT 1",
            )?
            .query_row([session_id], |row| row.get(0))
            .optional()?;
        turn_id.map(|id| turn_from_row(&connection, id)).transpose()
    }

    pub fn project_path(&self, id: &str) -> Result<PathBuf> {
        validate_id(id, "project id")?;
        let connection = self.lock_connection()?;
        let path: Option<String> = connection
            .query_row("SELECT path FROM projects WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?;
        path.map(PathBuf::from)
            .ok_or_else(|| Error::NotFound(format!("project {id}")))
    }

    pub fn first_project_path(&self) -> Result<Option<PathBuf>> {
        let connection = self.lock_connection()?;
        Ok(connection
            .query_row(
                "SELECT path FROM projects ORDER BY created_at ASC, id ASC LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .map(PathBuf::from))
    }

    pub fn add_project(&self, path: &str, name: &str) -> Result<Project> {
        validate_text(path, "project path", 4096)?;
        validate_display_name(name, "project name", 512)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if transaction
            .query_row("SELECT 1 FROM projects WHERE path = ?1", [path], |_| Ok(()))
            .optional()?
            .is_some()
        {
            return Err(Error::Conflict(format!(
                "project path already exists: {path}"
            )));
        }
        let project = Project {
            id: new_id(),
            name: name.to_owned(),
            path: path.to_owned(),
            icon: "folder".into(),
        };
        transaction.execute(
            "INSERT INTO projects(id, name, path, icon, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                project.id,
                project.name,
                project.path,
                project.icon,
                now_millis()
            ],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(project)
    }

    pub fn update_project(&self, id: &str, name: &str, icon: &str) -> Result<Project> {
        validate_id(id, "project id")?;
        validate_display_name(name, "project name", 512)?;
        project_icons::validate(icon)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut project = transaction
            .query_row(
                "SELECT projects.id, projects.name, projects.path, COALESCE(project_icons.icon, projects.icon)
                 FROM projects LEFT JOIN project_icons ON project_icons.project_id = projects.id
                 WHERE projects.id = ?1",
                [id],
                |row| {
                    Ok(Project {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        path: row.get(2)?,
                        icon: row.get(3)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("project {id}")))?;
        if project.name != name || project.icon != icon {
            project_icons::validate_image(&transaction, icon)?;
            let legacy_icon = if project_icons::is_legacy(icon) {
                icon
            } else {
                "folder"
            };
            transaction.execute(
                "UPDATE projects SET name = ?2, icon = ?3 WHERE id = ?1",
                params![id, name, legacy_icon],
            )?;
            if project_icons::is_legacy(icon) {
                transaction.execute("DELETE FROM project_icons WHERE project_id = ?1", [id])?;
            } else {
                transaction.execute(
                    "INSERT INTO project_icons(project_id, icon) VALUES (?1, ?2)
                     ON CONFLICT(project_id) DO UPDATE SET icon = excluded.icon",
                    params![id, icon],
                )?;
            }
            project.name = name.to_owned();
            project.icon = icon.to_owned();
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        Ok(project)
    }

    /// Removes only this store's project and its sessions, turns, messages,
    /// message chunks and approvals. Never reads or changes the project path,
    /// native CLI history or the independent, shared blob store.
    /// Any active session rejects the whole transaction; nothing is archived.
    pub fn remove_project(&self, id: &str) -> Result<()> {
        validate_id(id, "project id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(&transaction, "SELECT 1 FROM projects WHERE id = ?1", [id])? {
            return Err(Error::NotFound(format!("project {id}")));
        }
        let sessions = {
            let mut statement =
                transaction.prepare("SELECT id FROM sessions WHERE project_id = ?1")?;
            let rows = statement.query_map([id], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for session in &sessions {
            ensure_session_inactive_for_delete(&transaction, session)?;
        }
        for session in &sessions {
            delete_session_records(&transaction, session)?;
        }
        transaction.execute("DELETE FROM projects WHERE id = ?1", [id])?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    /// Creates a session with the supplied configuration. The bridge chooses the
    /// backend from passive discovery before calling this method; this method does
    /// not inspect or execute any executable.
    pub fn create_session_with_configuration(
        &self,
        project_id: &str,
        backend: BackendId,
        model: &str,
        permission_mode: PermissionMode,
        title: &str,
    ) -> Result<Session> {
        validate_configuration_text(model, "model", 512)?;
        validate_display_name(title, "session title", 1024)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let stored_project_id = if project_id.is_empty() {
            None
        } else {
            validate_id(project_id, "project id")?;
            if !exists(
                &transaction,
                "SELECT 1 FROM projects WHERE id = ?1",
                [project_id],
            )? {
                return Err(Error::NotFound(format!("project {project_id}")));
            }
            Some(project_id)
        };
        let timestamp = now_millis();
        let session = Session {
            id: new_id(),
            project_id: stored_project_id.unwrap_or_default().to_owned(),
            title: title.to_owned(),
            backend,
            model: model.to_owned(),
            reasoning_effort: String::new(),
            permission_mode,
            execution_mode: backend.execution_mode(),
            session_mode: SessionMode::Default,
            status: SessionStatus::Idle,
            created_at: timestamp,
            updated_at: timestamp,
            archived: false,
        };
        transaction.execute(
            "INSERT INTO sessions(id, project_id, title, backend, model, permission_mode,
                                  execution_mode, session_mode, status, created_at, updated_at, archived)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                session.id,
                stored_project_id,
                session.title,
                session.backend.as_str(),
                session.model,
                session.permission_mode.as_str(),
                session.execution_mode.as_str(),
                session.session_mode.as_str(),
                session.status.as_str(),
                session.created_at,
                session.updated_at,
                session.archived
            ],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(session)
    }

    pub fn create_session(&self, project_id: &str, backend: &str, title: &str) -> Result<Session> {
        validate_text(backend, "backend", 64)?;
        let backend = BackendId::parse(backend)?;
        self.create_session_with_configuration(
            project_id,
            backend,
            DEFAULT_MODEL,
            DEFAULT_PERMISSION_MODE,
            title,
        )
    }

    pub fn configure_session(
        &self,
        id: &str,
        backend: &str,
        model: &str,
        permission_mode: &str,
    ) -> Result<Session> {
        self.configure_session_with_effort(id, backend, model, permission_mode, "")
    }

    pub fn configure_session_with_effort(
        &self,
        id: &str,
        backend: &str,
        model: &str,
        permission_mode: &str,
        reasoning_effort: &str,
    ) -> Result<Session> {
        self.configure_session_full(id, backend, model, permission_mode, reasoning_effort, None)
    }

    pub fn configure_session_with_mode(
        &self,
        id: &str,
        backend: &str,
        model: &str,
        permission_mode: &str,
        reasoning_effort: &str,
        session_mode: &str,
    ) -> Result<Session> {
        validate_text(session_mode, "session mode", 64)?;
        let session_mode = SessionMode::parse(session_mode)?;
        self.configure_session_full(
            id,
            backend,
            model,
            permission_mode,
            reasoning_effort,
            Some(session_mode),
        )
    }

    fn configure_session_full(
        &self,
        id: &str,
        backend: &str,
        model: &str,
        permission_mode: &str,
        reasoning_effort: &str,
        requested_session_mode: Option<SessionMode>,
    ) -> Result<Session> {
        validate_configuration_text(reasoning_effort, "reasoning effort", 128)?;
        validate_id(id, "session id")?;
        validate_text(backend, "backend", 64)?;
        validate_text(permission_mode, "permission mode", 64)?;
        let backend = BackendId::parse(backend)?;
        let permission_mode = PermissionMode::parse(permission_mode)?;
        validate_configuration_text(model, "model", 512)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut session = load_session(&transaction, id)?
            .ok_or_else(|| Error::NotFound(format!("session {id}")))?;
        let (permission_mode, session_mode) =
            if let Some(parent) = kanban::side_parent(&transaction, id)? {
                let parent = load_session(&transaction, &parent)?
                    .ok_or_else(|| Error::Integrity(format!("missing parent session {parent}")))?;
                (parent.permission_mode, SessionMode::Default)
            } else {
                (
                    permission_mode,
                    requested_session_mode.unwrap_or(session.session_mode),
                )
            };
        if session.permission_mode != permission_mode
            && exists(
                &transaction,
                "SELECT 1 FROM participants WHERE session_id=?1",
                [id],
            )?
        {
            return Err(Error::InvalidState(
                "子智能体和队友的权限由主会话统一设置".into(),
            ));
        }
        if session.archived {
            return Err(Error::InvalidState(format!(
                "cannot configure archived session {id}"
            )));
        }
        if session.backend == backend
            && session.model == model
            && session.reasoning_effort == reasoning_effort
            && session.permission_mode == permission_mode
            && session.session_mode == session_mode
        {
            transaction.commit()?;
            return Ok(session);
        }
        let timestamp = now_millis();
        // A backend or model switch starts a new native conversation. Keep the
        // workbench transcript as the handoff source instead of reusing a
        // native context that was created for a different model.
        if session.backend != backend || session.model != model {
            transaction.execute(
                "INSERT INTO native_context_boundaries(session_id,sequence,handoff_pending) VALUES (?1,0,1)
                 ON CONFLICT(session_id) DO UPDATE SET handoff_pending=1",
                [id],
            )?;
        }
        transaction.execute(
            "UPDATE sessions SET backend = ?2, model = ?3, permission_mode = ?4,
                                 execution_mode = ?6, updated_at = ?5, reasoning_effort = ?7,
                                 session_mode = ?8,
                                 native_context = CASE WHEN backend = ?2 AND model = ?3 THEN native_context END
             WHERE id = ?1",
            params![
                id,
                backend.as_str(),
                model,
                permission_mode.as_str(),
                timestamp,
                backend.execution_mode().as_str(),
                reasoning_effort,
                session_mode.as_str()
            ],
        )?;
        transaction.execute(
            "WITH side AS (SELECT session_id FROM side_sessions WHERE parent_session_id = ?1)
             UPDATE sessions SET permission_mode = ?2 WHERE id IN (
                 SELECT session_id FROM side
                 UNION ALL SELECT session_id FROM participants
                 WHERE root_id = ?1 OR root_id IN (SELECT session_id FROM side)
             )",
            params![id, permission_mode.as_str()],
        )?;
        session.backend = backend;
        session.model = model.to_owned();
        session.reasoning_effort = reasoning_effort.to_owned();
        session.permission_mode = permission_mode;
        session.execution_mode = backend.execution_mode();
        session.session_mode = session_mode;
        session.updated_at = timestamp;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(session)
    }

    pub fn rename_session(&self, id: &str, title: &str) -> Result<Session> {
        validate_id(id, "session id")?;
        validate_display_name(title, "session title", 1024)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut session = load_session(&transaction, id)?
            .ok_or_else(|| Error::NotFound(format!("session {id}")))?;
        if session.archived {
            return Err(Error::InvalidState(format!(
                "cannot rename archived session {id}"
            )));
        }
        if session.title != title {
            let timestamp = now_millis();
            transaction.execute(
                "UPDATE sessions SET title = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, title, timestamp],
            )?;
            session.title = title.to_owned();
            session.updated_at = timestamp;
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        Ok(session)
    }

    pub fn set_session_archived(&self, id: &str, archived: bool) -> Result<Session> {
        validate_id(id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut session = load_session(&transaction, id)?
            .ok_or_else(|| Error::NotFound(format!("session {id}")))?;
        if kanban::side_parent(&transaction, id)?.is_some() {
            return Err(Error::InvalidState("侧边会话随主会话归档或恢复".into()));
        }
        if session.archived == archived {
            transaction.commit()?;
            return Ok(session);
        }
        let side = kanban::side_child(&transaction, id)?;
        if archived {
            ensure_session_inactive(&transaction, &session, "archive")?;
            if let Some(child) = &side {
                let child = load_session(&transaction, child)?
                    .ok_or_else(|| Error::Integrity(format!("missing side session {child}")))?;
                ensure_session_inactive(&transaction, &child, "archive")?;
            }
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE sessions SET archived = ?2, updated_at = ?3 WHERE id = ?1 OR id = ?4",
            params![id, archived, timestamp, side],
        )?;
        session.archived = archived;
        session.updated_at = timestamp;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(session)
    }

    /// Permanently deletes a session (archived or not) and its dependent rows
    /// from this store only. Running/awaiting-approval work must be stopped first.
    /// A missing ID is an error, not a successful archive or an invented deletion.
    pub fn delete_session(&self, id: &str) -> Result<()> {
        validate_id(id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        kanban::guard_session_delete(&transaction, id)?;
        kanban::delete_owned_session_tree(&transaction, id)?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn get_preferences(&self) -> Result<Vec<(String, String)>> {
        let connection = self.lock_connection()?;
        let mut statement =
            connection.prepare("SELECT key, value FROM ui_preferences ORDER BY key ASC")?;
        let preferences = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(preferences)
    }

    pub fn set_preference(&self, key: &str, value: &str) -> Result<()> {
        validate_text(key, "preference key", MAX_PREFERENCE_KEY_BYTES)?;
        validate_text_bytes(value, "preference value", MAX_PREFERENCE_VALUE_BYTES)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<String> = transaction
            .query_row(
                "SELECT value FROM ui_preferences WHERE key = ?1",
                [key],
                |row| row.get(0),
            )
            .optional()?;
        if existing.as_deref() == Some(value) {
            transaction.commit()?;
            return Ok(());
        }
        if existing.is_none() {
            let count: i64 =
                transaction
                    .query_row("SELECT COUNT(*) FROM ui_preferences", [], |row| row.get(0))?;
            if count >= MAX_PREFERENCES as i64 {
                return Err(Error::LimitExceeded(format!(
                    "at most {MAX_PREFERENCES} UI preferences"
                )));
            }
        }
        transaction.execute(
            "INSERT INTO ui_preferences(key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    fn lock_connection(&self) -> Result<MutexGuard<'_, Connection>> {
        self.inner.connection.lock().map_err(|_| Error::Poisoned)
    }
}

fn validate_display_name(value: &str, label: &str, max_bytes: usize) -> Result<()> {
    if value.trim().is_empty() {
        return Err(Error::InvalidInput(format!("{label} must not be blank")));
    }
    validate_text_bytes(value, label, max_bytes)
}

fn validate_id(value: &str, label: &str) -> Result<()> {
    validate_text(value, label, 256)?;
    if value.bytes().any(|byte| byte.is_ascii_whitespace()) {
        return Err(Error::InvalidInput(format!(
            "{label} must not contain whitespace"
        )));
    }
    Ok(())
}

fn validate_text(value: &str, label: &str, max_bytes: usize) -> Result<()> {
    if value.is_empty() {
        return Err(Error::InvalidInput(format!("{label} must not be empty")));
    }
    validate_text_bytes(value, label, max_bytes)
}

fn validate_text_bytes(value: &str, label: &str, max_bytes: usize) -> Result<()> {
    if value.len() > max_bytes {
        return Err(Error::LimitExceeded(format!(
            "{label} is larger than {max_bytes} bytes"
        )));
    }
    Ok(())
}

fn validate_configuration_text(value: &str, label: &str, max_bytes: usize) -> Result<()> {
    validate_text_bytes(value, label, max_bytes)?;
    if value.chars().any(char::is_control) {
        return Err(Error::InvalidInput(format!(
            "{label} must not contain control characters"
        )));
    }
    Ok(())
}

fn validate_read_range(offset: u64, length: usize) -> Result<()> {
    if length > MAX_READ_BYTES {
        return Err(Error::LimitExceeded(format!(
            "read length is at most {MAX_READ_BYTES} bytes"
        )));
    }
    if offset > i64::MAX as u64 {
        return Err(Error::LimitExceeded("read offset is too large".into()));
    }
    Ok(())
}

fn validate_hash(hash: &str) -> Result<()> {
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Error::InvalidInput(
            "blob hash must be a 64-character SHA-256 hex string".into(),
        ));
    }
    Ok(())
}

fn blob_path(blob_dir: &Path, hash: &str) -> Result<PathBuf> {
    validate_hash(hash)?;
    Ok(blob_dir.join(hash))
}

fn exists<P: rusqlite::Params>(
    connection: &impl Deref<Target = Connection>,
    sql: &str,
    params: P,
) -> Result<bool> {
    Ok(connection
        .prepare_cached(sql)?
        .query_row(params, |_| Ok(()))
        .optional()?
        .is_some())
}

fn message_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    let preview: String = row.get(4)?;
    let text_bytes: i64 = row.get(5)?;
    let preview = truncate_utf8_bytes(&preview, MAX_PREVIEW_BYTES);
    Ok(Message {
        id: row.get(0)?,
        sequence: row.get(1)?,
        session_id: row.get(2)?,
        role: row.get(3)?,
        text: preview.clone(),
        text_bytes: u64::try_from(text_bytes).map_err(|_| {
            rusqlite::Error::FromSqlConversionFailure(
                5,
                rusqlite::types::Type::Integer,
                io::Error::new(io::ErrorKind::InvalidData, "negative text byte length").into(),
            )
        })?,
        text_truncated: text_bytes as usize > preview.len(),
        created_at: row.get(6)?,
        turn_id: row.get(7)?,
        turn_started_at: row.get(8)?,
        turn_finished_at: row.get(9)?,
        backend: row.get(10)?,
        turn_status: row.get(11)?,
        tool_call_id: row.get(17)?,
        tool_name: row.get(12)?,
        tool_status: row.get(13)?,
        tool_input: truncate_utf8_bytes(&row.get::<_, String>(14)?, MAX_PREVIEW_BYTES),
        tool_input_bytes: row.get(15)?,
        tool_completed_at: row.get(18)?,
        tool_meta: truncate_utf8_bytes(&row.get::<_, String>(19)?, MAX_PREVIEW_BYTES),
        content_version: row.get(16)?,
        attachments: Vec::new(),
    })
}

fn session_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Session> {
    Ok(Session {
        id: row.get(0)?,
        project_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        title: row.get(2)?,
        backend: BackendId::from_db(&row.get::<_, String>(3)?)?,
        model: row.get(4)?,
        permission_mode: PermissionMode::from_db(&row.get::<_, String>(5)?)?,
        execution_mode: ExecutionMode::from_db(&row.get::<_, String>(6)?)?,
        status: SessionStatus::from_db(&row.get::<_, String>(7)?)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        archived: row.get(10)?,
        reasoning_effort: row.get(11)?,
        session_mode: SessionMode::from_db(&row.get::<_, String>(12)?)?,
    })
}

fn load_session(connection: &impl Deref<Target = Connection>, id: &str) -> Result<Option<Session>> {
    Ok(connection
        .prepare_cached(
            "SELECT id, project_id, title, backend, model, permission_mode, execution_mode, status, created_at, updated_at, archived, reasoning_effort, session_mode
             FROM sessions WHERE id = ?1",
        )?
        .query_row([id], session_from_row)
        .optional()?)
}

fn ensure_session_inactive_for_delete(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    let session =
        load_session(transaction, id)?.ok_or_else(|| Error::NotFound(format!("session {id}")))?;
    ensure_session_inactive(transaction, &session, "delete")
}

fn ensure_session_inactive(
    transaction: &Transaction<'_>,
    session: &Session,
    action: &str,
) -> Result<()> {
    let id = &session.id;
    // Check both durable states so even an inconsistent session summary cannot
    // let an active turn be erased. The caller holds the immediate transaction.
    if matches!(
        session.status,
        SessionStatus::Running | SessionStatus::AwaitingApproval
    ) || exists(
        transaction,
        "SELECT 1 FROM turns WHERE session_id = ?1 AND status IN ('running', 'awaitingApproval')",
        [id],
    )? {
        return Err(Error::InvalidState(format!(
            "cannot {action} active session {id}; stop running or awaiting-approval work first"
        )));
    }
    Ok(())
}

fn delete_session_records(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    // Delete dependent rows first while keeping each operation transactional.
    transaction.execute(
        "DELETE FROM approvals WHERE session_id = ?1
         OR turn_id IN (SELECT id FROM turns WHERE session_id = ?1)",
        [id],
    )?;
    transaction.execute(
        "DELETE FROM message_chunks
         WHERE message_id IN (
             SELECT id FROM messages WHERE session_id = ?1
             UNION
             SELECT id FROM messages WHERE turn_id IN (SELECT id FROM turns WHERE session_id = ?1)
         )",
        [id],
    )?;
    transaction.execute(
        "DELETE FROM messages WHERE session_id = ?1 OR turn_id IN (SELECT id FROM turns WHERE session_id = ?1)",
        [id],
    )?;
    transaction.execute(
        "DELETE FROM session_checkpoints WHERE session_id = ?1",
        [id],
    )?;
    transaction.execute("DELETE FROM session_todos WHERE session_id = ?1", [id])?;
    transaction.execute("DELETE FROM turns WHERE session_id = ?1", [id])?;
    transaction.execute("DELETE FROM sessions WHERE id = ?1", [id])?;
    Ok(())
}

fn insert_message_chunks(
    transaction: &Transaction<'_>,
    message_id: &str,
    offset: i64,
    bytes: &[u8],
) -> Result<()> {
    let mut statement = transaction.prepare_cached(
        "INSERT INTO message_chunks(message_id, byte_offset, content) VALUES (?1, ?2, ?3)",
    )?;
    for (index, chunk) in bytes.chunks(64 * 1024).enumerate() {
        statement.execute(params![
            message_id,
            offset + (index * 64 * 1024) as i64,
            chunk
        ])?;
    }
    Ok(())
}

fn next_sequence(connection: &impl Deref<Target = Connection>, session_id: &str) -> Result<i64> {
    let sequence: i64 = connection
        .prepare_cached(
            "SELECT COALESCE(MAX(sequence), 0) + 1 FROM messages WHERE session_id = ?1",
        )?
        .query_row([session_id], |row| row.get(0))?;
    Ok(sequence)
}

fn bump_revision(connection: &impl Deref<Target = Connection>) -> Result<()> {
    connection
        .prepare_cached(
            "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'revision'",
        )?
        .execute([])?;
    Ok(())
}

struct ExistingCommand {
    id: String,
    session_id: String,
    input_hash: String,
}

fn validate_turn_input(
    session_id: &str,
    command_id: &str,
    input: &str,
    attachments: &[MessageAttachment],
) -> Result<String> {
    validate_id(session_id, "session id")?;
    validate_text(command_id, "command id", 512)?;
    validate_text_bytes(input, "turn input", MAX_INPUT_BYTES)?;
    attachments::validate_attachments(attachments)?;
    if input.trim().is_empty() && attachments.is_empty() {
        return Err(Error::InvalidInput(
            "turn input or at least one attachment is required".into(),
        ));
    }
    Ok(attachments::turn_fingerprint(input, attachments))
}

fn replay_turn_by_command(
    connection: &Connection,
    session_id: &str,
    command_id: &str,
    fingerprint: &str,
) -> Result<Option<Turn>> {
    let Some(existing) = load_turn_by_command(connection, command_id)? else {
        return Ok(None);
    };
    if existing.session_id != session_id {
        return Err(Error::Conflict(format!(
            "command id {command_id} was already used by another session"
        )));
    }
    if existing.input_hash != fingerprint {
        return Err(Error::Conflict(format!(
            "command id {command_id} was already used with a different input"
        )));
    }
    let turn = turn_from_row(connection, existing.id)?;
    Ok(Some(Turn {
        replayed: true,
        ..turn
    }))
}

fn load_turn_by_command(
    connection: &Connection,
    command_id: &str,
) -> Result<Option<ExistingCommand>> {
    Ok(connection
        .query_row(
            "SELECT id, session_id, input_hash FROM turns WHERE command_id = ?1",
            [command_id],
            |row| {
                Ok(ExistingCommand {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    input_hash: row.get(2)?,
                })
            },
        )
        .optional()?)
}

#[derive(Debug)]
struct TurnState {
    session_id: String,
    status: TurnStatus,
    assistant_message_id: Option<String>,
}

fn load_turn_state(transaction: &Transaction<'_>, turn_id: &str) -> Result<Option<TurnState>> {
    Ok(transaction
        .prepare_cached(
            "SELECT id, session_id, status, assistant_message_id FROM turns WHERE id = ?1",
        )?
        .query_row([turn_id], |row| {
            Ok(TurnState {
                session_id: row.get(1)?,
                status: TurnStatus::from_db(&row.get::<_, String>(2)?)?,
                assistant_message_id: row.get(3)?,
            })
        })
        .optional()?)
}

fn turn_from_row(connection: &Connection, turn_id: String) -> Result<Turn> {
    connection
        .query_row(
            "SELECT t.id, t.session_id, t.command_id, t.status,
                    t.backend, t.model, t.permission_mode, t.execution_mode, t.reasoning_effort, t.session_mode
             FROM turns t WHERE t.id = ?1",
            [turn_id],
            |row| {
                Ok(Turn {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    command_id: row.get(2)?,
                    status: TurnStatus::from_db(&row.get::<_, String>(3)?)?,
                    configuration: TurnConfiguration {
                        backend: BackendId::from_db(&row.get::<_, String>(4)?)?,
                        model: row.get(5)?,
                        permission_mode: PermissionMode::from_db(&row.get::<_, String>(6)?)?,
                        execution_mode: ExecutionMode::from_db(&row.get::<_, String>(7)?)?,
                        reasoning_effort: row.get(8)?,
                        session_mode: SessionMode::from_db(&row.get::<_, String>(9)?)?,
                    },
                    replayed: false,
                })
            },
        )
        .map_err(Error::from)
}

fn load_approval_by_native_id(
    transaction: &Transaction<'_>,
    turn_id: &str,
    native_request_id: &str,
) -> Result<Option<Approval>> {
    Ok(transaction
        .query_row(
            "SELECT id, turn_id, session_id, summary, state
             FROM approvals WHERE turn_id = ?1 AND native_request_id = ?2",
            params![turn_id, native_request_id],
            |row| {
                Ok(Approval {
                    id: row.get(0)?,
                    turn_id: row.get(1)?,
                    session_id: row.get(2)?,
                    summary: row.get(3)?,
                    state: ApprovalState::from_db(&row.get::<_, String>(4)?)?,
                })
            },
        )
        .optional()?)
}

fn truncate_utf8_bytes(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_owned()
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn digest_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex_lower(&digest)
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

#[cfg(test)]
mod tests;
