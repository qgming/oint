//! Persistent, single-writer core for the NSH Oint workbench.
//!
//! The crate deliberately owns no CLI adapter and has no NSH dependency.  A
//! `Workbench` owns one SQLite connection and serializes every mutation through
//! a mutex.  Large objects live in a content-addressed directory next to the
//! database; callers read them in bounded ranges.

#[path = "model.rs"]
mod model;

pub use model::{
    AgentSettings, Approval, ApprovalState, BackendId, BackendSettings, ExecutionMode, LaunchMode,
    MAX_ATTACHMENT_BYTES, MAX_BLOB_BYTES, MAX_DELTA_BYTES, MAX_INPUT_BYTES,
    MAX_MESSAGE_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENTS, MAX_PAGE_ITEMS, MAX_PENDING_APPROVALS,
    MAX_PREVIEW_BYTES, MAX_READ_BYTES, Message, MessageAttachment, MessagePage,
    NativeTranscriptImportMessage, NativeTranscriptMessage, NativeTranscriptPage, Overview,
    PermissionMode, PersistentCheckpoint, Project, Session, SessionMode, SessionStatus,
    SessionTodoItem, SessionTodoList, Turn, TurnConfiguration, TurnStatus,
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
mod collaboration;
pub use collaboration::Participant;
mod kanban;
pub use kanban::KanbanSessionSpec;
mod native_context;
pub use native_context::{NativeContextHistory, NativeContextMessage};
mod native_transcript;
mod persistent;
mod project_icons;
mod timeline;

pub use timeline::ToolUpdate;

const SCHEMA_VERSION: u32 = 3;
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
        // Check and migrate schemas before enabling WAL or foreign keys.
        initialize_or_check_schema(&connection)?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             PRAGMA foreign_keys = ON;
             PRAGMA recursive_triggers = OFF;",
        )?;
        recover_active_work(&connection)?;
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
            .query_row("SELECT value FROM meta WHERE key = 'revision'", [], |row| {
                row.get::<_, String>(0)
            })?
            .parse::<u64>()
            .map_err(|error| Error::Integrity(format!("invalid revision: {error}")))?;
        let mut projects_stmt = connection.prepare(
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
        let mut sessions_stmt = connection.prepare(
            "SELECT id, project_id, title, backend, model, permission_mode, execution_mode, status, created_at, updated_at, archived, reasoning_effort, session_mode
             FROM sessions ORDER BY created_at ASC, id ASC",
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
        let session_mode = requested_session_mode.unwrap_or(session.session_mode);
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
            "UPDATE sessions SET permission_mode=?2 WHERE id IN
            (SELECT session_id FROM participants WHERE root_id=?1)",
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
        if session.archived == archived {
            transaction.commit()?;
            return Ok(session);
        }
        if archived
            && matches!(
                session.status,
                SessionStatus::Running | SessionStatus::AwaitingApproval
            )
        {
            return Err(Error::InvalidState(format!(
                "cannot archive active session {id}"
            )));
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE sessions SET archived = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, archived, timestamp],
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
        ensure_session_inactive_for_delete(&transaction, id)?;
        kanban::guard_session_delete(&transaction, id)?;
        collaboration::delete_participants(&transaction, id)?;
        delete_session_records(&transaction, id)?;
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

    /// Reads one bounded keyset page. Items within a page are chronological;
    /// `next_before` is an exclusive cursor for the next older page.
    pub fn read_messages(
        &self,
        session_id: &str,
        before: Option<i64>,
        limit: usize,
    ) -> Result<MessagePage> {
        validate_id(session_id, "session id")?;
        if limit > MAX_PAGE_ITEMS {
            return Err(Error::LimitExceeded(format!(
                "message page limit is at most {MAX_PAGE_ITEMS}"
            )));
        }
        let connection = self.lock_connection()?;
        if !exists(
            &connection,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        if limit == 0 {
            return Ok(MessagePage {
                items: Vec::new(),
                next_before: None,
            });
        }
        let cursor = before.unwrap_or(i64::MAX);
        let mut statement = connection.prepare(
            "SELECT messages.id, sequence, messages.session_id, role,
                    substr(messages.text, 1, ?3), text_bytes, messages.created_at,
                    COALESCE(messages.turn_id, ''), turns.started_at, turns.finished_at,
                    COALESCE(turns.backend, ''), COALESCE(turns.status, ''), COALESCE(tools.name, ''),
                    COALESCE(tools.status, ''), COALESCE(substr(tools.input, 1, ?3), ''),
                    COALESCE(length(CAST(tools.input AS BLOB)), 0), COALESCE(tools.version, 0)
             FROM messages
             LEFT JOIN turns ON turns.id = messages.turn_id
             LEFT JOIN message_tools tools ON tools.message_id = messages.id
             WHERE messages.session_id = ?1 AND sequence < ?2
             ORDER BY sequence DESC LIMIT ?4",
        )?;
        let rows = statement
            .query_map(
                params![
                    session_id,
                    cursor,
                    MAX_PREVIEW_BYTES as i64,
                    (limit + 1) as i64
                ],
                |row| {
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
                                io::Error::new(
                                    io::ErrorKind::InvalidData,
                                    "negative text byte length",
                                )
                                .into(),
                            )
                        })?,
                        text_truncated: text_bytes as usize > preview.len(),
                        created_at: row.get(6)?,
                        turn_id: row.get(7)?,
                        turn_started_at: row.get(8)?,
                        turn_finished_at: row.get(9)?,
                        backend: row.get(10)?,
                        turn_status: row.get(11)?,
                        tool_name: row.get(12)?,
                        tool_status: row.get(13)?,
                        tool_input: truncate_utf8_bytes(
                            &row.get::<_, String>(14)?,
                            MAX_PREVIEW_BYTES,
                        ),
                        tool_input_bytes: row.get(15)?,
                        content_version: row.get(16)?,
                        attachments: Vec::new(),
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let has_older = rows.len() > limit;
        let mut items = rows.into_iter().take(limit).collect::<Vec<_>>();
        items.reverse();
        attachments::load_message_attachments(&connection, &mut items)?;
        let next_before = if has_older {
            items.first().map(|item| item.sequence)
        } else {
            None
        };
        Ok(MessagePage { items, next_before })
    }

    /// Returns the whole input-independent message body in a bounded byte range.
    pub fn read_message_text(
        &self,
        message_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>> {
        validate_id(message_id, "message id")?;
        validate_read_range(offset, length)?;
        let connection = self.lock_connection()?;
        let total: Option<i64> = connection
            .query_row(
                "SELECT text_bytes FROM messages WHERE id = ?1",
                [message_id],
                |row| row.get(0),
            )
            .optional()?;
        let total = total.ok_or_else(|| Error::NotFound(format!("message {message_id}")))?;
        let start = offset.min(total as u64) as i64;
        let end = start + (length as i64).min(total - start);
        if start == end {
            return Ok(Vec::new());
        }
        // Seek to the one chunk containing the requested offset, then walk only
        // the chunks in this range. The full message is never materialized.
        let first: i64 = connection.query_row(
            "SELECT COALESCE(MAX(byte_offset), 0) FROM message_chunks
             WHERE message_id = ?1 AND byte_offset <= ?2",
            params![message_id, start],
            |row| row.get(0),
        )?;
        let mut statement = connection.prepare(
            "SELECT substr(content, MAX(?2 - byte_offset, 0) + 1,
                           MIN(length(content), ?3 - byte_offset) - MAX(?2 - byte_offset, 0))
             FROM message_chunks
             WHERE message_id = ?1 AND byte_offset >= ?4 AND byte_offset < ?3
             ORDER BY byte_offset",
        )?;
        let mut rows = statement.query(params![message_id, start, end, first])?;
        let mut output = Vec::with_capacity((end - start) as usize);
        while let Some(row) = rows.next()? {
            let part: Vec<u8> = row.get(0)?;
            output.extend_from_slice(&part);
        }
        if output.len() != (end - start) as usize {
            return Err(Error::Integrity(format!(
                "message {message_id} has missing chunks"
            )));
        }
        Ok(output)
    }

    /// Starts exactly one serial turn per session. A repeated command id with
    /// the same input fingerprint returns the original turn and never re-sends it.
    pub fn start_turn(&self, session_id: &str, command_id: &str, input: &str) -> Result<Turn> {
        self.start_turn_with_attachments(session_id, command_id, input, &[])
    }

    pub fn replay_turn(
        &self,
        session_id: &str,
        command_id: &str,
        input: &str,
        attachments: &[MessageAttachment],
    ) -> Result<Option<Turn>> {
        let fingerprint = validate_turn_input(session_id, command_id, input, attachments)?;
        let connection = self.lock_connection()?;
        let archived: bool = connection
            .query_row(
                "SELECT archived FROM sessions WHERE id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("session {session_id}")))?;
        if archived {
            return Err(Error::InvalidState(format!(
                "cannot start a turn in archived session {session_id}"
            )));
        }
        for attachment in attachments {
            attachments::validate_stored_attachment(&connection, &self.inner.blob_dir, attachment)?;
        }
        replay_turn_by_command(&connection, session_id, command_id, &fingerprint)
    }

    pub fn start_turn_with_attachments(
        &self,
        session_id: &str,
        command_id: &str,
        input: &str,
        attachments: &[MessageAttachment],
    ) -> Result<Turn> {
        let fingerprint = validate_turn_input(session_id, command_id, input, attachments)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (session_status, archived, configuration): (String, bool, TurnConfiguration) =
            transaction
                .query_row(
                    "SELECT status, archived, backend, model, permission_mode, execution_mode, reasoning_effort, session_mode
                 FROM sessions WHERE id = ?1",
                    [session_id],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            TurnConfiguration {
                                backend: BackendId::from_db(&row.get::<_, String>(2)?)?,
                                model: row.get(3)?,
                                permission_mode: PermissionMode::from_db(
                                    &row.get::<_, String>(4)?,
                                )?,
                                execution_mode: ExecutionMode::from_db(&row.get::<_, String>(5)?)?,
                                reasoning_effort: row.get(6)?,
                                session_mode: SessionMode::from_db(&row.get::<_, String>(7)?)?,
                            },
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| Error::NotFound(format!("session {session_id}")))?;

        if archived {
            return Err(Error::InvalidState(format!(
                "cannot start a turn in archived session {session_id}"
            )));
        }
        for attachment in attachments {
            attachments::validate_stored_attachment(
                &transaction,
                &self.inner.blob_dir,
                attachment,
            )?;
        }
        if let Some(turn) =
            replay_turn_by_command(&transaction, session_id, command_id, &fingerprint)?
        {
            transaction.commit()?;
            return Ok(turn);
        }
        let active: Option<String> = transaction
            .query_row(
                "SELECT id FROM turns
                 WHERE session_id = ?1 AND status IN ('running', 'awaitingApproval')
                 LIMIT 1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        if active.is_some() {
            return Err(Error::Conflict(format!(
                "session {session_id} already has an active turn"
            )));
        }
        let turn_id = new_id();
        let message_id = new_id();
        let sequence = next_sequence(&transaction, session_id)?;
        let timestamp = now_millis();
        transaction.execute(
            "INSERT INTO turns(id, session_id, command_id, input, input_hash, backend, model,
                               permission_mode, execution_mode, session_mode, status, assistant_message_id,
                               started_at, finished_at, reasoning_effort)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'running', NULL, ?11, NULL, ?12)",
            params![
                turn_id,
                session_id,
                command_id,
                input,
                fingerprint,
                configuration.backend.as_str(),
                configuration.model,
                configuration.permission_mode.as_str(),
                configuration.execution_mode.as_str(),
                configuration.session_mode.as_str(),
                timestamp,
                configuration.reasoning_effort
            ],
        )?;
        transaction.execute(
            "INSERT INTO messages(id, session_id, turn_id, sequence, role, text, text_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, 'user', ?5, ?6, ?7)",
            params![message_id, session_id, turn_id, sequence,
                    truncate_utf8_bytes(input, MAX_PREVIEW_BYTES), input.len() as i64, timestamp],
        )?;
        attachments::insert_message_attachments(&transaction, &message_id, attachments)?;
        insert_message_chunks(&transaction, &message_id, 0, input.as_bytes())?;
        transaction.execute(
            "UPDATE sessions SET status = 'running', updated_at = ?2 WHERE id = ?1",
            params![session_id, timestamp],
        )?;
        let title = input.lines().next().unwrap_or_default().trim();
        let fallback_title = attachments
            .first()
            .map(|attachment| format!("附件：{}", attachment.name));
        let current_title: String = transaction.query_row(
            "SELECT title FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )?;
        if current_title == DEFAULT_SESSION_TITLE && (!title.is_empty() || fallback_title.is_some())
        {
            let title = if title.is_empty() {
                fallback_title.unwrap_or_default()
            } else {
                title.to_owned()
            };
            let title = title.chars().take(60).collect::<String>();
            transaction.execute(
                "UPDATE sessions SET title = ?2 WHERE id = ?1",
                params![session_id, title],
            )?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        let _ = session_status; // The value also validates the session row above.
        Ok(Turn {
            id: turn_id,
            session_id: session_id.to_owned(),
            status: TurnStatus::Running,
            command_id: command_id.to_owned(),
            configuration,
            replayed: false,
        })
    }

    pub fn finish_turn(&self, turn_id: &str, status: TurnStatus) -> Result<()> {
        validate_id(turn_id, "turn id")?;
        if !status.is_terminal() {
            return Err(Error::InvalidInput("finish status must be terminal".into()));
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if turn.status.is_terminal() {
            if turn.status == status {
                transaction.commit()?;
                return Ok(());
            }
            return Err(Error::Conflict(format!(
                "turn {turn_id} is already {}",
                turn.status.as_str()
            )));
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE turns SET status = ?2, finished_at = ?3 WHERE id = ?1",
            params![turn_id, status.as_str(), timestamp],
        )?;
        transaction.execute(
            "UPDATE approvals SET state = 'cancelled'
             WHERE turn_id = ?1 AND state = 'pending'",
            [turn_id],
        )?;
        let session_status = if status == TurnStatus::Interrupted {
            SessionStatus::Interrupted
        } else {
            SessionStatus::Idle
        };
        transaction.execute(
            "UPDATE sessions SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![turn.session_id, session_status.as_str(), timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn request_approval(
        &self,
        turn_id: &str,
        native_request_id: &str,
        summary: &str,
    ) -> Result<Approval> {
        validate_id(turn_id, "turn id")?;
        validate_text(native_request_id, "native request id", 512)?;
        validate_text(summary, "approval summary", 64 * 1024)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if !matches!(
            turn.status,
            TurnStatus::Running | TurnStatus::AwaitingApproval
        ) {
            return Err(Error::InvalidState(format!(
                "turn {turn_id} is not awaiting an approval"
            )));
        }
        if let Some(existing) =
            load_approval_by_native_id(&transaction, turn_id, native_request_id)?
        {
            if existing.summary != summary {
                return Err(Error::Conflict(format!(
                    "native request id {native_request_id} was already bound to another approval"
                )));
            }
            transaction.commit()?;
            return Ok(existing);
        }
        let pending: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM approvals WHERE turn_id = ?1 AND state = 'pending'",
            [turn_id],
            |row| row.get(0),
        )?;
        if pending >= MAX_PENDING_APPROVALS as i64 {
            return Err(Error::LimitExceeded(format!(
                "at most {MAX_PENDING_APPROVALS} pending approvals per turn"
            )));
        }
        let approval = Approval {
            id: new_id(),
            turn_id: turn_id.to_owned(),
            session_id: turn.session_id.clone(),
            summary: summary.to_owned(),
            state: ApprovalState::Pending,
        };
        transaction.execute(
            "INSERT INTO approvals(id, turn_id, session_id, native_request_id, summary, state, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)",
            params![
                approval.id,
                approval.turn_id,
                approval.session_id,
                native_request_id,
                approval.summary,
                now_millis()
            ],
        )?;
        transaction.execute(
            "UPDATE turns SET status = 'awaitingApproval' WHERE id = ?1",
            [turn_id],
        )?;
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE sessions SET status = 'awaitingApproval', updated_at = ?2 WHERE id = ?1",
            params![turn.session_id, timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(approval)
    }

    pub fn answer_approval(&self, approval_id: &str, turn_id: &str, allow: bool) -> Result<()> {
        let state = if allow {
            ApprovalState::Allowed
        } else {
            ApprovalState::Denied
        };
        self.resolve_approval(approval_id, turn_id, state)
    }

    pub fn revoke_approval(&self, approval_id: &str, turn_id: &str) -> Result<()> {
        self.resolve_approval(approval_id, turn_id, ApprovalState::Cancelled)
    }

    fn resolve_approval(
        &self,
        approval_id: &str,
        turn_id: &str,
        wanted: ApprovalState,
    ) -> Result<()> {
        validate_id(approval_id, "approval id")?;
        validate_id(turn_id, "turn id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (session_id, state): (String, ApprovalState) = transaction
            .query_row(
                "SELECT session_id, state FROM approvals WHERE id = ?1 AND turn_id = ?2",
                params![approval_id, turn_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        ApprovalState::from_db(&row.get::<_, String>(1)?)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| {
                Error::Conflict(format!(
                    "approval {approval_id} is not bound to turn {turn_id}"
                ))
            })?;
        if state != ApprovalState::Pending {
            return Err(Error::Conflict(format!(
                "approval {approval_id} was already answered as {}",
                state.as_str()
            )));
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE approvals SET state = ?2, answered_at = ?3 WHERE id = ?1",
            params![approval_id, wanted.as_str(), timestamp],
        )?;
        let pending: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM approvals WHERE turn_id = ?1 AND state = 'pending')",
            [turn_id],
            |row| row.get(0),
        )?;
        let next_status = if pending {
            "awaitingApproval"
        } else {
            "running"
        };
        transaction.execute(
            "UPDATE turns SET status = ?2 WHERE id = ?1 AND status = 'awaitingApproval'",
            params![turn_id, next_status],
        )?;
        transaction.execute(
            "UPDATE sessions SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![session_id, next_status, timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn pending_approvals(&self, session_id: &str) -> Result<Vec<Approval>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        if !exists(
            &connection,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let mut statement = connection.prepare(
            "SELECT id, turn_id, session_id, summary, state
             FROM approvals WHERE session_id = ?1 AND state = 'pending'
             ORDER BY created_at ASC, id ASC LIMIT ?2",
        )?;
        let approvals = statement
            .query_map(params![session_id, MAX_PENDING_APPROVALS as i64], |row| {
                Ok(Approval {
                    id: row.get(0)?,
                    turn_id: row.get(1)?,
                    session_id: row.get(2)?,
                    summary: row.get(3)?,
                    state: ApprovalState::from_db(&row.get::<_, String>(4)?)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(approvals)
    }

    /// Writes bytes to a temporary file, fsyncs, atomically installs the hash
    /// path, then records the object. A database row is never created first.
    pub fn put_blob(&self, bytes: &[u8]) -> Result<String> {
        if bytes.len() > MAX_BLOB_BYTES {
            return Err(Error::LimitExceeded(format!(
                "blob is larger than {MAX_BLOB_BYTES} bytes"
            )));
        }
        let hash = digest_hex(bytes);
        let destination = blob_path(&self.inner.blob_dir, &hash)?;
        if destination.exists() {
            let metadata = fs::metadata(&destination)?;
            if metadata.len() != bytes.len() as u64 {
                return Err(Error::Integrity(format!("blob hash collision at {hash}")));
            }
        } else {
            let temporary = self
                .inner
                .blob_dir
                .join(format!(".{hash}.{}.tmp", new_id()));
            let write_result = (|| -> io::Result<()> {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&temporary)?;
                file.write_all(bytes)?;
                file.sync_all()?;
                match fs::rename(&temporary, &destination) {
                    Ok(()) => Ok(()),
                    Err(error) if destination.exists() => {
                        let _ = fs::remove_file(&temporary);
                        if fs::metadata(&destination)?.len() == bytes.len() as u64 {
                            Ok(())
                        } else {
                            Err(error)
                        }
                    }
                    Err(error) => Err(error),
                }
            })();
            if write_result.is_err() {
                let _ = fs::remove_file(&temporary);
            }
            write_result?;
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(size) = transaction
            .query_row("SELECT size FROM blobs WHERE hash = ?1", [&hash], |row| {
                row.get::<_, i64>(0)
            })
            .optional()?
        {
            if size != bytes.len() as i64 {
                return Err(Error::Integrity(format!("blob size collision at {hash}")));
            }
            transaction.commit()?;
            return Ok(hash);
        }
        transaction.execute(
            "INSERT INTO blobs(hash, size, created_at) VALUES (?1, ?2, ?3)",
            params![hash, bytes.len() as i64, now_millis()],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(hash)
    }

    pub fn read_blob(&self, hash: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        validate_hash(hash)?;
        validate_read_range(offset, length)?;
        let path = blob_path(&self.inner.blob_dir, hash)?;
        let metadata = fs::metadata(&path).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                Error::BlobMissing(hash.to_owned())
            } else {
                Error::Io(error)
            }
        })?;
        if metadata.len() > MAX_BLOB_BYTES as u64 {
            return Err(Error::Integrity(format!(
                "blob {hash} exceeds configured size"
            )));
        }
        let mut file = File::open(path)?;
        if offset >= metadata.len() || length == 0 {
            return Ok(Vec::new());
        }
        file.seek(SeekFrom::Start(offset))?;
        let to_read = length.min((metadata.len() - offset) as usize);
        let mut output = vec![0; to_read];
        file.read_exact(&mut output)?;
        Ok(output)
    }

    fn lock_connection(&self) -> Result<MutexGuard<'_, Connection>> {
        self.inner.connection.lock().map_err(|_| Error::Poisoned)
    }
}

fn initialize_or_check_schema(connection: &Connection) -> Result<()> {
    let has_meta: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if has_meta.is_none() {
        let has_any_table: Option<String> = connection
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if has_any_table.is_some() {
            return Err(Error::SchemaMismatch {
                expected: SCHEMA_VERSION,
                found: "unversioned".into(),
            });
        }
        let transaction = connection.unchecked_transaction()?;
        transaction.execute_batch(
            "CREATE TABLE meta (
                 key TEXT PRIMARY KEY NOT NULL,
                 value TEXT NOT NULL
             );
             INSERT INTO meta(key, value) VALUES ('schema_version', '3');
             INSERT INTO meta(key, value) VALUES ('revision', '0');
             CREATE TABLE projects (
                 id TEXT PRIMARY KEY NOT NULL,
                 name TEXT NOT NULL,
                 path TEXT NOT NULL UNIQUE,
                 icon TEXT NOT NULL DEFAULT 'folder' CHECK(icon IN ('folder', 'code', 'terminal', 'git', 'briefcase')),
                 created_at INTEGER NOT NULL
             );
             CREATE TABLE sessions (
                 id TEXT PRIMARY KEY NOT NULL,
                 project_id TEXT REFERENCES projects(id),
                 title TEXT NOT NULL,
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 model TEXT NOT NULL,
                 reasoning_effort TEXT NOT NULL DEFAULT '',
                 permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                 execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                 session_mode TEXT NOT NULL DEFAULT 'default' CHECK(session_mode IN ('default', 'persistent')),
                 native_context TEXT,
                 status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'awaitingApproval', 'interrupted')),
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL,
                 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1))
             );
             CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);
             CREATE TABLE turns (
                 id TEXT PRIMARY KEY NOT NULL,
                 session_id TEXT NOT NULL REFERENCES sessions(id),
                 command_id TEXT NOT NULL,
                 input TEXT NOT NULL,
                 input_hash TEXT NOT NULL,
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 model TEXT NOT NULL,
                 reasoning_effort TEXT NOT NULL DEFAULT '',
                 permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                 execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                 session_mode TEXT NOT NULL DEFAULT 'default' CHECK(session_mode IN ('default', 'persistent')),
                 status TEXT NOT NULL CHECK(status IN ('running', 'awaitingApproval', 'completed', 'failed', 'cancelled', 'interrupted')),
                 assistant_message_id TEXT,
                 started_at INTEGER NOT NULL,
                 finished_at INTEGER,
                 UNIQUE(command_id)
             );
             CREATE UNIQUE INDEX turns_one_active_idx ON turns(session_id)
                 WHERE status IN ('running', 'awaitingApproval');
             CREATE INDEX turns_session_state_idx ON turns(session_id, status, started_at);
             CREATE TABLE messages (
                 id TEXT PRIMARY KEY NOT NULL,
                 session_id TEXT NOT NULL REFERENCES sessions(id),
                 turn_id TEXT REFERENCES turns(id),
                 sequence INTEGER NOT NULL,
                 role TEXT NOT NULL,
                 text TEXT NOT NULL,
                 text_bytes INTEGER NOT NULL CHECK(text_bytes >= 0),
                 created_at INTEGER NOT NULL,
                 UNIQUE(session_id, sequence)
             );
             CREATE INDEX messages_session_sequence_idx ON messages(session_id, sequence DESC);
             CREATE TABLE message_chunks (
                 message_id TEXT NOT NULL REFERENCES messages(id),
                 byte_offset INTEGER NOT NULL CHECK(byte_offset >= 0),
                 content BLOB NOT NULL CHECK(length(content) > 0 AND length(content) <= 65536),
                 PRIMARY KEY(message_id, byte_offset)
             ) WITHOUT ROWID;
             CREATE TABLE approvals (
                 id TEXT PRIMARY KEY NOT NULL,
                 turn_id TEXT NOT NULL REFERENCES turns(id),
                 session_id TEXT NOT NULL REFERENCES sessions(id),
                 native_request_id TEXT NOT NULL,
                 summary TEXT NOT NULL,
                 state TEXT NOT NULL CHECK(state IN ('pending', 'allowed', 'denied', 'cancelled')),
                 created_at INTEGER NOT NULL,
                 answered_at INTEGER,
                 UNIQUE(turn_id, native_request_id)
             );
             CREATE INDEX approvals_session_pending_idx ON approvals(session_id, state, created_at, id);
             CREATE TABLE blobs (
                 hash TEXT PRIMARY KEY NOT NULL,
                 size INTEGER NOT NULL CHECK(size >= 0),
                 created_at INTEGER NOT NULL
             );
             CREATE TABLE ui_preferences (
                 key TEXT PRIMARY KEY NOT NULL CHECK(length(CAST(key AS BLOB)) <= 64),
                 value TEXT NOT NULL CHECK(length(CAST(value AS BLOB)) <= 16384)
             );
             CREATE TABLE backend_settings (
                 id TEXT PRIMARY KEY NOT NULL CHECK(id IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 ordinal INTEGER NOT NULL UNIQUE,
                 enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
                 configured_path TEXT NOT NULL,
                 default_model TEXT NOT NULL,
                 launch_mode TEXT NOT NULL DEFAULT 'direct' CHECK(launch_mode IN ('direct', 'magpie')),
                 magpie_executable TEXT NOT NULL DEFAULT ''
             );
             INSERT INTO backend_settings(id, ordinal, enabled, configured_path, default_model) VALUES
                 ('claude', 0, 1, '', ''),
                 ('codex', 1, 1, '', ''),
                 ('pi', 2, 1, '', ''),
                 ('antigravity', 3, 1, '', ''),
                 ('opencode', 4, 1, '', ''),
                 ('fixture', 5, 1, '', '');
             CREATE TABLE agent_defaults (
                 id INTEGER PRIMARY KEY CHECK(id = 1),
                 default_backend TEXT NOT NULL CHECK(default_backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 default_permission_mode TEXT NOT NULL CHECK(default_permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access'))
             );
             INSERT INTO agent_defaults(id, default_backend, default_permission_mode)
                 VALUES (1, 'claude', 'ask-for-approval');",
        )?;
        project_icons::create_schema(&transaction)?;
        attachments::create_schema(&transaction)?;
        timeline::create_schema(&transaction)?;
        collaboration::create_schema(&transaction)?;
        native_transcript::create_schema(&transaction)?;
        native_context::create_schema(&transaction)?;
        persistent::create_schema(&transaction)?;
        kanban::create_schema(&transaction)?;
        transaction.commit()?;
        return Ok(());
    }
    let version: String = connection
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| Error::SchemaMismatch {
            expected: SCHEMA_VERSION,
            found: "missing".into(),
        })?;
    let parsed = version.parse::<u32>().map_err(|_| Error::SchemaMismatch {
        expected: SCHEMA_VERSION,
        found: version.clone(),
    })?;
    if parsed == 1 {
        migrate_schema_v1_to_v2(connection)?;
        migrate_schema_v2_to_v3(connection)?;
    } else if parsed == 2 {
        migrate_schema_v2_to_v3(connection)?;
    } else if parsed != SCHEMA_VERSION {
        return Err(Error::SchemaMismatch {
            expected: SCHEMA_VERSION,
            found: version,
        });
    }
    project_icons::create_schema(connection)?;
    attachments::create_schema(connection)?;
    timeline::create_schema(connection)?;
    native_transcript::create_schema(connection)?;
    native_context::create_schema(connection)?;
    persistent::create_schema(connection)?;
    kanban::create_schema(connection)?;
    Ok(())
}

fn migrate_schema_v1_to_v2(connection: &Connection) -> Result<()> {
    connection.execute_batch("PRAGMA foreign_keys = OFF;")?;
    let transaction = connection.unchecked_transaction()?;
    transaction.execute_batch(
        "CREATE TABLE sessions_v2 (
             id TEXT PRIMARY KEY NOT NULL,
             project_id TEXT REFERENCES projects(id),
             title TEXT NOT NULL,
             backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
             model TEXT NOT NULL,
             reasoning_effort TEXT NOT NULL DEFAULT '',
             permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
             execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
             native_context TEXT,
             status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'awaitingApproval', 'interrupted')),
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL,
             archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1))
         );
         INSERT INTO sessions_v2(id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, native_context, status, created_at, updated_at, archived)
             SELECT id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, native_context, status, created_at, updated_at, archived FROM sessions;
         DROP TABLE sessions;
         ALTER TABLE sessions_v2 RENAME TO sessions;
         CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);
         UPDATE meta SET value = '2' WHERE key = 'schema_version';",
    )?;
    let violation: Option<(String, Option<i64>, String, i64)> = transaction
        .query_row("PRAGMA foreign_key_check", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()?;
    if let Some((table, rowid, parent, foreign_key)) = violation {
        return Err(Error::Integrity(format!(
            "schema migration found a foreign key violation in {table} row {rowid:?} referencing {parent} constraint {foreign_key}"
        )));
    }
    transaction.commit()?;
    Ok(())
}

