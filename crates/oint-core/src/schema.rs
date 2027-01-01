use super::*;

pub(crate) fn initialize_or_check_schema(connection: &Connection) -> Result<()> {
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
             INSERT INTO meta(key, value) VALUES ('schema_version', '7');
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
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
                 id TEXT PRIMARY KEY NOT NULL CHECK(id IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
                 ('omp', 5, 1, '', ''),
                 ('fixture', 6, 1, '', '');
             CREATE TABLE agent_defaults (
                 id INTEGER PRIMARY KEY CHECK(id = 1),
                 default_backend TEXT NOT NULL CHECK(default_backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
        create_owned_session_schema(&transaction)?;
        code_index::create_schema(&transaction)?;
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
        migrate_schema_v3_to_v4(connection)?;
    } else if parsed == 2 {
        migrate_schema_v2_to_v3(connection)?;
        migrate_schema_v3_to_v4(connection)?;
    } else if parsed == 3 {
        migrate_schema_v3_to_v4(connection)?;
    } else if !(4..=SCHEMA_VERSION).contains(&parsed) {
        return Err(Error::SchemaMismatch {
            expected: SCHEMA_VERSION,
            found: version,
        });
    }
    let transaction = connection.unchecked_transaction()?;
    project_icons::create_schema(&transaction)?;
    attachments::create_schema(&transaction)?;
    timeline::create_schema(&transaction)?;
    native_transcript::create_schema(&transaction)?;
    native_context::create_schema(&transaction)?;
    persistent::create_schema(&transaction)?;
    create_owned_session_schema(&transaction)?;
    code_index::create_schema(&transaction)?;
    if parsed < SCHEMA_VERSION {
        transaction.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
            [SCHEMA_VERSION.to_string()],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

fn create_owned_session_schema(transaction: &Transaction<'_>) -> Result<()> {
    transaction.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_boards (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            next_task_number INTEGER NOT NULL DEFAULT 1 CHECK(next_task_number >= 1)
        );
        CREATE TABLE IF NOT EXISTS project_board_lanes (
            project_id TEXT NOT NULL REFERENCES project_boards(project_id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            title TEXT NOT NULL,
            color TEXT NOT NULL,
            kind TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0, 1)),
            auto_start INTEGER NOT NULL CHECK(auto_start IN (0, 1)),
            PRIMARY KEY(project_id, id),
            UNIQUE(project_id, ordinal)
        );
        CREATE TABLE IF NOT EXISTS project_board_tasks (
            project_id TEXT NOT NULL REFERENCES project_boards(project_id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 4294967295),
            status_id TEXT NOT NULL,
            status_revision INTEGER NOT NULL DEFAULT 0 CHECK(status_revision >= 0),
            ordinal INTEGER NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'none',
            agent TEXT NOT NULL DEFAULT '',
            deadline TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            run_status TEXT NOT NULL DEFAULT 'idle',
            run_message TEXT NOT NULL DEFAULT '',
            verification TEXT NOT NULL DEFAULT '',
            worktree_path TEXT NOT NULL DEFAULT '',
            workspace_json TEXT NOT NULL DEFAULT '',
            target_branch TEXT NOT NULL DEFAULT '',
            merged_commit TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(project_id, id),
            UNIQUE(project_id, number),
            FOREIGN KEY(project_id, status_id) REFERENCES project_board_lanes(project_id, id)
        );
        CREATE INDEX IF NOT EXISTS project_board_tasks_order
            ON project_board_tasks(project_id, status_id, ordinal, id);
        CREATE INDEX IF NOT EXISTS project_board_tasks_run_status
            ON project_board_tasks(run_status, project_id, status_id, ordinal, id);
        CREATE TABLE IF NOT EXISTS project_board_sessions (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES project_boards(project_id) ON DELETE CASCADE,
            session_id TEXT UNIQUE NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS project_board_task_sessions (
            project_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            session_id TEXT UNIQUE NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            PRIMARY KEY(project_id, task_id),
            FOREIGN KEY(project_id, task_id) REFERENCES project_board_tasks(project_id, id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS project_board_activities (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            message TEXT NOT NULL,
            at INTEGER NOT NULL,
            FOREIGN KEY(project_id, task_id) REFERENCES project_board_tasks(project_id, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS project_board_activities_task
            ON project_board_activities(project_id, task_id);
        CREATE TABLE IF NOT EXISTS side_sessions (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            parent_session_id TEXT UNIQUE NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            CHECK(session_id <> parent_session_id)
        );
        CREATE TABLE IF NOT EXISTS internal_session_history (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
        );",
    )?;
    // Existing tasks are never implicitly authorised to run project tests.
    if !table_has_column(transaction, "project_board_tasks", "verification")? {
        transaction.execute_batch(
            "ALTER TABLE project_board_tasks ADD COLUMN verification TEXT NOT NULL DEFAULT '';",
        )?;
    }
    // The v5 development build already stored side conversations. Preserve the
    // binding and timestamp it from the child rather than creating a duplicate.
    if !table_has_column(transaction, "side_sessions", "created_at")? {
        transaction.execute_batch(
            "ALTER TABLE side_sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
             UPDATE side_sessions SET created_at = (
                 SELECT created_at FROM sessions WHERE id = side_sessions.session_id
             );",
        )?;
    }
    if table_has_column(transaction, "kanban_sessions", "role")?
        && transaction.execute(
            "INSERT INTO meta(key, value) VALUES ('internal_session_history_imported', '1')
             ON CONFLICT(key) DO NOTHING",
            [],
        )? == 1
    {
        transaction.execute(
            "INSERT INTO internal_session_history(session_id)
             SELECT sessions.id FROM kanban_sessions
             JOIN sessions ON sessions.id = kanban_sessions.session_id
             WHERE kanban_sessions.role = 'module'",
            [],
        )?;
        if table_has_column(transaction, "kanban_planner_sessions", "session_id")? {
            transaction.execute(
                "INSERT OR IGNORE INTO internal_session_history(session_id)
                 SELECT sessions.id FROM kanban_planner_sessions
                 JOIN sessions ON sessions.id = kanban_planner_sessions.session_id",
                [],
            )?;
        }
    }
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

pub(crate) fn table_has_column(connection: &Connection, table: &str, column: &str) -> Result<bool> {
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

fn migrate_schema_v3_to_v4(connection: &Connection) -> Result<()> {
    let has_omp_setting: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM backend_settings WHERE id = 'omp')",
        [],
        |row| row.get(0),
    )?;
    let backend_settings_migration = if has_omp_setting {
        ""
    } else {
        "UPDATE backend_settings SET ordinal = -ordinal - 1000 WHERE ordinal >= 5;
         UPDATE backend_settings SET ordinal = -ordinal - 999 WHERE ordinal < -1000;
         INSERT INTO backend_settings(id, ordinal, enabled, configured_path, default_model)
             VALUES ('omp', 5, 1, '', '');"
    };
    connection.execute_batch("PRAGMA foreign_keys = OFF;")?;
    let transaction = connection.unchecked_transaction()?;
    transaction.execute_batch(&format!(
        "CREATE TABLE sessions_v4 (
             id TEXT PRIMARY KEY NOT NULL,
             project_id TEXT REFERENCES projects(id),
             title TEXT NOT NULL,
             backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
         INSERT INTO sessions_v4 SELECT id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, session_mode, native_context, status, created_at, updated_at, archived FROM sessions;
         DROP INDEX sessions_project_idx;
         DROP TABLE sessions;
         ALTER TABLE sessions_v4 RENAME TO sessions;
         CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);

         CREATE TABLE turns_v4 (
             id TEXT PRIMARY KEY NOT NULL,
             session_id TEXT NOT NULL REFERENCES sessions(id),
             command_id TEXT NOT NULL,
             input TEXT NOT NULL,
             input_hash TEXT NOT NULL,
             backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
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
         INSERT INTO turns_v4 SELECT id, session_id, command_id, input, input_hash, backend, model, reasoning_effort, permission_mode, execution_mode, session_mode, status, assistant_message_id, started_at, finished_at FROM turns;
         DROP INDEX turns_one_active_idx;
         DROP INDEX turns_session_state_idx;
         DROP TABLE turns;
         ALTER TABLE turns_v4 RENAME TO turns;
         CREATE UNIQUE INDEX turns_one_active_idx ON turns(session_id)
             WHERE status IN ('running', 'awaitingApproval');
         CREATE INDEX turns_session_state_idx ON turns(session_id, status, started_at);

         CREATE TABLE backend_settings_v4 (
             id TEXT PRIMARY KEY NOT NULL CHECK(id IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
             ordinal INTEGER NOT NULL UNIQUE,
             enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
             configured_path TEXT NOT NULL,
             default_model TEXT NOT NULL,
             launch_mode TEXT NOT NULL DEFAULT 'direct' CHECK(launch_mode IN ('direct', 'magpie')),
             magpie_executable TEXT NOT NULL DEFAULT ''
         );
         INSERT INTO backend_settings_v4 SELECT id, ordinal, enabled, configured_path, default_model, launch_mode, magpie_executable FROM backend_settings;
         DROP TABLE backend_settings;
         ALTER TABLE backend_settings_v4 RENAME TO backend_settings;
         {backend_settings_migration}

         CREATE TABLE agent_defaults_v4 (
             id INTEGER PRIMARY KEY CHECK(id = 1),
             default_backend TEXT NOT NULL CHECK(default_backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'omp', 'fixture')),
             default_permission_mode TEXT NOT NULL CHECK(default_permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access'))
         );
         INSERT INTO agent_defaults_v4 SELECT id, default_backend, default_permission_mode FROM agent_defaults;
         DROP TABLE agent_defaults;
         ALTER TABLE agent_defaults_v4 RENAME TO agent_defaults;
         UPDATE meta SET value = '4' WHERE key = 'schema_version';",
    ))?;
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

pub(crate) fn recover_active_work(connection: &Connection) -> Result<()> {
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
