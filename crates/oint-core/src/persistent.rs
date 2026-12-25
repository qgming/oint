use super::{
    CheckpointUpdate, Connection, Error, PersistentCheckpoint, Result, SessionProgress,
    SessionTodoItem, SessionTodoList, Workbench, bump_revision, exists, now_millis, validate_id,
    validate_text_bytes,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};

const MAX_GOAL_BYTES: usize = 8 * 1024;
const MAX_NOTES_BYTES: usize = 32 * 1024;
const MAX_LIST_ITEMS: usize = 64;
const MAX_TODO_ITEMS: usize = 2 * MAX_LIST_ITEMS;
const MAX_ITEM_BYTES: usize = 2 * 1024;
const MAX_TODO_ID_BYTES: usize = 64;

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_checkpoints (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            goal TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'in_progress'
                CHECK(status IN ('in_progress', 'waiting', 'blocked', 'completed')),
            completed_json TEXT NOT NULL DEFAULT '',
            next_steps_json TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS session_todos (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            items_data TEXT NOT NULL DEFAULT '',
            revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
            updated_at INTEGER NOT NULL
        );",
    )?;
    if !super::schema::table_has_column(connection, "session_todos", "checkpoint_state")? {
        connection.execute_batch(
            "ALTER TABLE session_todos ADD COLUMN checkpoint_state TEXT NOT NULL DEFAULT 'synced'
                 CHECK(checkpoint_state IN ('synced', 'conflict', 'stale'));",
        )?;
        migrate_progress(connection)?;
    }
    Ok(())
}

fn migrate_progress(connection: &Connection) -> Result<()> {
    let sessions = connection
        .prepare("SELECT session_id FROM session_checkpoints")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for session_id in sessions {
        let progress = read_progress(connection, &session_id)?;
        let Some(checkpoint) = progress.checkpoint else {
            continue;
        };
        if let Some(list) = progress.todos {
            let (completed, next_steps) = checkpoint_lists(&list.items);
            if completed != checkpoint.completed || next_steps != checkpoint.next_steps {
                connection.execute(
                    "UPDATE session_todos SET checkpoint_state = 'conflict' WHERE session_id = ?1",
                    [&session_id],
                )?;
            }
        } else {
            let items = checkpoint_items(&checkpoint.completed, &checkpoint.next_steps);
            write_todos(
                connection,
                &session_id,
                &items,
                "synced",
                checkpoint.updated_at,
            )?;
        }
    }
    Ok(())
}

fn checkpoint_items(completed: &[String], next_steps: &[String]) -> Vec<SessionTodoItem> {
    completed
        .iter()
        .enumerate()
        .map(|(index, content)| SessionTodoItem {
            id: format!("checkpoint-completed-{index}"),
            content: content.clone(),
            status: "completed".into(),
        })
        .chain(
            next_steps
                .iter()
                .enumerate()
                .map(|(index, content)| SessionTodoItem {
                    id: format!("checkpoint-next-{index}"),
                    content: content.clone(),
                    status: "pending".into(),
                }),
        )
        .collect()
}

fn checkpoint_lists(items: &[SessionTodoItem]) -> (Vec<String>, Vec<String>) {
    let mut completed = Vec::new();
    let mut next_steps = Vec::new();
    for item in items {
        if item.status == "completed" {
            completed.push(item.content.clone());
        } else {
            next_steps.push(item.content.clone());
        }
    }
    (completed, next_steps)
}

impl SessionProgress {
    pub fn effective_checkpoint(&self) -> Option<PersistentCheckpoint> {
        let mut checkpoint = self.checkpoint.clone()?;
        if !self.conflict {
            let items = self.todos.as_ref().map_or(&[][..], |list| &list.items);
            (checkpoint.completed, checkpoint.next_steps) = checkpoint_lists(items);
        }
        Some(checkpoint)
    }
}