fn table_has_column(connection: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(names.iter().any(|name| name == column))
}

fn migrate_schema_v2_to_v3(connection: &Connection) -> Result<()> {
    let has_session_mode = table_has_column(connection, "sessions", "session_mode")?;
    let has_turn_mode = table_has_column(connection, "turns", "session_mode")?;
    let transaction = connection.unchecked_transaction()?;
    if !has_session_mode {
        transaction.execute_batch(
            "ALTER TABLE sessions ADD COLUMN session_mode TEXT NOT NULL DEFAULT 'default'
                 CHECK(session_mode IN ('default', 'persistent'));",
        )?;
    }
    if !has_turn_mode {
        transaction.execute_batch(
            "ALTER TABLE turns ADD COLUMN session_mode TEXT NOT NULL DEFAULT 'default'
                 CHECK(session_mode IN ('default', 'persistent'));",
        )?;
    }
    transaction.execute_batch("UPDATE meta SET value = '3' WHERE key = 'schema_version';")?;
    transaction.commit()?;
    Ok(())
}

fn recover_active_work(connection: &Connection) -> Result<()> {
    let transaction = connection.unchecked_transaction()?;
    let timestamp = now_millis();
    let changed = transaction.execute(
        "UPDATE turns SET status = 'interrupted', finished_at = COALESCE(finished_at, ?1)
         WHERE status IN ('running', 'awaitingApproval')",
        [timestamp],
    )?;
    transaction.execute(
        "UPDATE approvals SET state = 'cancelled', answered_at = COALESCE(answered_at, ?1)
         WHERE state = 'pending' AND turn_id IN (
             SELECT id FROM turns WHERE status = 'interrupted'
         )",
        [timestamp],
    )?;
    let session_changed = transaction.execute(
        "UPDATE sessions SET status = 'interrupted', updated_at = ?1
         WHERE status IN ('running', 'awaitingApproval')",
        [timestamp],
    )?;
    if changed > 0 || session_changed > 0 {
        bump_revision(&transaction)?;
    }
    transaction.commit()?;
    Ok(())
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
        .query_row(sql, params, |_| Ok(()))
        .optional()?
        .is_some())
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
        .query_row(
            "SELECT id, project_id, title, backend, model, permission_mode, execution_mode, status, created_at, updated_at, archived, reasoning_effort, session_mode
             FROM sessions WHERE id = ?1",
            [id],
            session_from_row,
        )
        .optional()?)
}

