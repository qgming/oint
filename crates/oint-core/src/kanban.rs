use super::*;

pub(super) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS kanban_boards (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            orchestrator_session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
            state TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS kanban_boards_project_idx
            ON kanban_boards(project_id, updated_at DESC, id ASC);
        CREATE TABLE IF NOT EXISTS kanban_sessions (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            board_id TEXT NOT NULL REFERENCES kanban_boards(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK(role IN ('orchestrator', 'module'))
        );
        CREATE INDEX IF NOT EXISTS kanban_sessions_board_idx ON kanban_sessions(board_id);",
    )?;
    Ok(())
}

pub(super) fn guard_session_delete(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    if exists(
        transaction,
        "SELECT 1 FROM kanban_sessions WHERE session_id = ?1 AND role = 'module'",
        [id],
    )? {
        return Err(Error::InvalidState(
            "该会话是看板板块会话，请在看板中移除板块或删除看板".into(),
        ));
    }
    Ok(())
}

pub struct KanbanSessionSpec {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub backend: BackendId,
    pub model: String,
    pub reasoning_effort: String,
    pub permission_mode: PermissionMode,
}

fn insert_root_session(
    transaction: &Transaction<'_>,
    spec: &KanbanSessionSpec,
    timestamp: i64,
) -> Result<()> {
    validate_id(&spec.id, "session id")?;
    validate_id(&spec.project_id, "project id")?;
    validate_display_name(&spec.title, "session title", 1024)?;
    validate_configuration_text(&spec.model, "model", 512)?;
    validate_configuration_text(&spec.reasoning_effort, "reasoning effort", 128)?;
    if !exists(
        transaction,
        "SELECT 1 FROM projects WHERE id = ?1",
        [&spec.project_id],
    )? {
        return Err(Error::NotFound(format!("project {}", spec.project_id)));
    }
    let execution_mode = if spec.backend == BackendId::Fixture {
        "fixture"
    } else {
        "native"
    };
    transaction.execute(
        "INSERT INTO sessions(
            id, project_id, title, backend, model, reasoning_effort,
            permission_mode, execution_mode, status, created_at, updated_at, session_mode
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'idle', ?9, ?9, 'default')",
        params![
            spec.id,
            spec.project_id,
            spec.title,
            spec.backend.as_str(),
            spec.model,
            spec.reasoning_effort,
            spec.permission_mode.as_str(),
            execution_mode,
            timestamp,
        ],
    )?;
    Ok(())
}

impl Workbench {
    pub fn kanban_id() -> String {
        new_id()
    }

    pub fn kanban_boards(&self) -> Result<Vec<(String, String, String, String)>> {
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare(
            "SELECT id, project_id, orchestrator_session_id, state
             FROM kanban_boards
             ORDER BY updated_at DESC, created_at DESC, id ASC",
        )?;
        Ok(statement
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn attach_kanban_board(
        &self,
        board_id: &str,
        project_id: &str,
        orchestrator_session_id: &str,
        state: &str,
    ) -> Result<()> {
        validate_id(board_id, "board id")?;
        validate_id(project_id, "project id")?;
        validate_id(orchestrator_session_id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let session_project: Option<String> = transaction
            .query_row(
                "SELECT project_id FROM sessions WHERE id = ?1",
                [orchestrator_session_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(session_project) = session_project else {
            return Err(Error::NotFound(format!(
                "session {orchestrator_session_id}"
            )));
        };
        if session_project != project_id {
            return Err(Error::InvalidState("会话所属项目与看板项目不一致".into()));
        }
        if exists(
            &transaction,
            "SELECT 1 FROM kanban_sessions WHERE session_id = ?1",
            [orchestrator_session_id],
        )? {
            return Err(Error::InvalidState("当前会话已关联看板".into()));
        }
        let timestamp = now_millis();
        transaction.execute(
            "INSERT INTO kanban_boards(id, project_id, orchestrator_session_id, state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![board_id, project_id, orchestrator_session_id, state, timestamp],
        )?;
        transaction.execute(
            "INSERT INTO kanban_sessions(session_id, board_id, role) VALUES (?1, ?2, 'orchestrator')",
            params![orchestrator_session_id, board_id],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn save_kanban_board(
        &self,
        board_id: &str,
        state: &str,
        new_modules: &[KanbanSessionSpec],
    ) -> Result<()> {
        validate_id(board_id, "board id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let timestamp = now_millis();
        let updated = transaction.execute(
            "UPDATE kanban_boards SET state = ?2, updated_at = ?3 WHERE id = ?1",
            params![board_id, state, timestamp],
        )?;
        if updated != 1 {
            return Err(Error::NotFound(format!("kanban board {board_id}")));
        }
        for module in new_modules {
            insert_root_session(&transaction, module, timestamp)?;
            transaction.execute(
                "INSERT INTO kanban_sessions(session_id, board_id, role) VALUES (?1, ?2, 'module')",
                params![module.id, board_id],
            )?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn delete_kanban_module_session(
        &self,
        board_id: &str,
        session_id: &str,
        state: &str,
    ) -> Result<()> {
        validate_id(board_id, "board id")?;
        validate_id(session_id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let updated = transaction.execute(
            "UPDATE kanban_boards SET state = ?2, updated_at = ?3 WHERE id = ?1",
            params![board_id, state, now_millis()],
        )?;
        if updated != 1 {
            return Err(Error::NotFound(format!("kanban board {board_id}")));
        }
        if exists(
            &transaction,
            "SELECT 1 FROM kanban_sessions WHERE session_id = ?1 AND board_id = ?2 AND role = 'module'",
            params![session_id, board_id],
        )? {
            ensure_session_inactive_for_delete(&transaction, session_id)?;
            collaboration::delete_participants(&transaction, session_id)?;
            transaction.execute(
                "DELETE FROM kanban_sessions WHERE session_id = ?1",
                [session_id],
            )?;
            delete_session_records(&transaction, session_id)?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn delete_kanban_board(&self, board_id: &str) -> Result<Vec<String>> {
        validate_id(board_id, "board id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(
            &transaction,
            "SELECT 1 FROM kanban_boards WHERE id = ?1",
            [board_id],
        )? {
            return Err(Error::NotFound(format!("kanban board {board_id}")));
        }
        let module_sessions = {
            let mut statement = transaction.prepare(
                "SELECT session_id FROM kanban_sessions WHERE board_id = ?1 AND role = 'module'",
            )?;
            let rows = statement.query_map([board_id], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for session_id in &module_sessions {
            ensure_session_inactive_for_delete(&transaction, session_id)?;
        }
        // Delete board row first (cascades kanban_sessions, detaching the orchestrator session while keeping it intact),
        // then delete each module session & its swarm participants.
        transaction.execute("DELETE FROM kanban_boards WHERE id = ?1", [board_id])?;
        for session_id in &module_sessions {
            collaboration::delete_participants(&transaction, session_id)?;
            delete_session_records(&transaction, session_id)?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(module_sessions)
    }
}
