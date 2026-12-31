use super::*;

mod project_tasks;
pub use project_tasks::{
    BoardActivity, BoardLane, BoardTask, BoardTaskRunPatch, BoardTaskWorkspace, ProjectBoard,
    ProjectBoardAction, ProjectBoardTaskPatch, ProjectBoardTaskSpec,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnedSessionSpec {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub backend: BackendId,
    pub model: String,
    pub reasoning_effort: String,
    pub permission_mode: PermissionMode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnedSessionBinding {
    pub session_id: String,
    pub project_id: String,
    pub role: &'static str,
    pub owner_id: String,
}

fn insert_owned_session(
    transaction: &Transaction<'_>,
    spec: &OwnedSessionSpec,
    timestamp: i64,
    permission_mode: PermissionMode,
    archived: bool,
) -> Result<()> {
    validate_id(&spec.id, "session id")?;
    validate_display_name(&spec.title, "session title", 1024)?;
    validate_configuration_text(&spec.model, "model", 512)?;
    validate_configuration_text(&spec.reasoning_effort, "reasoning effort", 128)?;
    if exists(
        transaction,
        "SELECT 1 FROM sessions WHERE id = ?1",
        [&spec.id],
    )? {
        return Err(Error::Conflict(format!(
            "session {} already exists",
            spec.id
        )));
    }
    transaction.execute(
        "INSERT INTO sessions(
            id, project_id, title, backend, model, reasoning_effort, permission_mode,
            execution_mode, status, created_at, updated_at, session_mode, archived
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'idle', ?9, ?9, 'default', ?10)",
        params![
            spec.id,
            (!spec.project_id.is_empty()).then_some(spec.project_id.as_str()),
            spec.title,
            spec.backend.as_str(),
            spec.model,
            spec.reasoning_effort,
            permission_mode.as_str(),
            spec.backend.execution_mode().as_str(),
            timestamp,
            archived,
        ],
    )?;
    Ok(())
}

pub(super) fn insert_root_session(
    transaction: &Transaction<'_>,
    spec: &OwnedSessionSpec,
    timestamp: i64,
) -> Result<()> {
    validate_id(&spec.project_id, "project id")?;
    if !exists(
        transaction,
        "SELECT 1 FROM projects WHERE id = ?1",
        [&spec.project_id],
    )? {
        return Err(Error::NotFound(format!("project {}", spec.project_id)));
    }
    insert_owned_session(transaction, spec, timestamp, spec.permission_mode, false)
}

pub(super) fn side_parent(connection: &Connection, child: &str) -> Result<Option<String>> {
    Ok(connection
        .prepare_cached("SELECT parent_session_id FROM side_sessions WHERE session_id = ?1")?
        .query_row([child], |row| row.get(0))
        .optional()?)
}

pub(super) fn side_child(connection: &Connection, parent: &str) -> Result<Option<String>> {
    Ok(connection
        .prepare_cached("SELECT session_id FROM side_sessions WHERE parent_session_id = ?1")?
        .query_row([parent], |row| row.get(0))
        .optional()?)
}

pub(super) fn guard_session_delete(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    if exists(
        transaction,
        "SELECT 1 FROM side_sessions WHERE session_id = ?1
         UNION ALL SELECT 1 FROM project_board_sessions WHERE session_id = ?1
         UNION ALL SELECT 1 FROM project_board_task_sessions WHERE session_id = ?1",
        [id],
    )? {
        return Err(Error::InvalidState(
            "该会话属于看板、任务或主会话，不能单独删除".into(),
        ));
    }
    Ok(())
}

pub(super) fn delete_owned_session_tree(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    ensure_session_inactive_for_delete(transaction, id)?;
    if let Some(child) = side_child(transaction, id)? {
        ensure_session_inactive_for_delete(transaction, &child)?;
        collaboration::delete_participants(transaction, &child)?;
        delete_session_records(transaction, &child)?;
    }
    collaboration::delete_participants(transaction, id)?;
    delete_session_records(transaction, id)
}

impl Workbench {
    pub fn create_side_session(&self, parent: &str, spec: &OwnedSessionSpec) -> Result<Session> {
        validate_id(parent, "parent session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let parent_session = load_session(&transaction, parent)?
            .ok_or_else(|| Error::NotFound(format!("session {parent}")))?;
        if parent_session.project_id != spec.project_id {
            return Err(Error::InvalidInput(
                "side session must belong to the same project as its parent".into(),
            ));
        }
        if side_parent(&transaction, parent)?.is_some()
            || exists(
                &transaction,
                "SELECT 1 FROM participants WHERE session_id = ?1
                 UNION ALL SELECT 1 FROM internal_session_history WHERE session_id = ?1",
                [parent],
            )?
        {
            return Err(Error::InvalidState("只有主会话可以创建侧边会话".into()));
        }
        if side_child(&transaction, parent)?.is_some() {
            return Err(Error::Conflict(format!(
                "session {parent} already has a side session"
            )));
        }
        let timestamp = now_millis();
        insert_owned_session(
            &transaction,
            spec,
            timestamp,
            parent_session.permission_mode,
            parent_session.archived,
        )?;
        transaction.execute(
            "INSERT INTO side_sessions(session_id, parent_session_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![spec.id, parent, timestamp],
        )?;
        let session = load_session(&transaction, &spec.id)?
            .ok_or_else(|| Error::Integrity(format!("missing side session {}", spec.id)))?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(session)
    }

    pub fn side_session_for(&self, parent: &str) -> Result<Option<String>> {
        validate_id(parent, "parent session id")?;
        let connection = self.lock_connection()?;
        side_child(&connection, parent)
    }

    pub fn parent_session_for_side(&self, child: &str) -> Result<Option<String>> {
        validate_id(child, "side session id")?;
        let connection = self.lock_connection()?;
        side_parent(&connection, child)
    }

    pub fn project_board_for_session(&self, session: &str) -> Result<Option<String>> {
        validate_id(session, "session id")?;
        let connection = self.lock_connection()?;
        Ok(connection
            .prepare_cached("SELECT project_id FROM project_board_sessions WHERE session_id = ?1")?
            .query_row([session], |row| row.get(0))
            .optional()?)
    }

    pub fn project_board_task_for_session(
        &self,
        session: &str,
    ) -> Result<Option<(String, String)>> {
        validate_id(session, "session id")?;
        let connection = self.lock_connection()?;
        Ok(connection
            .prepare_cached(
                "SELECT project_id, task_id FROM project_board_task_sessions WHERE session_id = ?1",
            )?
            .query_row([session], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?)
    }

    pub fn owned_session_bindings(&self) -> Result<Vec<OwnedSessionBinding>> {
        let connection = self.lock_connection()?;
        let mut bindings = Vec::new();
        for (role, query) in [
            (
                "board",
                "SELECT session_id, project_id, project_id FROM project_board_sessions
                 ORDER BY project_id",
            ),
            (
                "task",
                "SELECT session_id, project_id, task_id FROM project_board_task_sessions
                 ORDER BY project_id, task_id",
            ),
            (
                "side",
                "SELECT side_sessions.session_id, COALESCE(sessions.project_id, ''), parent_session_id
                 FROM side_sessions JOIN sessions ON sessions.id = side_sessions.session_id
                 ORDER BY sessions.project_id, parent_session_id",
            ),
        ] {
            let mut statement = connection.prepare_cached(query)?;
            let rows = statement.query_map([], |row| {
                Ok(OwnedSessionBinding {
                    session_id: row.get(0)?,
                    project_id: row.get(1)?,
                    role,
                    owner_id: row.get(2)?,
                })
            })?;
            for row in rows {
                bindings.push(row?);
            }
        }
        Ok(bindings)
    }
}