fn ensure_session_inactive_for_delete(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    let session =
        load_session(transaction, id)?.ok_or_else(|| Error::NotFound(format!("session {id}")))?;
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
            "cannot delete active session {id}; stop running or awaiting-approval work first"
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
    let sequence: i64 = connection.query_row(
        "SELECT COALESCE(MAX(sequence), 0) + 1 FROM messages WHERE session_id = ?1",
        [session_id],
        |row| row.get(0),
    )?;
    Ok(sequence)
}

fn bump_revision(connection: &impl Deref<Target = Connection>) -> Result<()> {
    connection.execute(
        "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'revision'",
        [],
    )?;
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
        .query_row(
            "SELECT id, session_id, status, assistant_message_id FROM turns WHERE id = ?1",
            [turn_id],
            |row| {
                Ok(TurnState {
                    session_id: row.get(1)?,
                    status: TurnStatus::from_db(&row.get::<_, String>(2)?)?,
                    assistant_message_id: row.get(3)?,
                })
            },
        )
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
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;
    use std::thread;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("oint-core-test-{}", new_id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> (TempDir, Workbench, Project, Session) {
        let directory = TempDir::new();
        let workbench = Workbench::open(&directory.0).unwrap();
        let project = workbench.add_project("C:/repo", "repo").unwrap();
        let session = workbench
            .create_session(&project.id, "fixture", "Test")
            .unwrap();
        (directory, workbench, project, session)
    }

    #[test]
    fn project_path_queries_track_metadata_and_removal_without_mutating_state() {
        let (_directory, workbench, project, _session) = setup();
        let revision = workbench.overview().unwrap().revision;
        assert_eq!(
            workbench.project_path(&project.id).unwrap(),
            PathBuf::from(&project.path)
        );
        assert_eq!(
            workbench.first_project_path().unwrap(),
            Some(PathBuf::from(&project.path))
        );
        assert_eq!(workbench.overview().unwrap().revision, revision);
        workbench
            .update_project(&project.id, "Renamed", "code")
            .unwrap();
        assert_eq!(
            workbench.project_path(&project.id).unwrap(),
            PathBuf::from(&project.path)
        );
        assert!(matches!(
            workbench.project_path(""),
            Err(Error::InvalidInput(_))
        ));
        workbench.remove_project(&project.id).unwrap();
        assert!(matches!(
            workbench.project_path(&project.id),
            Err(Error::NotFound(_))
        ));
        assert_eq!(workbench.first_project_path().unwrap(), None);
    }

    #[test]
    fn standalone_sessions_persist_without_project_association() {
        let directory = TempDir::new();
        let workbench = Workbench::open(&directory.0).unwrap();
        let session = workbench
            .create_session("", "fixture", "Home session")
            .unwrap();
        assert!(session.project_id.is_empty());
        assert_eq!(
            workbench.overview().unwrap().sessions,
            vec![session.clone()]
        );
        let stored_project_id: Option<String> = workbench
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT project_id FROM sessions WHERE id = ?1",
                [&session.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_project_id, None);
        assert!(workbench.overview().unwrap().projects.is_empty());
    }

    #[test]
    fn removing_project_does_not_remove_standalone_sessions() {
        let directory = TempDir::new();
        let workbench = Workbench::open(&directory.0).unwrap();
        let project = workbench.add_project("C:/repo", "repo").unwrap();
        let project_session = workbench
            .create_session(&project.id, "fixture", "Project session")
            .unwrap();
        let standalone = workbench
            .create_session("", "fixture", "Home session")
            .unwrap();
        workbench.remove_project(&project.id).unwrap();
        assert_eq!(
            workbench.overview().unwrap().sessions,
            vec![standalone.clone()]
        );
        assert!(matches!(
            workbench.delete_session(&project_session.id),
            Err(Error::NotFound(_))
        ));
    }

    #[test]
    fn agent_settings_and_backend_configuration_are_typed_and_persistent() {
        let directory = TempDir::new();
        let workbench = Workbench::open(&directory.0).unwrap();
        let initial = workbench.agent_settings().unwrap();
        assert_eq!(initial.default_backend, BackendId::Claude);
        assert_eq!(
            initial.default_permission_mode,
            PermissionMode::AskForApproval
        );
        assert_eq!(initial.backends.len(), 6);

        let configured_path = directory.0.join("tools").join("codex.cmd");
        let configured_path = configured_path.to_str().unwrap();
        let updated = workbench
            .configure_backend("codex", false, configured_path, "configured-model")
            .unwrap();
        let codex = updated
            .backends
            .iter()
            .find(|backend| backend.id == BackendId::Codex)
            .unwrap();
        assert!(!codex.enabled);
        assert_eq!(codex.configured_path, configured_path);
        assert_eq!(codex.default_model, "configured-model");
        let updated = workbench.set_defaults("codex", "full-access").unwrap();
        assert_eq!(updated.default_backend, BackendId::Codex);
        assert_eq!(updated.default_permission_mode, PermissionMode::FullAccess);
        drop(workbench);

        let reopened = Workbench::open(&directory.0).unwrap();
        let settings = reopened.agent_settings().unwrap();
        assert_eq!(settings.default_backend, BackendId::Codex);
        assert_eq!(settings.default_permission_mode, PermissionMode::FullAccess);
        let codex = settings
            .backends
            .iter()
            .find(|backend| backend.id == BackendId::Codex)
            .unwrap();
        assert!(!codex.enabled);
        assert_eq!(codex.configured_path, configured_path);
        assert_eq!(codex.default_model, "configured-model");
    }

    #[test]
    fn current_permission_mode_round_trips() {
        assert!(PermissionMode::parse("cli-default").is_err());
        assert!(PermissionMode::from_db("cli-default").is_err());
        assert!(serde_json::from_str::<PermissionMode>("\"cli-default\"").is_err());
        assert_eq!(
            serde_json::to_string(&PermissionMode::AskForApproval).unwrap(),
            "\"ask-for-approval\""
        );
        assert_eq!(
            PermissionMode::from_db("ask-for-approval").unwrap(),
            PermissionMode::AskForApproval
        );
    }

    #[test]
    fn configuration_rejects_unknown_values_relative_paths_and_oversized_input() {
        let (_directory, workbench, _project, session) = setup();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.configure_backend("unknown", true, "", ""),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.configure_backend("claude", true, "relative/cli", ""),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.configure_backend("claude", true, &"x".repeat(4097), ""),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.configure_backend("claude", true, "", &"m".repeat(513)),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.set_defaults("unknown", "auto-edit"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.set_defaults("fixture", "plan"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.configure_session(&session.id, "unknown", "", "auto-edit"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.configure_session(&session.id, "claude", "", "invalid"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.configure_session(&session.id, "claude", &"m".repeat(513), "auto-edit"),
            Err(Error::LimitExceeded(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
    }

    #[test]
    fn turn_configuration_is_snapshotted_and_archived_sessions_are_read_only() {
        let (_directory, workbench, project, session) = setup();
        let configured = workbench
            .configure_session(&session.id, "codex", "model-a", "ask-for-approval")
            .unwrap();
        assert_eq!(configured.backend, BackendId::Codex);
        assert_eq!(configured.execution_mode, ExecutionMode::Native);
        let turn = workbench
            .start_turn(&session.id, "snapshot-one", "hello")
            .unwrap();
        assert_eq!(turn.configuration.backend, BackendId::Codex);
        assert_eq!(turn.configuration.model, "model-a");
        assert_eq!(
            turn.configuration.permission_mode,
            PermissionMode::AskForApproval
        );
        assert_eq!(turn.configuration.execution_mode, ExecutionMode::Native);

        workbench
            .configure_session(&session.id, "pi", "model-b", "full-access")
            .unwrap();
        let replay = workbench
            .start_turn(&session.id, "snapshot-one", "hello")
            .unwrap();
        assert!(replay.replayed);
        assert_eq!(replay.configuration.backend, BackendId::Codex);
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        let next = workbench
            .start_turn(&session.id, "snapshot-two", "again")
            .unwrap();
        assert_eq!(next.configuration.backend, BackendId::Pi);
        assert_eq!(next.configuration.model, "model-b");
        workbench
            .finish_turn(&next.id, TurnStatus::Completed)
            .unwrap();

        workbench.set_session_archived(&session.id, true).unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.configure_session(&session.id, "fixture", "", "auto-edit"),
            Err(Error::InvalidState(_))
        ));
        assert!(matches!(
            workbench.rename_session(&session.id, "Archived rename"),
            Err(Error::InvalidState(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        assert_eq!(before.projects[0].id, project.id);
    }

    #[test]
    fn creates_persists_and_serializes_camel_case_dtos() {
        let (_directory, workbench, _project, session) = setup();
        let turn = workbench.start_turn(&session.id, "cmd-1", "hello").unwrap();
        workbench.append_text(&turn.id, "世界").unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        let overview = workbench.overview().unwrap();
        assert_eq!(overview.sessions[0].status, SessionStatus::Idle);
        let page = workbench.read_messages(&session.id, None, 10).unwrap();
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.items[1].text, "世界");
        assert_eq!(page.items[1].text_bytes, 6);
        assert!(!page.items[1].text_truncated);
        assert_eq!(
            serde_json::to_value(&page.items[1]).unwrap()["textBytes"],
            json!(6)
        );
    }

    #[test]
    fn lifecycle_metadata_and_preferences_persist_on_reopen() {
        let (directory, workbench, project, session) = setup();
        assert_eq!(project.icon, "folder");
        assert!(session.created_at > 0);
        assert_eq!(session.created_at, session.updated_at);
        assert!(!session.archived);

        let before = workbench.overview().unwrap().revision;
        let updated_project = workbench
            .update_project(&project.id, "Workbench", "code")
            .unwrap();
        assert_eq!(updated_project.id, project.id);
        assert_eq!(updated_project.path, project.path);
        assert_eq!(updated_project.name, "Workbench");
        assert_eq!(updated_project.icon, "code");
        let renamed = workbench.rename_session(&session.id, "Renamed").unwrap();
        assert_eq!(renamed.created_at, session.created_at);
        assert!(renamed.updated_at >= session.updated_at);
        let archived = workbench.set_session_archived(&session.id, true).unwrap();
        assert_eq!(archived.title, "Renamed");
        assert_eq!(archived.created_at, session.created_at);
        assert!(archived.updated_at >= renamed.updated_at);
        assert!(archived.archived);
        workbench
            .set_preference("selectedSession", &session.id)
            .unwrap();
        workbench.set_preference("appearance", "dark").unwrap();
        workbench.set_preference("selectedSession", "").unwrap();
        let saved = workbench.overview().unwrap();
        assert_eq!(saved.revision, before + 6);
        assert_eq!(saved.projects, vec![updated_project]);
        assert_eq!(saved.sessions, vec![archived.clone()]);

        // Repeating metadata/preferences is a no-op, not another activity update.
        workbench
            .update_project(&project.id, "Workbench", "code")
            .unwrap();
        assert!(matches!(
            workbench.rename_session(&session.id, "Renamed"),
            Err(Error::InvalidState(_))
        ));
        assert_eq!(
            workbench.set_session_archived(&session.id, true).unwrap(),
            archived
        );
        workbench.set_preference("appearance", "dark").unwrap();
        assert_eq!(workbench.overview().unwrap(), saved);
        let preferences = workbench.get_preferences().unwrap();
        assert_eq!(
            preferences,
            vec![
                ("appearance".into(), "dark".into()),
                ("selectedSession".into(), "".into())
            ]
        );
        drop(workbench);

        let reopened = Workbench::open(&directory.0).unwrap();
        assert_eq!(reopened.overview().unwrap(), saved);
        assert_eq!(reopened.get_preferences().unwrap(), preferences);
        let restored = reopened.set_session_archived(&session.id, false).unwrap();
        assert!(!restored.archived);
        assert_eq!(restored.created_at, session.created_at);
        assert!(restored.updated_at >= archived.updated_at);
        reopened
            .start_turn(&session.id, "restored", "hello again")
            .unwrap();
    }

    #[test]
    fn project_image_avatars_persist_and_can_return_to_initials() {
        let (directory, workbench, project, _session) = setup();
        let builtin = workbench
            .update_project(&project.id, "Avatar project", "oint")
            .unwrap();
        assert_eq!(builtin.icon, "oint");
        assert_eq!(builtin.path, project.path);
        let bytes = b"project avatar image bytes";
        let hash = workbench.put_blob(bytes).unwrap();
        let icon = format!("image:{hash}");
        let saved = workbench
            .update_project(&project.id, "Avatar project", &icon)
            .unwrap();
        let overview = workbench.overview().unwrap();
        assert_eq!(overview.projects, vec![saved]);
        workbench
            .update_project(&project.id, "Avatar project", &icon)
            .unwrap();
        assert_eq!(workbench.overview().unwrap(), overview);
        drop(workbench);

        let reopened = Workbench::open(&directory.0).unwrap();
        assert_eq!(reopened.overview().unwrap(), overview);
        assert_eq!(
            reopened.read_blob(&hash, 0, bytes.len()).unwrap(),
            bytes.to_vec()
        );
        let restored = reopened
            .update_project(&project.id, "Avatar project", "folder")
            .unwrap();
        assert_eq!(restored.path, project.path);
        assert_eq!(reopened.overview().unwrap().projects, vec![restored]);
        let icon_count: i64 = reopened
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM project_icons", [], |row| row.get(0))
            .unwrap();
        assert_eq!(icon_count, 0);
    }

    #[test]
    fn project_image_avatars_reject_missing_empty_and_oversized_blobs() {
        let (_directory, workbench, project, _session) = setup();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.update_project(
                &project.id,
                "Avatar project",
                &format!("image:{}", "0".repeat(64))
            ),
            Err(Error::BlobMissing(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        let max_size_image = vec![0; project_icons::MAX_IMAGE_BYTES];
        let max_size_hash = workbench.put_blob(&max_size_image).unwrap();
        let max_size_icon = format!("image:{max_size_hash}");
        let saved = workbench
            .update_project(&project.id, "Avatar project", &max_size_icon)
            .unwrap();
        assert_eq!(saved.icon, max_size_icon);
        for bytes in [Vec::new(), vec![0; project_icons::MAX_IMAGE_BYTES + 1]] {
            let hash = workbench.put_blob(&bytes).unwrap();
            let before = workbench.overview().unwrap();
            assert!(matches!(
                workbench.update_project(&project.id, "Avatar project", &format!("image:{hash}")),
                Err(Error::LimitExceeded(_))
            ));
            assert_eq!(workbench.overview().unwrap(), before);
        }
    }

    #[test]
    fn active_sessions_can_be_renamed_but_not_archived() {
        let (_directory, workbench, _project, session) = setup();
        let turn = workbench
            .start_turn(&session.id, "archive-guard", "input")
            .unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.set_session_archived(&session.id, true),
            Err(Error::InvalidState(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        let renamed = workbench
            .rename_session(&session.id, "While running")
            .unwrap();
        assert_eq!(renamed.status, SessionStatus::Running);
        assert_eq!(renamed.created_at, session.created_at);
        let approval = workbench
            .request_approval(&turn.id, "archive-approval", "approve")
            .unwrap();
        assert!(matches!(
            workbench.set_session_archived(&session.id, true),
            Err(Error::InvalidState(_))
        ));
        let renamed = workbench
            .rename_session(&session.id, "While approving")
            .unwrap();
        assert_eq!(renamed.status, SessionStatus::AwaitingApproval);
        workbench
            .answer_approval(&approval.id, &turn.id, true)
            .unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        workbench.set_session_archived(&session.id, true).unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.start_turn(&session.id, "archived-new", "input"),
            Err(Error::InvalidState(_))
        ));
        assert!(matches!(
            workbench.start_turn(&session.id, "archive-guard", "input"),
            Err(Error::InvalidState(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        assert_eq!(
            workbench
                .read_messages(&session.id, None, 10)
                .unwrap()
                .items
                .len(),
            1
        );
        workbench.set_session_archived(&session.id, false).unwrap();
        let replay = workbench
            .start_turn(&session.id, "archive-guard", "input")
            .unwrap();
        assert!(replay.replayed);
        assert_eq!(replay.id, turn.id);
        assert_eq!(replay.status, TurnStatus::Completed);
    }

    #[test]
    fn delete_session_removes_only_inactive_session_history_and_children() {
        let (_directory, workbench, _project, session) = setup();
        let turn = workbench
            .start_turn(&session.id, "delete-session", "local fixture input")
            .unwrap();
        workbench.append_text(&turn.id, "fixture response").unwrap();
        let approval = workbench
            .request_approval(&turn.id, "delete-approval", "fixture approval")
            .unwrap();

        let awaiting = workbench.overview().unwrap();
        assert!(matches!(
            workbench.delete_session(&session.id),
            Err(Error::InvalidState(message)) if message.contains("active session")
        ));
        assert_eq!(workbench.overview().unwrap(), awaiting);

        workbench
            .answer_approval(&approval.id, &turn.id, true)
            .unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        let before_delete = workbench.overview().unwrap();
        assert!(matches!(
            workbench.delete_session("missing-session"),
            Err(Error::NotFound(_))
        ));
        workbench.delete_session(&session.id).unwrap();

        let connection = workbench.lock_connection().unwrap();
        for (table, column) in [
            ("sessions", "id"),
            ("turns", "session_id"),
            ("messages", "session_id"),
            ("message_chunks", "message_id"),
            ("approvals", "session_id"),
        ] {
            let query = if table == "message_chunks" {
                "SELECT COUNT(*) FROM message_chunks WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?1)".to_owned()
            } else {
                format!("SELECT COUNT(*) FROM {table} WHERE {column} = ?1")
            };
            let count: i64 = connection
                .query_row(&query, [&session.id], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table} rows should be removed");
        }
        drop(connection);
        let after_delete = workbench.overview().unwrap();
        assert!(after_delete.sessions.is_empty());
        assert_eq!(after_delete.projects, before_delete.projects);
        assert_eq!(after_delete.revision, before_delete.revision + 1);
    }

    #[test]
    fn remove_project_is_atomic_around_active_sessions_and_keeps_project_directory() {
        let directory = TempDir::new();
        let home = directory.0.join("home");
        let project_path = directory.0.join("external-project");
        fs::create_dir(&project_path).unwrap();
        let workbench = Workbench::open(home).unwrap();
        let project = workbench
            .add_project(project_path.to_str().unwrap(), "external-project")
            .unwrap();
        let session = workbench
            .create_session(&project.id, "fixture", "Test")
            .unwrap();
        let marker = project_path.join("preserve-this-file");
        fs::write(&marker, b"project files are outside the workbench").unwrap();
        let other = workbench
            .create_session(&project.id, "fixture", "Other")
            .unwrap();
        let old_turn = workbench
            .start_turn(
                &session.id,
                "project-delete-history",
                "preserve no database history",
            )
            .unwrap();
        workbench.append_text(&old_turn.id, "old response").unwrap();
        workbench
            .finish_turn(&old_turn.id, TurnStatus::Completed)
            .unwrap();
        let active_turn = workbench
            .start_turn(&other.id, "project-delete-active", "still active")
            .unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.remove_project(&project.id),
            Err(Error::InvalidState(message)) if message.contains("active session")
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        assert_eq!(
            workbench
                .read_messages(&session.id, None, 10)
                .unwrap()
                .items
                .len(),
            2,
            "a rejected project deletion must not partially delete idle sessions"
        );
        workbench
            .finish_turn(&active_turn.id, TurnStatus::Completed)
            .unwrap();
        let before_delete = workbench.overview().unwrap();
        assert!(matches!(
            workbench.remove_project("missing-project"),
            Err(Error::NotFound(_))
        ));
        workbench.remove_project(&project.id).unwrap();
        assert!(
            marker.is_file(),
            "project directory and files must be untouched"
        );

        let connection = workbench.lock_connection().unwrap();
        for table in [
            "projects",
            "sessions",
            "turns",
            "messages",
            "message_chunks",
            "approvals",
        ] {
            let count: i64 = connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "{table} rows should be removed");
        }
        drop(connection);
        let after_delete = workbench.overview().unwrap();
        assert!(after_delete.projects.is_empty());
        assert!(after_delete.sessions.is_empty());
        assert_eq!(after_delete.revision, before_delete.revision + 1);
        drop(directory);
    }

    #[test]
    fn session_activity_timestamps_follow_mutations_not_replays() {
        let (_directory, workbench, _project, session) = setup();
        fn make_stale(workbench: &Workbench, id: &str) {
            workbench
                .lock_connection()
                .unwrap()
                .execute("UPDATE sessions SET updated_at = 1 WHERE id = ?1", [id])
                .unwrap();
        }
        fn check_updated(workbench: &Workbench, session: &Session) {
            let current = workbench.overview().unwrap().sessions.remove(0);
            assert!(current.updated_at > 1);
            assert_eq!(current.created_at, session.created_at);
        }
        make_stale(&workbench, &session.id);
        workbench.rename_session(&session.id, "New title").unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        workbench.set_session_archived(&session.id, true).unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        workbench.set_session_archived(&session.id, false).unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        let turn = workbench
            .start_turn(&session.id, "timestamp-turn", "input")
            .unwrap();
        check_updated(&workbench, &session);
        let before_replay = workbench.overview().unwrap();
        assert!(
            workbench
                .start_turn(&session.id, "timestamp-turn", "input")
                .unwrap()
                .replayed
        );
        workbench.append_text(&turn.id, "").unwrap();
        assert_eq!(workbench.overview().unwrap(), before_replay);
        make_stale(&workbench, &session.id);
        workbench.append_text(&turn.id, "first").unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        workbench.append_text(&turn.id, "second").unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        let approval = workbench
            .request_approval(&turn.id, "timestamp-approval", "approve")
            .unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        workbench
            .answer_approval(&approval.id, &turn.id, true)
            .unwrap();
        check_updated(&workbench, &session);
        make_stale(&workbench, &session.id);
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        check_updated(&workbench, &session);
        let before_repeat = workbench.overview().unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        assert_eq!(workbench.overview().unwrap(), before_repeat);
    }

    #[test]
    fn metadata_and_preferences_reject_invalid_or_unbounded_input() {
        let (_directory, workbench, project, session) = setup();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.update_project(&project.id, " ", "code"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.update_project(&project.id, &"x".repeat(513), "code"),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.update_project(&project.id, "Name", "unknown"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.update_project("missing", "Name", "folder"),
            Err(Error::NotFound(_))
        ));
        assert!(matches!(
            workbench.rename_session(&session.id, " \n"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.rename_session(&session.id, &"x".repeat(1025)),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.rename_session("missing", "Name"),
            Err(Error::NotFound(_))
        ));
        assert!(matches!(
            workbench.set_session_archived("missing", true),
            Err(Error::NotFound(_))
        ));
        assert!(matches!(
            workbench.set_preference("", "value"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.set_preference(&"x".repeat(65), "value"),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.set_preference("key", &"x".repeat(MAX_PREFERENCE_VALUE_BYTES + 1)),
            Err(Error::LimitExceeded(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        for index in 0..MAX_PREFERENCES {
            workbench
                .set_preference(&format!("key-{index}"), "value")
                .unwrap();
        }
        assert!(matches!(
            workbench.set_preference("extra", "value"),
            Err(Error::LimitExceeded(_))
        ));
        workbench.set_preference("key-0", "changed").unwrap();
        assert_eq!(workbench.get_preferences().unwrap().len(), MAX_PREFERENCES);
    }

    #[test]
    fn previous_schema_is_rejected_without_changing_database() {
        let directory = TempDir::new();
        let database = directory.0.join(DB_FILE);
        let connection = Connection::open(&database).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta(key, value) VALUES ('schema_version', '7');
             CREATE TABLE existing_data(value TEXT NOT NULL);
             INSERT INTO existing_data(value) VALUES ('keep this data');",
            )
            .unwrap();
        drop(connection);
        let original = fs::read(&database).unwrap();
        assert!(
            matches!(Workbench::open(&directory.0), Err(Error::SchemaMismatch { expected: SCHEMA_VERSION, found }) if found == "7")
        );
        assert_eq!(fs::read(&database).unwrap(), original);
        let connection = Connection::open(&database).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT value FROM existing_data", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "keep this data"
        );
    }

    #[test]
    fn schema_v1_migration_preserves_session_rows_indexes_and_foreign_keys() {
        let directory = TempDir::new();
        let workbench = Workbench::open(&directory.0).unwrap();
        let project = workbench.add_project("C:/repo", "repo").unwrap();
        let session = workbench
            .create_session(&project.id, "fixture", "Migrated session")
            .unwrap();
        let turn = workbench
            .start_turn(&session.id, "migration-turn", "preserved input")
            .unwrap();
        workbench.append_text(&turn.id, "preserved output").unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        workbench
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE sessions SET native_context = 'native-ref', reasoning_effort = 'high', archived = 1 WHERE id = ?1",
                [&session.id],
            )
            .unwrap();
        let migrated_session = workbench.overview().unwrap().sessions.remove(0);
        drop(workbench);

        let database = directory.0.join(DB_FILE);
        let connection = Connection::open(&database).unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = OFF;
                 BEGIN IMMEDIATE;
                 CREATE TABLE sessions_v1 (
                     id TEXT PRIMARY KEY NOT NULL,
                     project_id TEXT NOT NULL REFERENCES projects(id),
                     title TEXT NOT NULL,
                     backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                     model TEXT NOT NULL,
                     reasoning_effort TEXT NOT NULL DEFAULT '',
                     permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                     execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                     native_context TEXT,
                     status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'awaitingApproval', 'interrupted')),
                     created_at INTEGER NOT NULL,
                     updated_at INTEGER NOT NULL,
                     archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1))
                 );
                 INSERT INTO sessions_v1 SELECT id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, native_context, status, created_at, updated_at, archived FROM sessions;
                 DROP INDEX sessions_project_idx;
                 DROP TABLE sessions;
                 ALTER TABLE sessions_v1 RENAME TO sessions;
                 CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);
                 UPDATE meta SET value = '1' WHERE key = 'schema_version';
                 COMMIT;",
            )
            .unwrap();
        drop(connection);

        let workbench = Workbench::open(&directory.0).unwrap();
        let overview = workbench.overview().unwrap();
        assert_eq!(overview.projects, vec![project]);
        assert_eq!(overview.sessions, vec![migrated_session]);
        let connection = workbench.lock_connection().unwrap();
        let native_context: Option<String> = connection
            .query_row(
                "SELECT native_context FROM sessions WHERE id = ?1",
                [&session.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(native_context.as_deref(), Some("native-ref"));
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM turns WHERE session_id = ?1",
                    [&session.id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM messages WHERE session_id = ?1",
                    [&session.id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
        let violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0);
        let index_columns = {
            let mut statement = connection
                .prepare("PRAGMA index_info(sessions_project_idx)")
                .unwrap();
            statement
                .query_map([], |row| row.get::<_, String>(2))
                .unwrap()
                .collect::<std::result::Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(index_columns, vec!["project_id", "created_at", "id"]);
        drop(connection);

        let standalone = workbench
            .create_session("", "fixture", "After migration")
            .unwrap();
        assert!(standalone.project_id.is_empty());
        assert_eq!(workbench.overview().unwrap().sessions.len(), 2);
    }

    #[test]
    fn keyset_pagination_is_bounded_and_ordered() {
        let (_directory, workbench, _project, session) = setup();
        for index in 0..105 {
            let command = format!("cmd-{index}");
            let turn = workbench
                .start_turn(&session.id, &command, &format!("input-{index}"))
                .unwrap();
            workbench
                .finish_turn(&turn.id, TurnStatus::Completed)
                .unwrap();
        }
        let first = workbench.read_messages(&session.id, None, 100).unwrap();
        assert_eq!(first.items.len(), 100);
        assert_eq!(first.items.first().unwrap().sequence, 6);
        assert_eq!(first.next_before, Some(6));
        let second = workbench
            .read_messages(&session.id, first.next_before, 100)
            .unwrap();
        assert_eq!(second.items.len(), 5);
        assert!(second.items.last().unwrap().sequence < first.items.first().unwrap().sequence);
        assert_eq!(second.next_before, None);
        assert!(matches!(
            workbench.read_messages(&session.id, None, 101),
            Err(Error::LimitExceeded(_))
        ));
    }

    #[test]
    fn command_idempotency_and_fingerprint_conflicts() {
        let (_directory, workbench, _project, session) = setup();
        let first = workbench.start_turn(&session.id, "same", "input").unwrap();
        let replay = workbench.start_turn(&session.id, "same", "input").unwrap();
        assert!(replay.replayed);
        assert_eq!(replay.id, first.id);
        assert!(matches!(
            workbench.start_turn(&session.id, "same", "other"),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            workbench.start_turn(&session.id, "another", "input"),
            Err(Error::Conflict(_))
        ));
        workbench
            .finish_turn(&first.id, TurnStatus::Completed)
            .unwrap();
        let replay_after_finish = workbench.start_turn(&session.id, "same", "input").unwrap();
        assert!(replay_after_finish.replayed);
    }

    #[test]
    fn replay_turn_is_read_only_for_new_matching_and_conflicting_commands() {
        let (_directory, workbench, project, session) = setup();
        let other = workbench
            .create_session(&project.id, "fixture", "Other")
            .unwrap();
        let attachment = workbench
            .store_attachment("notes.md", "text/markdown", b"notes")
            .unwrap();
        let before = workbench.overview().unwrap();
        assert!(
            workbench
                .replay_turn(&session.id, "new", "", std::slice::from_ref(&attachment))
                .unwrap()
                .is_none()
        );
        assert_eq!(workbench.overview().unwrap(), before);
        assert!(
            workbench
                .read_messages(&session.id, None, 10)
                .unwrap()
                .items
                .is_empty()
        );

        let turn = workbench
            .start_turn_with_attachments(
                &session.id,
                "replay",
                "read",
                std::slice::from_ref(&attachment),
            )
            .unwrap();
        let before = workbench.overview().unwrap();
        let messages = workbench.read_messages(&session.id, None, 10).unwrap();
        let connection = workbench.lock_connection().unwrap();
        let total_changes = connection.total_changes();
        drop(connection);
        let replay = workbench
            .replay_turn(
                &session.id,
                "replay",
                "read",
                std::slice::from_ref(&attachment),
            )
            .unwrap()
            .unwrap();
        assert_eq!(replay.id, turn.id);
        assert!(replay.replayed);
        assert_eq!(replay.configuration, turn.configuration);
        assert!(
            workbench
                .replay_turn(
                    &session.id,
                    "another",
                    "read",
                    std::slice::from_ref(&attachment)
                )
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            workbench.replay_turn(
                &session.id,
                "replay",
                "changed",
                std::slice::from_ref(&attachment)
            ),
            Err(Error::Conflict(_))
        ));
        let renamed = MessageAttachment {
            name: "renamed.md".into(),
            ..attachment.clone()
        };
        assert!(matches!(
            workbench.replay_turn(&session.id, "replay", "read", &[renamed]),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            workbench.replay_turn(
                &other.id,
                "replay",
                "read",
                std::slice::from_ref(&attachment)
            ),
            Err(Error::Conflict(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        assert_eq!(
            workbench.read_messages(&session.id, None, 10).unwrap(),
            messages
        );
        assert_eq!(
            workbench.lock_connection().unwrap().total_changes(),
            total_changes
        );
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        assert_eq!(
            workbench
                .replay_turn(
                    &session.id,
                    "replay",
                    "read",
                    std::slice::from_ref(&attachment)
                )
                .unwrap()
                .unwrap()
                .status,
            TurnStatus::Completed
        );
    }

    #[test]
    fn replay_turn_validates_session_and_attachment_metadata_without_mutating() {
        let (_directory, workbench, _project, session) = setup();
        let attachment = workbench
            .store_attachment("notes.md", "text/markdown", b"notes")
            .unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.replay_turn("missing", "new", "input", &[]),
            Err(Error::NotFound(_))
        ));
        assert!(matches!(
            workbench.replay_turn(&session.id, "new", "", &[]),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.replay_turn(
                &session.id,
                "new",
                "",
                &[MessageAttachment {
                    name: "../notes.md".into(),
                    ..attachment.clone()
                }]
            ),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.replay_turn(
                &session.id,
                "new",
                "",
                &[MessageAttachment {
                    hash: "0".repeat(64),
                    id: "0".repeat(64),
                    ..attachment
                }]
            ),
            Err(Error::BlobMissing(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
        workbench.set_session_archived(&session.id, true).unwrap();
        let archived = workbench.overview().unwrap();
        assert!(matches!(
            workbench.replay_turn(&session.id, "new", "input", &[]),
            Err(Error::InvalidState(_))
        ));
        assert_eq!(workbench.overview().unwrap(), archived);
    }

    #[test]
    fn first_prompt_names_only_default_sessions_and_manual_titles_survive() {
        let (_directory, workbench, project, _) = setup();
        let session = workbench
            .create_session(&project.id, "fixture", DEFAULT_SESSION_TITLE)
            .unwrap();
        let turn = workbench
            .start_turn(
                &session.id,
                "first-prompt",
                "  Implement session search\nwith tests",
            )
            .unwrap();
        assert_eq!(
            workbench
                .overview()
                .unwrap()
                .sessions
                .iter()
                .find(|item| item.id == session.id)
                .unwrap()
                .title,
            "Implement session search"
        );
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();

        let manual = workbench
            .create_session(&project.id, "fixture", "Untouched default")
            .unwrap();
        workbench
            .rename_session(&manual.id, "My session name")
            .unwrap();
        workbench
            .start_turn(&manual.id, "manual-prompt", "another prompt")
            .unwrap();
        let saved = workbench.overview().unwrap();
        assert_eq!(
            saved
                .sessions
                .iter()
                .find(|item| item.id == manual.id)
                .unwrap()
                .title,
            "My session name"
        );
    }

    #[test]
    fn approval_is_bound_to_turn_and_is_one_time() {
        let (_directory, workbench, _project, session) = setup();
        let turn = workbench.start_turn(&session.id, "cmd", "input").unwrap();
        let approval = workbench
            .request_approval(&turn.id, "native-1", "run command")
            .unwrap();
        assert_eq!(workbench.pending_approvals(&session.id).unwrap().len(), 1);
        let repeat = workbench
            .request_approval(&turn.id, "native-1", "run command")
            .unwrap();
        assert_eq!(repeat.id, approval.id);
        workbench
            .answer_approval(&approval.id, &turn.id, true)
            .unwrap();
        assert!(workbench.pending_approvals(&session.id).unwrap().is_empty());
        assert!(matches!(
            workbench.answer_approval(&approval.id, &turn.id, true),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            workbench.answer_approval(&approval.id, "wrong-turn", true),
            Err(Error::Conflict(_))
        ));
    }

    #[test]
    fn recovery_interupts_without_resending() {
        let directory = TempDir::new();
        {
            let workbench = Workbench::open(&directory.0).unwrap();
            let project = workbench.add_project("C:/repo", "repo").unwrap();
            let session = workbench
                .create_session(&project.id, "fixture", "Test")
                .unwrap();
            let turn = workbench.start_turn(&session.id, "cmd", "input").unwrap();
            workbench
                .request_approval(&turn.id, "native", "approve")
                .unwrap();
        }
        let workbench = Workbench::open(&directory.0).unwrap();
        let session = workbench
            .overview()
            .unwrap()
            .sessions
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(session.status, SessionStatus::Interrupted);
        let replay = workbench.start_turn(&session.id, "cmd", "input").unwrap();
        assert!(replay.replayed);
        assert_eq!(replay.status, TurnStatus::Interrupted);
        assert!(workbench.pending_approvals(&session.id).unwrap().is_empty());
    }

    #[test]
    fn attachments_are_durable_ordered_and_idempotent_with_turns() {
        let (directory, workbench, project, _original_session) = setup();
        let session = workbench
            .create_session(&project.id, "fixture", DEFAULT_SESSION_TITLE)
            .unwrap();
        let photo = workbench
            .store_attachment("photo.png", "image/png", b"pixels")
            .unwrap();
        let document = workbench
            .store_attachment("notes.md", "text/markdown", b"# notes")
            .unwrap();
        let turn = workbench
            .start_turn_with_attachments(
                &session.id,
                "attachment-turn",
                "",
                &[photo.clone(), document.clone()],
            )
            .unwrap();
        let page = workbench.read_messages(&session.id, None, 10).unwrap();
        assert_eq!(page.items[0].text, "");
        assert_eq!(
            page.items[0].attachments,
            vec![photo.clone(), document.clone()]
        );
        assert_eq!(
            workbench
                .overview()
                .unwrap()
                .sessions
                .iter()
                .find(|item| item.id == session.id)
                .unwrap()
                .title,
            "附件：photo.png"
        );
        assert_eq!(workbench.read_attachment(&photo).unwrap(), b"pixels");
        let materialized = workbench.materialize_attachment(&photo).unwrap();
        assert!(materialized.ends_with("photo.png"));
        assert_eq!(fs::read(&materialized).unwrap(), b"pixels");
        assert!(workbench.materialize_attachment(&photo).is_ok());
        assert!(
            workbench
                .start_turn_with_attachments(
                    &session.id,
                    "attachment-turn",
                    "",
                    &[photo.clone(), document.clone()]
                )
                .unwrap()
                .replayed
        );
        assert!(matches!(
            workbench.start_turn_with_attachments(
                &session.id,
                "attachment-turn",
                "",
                &[document.clone(), photo.clone()]
            ),
            Err(Error::Conflict(_))
        ));
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        drop(workbench);
        let reopened = Workbench::open(&directory.0).unwrap();
        assert_eq!(
            reopened.read_messages(&session.id, None, 10).unwrap().items[0].attachments,
            vec![photo.clone(), document]
        );
        assert_eq!(reopened.read_attachment(&photo).unwrap(), b"pixels");
    }

    #[test]
    fn attachment_pages_delete_with_their_messages_and_detect_stale_cache() {
        let (_directory, workbench, project, session) = setup();
        let first = workbench
            .store_attachment("first.md", "text/markdown", b"first")
            .unwrap();
        let second = workbench
            .store_attachment("second.png", "image/png", b"second")
            .unwrap();
        let input = "x".repeat(MAX_PREVIEW_BYTES + 10);
        let first_turn = workbench
            .start_turn_with_attachments(
                &session.id,
                "first-attachment",
                &input,
                std::slice::from_ref(&first),
            )
            .unwrap();
        workbench
            .finish_turn(&first_turn.id, TurnStatus::Completed)
            .unwrap();
        let second_turn = workbench
            .start_turn_with_attachments(
                &session.id,
                "second-attachment",
                "",
                std::slice::from_ref(&second),
            )
            .unwrap();
        workbench
            .finish_turn(&second_turn.id, TurnStatus::Completed)
            .unwrap();
        let latest = workbench.read_messages(&session.id, None, 1).unwrap();
        assert_eq!(latest.items[0].attachments, vec![second]);
        let older = workbench
            .read_messages(&session.id, latest.next_before, 1)
            .unwrap();
        assert_eq!(older.items[0].attachments, vec![first.clone()]);
        assert!(older.items[0].text_truncated);
        assert_eq!(
            workbench
                .read_message_text(&older.items[0].id, MAX_PREVIEW_BYTES as u64, 10)
                .unwrap(),
            b"xxxxxxxxxx"
        );
        let cache = workbench.materialize_attachment(&first).unwrap();
        fs::write(cache, b"other").unwrap();
        assert!(matches!(
            workbench.materialize_attachment(&first),
            Err(Error::Integrity(_))
        ));
        assert_eq!(workbench.read_attachment(&first).unwrap(), b"first");
        workbench.delete_session(&session.id).unwrap();
        assert_eq!(
            workbench
                .lock_connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM message_attachments", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let child = workbench
            .create_session(&project.id, "fixture", "child")
            .unwrap();
        let turn = workbench
            .start_turn_with_attachments(
                &child.id,
                "remove-attachment-project",
                "",
                std::slice::from_ref(&first),
            )
            .unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        workbench.remove_project(&project.id).unwrap();
        assert_eq!(
            workbench
                .lock_connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM message_attachments", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(workbench.read_attachment(&first).unwrap(), b"first");
    }

    #[test]
    fn attachments_reject_invalid_names_blobs_and_limits() {
        let (_directory, workbench, _project, session) = setup();
        for name in ["../secret.txt", r"C:\secret.txt", "CON.txt", "bad?name"] {
            assert!(matches!(
                workbench.store_attachment(name, "text/plain", b"x"),
                Err(Error::InvalidInput(_))
            ));
        }
        assert!(matches!(
            workbench.store_attachment("bad.txt", "text/plain; charset=utf-8", b"x"),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            workbench.store_attachment("empty.txt", "text/plain", b""),
            Err(Error::LimitExceeded(_))
        ));
        assert!(matches!(
            workbench.store_attachment(
                "large.bin",
                "application/octet-stream",
                &vec![0; MAX_ATTACHMENT_BYTES + 1]
            ),
            Err(Error::LimitExceeded(_))
        ));
        let attachment = workbench
            .store_attachment("photo.png", "image/png", b"pixels")
            .unwrap();
        assert!(matches!(
            workbench.start_turn_with_attachments(
                &session.id,
                "bad-hash",
                "",
                &[MessageAttachment {
                    hash: "0".repeat(64),
                    id: "0".repeat(64),
                    ..attachment.clone()
                }]
            ),
            Err(Error::BlobMissing(_))
        ));
        assert!(matches!(
            workbench.start_turn_with_attachments(
                &session.id,
                "bad-size",
                "",
                &[MessageAttachment {
                    size: 7,
                    ..attachment.clone()
                }]
            ),
            Err(Error::Integrity(_))
        ));
        let too_many = vec![attachment.clone(); MAX_MESSAGE_ATTACHMENTS + 1];
        assert!(matches!(
            workbench.start_turn_with_attachments(&session.id, "many", "", &too_many),
            Err(Error::LimitExceeded(_))
        ));
        let files = ["a.png", "b.png", "c.png"]
            .iter()
            .map(|name| {
                workbench
                    .store_attachment(name, "image/png", &vec![1; MAX_ATTACHMENT_BYTES])
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert!(matches!(
            workbench.start_turn_with_attachments(&session.id, "too-large", "", &files),
            Err(Error::LimitExceeded(_))
        ));
    }

    #[test]
    fn blob_is_content_addressed_and_range_bounded() {
        let (_directory, workbench, _project, _session) = setup();
        let payload = vec![b'x'; MAX_READ_BYTES + 10];
        let hash = workbench.put_blob(&payload).unwrap();
        assert_eq!(workbench.put_blob(&payload).unwrap(), hash);
        assert_eq!(workbench.read_blob(&hash, 3, 7).unwrap(), vec![b'x'; 7]);
        assert!(matches!(
            workbench.read_blob(&hash, 0, MAX_READ_BYTES + 1),
            Err(Error::LimitExceeded(_))
        ));
        assert_eq!(
            workbench
                .read_blob(&hash, payload.len() as u64 + 1, 5)
                .unwrap(),
            Vec::<u8>::new()
        );
    }

    #[test]
    fn concurrent_shared_instance_serializes_writes() {
        let (_directory, workbench, project, session) = setup();
        let workbench = Arc::new(workbench);
        let mut handles = Vec::new();
        for index in 0..8 {
            let workbench = Arc::clone(&workbench);
            let session_id = session.id.clone();
            handles.push(thread::spawn(move || {
                // Turns are intentionally serialized at the domain boundary. Each
                // worker retries after the previous worker settles its turn.
                loop {
                    let command = format!("parallel-{index}");
                    match workbench.start_turn(&session_id, &command, &command) {
                        Ok(turn) => {
                            workbench.append_text(&turn.id, &command).unwrap();
                            workbench
                                .finish_turn(&turn.id, TurnStatus::Completed)
                                .unwrap();
                            break;
                        }
                        Err(Error::Conflict(_)) => thread::yield_now(),
                        Err(error) => panic!("unexpected error: {error}"),
                    }
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        let overview = workbench.overview().unwrap();
        assert_eq!(overview.projects[0].id, project.id);
        assert_eq!(
            workbench
                .read_messages(&session.id, None, 100)
                .unwrap()
                .items
                .len(),
            16
        );
    }

    #[test]
    fn directory_is_exclusive_without_false_recovery() {
        let (directory, workbench, _project, session) = setup();
        let turn = workbench.start_turn(&session.id, "live", "input").unwrap();
        assert!(matches!(Workbench::open(&directory.0), Err(Error::Busy(_))));
        assert_eq!(
            workbench.overview().unwrap().sessions[0].status,
            SessionStatus::Running
        );
        assert_eq!(
            workbench
                .start_turn(&session.id, "live", "input")
                .unwrap()
                .id,
            turn.id
        );
        drop(workbench);
        let reopened = Workbench::open(&directory.0).unwrap();
        assert_eq!(
            reopened
                .start_turn(&session.id, "live", "input")
                .unwrap()
                .status,
            TurnStatus::Interrupted
        );
    }

    #[test]
    fn large_text_is_chunked_and_ranges_are_bounded() {
        let (directory, workbench, _project, session) = setup();
        let input = format!("{}\0{}", "中".repeat(30_000), "input".repeat(20_000));
        let turn = workbench.start_turn(&session.id, "large", &input).unwrap();
        let delta = format!("{}{}", "文".repeat(30_000), "x".repeat(90_000));
        let mut output = String::new();
        for _ in 0..24 {
            workbench.append_text(&turn.id, &delta).unwrap();
            output.push_str(&delta);
        }
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
        let messages = workbench.read_messages(&session.id, None, 2).unwrap().items;
        assert_eq!(messages.len(), 2);
        for (message, expected) in messages.iter().zip([input.as_bytes(), output.as_bytes()]) {
            assert!(message.text.len() <= MAX_PREVIEW_BYTES);
            assert!(message.text_truncated);
            assert_eq!(message.text_bytes, expected.len() as u64);
            let mut actual = Vec::new();
            while actual.len() < expected.len() {
                let bytes = workbench
                    .read_message_text(&message.id, actual.len() as u64, 77_777)
                    .unwrap();
                assert!(!bytes.is_empty());
                actual.extend(bytes);
            }
            assert_eq!(actual, expected);
            assert!(matches!(
                workbench.read_message_text(&message.id, 0, MAX_READ_BYTES + 1),
                Err(Error::LimitExceeded(_))
            ));
            assert!(
                workbench
                    .read_message_text(&message.id, u64::MAX / 2, 1)
                    .unwrap()
                    .is_empty()
            );
        }
        let connection = workbench.lock_connection().unwrap();
        let max_preview: i64 = connection
            .query_row(
                "SELECT MAX(length(CAST(text AS BLOB))) FROM messages",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let chunks: i64 = connection
            .query_row("SELECT COUNT(*) FROM message_chunks", [], |row| row.get(0))
            .unwrap();
        assert!(max_preview <= MAX_PREVIEW_BYTES as i64);
        assert!(chunks > 60);
        drop(connection);
        drop(workbench);
        let reopened = Workbench::open(&directory.0).unwrap();
        assert_eq!(
            reopened
                .read_message_text(&messages[1].id, output.len() as u64 - 17, 100)
                .unwrap(),
            output.as_bytes()[output.len() - 17..]
        );
    }

    #[test]
    fn approval_answers_cannot_cross_turns_or_resume_with_pending_requests() {
        let (_directory, workbench, project, session) = setup();
        let other = workbench
            .create_session(&project.id, "fixture", "Other")
            .unwrap();
        let turn = workbench
            .start_turn(&session.id, "approval-turn", "input")
            .unwrap();
        assert!(matches!(
            workbench.start_turn(&other.id, "approval-turn", "input"),
            Err(Error::Conflict(_))
        ));
        let other_turn = workbench
            .start_turn(&other.id, "other-turn", "input")
            .unwrap();
        let first = workbench
            .request_approval(&turn.id, "first", "one")
            .unwrap();
        let second = workbench
            .request_approval(&turn.id, "second", "two")
            .unwrap();
        assert!(matches!(
            workbench.answer_approval(&first.id, &other_turn.id, true),
            Err(Error::Conflict(_))
        ));
        workbench
            .answer_approval(&first.id, &turn.id, false)
            .unwrap();
        assert_eq!(
            workbench
                .start_turn(&session.id, "approval-turn", "input")
                .unwrap()
                .status,
            TurnStatus::AwaitingApproval
        );
        workbench.append_text(&turn.id, "waiting output").unwrap();
        workbench
            .answer_approval(&second.id, &turn.id, true)
            .unwrap();
        assert_eq!(
            workbench
                .start_turn(&session.id, "approval-turn", "input")
                .unwrap()
                .status,
            TurnStatus::Running
        );
        let late = workbench
            .request_approval(&turn.id, "late", "late request")
            .unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Cancelled)
            .unwrap();
        assert!(matches!(
            workbench.answer_approval(&late.id, &turn.id, true),
            Err(Error::Conflict(_))
        ));
    }

    #[test]
    fn concurrent_duplicate_command_and_approval_are_consumed_once() {
        let (_directory, workbench, _project, session) = setup();
        let workbench = Arc::new(workbench);
        let mut workers = Vec::new();
        for _ in 0..12 {
            let core = workbench.clone();
            let id = session.id.clone();
            workers.push(thread::spawn(move || {
                core.start_turn(&id, "one-command", "input").unwrap()
            }));
        }
        let turns = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(turns.iter().filter(|turn| !turn.replayed).count(), 1);
        assert!(turns.iter().all(|turn| turn.id == turns[0].id));
        let approval = workbench
            .request_approval(&turns[0].id, "one-approval", "approve")
            .unwrap();
        let mut workers = Vec::new();
        for _ in 0..12 {
            let core = workbench.clone();
            let approval = approval.clone();
            workers.push(thread::spawn(move || {
                core.answer_approval(&approval.id, &approval.turn_id, true)
            }));
        }
        let results = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert!(
            results
                .into_iter()
                .filter(Result::is_err)
                .all(|result| matches!(result, Err(Error::Conflict(_))))
        );
    }

    #[test]
    fn incompatible_schema_is_explicit() {
        let directory = TempDir::new();
        let database = directory.0.join(DB_FILE);
        let connection = Connection::open(database).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta(key, value) VALUES ('schema_version', '999');",
            )
            .unwrap();
        drop(connection);
        assert!(matches!(
            Workbench::open(&directory.0),
            Err(Error::SchemaMismatch {
                expected: SCHEMA_VERSION,
                ..
            })
        ));
    }
}
