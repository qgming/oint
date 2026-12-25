use super::{
    BackendId, Connection, Error, MAX_INPUT_BYTES, Result, SessionStatus, Workbench, bump_revision,
    exists, load_session, now_millis, validate_id, validate_text,
};
use rusqlite::{TransactionBehavior, params};

#[cfg(test)]
mod tests;

const MAX_CONTEXT_MESSAGES: usize = 1024;
const CONTEXT_MESSAGE_OVERHEAD: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeContextMessage {
    pub role: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NativeContextHistory {
    /// Previous user and assistant messages, in chronological order.
    pub messages: Vec<NativeContextMessage>,
    pub truncated: bool,
}

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS native_context_boundaries (
            session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL CHECK(sequence >= 0),
            handoff_pending INTEGER NOT NULL DEFAULT 0 CHECK(handoff_pending IN (0,1))
        );",
    )?;
    Ok(())
}

impl Workbench {
    pub fn reset_native_context(&self, session: &str) -> Result<()> {
        validate_id(session, "session id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = load_session(&transaction, session)?
            .ok_or_else(|| Error::NotFound(format!("session {session}")))?;
        if current.archived {
            return Err(Error::InvalidState("已归档会话不能重置上下文".into()));
        }
        if matches!(
            current.status,
            SessionStatus::Running | SessionStatus::AwaitingApproval
        ) || exists(
            &transaction,
            "SELECT 1 FROM turns WHERE session_id=?1 AND status IN ('running','awaitingApproval')",
            [session],
        )? {
            return Err(Error::InvalidState(
                "请先停止当前轮次再重置原生上下文".into(),
            ));
        }
        transaction.execute(
            "UPDATE sessions SET native_context=NULL,updated_at=?2 WHERE id=?1",
            params![session, now_millis()],
        )?;
        transaction.execute(
            "INSERT INTO native_context_boundaries(session_id, sequence)
             VALUES (?1, (SELECT COALESCE(MAX(sequence), 0) FROM messages WHERE session_id=?1))
             ON CONFLICT(session_id) DO UPDATE SET sequence=excluded.sequence,handoff_pending=0",
            [session],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn native_context(&self, session: &str, backend: BackendId) -> Result<Option<String>> {
        validate_id(session, "session id")?;
        Ok(self.lock_connection()?.query_row(
            "SELECT native_context FROM sessions WHERE id = ?1 AND backend = ?2 AND execution_mode = 'native'",
            params![session, backend.as_str()],
            |row| row.get(0),
        )?)
    }

    /// Supplies recent workbench history only when starting a new native context.
    /// An existing native identity already owns its history and must resume alone.
    /// Explicit context resets establish a durable boundary, retaining UI history
    /// without reintroducing it into a later agent's fresh conversation.
    pub fn native_context_history(
        &self,
        session: &str,
        backend: BackendId,
        max_bytes: usize,
    ) -> Result<NativeContextHistory> {
        validate_id(session, "session id")?;
        if max_bytes > MAX_INPUT_BYTES {
            return Err(Error::LimitExceeded(format!(
                "native context exceeds {MAX_INPUT_BYTES} bytes"
            )));
        }
        let connection = self.lock_connection()?;
        let (context, pending): (Option<String>, bool) = connection.query_row(
            "SELECT native_context,COALESCE((SELECT handoff_pending FROM native_context_boundaries WHERE session_id=?1),0)
             FROM sessions WHERE id=?1 AND backend=?2 AND execution_mode='native'",
            params![session, backend.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if context.is_some() && !pending {
            return Ok(NativeContextHistory::default());
        }
        let mut statement = connection.prepare(
            "SELECT m.id,m.role,m.text_bytes FROM messages m
             LEFT JOIN turns t ON t.id=m.turn_id
             WHERE m.session_id=?1 AND m.role IN ('user','assistant')
               AND m.sequence>COALESCE((SELECT sequence FROM native_context_boundaries WHERE session_id=?1),0)
               AND (t.id IS NULL OR t.status NOT IN ('running','awaitingApproval'))
             ORDER BY m.sequence DESC LIMIT ?2",
        )?;
        let mut rows = statement.query(params![session, (MAX_CONTEXT_MESSAGES + 1) as i64])?;
        let mut history = NativeContextHistory::default();
        let mut remaining = max_bytes;
        while let Some(row) = rows.next()? {
            if history.messages.len() == MAX_CONTEXT_MESSAGES
                || remaining <= CONTEXT_MESSAGE_OVERHEAD
            {
                history.truncated = true;
                break;
            }
            let id: String = row.get(0)?;
            let role: String = row.get(1)?;
            let total = row.get::<_, i64>(2)? as usize;
            let length = total.min(remaining - CONTEXT_MESSAGE_OVERHEAD);
            let start = total - length;
            let text = read_context_tail(&connection, &id, start, total)?;
            remaining -= text.len() + CONTEXT_MESSAGE_OVERHEAD;
            history.messages.push(NativeContextMessage {
                role,
                text,
                truncated: start != 0,
            });
            if start != 0 {
                history.truncated = true;
                break;
            }
        }
        history.messages.reverse();
        if context.is_none() {
            // Record the marker only after the history read succeeds. A
            // transient SQLite/integrity error must not leave a half-completed
            // handoff that causes a later connection to replay unexpectedly.
            connection.execute(
                "INSERT INTO native_context_boundaries(session_id,sequence,handoff_pending) VALUES (?1,0,1)
                 ON CONFLICT(session_id) DO UPDATE SET handoff_pending=1",
                [session],
            )?;
        }
        Ok(history)
    }

    pub fn bind_native_context(
        &self,
        session: &str,
        backend: BackendId,
        context: &str,
    ) -> Result<()> {
        validate_text(context, "native context", 512)?;
        if self.lock_connection()?.execute(
            "UPDATE sessions SET native_context = ?3 WHERE id = ?1 AND backend = ?2 AND execution_mode = 'native'
             AND (native_context IS NULL OR native_context = ?3)",
            params![session, backend.as_str(), context],
        )? != 1 {
            return Err(Error::Conflict("native session identity changed".into()));
        }
        Ok(())
    }

    pub fn complete_native_context_handoff(&self, session: &str, backend: BackendId) -> Result<()> {
        validate_id(session, "session id")?;
        self.lock_connection()?.execute(
            "INSERT INTO native_context_boundaries(session_id,sequence,handoff_pending)
             SELECT id,0,0 FROM sessions WHERE id=?1 AND backend=?2 AND execution_mode='native'
             ON CONFLICT(session_id) DO UPDATE SET handoff_pending=0",
            params![session, backend.as_str()],
        )?;
        Ok(())
    }
}

pub(super) fn read_context_tail(
    connection: &Connection,
    id: &str,
    start: usize,
    total: usize,
) -> Result<String> {
    let mut statement = connection.prepare(
        "SELECT substr(content, MAX(?2-byte_offset,0)+1) FROM message_chunks
         WHERE message_id=?1 AND byte_offset+length(content)>?2 ORDER BY byte_offset",
    )?;
    let mut rows = statement.query(params![id, start as i64])?;
    let mut bytes = Vec::with_capacity(total - start);
    while let Some(row) = rows.next()? {
        let chunk: Vec<u8> = row.get(0)?;
        bytes.extend_from_slice(&chunk);
    }
    if bytes.len() != total - start {
        return Err(Error::Integrity(format!("message {id} has missing chunks")));
    }
    // A bounded tail can start inside one UTF-8 character. Discard only that
    // leading fragment, then validate all remaining stored bytes normally.
    let boundary = bytes
        .iter()
        .position(|byte| byte & 0xc0 != 0x80)
        .unwrap_or(bytes.len());
    if boundary != 0 {
        bytes.drain(..boundary);
    }
    String::from_utf8(bytes)
        .map_err(|_| Error::Integrity(format!("message {id} is not valid UTF-8")))
}