fn validate_todo_status(status: &str) -> Result<&'static str> {
    match status.trim().to_ascii_lowercase().as_str() {
        "" | "pending" | "todo" | "open" => Ok("pending"),
        "in_progress" | "in-progress" | "active" | "running" => Ok("in_progress"),
        "completed" | "done" => Ok("completed"),
        other => Err(Error::InvalidInput(format!("invalid todo status: {other}"))),
    }
}

fn escape_field(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str(r"\\"),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            _ => out.push(ch),
        }
    }
    out
}

fn unescape_field(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn encode_todos(items: &[SessionTodoItem]) -> String {
    items
        .iter()
        .map(|item| {
            format!(
                "{}\t{}\t{}",
                escape_field(&item.id),
                escape_field(&item.status),
                escape_field(&item.content)
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn decode_todos(raw: &str) -> Vec<SessionTodoItem> {
    if raw.is_empty() {
        return Vec::new();
    }
    raw.split('\n')
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let id = unescape_field(parts.next()?);
            let status = unescape_field(parts.next()?);
            let content = unescape_field(parts.next()?);
            if content.is_empty() {
                return None;
            }
            Some(SessionTodoItem {
                id,
                content,
                status,
            })
        })
        .collect()
}

fn sanitize_todos(items: &[SessionTodoItem]) -> Result<Vec<SessionTodoItem>> {
    if items.len() > MAX_TODO_ITEMS {
        return Err(Error::LimitExceeded(format!(
            "todo list has more than {MAX_TODO_ITEMS} items"
        )));
    }
    let mut cleaned = Vec::with_capacity(items.len());
    let mut ids = std::collections::HashSet::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let content = item.content.trim();
        if content.is_empty() {
            continue;
        }
        validate_text_bytes(content, "todo content", MAX_ITEM_BYTES)?;
        let status = validate_todo_status(&item.status)?;
        let raw_id = item.id.trim();
        let id = if raw_id.is_empty() {
            format!("todo-{}", index + 1)
        } else {
            validate_text_bytes(raw_id, "todo id", MAX_TODO_ID_BYTES)?;
            raw_id.to_owned()
        };
        if !ids.insert(id.clone()) {
            return Err(Error::InvalidInput(format!("duplicate todo id: {id}")));
        }
        cleaned.push(SessionTodoItem {
            id,
            content: content.to_owned(),
            status: status.to_owned(),
        });
    }
    Ok(cleaned)
}

fn validate_status(status: &str) -> Result<&str> {
    let normalized = status.trim();
    match normalized {
        "" | "in_progress" => Ok("in_progress"),
        "waiting" | "blocked" | "completed" => Ok(normalized),
        _ => Err(Error::InvalidInput(format!(
            "invalid checkpoint status: {normalized}"
        ))),
    }
}

fn encode_items(items: &[String]) -> String {
    let mut out = String::new();
    for (index, item) in items.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        for ch in item.chars() {
            match ch {
                '\\' => out.push_str(r"\\"),
                '\n' => out.push_str(r"\n"),
                '\r' => out.push_str(r"\r"),
                _ => out.push(ch),
            }
        }
    }
    out
}

fn decode_items(raw: &str) -> Vec<String> {
    if raw.is_empty() {
        return Vec::new();
    }
    raw.split('\n')
        .map(|line| {
            let mut item = String::with_capacity(line.len());
            let mut chars = line.chars();
            while let Some(ch) = chars.next() {
                if ch == '\\' {
                    match chars.next() {
                        Some('n') => item.push('\n'),
                        Some('r') => item.push('\r'),
                        Some('\\') => item.push('\\'),
                        Some(other) => {
                            item.push('\\');
                            item.push(other);
                        }
                        None => item.push('\\'),
                    }
                } else {
                    item.push(ch);
                }
            }
            item
        })
        .collect()
}

fn sanitize_items(items: &[String], label: &str) -> Result<Vec<String>> {
    if items.len() > MAX_LIST_ITEMS {
        return Err(Error::LimitExceeded(format!(
            "{label} has more than {MAX_LIST_ITEMS} items"
        )));
    }
    let mut cleaned = Vec::with_capacity(items.len());
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        validate_text_bytes(trimmed, label, MAX_ITEM_BYTES)?;
        cleaned.push(trimmed.to_owned());
    }
    Ok(cleaned)
}

