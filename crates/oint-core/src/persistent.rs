use super::{
    Connection, Error, PersistentCheckpoint, Result, SessionTodoItem, SessionTodoList, Workbench,
    bump_revision, exists, now_millis, validate_id, validate_text_bytes,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};

const MAX_GOAL_BYTES: usize = 8 * 1024;
const MAX_NOTES_BYTES: usize = 32 * 1024;
const MAX_LIST_ITEMS: usize = 64;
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
    Ok(())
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
    if items.len() > MAX_LIST_ITEMS {
        return Err(Error::LimitExceeded(format!(
            "todo list has more than {MAX_LIST_ITEMS} items"
        )));
    }
    let mut cleaned = Vec::with_capacity(items.len());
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

impl Workbench {
    pub fn load_checkpoint(&self, session_id: &str) -> Result<Option<PersistentCheckpoint>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        let row = connection
            .query_row(
                "SELECT session_id, goal, status, completed_json, next_steps_json, notes, revision, updated_at
                 FROM session_checkpoints WHERE session_id = ?1",
                [session_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, i64>(7)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            session_id,
            goal,
            status,
            completed_json,
            next_steps_json,
            notes,
            revision,
            updated_at,
        )) = row
        else {
            return Ok(None);
        };
        let completed = decode_items(&completed_json);
        let next_steps = decode_items(&next_steps_json);
        Ok(Some(PersistentCheckpoint {
            session_id,
            goal,
            status,
            completed,
            next_steps,
            notes,
            revision,
            updated_at,
        }))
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
        validate_id(session_id, "session id")?;
        let status = validate_status(status)?;
        let goal = goal.trim();
        let notes = notes.trim();
        validate_text_bytes(goal, "checkpoint goal", MAX_GOAL_BYTES)?;
        validate_text_bytes(notes, "checkpoint notes", MAX_NOTES_BYTES)?;
        let completed = sanitize_items(completed, "checkpoint completed")?;
        let next_steps = sanitize_items(next_steps, "checkpoint next_steps")?;
        let completed_json = encode_items(&completed);
        let next_steps_json = encode_items(&next_steps);

        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(
            &transaction,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let previous: Option<i64> = transaction
            .query_row(
                "SELECT revision FROM session_checkpoints WHERE session_id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        let revision = previous.unwrap_or(0) + 1;
        let updated_at = now_millis();
        transaction.execute(
            "INSERT INTO session_checkpoints(session_id, goal, status, completed_json, next_steps_json, notes, revision, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(session_id) DO UPDATE SET
                 goal = excluded.goal,
                 status = excluded.status,
                 completed_json = excluded.completed_json,
                 next_steps_json = excluded.next_steps_json,
                 notes = excluded.notes,
                 revision = excluded.revision,
                 updated_at = excluded.updated_at",
            params![
                session_id,
                goal,
                status,
                completed_json,
                next_steps_json,
                notes,
                revision,
                updated_at
            ],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(PersistentCheckpoint {
            session_id: session_id.to_owned(),
            goal: goal.to_owned(),
            status: status.to_owned(),
            completed,
            next_steps,
            notes: notes.to_owned(),
            revision,
            updated_at,
        })
    }

    pub fn clear_checkpoint(&self, session_id: &str) -> Result<bool> {
        validate_id(session_id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "DELETE FROM session_checkpoints WHERE session_id = ?1",
            [session_id],
        )?;
        if changed > 0 {
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        Ok(changed > 0)
    }

    pub fn load_todos(&self, session_id: &str) -> Result<Option<SessionTodoList>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        let row = connection
            .query_row(
                "SELECT session_id, items_data, revision, updated_at
                 FROM session_todos WHERE session_id = ?1",
                [session_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((session_id, items_data, revision, updated_at)) = row else {
            return Ok(None);
        };
        Ok(Some(SessionTodoList {
            session_id,
            items: decode_todos(&items_data),
            revision,
            updated_at,
        }))
    }

    pub fn save_todos(
        &self,
        session_id: &str,
        items: &[SessionTodoItem],
    ) -> Result<SessionTodoList> {
        validate_id(session_id, "session id")?;
        let items = sanitize_todos(items)?;
        let encoded = encode_todos(&items);
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(
            &transaction,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let previous: Option<i64> = transaction
            .query_row(
                "SELECT revision FROM session_todos WHERE session_id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        let revision = previous.unwrap_or(0) + 1;
        let updated_at = now_millis();
        transaction.execute(
            "INSERT INTO session_todos(session_id, items_data, revision, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(session_id) DO UPDATE SET
                 items_data = excluded.items_data,
                 revision = excluded.revision,
                 updated_at = excluded.updated_at",
            params![session_id, encoded, revision, updated_at],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(SessionTodoList {
            session_id: session_id.to_owned(),
            items,
            revision,
            updated_at,
        })
    }

    pub fn clear_todos(&self, session_id: &str) -> Result<bool> {
        validate_id(session_id, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "DELETE FROM session_todos WHERE session_id = ?1",
            [session_id],
        )?;
        if changed > 0 {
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
            now_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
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