fn read_checkpoint(
    connection: &Connection,
    session_id: &str,
) -> Result<Option<PersistentCheckpoint>> {
    let checkpoint = connection
        .query_row(
            "SELECT goal, status, completed_json, next_steps_json, notes, revision, updated_at
             FROM session_checkpoints WHERE session_id = ?1",
            [session_id],
            |row| {
                Ok(PersistentCheckpoint {
                    session_id: session_id.into(),
                    goal: row.get(0)?,
                    status: row.get(1)?,
                    completed: decode_items(&row.get::<_, String>(2)?),
                    next_steps: decode_items(&row.get::<_, String>(3)?),
                    notes: row.get(4)?,
                    revision: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )
        .optional()?;
    Ok(checkpoint)
}

fn read_todos(
    connection: &Connection,
    session_id: &str,
) -> Result<Option<(SessionTodoList, String)>> {
    let pair = connection
        .query_row(
            "SELECT items_data, revision, updated_at, checkpoint_state
             FROM session_todos WHERE session_id = ?1",
            [session_id],
            |row| {
                let list = SessionTodoList {
                    session_id: session_id.into(),
                    items: decode_todos(&row.get::<_, String>(0)?),
                    revision: row.get(1)?,
                    updated_at: row.get(2)?,
                };
                Ok((list, row.get(3)?))
            },
        )
        .optional()?;
    Ok(pair)
}

fn read_progress(connection: &Connection, session_id: &str) -> Result<SessionProgress> {
    let checkpoint = read_checkpoint(connection, session_id)?;
    let pair = read_todos(connection, session_id)?;
    let state = pair.as_ref().map(|(_, state)| state.as_str());
    let conflict = checkpoint.is_some() && state == Some("conflict");
    let checkpoint_stale = checkpoint.is_some() && matches!(state, Some("stale") | None);
    Ok(SessionProgress {
        todos: pair.map(|(list, _)| list),
        checkpoint,
        conflict,
        checkpoint_stale,
    })
}

fn write_todos(
    connection: &Connection,
    session_id: &str,
    items: &[SessionTodoItem],
    state: &str,
    timestamp: i64,
) -> Result<()> {
    connection.execute(
        "INSERT INTO session_todos(session_id, items_data, revision, updated_at, checkpoint_state)
         VALUES (?1, ?2, 1, ?3, ?4)
         ON CONFLICT(session_id) DO UPDATE SET
             items_data = excluded.items_data,
             revision = session_todos.revision + 1,
             updated_at = excluded.updated_at,
             checkpoint_state = excluded.checkpoint_state",
        params![session_id, encode_todos(items), timestamp, state],
    )?;
    Ok(())
}

fn write_checkpoint(
    connection: &Connection,
    session_id: &str,
    items: &[SessionTodoItem],
    previous: Option<&PersistentCheckpoint>,
    update: &CheckpointUpdate,
    timestamp: i64,
) -> Result<()> {
    let goal = update
        .goal
        .as_deref()
        .or_else(|| previous.map(|value| value.goal.as_str()))
        .unwrap_or_default()
        .trim();
    let notes = update
        .notes
        .as_deref()
        .or_else(|| previous.map(|value| value.notes.as_str()))
        .unwrap_or_default()
        .trim();
    let status = validate_status(
        update
            .status
            .as_deref()
            .or_else(|| previous.map(|value| value.status.as_str()))
            .unwrap_or_default(),
    )?;
    validate_text_bytes(goal, "checkpoint goal", MAX_GOAL_BYTES)?;
    validate_text_bytes(notes, "checkpoint notes", MAX_NOTES_BYTES)?;
    let (completed, next_steps) = checkpoint_lists(items);
    connection.execute(
        "INSERT INTO session_checkpoints(session_id, goal, status, completed_json, next_steps_json, notes, revision, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
         ON CONFLICT(session_id) DO UPDATE SET
             goal = excluded.goal,
             status = excluded.status,
             completed_json = excluded.completed_json,
             next_steps_json = excluded.next_steps_json,
             notes = excluded.notes,
             revision = session_checkpoints.revision + 1,
             updated_at = excluded.updated_at",
        params![session_id, goal, status, encode_items(&completed), encode_items(&next_steps), notes, timestamp],
    )?;
    Ok(())
}

fn require_resolved(progress: &SessionProgress) -> Result<()> {
    if progress.conflict {
        return Err(Error::InvalidState(
            "原有任务清单与检查点不一致，请先选择保留任务清单或检查点中的任务。".into(),
        ));
    }
    Ok(())
}

fn resolve_conflict(
    connection: &Connection,
    session_id: &str,
    progress: &SessionProgress,
    source: &str,
) -> Result<()> {
    let Some(checkpoint) = progress.checkpoint.as_ref().filter(|_| progress.conflict) else {
        return Err(Error::InvalidState(
            "当前会话没有需要解决的任务清单冲突。".into(),
        ));
    };
    match source {
        "todos" => {
            connection.execute(
                "UPDATE session_todos SET checkpoint_state = 'stale' WHERE session_id = ?1",
                [session_id],
            )?;
        }
        "checkpoint" => {
            let items = checkpoint_items(&checkpoint.completed, &checkpoint.next_steps);
            write_todos(connection, session_id, &items, "synced", now_millis())?;
        }
        _ => {
            return Err(Error::InvalidInput(
                "任务清单来源必须为 todos 或 checkpoint。".into(),
            ));
        }
    }
    Ok(())
}

impl Workbench {
    pub fn load_progress(&self, session_id: &str) -> Result<SessionProgress> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        read_progress(&connection, session_id)
    }

    pub fn save_progress(
        &self,
        session_id: &str,
        items: Option<&[SessionTodoItem]>,
        checkpoint: Option<&CheckpointUpdate>,
        resolution: Option<&str>,
    ) -> Result<SessionProgress> {
        validate_id(session_id, "session id")?;
        if resolution.is_some() == (items.is_some() || checkpoint.is_some()) {
            return Err(Error::InvalidInput(
                "请单独解决冲突，或提供任务清单、检查点更新。".into(),
            ));
        }
        let items = items.map(sanitize_todos).transpose()?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(
            &transaction,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let progress = read_progress(&transaction, session_id)?;
        if let Some(source) = resolution {
            resolve_conflict(&transaction, session_id, &progress, source)?;
        } else {
            require_resolved(&progress)?;
            let timestamp = now_millis();
            let previous = progress.todos.as_ref().map(|list| list.items.as_slice());
            let current = items.as_deref().or(previous).unwrap_or_default();
            if items.is_some() || previous.is_none() {
                let stale = checkpoint.is_none()
                    && progress.checkpoint.is_some()
                    && (progress.checkpoint_stale || Some(current) != previous);
                let state = if stale { "stale" } else { "synced" };
                write_todos(&transaction, session_id, current, state, timestamp)?;
            } else if checkpoint.is_some() && progress.checkpoint_stale {
                transaction.execute(
                    "UPDATE session_todos SET checkpoint_state = 'synced' WHERE session_id = ?1",
                    [session_id],
                )?;
            }
            if let Some(update) = checkpoint {
                write_checkpoint(
                    &transaction,
                    session_id,
                    current,
                    progress.checkpoint.as_ref(),
                    update,
                    timestamp,
                )?;
            }
        }
        let saved = read_progress(&transaction, session_id)?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(saved)
    }

    pub fn load_checkpoint(&self, session_id: &str) -> Result<Option<PersistentCheckpoint>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        read_checkpoint(&connection, session_id)
    }

    pub fn save_checkpoint(
        &self,
        session_id: &str,
        goal: &str,
        status: &str,
        completed: &[String],
        next_steps: &[String],
        notes: &str,
    ) -> Result<PersistentCheckpoint> {
        let completed = sanitize_items(completed, "checkpoint completed")?;
        let next_steps = sanitize_items(next_steps, "checkpoint next_steps")?;
        let items = checkpoint_items(&completed, &next_steps);
        let update = CheckpointUpdate {
            goal: Some(goal.into()),
            status: Some(status.into()),
            notes: Some(notes.into()),
        };
        self.save_progress(session_id, Some(&items), Some(&update), None)?
            .checkpoint
            .ok_or_else(|| Error::Integrity("checkpoint not saved".into()))
    }

    pub fn clear_checkpoint(&self, session_id: &str) -> Result<bool> {
        self.clear_progress_part(session_id, true)
    }

    pub fn load_todos(&self, session_id: &str) -> Result<Option<SessionTodoList>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        Ok(read_todos(&connection, session_id)?.map(|(list, _)| list))
    }

    pub fn save_todos(
        &self,
        session_id: &str,
        items: &[SessionTodoItem],
    ) -> Result<SessionTodoList> {
        self.save_progress(session_id, Some(items), None, None)?
            .todos
            .ok_or_else(|| Error::Integrity("todo list not saved".into()))
    }

    pub fn clear_todos(&self, session_id: &str) -> Result<bool> {
        self.clear_progress_part(session_id, false)
    }

    fn clear_progress_part(&self, session_id: &str, checkpoint: bool) -> Result<bool> {
        validate_id(session_id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        require_resolved(&read_progress(&transaction, session_id)?)?;
        let delete = if checkpoint {
            "DELETE FROM session_checkpoints WHERE session_id = ?1"
        } else {
            "DELETE FROM session_todos WHERE session_id = ?1"
        };
        let changed = transaction.execute(delete, [session_id])?;
        if changed > 0 {
            if checkpoint {
                transaction.execute(
                    "UPDATE session_todos SET checkpoint_state = 'synced'
                     WHERE session_id = ?1 AND checkpoint_state = 'stale'",
                    [session_id],
                )?;
            }
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SessionMode;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "oint-core-persistent-{name}-{}-{}",
            std::process::id(),
            crate::new_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn progress_session(name: &str) -> (PathBuf, Workbench, String) {
        let dir = temp_dir(name);
        let store = Workbench::open(&dir).unwrap();
        let project = store.add_project(dir.to_str().unwrap(), name).unwrap();
        let session = store.create_session(&project.id, "codex", name).unwrap();
        (dir, store, session.id)
    }

    fn item(id: &str, content: &str, status: &str) -> SessionTodoItem {
        SessionTodoItem {
            id: id.into(),
            content: content.into(),
            status: status.into(),
        }
    }

    fn reopen_legacy(dir: &std::path::Path, store: Workbench) -> Workbench {
        store
            .lock_connection()
            .unwrap()
            .execute_batch("ALTER TABLE session_todos DROP COLUMN checkpoint_state;")
            .unwrap();
        drop(store);
        Workbench::open(dir).unwrap()
    }

    #[test]
    fn legacy_checkpoint_migrates_once_without_truncation_or_revival() {
        let (dir, store, session) = progress_session("legacy");
        let completed: Vec<_> = (0..64).map(|index| format!("done {index}")).collect();
        let next_steps: Vec<_> = (0..64).map(|index| format!("step {index}")).collect();
        let checkpoint = store
            .save_checkpoint(
                &session,
                "goal",
                "waiting",
                &completed,
                &next_steps,
                "notes",
            )
            .unwrap();
        store.clear_todos(&session).unwrap();
        let store = reopen_legacy(&dir, store);
        let migrated = store.load_progress(&session).unwrap();
        assert!(!migrated.conflict && !migrated.checkpoint_stale);
        assert_eq!(migrated.effective_checkpoint().as_ref(), Some(&checkpoint));
        let list = migrated.todos.unwrap();
        assert_eq!(list.items.len(), 128);
        assert_eq!(list.items[63].status, "completed");
        assert_eq!(list.items[64].status, "pending");
        assert_eq!(
            store.save_todos(&session, &list.items).unwrap().items,
            list.items
        );
        assert!(store.clear_todos(&session).unwrap());
        drop(store);
        let store = Workbench::open(&dir).unwrap();
        let cleared = store.load_progress(&session).unwrap();
        assert!(cleared.todos.is_none() && cleared.checkpoint_stale && !cleared.conflict);
        assert_eq!(cleared.checkpoint.as_ref(), Some(&checkpoint));
        let effective = cleared.effective_checkpoint().unwrap();
        assert!(effective.completed.is_empty() && effective.next_steps.is_empty());
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn disagreeing_legacy_lists_require_explicit_resolution() {
        for source in ["todos", "checkpoint"] {
            let (dir, store, session) = progress_session(source);
            let checkpoint = store
                .save_checkpoint(
                    &session,
                    "goal",
                    "waiting",
                    &["done".into()],
                    &["next".into()],
                    "notes",
                )
                .unwrap();
            let list = store
                .save_todos(&session, &[item("edit", "custom", "in_progress")])
                .unwrap();
            let store = reopen_legacy(&dir, store);
            let before = store.load_progress(&session).unwrap();
            assert!(before.conflict);
            assert_eq!(before.checkpoint.as_ref(), Some(&checkpoint));
            assert_eq!(before.todos.as_ref(), Some(&list));
            assert!(store.save_todos(&session, &[]).is_err());
            assert!(
                store
                    .save_progress(&session, None, Some(&CheckpointUpdate::default()), None)
                    .is_err()
            );
            assert!(store.clear_todos(&session).is_err());
            assert!(store.clear_checkpoint(&session).is_err());
            assert!(
                store
                    .save_progress(&session, Some(&[]), None, Some(source))
                    .is_err()
            );
            assert!(
                store
                    .save_progress(&session, None, None, Some("invalid"))
                    .is_err()
            );
            assert_eq!(store.load_progress(&session).unwrap(), before);
            let resolved = store
                .save_progress(&session, None, None, Some(source))
                .unwrap();
            assert!(!resolved.conflict);
            assert_eq!(resolved.checkpoint.as_ref(), Some(&checkpoint));
            if source == "todos" {
                assert_eq!(resolved.todos.as_ref(), Some(&list));
                assert!(resolved.checkpoint_stale);
                assert_eq!(
                    resolved.effective_checkpoint().unwrap().next_steps,
                    ["custom"]
                );
            } else {
                assert!(!resolved.checkpoint_stale);
                assert_eq!(resolved.effective_checkpoint().as_ref(), Some(&checkpoint));
                assert_eq!(resolved.todos.as_ref().unwrap().items.len(), 2);
            }
            drop(store);
            let store = Workbench::open(&dir).unwrap();
            assert_eq!(store.load_progress(&session).unwrap(), resolved);
            assert!(
                store
                    .save_progress(&session, None, None, Some(source))
                    .is_err()
            );
            drop(store);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn matching_legacy_progress_preserves_order_ids_and_active_status() {
        let (dir, store, session) = progress_session("matching");
        let items = [
            item("verify", "test", "in_progress"),
            item("edit", "patch", "completed"),
        ];
        store
            .save_checkpoint(
                &session,
                "goal",
                "in_progress",
                &["patch".into()],
                &["test".into()],
                "",
            )
            .unwrap();
        let list = store.save_todos(&session, &items).unwrap();
        let store = reopen_legacy(&dir, store);
        let migrated = store.load_progress(&session).unwrap();
        assert!(!migrated.conflict && !migrated.checkpoint_stale);
        assert_eq!(migrated.todos, Some(list));
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shared_progress_survives_mode_changes_and_independent_clears() {
        let (dir, store, session) = progress_session("switch");
        let switch = |mode| {
            store
                .configure_session_with_mode(&session, "codex", "", "ask-for-approval", "", mode)
                .unwrap()
        };
        let original = [item("edit", "patch", "in_progress")];
        let list = store.save_todos(&session, &original).unwrap();
        switch("persistent");
        let update = CheckpointUpdate {
            goal: Some("goal".into()),
            status: Some("waiting".into()),
            notes: Some("notes".into()),
        };
        let saved = store
            .save_progress(&session, None, Some(&update), None)
            .unwrap();
        assert_eq!(saved.todos.as_ref(), Some(&list));
        assert_eq!(saved.checkpoint.as_ref().unwrap().next_steps, ["patch"]);
        switch("default");
        let next = [
            item("edit", "patch", "completed"),
            item("verify", "test", "in_progress"),
        ];
        let list = store.save_todos(&session, &next).unwrap();
        switch("persistent");
        let changed = store.load_progress(&session).unwrap();
        assert!(changed.checkpoint_stale && !changed.conflict);
        assert_eq!(changed.checkpoint, saved.checkpoint);
        assert_eq!(changed.todos.as_ref(), Some(&list));
        let effective = changed.effective_checkpoint().unwrap();
        assert_eq!(effective.completed, ["patch"]);
        assert_eq!(effective.next_steps, ["test"]);
        let partial = CheckpointUpdate {
            status: Some("blocked".into()),
            ..Default::default()
        };
        let refreshed = store
            .save_progress(&session, None, Some(&partial), None)
            .unwrap();
        assert!(!refreshed.checkpoint_stale);
        let checkpoint = refreshed.checkpoint.unwrap();
        assert_eq!(checkpoint.status, "blocked");
        assert_eq!(checkpoint.notes, "notes");
        assert_eq!(checkpoint.goal, "goal");
        assert_eq!(checkpoint.revision, 2);
        let cleared = store
            .save_progress(&session, Some(&[]), None, None)
            .unwrap();
        assert!(cleared.checkpoint_stale);
        assert!(cleared.todos.as_ref().unwrap().items.is_empty());
        assert_eq!(cleared.checkpoint, Some(checkpoint));
        drop(store);
        let store = Workbench::open(&dir).unwrap();
        assert_eq!(store.load_progress(&session).unwrap(), cleared);
        assert!(store.clear_checkpoint(&session).unwrap());
        let final_state = store.load_progress(&session).unwrap();
        assert!(!final_state.checkpoint_stale && !final_state.conflict);
        assert!(final_state.checkpoint.is_none());
        assert_eq!(final_state.todos, cleared.todos);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_checkpoint_and_duplicate_ids_do_not_partially_commit() {
        let (dir, store, session) = progress_session("transaction");
        let update = CheckpointUpdate {
            notes: Some("previous".into()),
            ..Default::default()
        };
        let before = store
            .save_progress(
                &session,
                Some(&[item("edit", "patch", "pending")]),
                Some(&update),
                None,
            )
            .unwrap();
        let revision = store.overview().unwrap().revision;
        let invalid = CheckpointUpdate {
            status: Some("invalid".into()),
            ..Default::default()
        };
        assert!(
            store
                .save_progress(&session, Some(&[]), Some(&invalid), None)
                .is_err()
        );
        for ids in [["one", " one "], ["", "todo-1"], ["todo-2", ""]] {
            let duplicates = [
                item(ids[0], "patch", "pending"),
                item(ids[1], "verify", "pending"),
            ];
            assert!(matches!(
                store.save_progress(&session, Some(&duplicates), Some(&update), None),
                Err(Error::InvalidInput(_))
            ));
            assert!(matches!(
                store.save_todos(&session, &duplicates),
                Err(Error::InvalidInput(_))
            ));
        }
        assert_eq!(store.load_progress(&session).unwrap(), before);
        assert_eq!(store.overview().unwrap().revision, revision);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn checkpoint_round_trips_and_escapes_items() {
        let dir = temp_dir("roundtrip");
        let store = Workbench::open(&dir).unwrap();
        let project = store
            .add_project(dir.to_str().unwrap(), "Persistent Demo")
            .unwrap();
        let session = store
            .create_session(&project.id, "codex", "Persistent Session")
            .unwrap();
        assert_eq!(session.session_mode, SessionMode::Default);

        let updated = store
            .configure_session_with_mode(
                &session.id,
                "codex",
                "",
                "ask-for-approval",
                "",
                SessionMode::Persistent.as_str(),
            )
            .unwrap();
        assert_eq!(updated.session_mode, SessionMode::Persistent);

        assert!(store.load_checkpoint(&session.id).unwrap().is_none());
        let saved = store
            .save_checkpoint(
                &session.id,
                "Finish persistent mode",
                "in_progress",
                &["line1\nline2".to_owned(), r"path\to\file".to_owned()],
                &["run tests".to_owned()],
                "working cleanly",
            )
            .unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(saved.completed, vec!["line1\nline2", r"path\to\file"]);

        let reloaded = store.load_checkpoint(&session.id).unwrap().unwrap();
        assert_eq!(reloaded.goal, "Finish persistent mode");
        assert_eq!(reloaded.completed, vec!["line1\nline2", r"path\to\file"]);
        assert_eq!(reloaded.next_steps, vec!["run tests"]);
        assert_eq!(reloaded.revision, 1);

        let second = store
            .save_checkpoint(
                &session.id,
                "Finish persistent mode",
                "waiting",
                &["done".to_owned()],
                &[],
                "waiting on CI",
            )
            .unwrap();
        assert_eq!(second.revision, 2);
        assert_eq!(second.status, "waiting");

        assert!(store.clear_checkpoint(&session.id).unwrap());
        assert!(!store.clear_checkpoint(&session.id).unwrap());
        assert!(store.load_checkpoint(&session.id).unwrap().is_none());
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn todos_round_trip_and_escape_special_characters() {
        let dir = temp_dir("todos");
        let store = Workbench::open(&dir).unwrap();
        let project = store
            .add_project(dir.to_str().unwrap(), "Todos Demo")
            .unwrap();
        let session = store
            .create_session(&project.id, "pi", "Todo Session")
            .unwrap();

        assert!(store.load_todos(&session.id).unwrap().is_none());
        let saved = store
            .save_todos(
                &session.id,
                &[
                    SessionTodoItem {
                        id: String::new(),
                        content: "完成接口设计\t含制表符".into(),
                        status: "completed".into(),
                    },
                    SessionTodoItem {
                        id: "custom-2".into(),
                        content: "补齐 UI 展示\n第二行说明".into(),
                        status: "in_progress".into(),
                    },
                    SessionTodoItem {
                        id: String::new(),
                        content: "执行回归测试".into(),
                        status: String::new(),
                    },
                ],
            )
            .unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(saved.items.len(), 3);
        assert_eq!(saved.items[0].id, "todo-1");
        assert_eq!(saved.items[1].id, "custom-2");
        assert_eq!(saved.items[2].status, "pending");

        let loaded = store.load_todos(&session.id).unwrap().unwrap();
        assert_eq!(loaded.items, saved.items);
        assert_eq!(loaded.revision, 1);

        assert!(store.clear_todos(&session.id).unwrap());
        assert!(!store.clear_todos(&session.id).unwrap());
        assert!(store.load_todos(&session.id).unwrap().is_none());
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
