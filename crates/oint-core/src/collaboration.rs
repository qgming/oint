use super::*;

pub(super) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE collaborations (
            root_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
            state TEXT NOT NULL
        );
        CREATE TABLE participants (
            session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
            root_id TEXT NOT NULL REFERENCES collaborations(root_id) ON DELETE CASCADE
        );
        CREATE INDEX participants_root ON participants(root_id);",
    )?;
    Ok(())
}

pub(super) fn delete_participants(transaction: &Transaction<'_>, id: &str) -> Result<()> {
    if exists(
        transaction,
        "SELECT 1 FROM participants WHERE session_id=?1",
        [id],
    )? {
        return Err(Error::InvalidState(
            "请在主会话中管理子智能体和团队成员".into(),
        ));
    }
    let mut statement =
        transaction.prepare("SELECT session_id FROM participants WHERE root_id=?1")?;
    let sessions = statement
        .query_map([id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for session in sessions {
        ensure_session_inactive_for_delete(transaction, &session)?;
        delete_session_records(transaction, &session)?;
    }
    Ok(())
}

pub struct Participant {
    pub id: String,
    pub title: String,
    pub backend: BackendId,
    pub model: String,
    pub reasoning_effort: String,
}

impl Workbench {
    pub fn collaboration_id() -> String {
        new_id()
    }

    pub fn collaborations(&self) -> Result<Vec<(String, String)>> {
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare("SELECT root_id, state FROM collaborations")?;
        Ok(statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn save_collaboration(
        &self,
        root: &str,
        state: &str,
        member: Option<&Participant>,
    ) -> Result<()> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            "INSERT INTO collaborations(root_id,state) VALUES(?1,?2)
            ON CONFLICT(root_id) DO UPDATE SET state=excluded.state",
            params![root, state],
        )?;
        if let Some(member) = member {
            validate_display_name(&member.title, "session title", 1024)?;
            validate_configuration_text(&member.model, "model", 512)?;
            validate_configuration_text(&member.reasoning_effort, "reasoning effort", 128)?;
            let inserted = transaction.execute("INSERT INTO sessions(id, project_id, title, backend, model, reasoning_effort,
                permission_mode, execution_mode, status, created_at, updated_at)
                SELECT ?2, project_id, ?3, ?4, ?5, ?6, permission_mode, 'native', 'idle', ?7, ?7 FROM sessions
                WHERE id=?1 AND archived=0 AND NOT EXISTS(SELECT 1 FROM participants WHERE session_id=?1)",
                params![root, member.id, member.title, member.backend.as_str(), member.model, member.reasoning_effort, now_millis()])?;
            if inserted != 1 {
                return Err(Error::InvalidState("主会话不可用".into()));
            }
            transaction.execute(
                "INSERT INTO participants(session_id,root_id) VALUES(?1,?2)",
                params![member.id, root],
            )?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn turn_output(&self, turn: &str) -> Result<String> {
        validate_id(turn, "turn id")?;
        const MAX_TURN_OUTPUT_BYTES: usize = 24 * 1024;
        const MAX_TURN_OUTPUT_MESSAGES: usize = 8;

        let connection = self.lock_connection()?;
        let mut statement = connection.prepare(
            "SELECT id, text_bytes FROM messages
             WHERE turn_id=?1 AND role IN ('assistant','error')
             ORDER BY sequence DESC LIMIT ?2",
        )?;
        let mut messages = statement
            .query_map(
                params![turn, (MAX_TURN_OUTPUT_MESSAGES + 1) as i64],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u64)),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let has_older_messages = messages.len() > MAX_TURN_OUTPUT_MESSAGES;
        messages.truncate(MAX_TURN_OUTPUT_MESSAGES);
        drop(statement);
        drop(connection);

        let mut remaining = MAX_TURN_OUTPUT_BYTES;
        let mut output = Vec::with_capacity(messages.len());
        let mut truncated = has_older_messages;
        for (message_id, total_bytes) in messages {
            if remaining == 0 {
                truncated = true;
                break;
            }
            let length = (total_bytes as usize).min(remaining);
            let offset = total_bytes.saturating_sub(length as u64);
            let bytes = self.read_message_text(&message_id, offset, length)?;
            let start = bytes
                .iter()
                .position(|byte| byte & 0b1100_0000 != 0b1000_0000)
                .unwrap_or(bytes.len());
            let text = String::from_utf8(bytes[start..].to_vec()).map_err(|_| {
                Error::Integrity(format!("message {message_id} is not valid UTF-8"))
            })?;
            truncated |= length as u64 != total_bytes;
            remaining = remaining.saturating_sub(text.len());
            if !text.is_empty() {
                output.push(text);
            }
        }
        output.reverse();
        let mut result = output.join("\n");
        if truncated && !result.is_empty() {
            result.insert_str(0, "[…较早输出已省略…]\n");
        }
        Ok(result)
    }

    pub fn turn_status(&self, turn: &str) -> Result<Option<TurnStatus>> {
        validate_id(turn, "turn id")?;
        self.lock_connection()?
            .query_row("SELECT status FROM turns WHERE id=?1", [turn], |row| {
                TurnStatus::from_db(&row.get::<_, String>(0)?)
            })
            .optional()
            .map_err(Into::into)
    }

    /// Returns bounded recovery context when the latest earlier Codex turn was
    /// interrupted specifically by the output-token limit.
    pub fn previous_codex_output_limit_context(
        &self,
        session: &str,
        before_turn: Option<&str>,
    ) -> Result<Option<NativeContextHistory>> {
        validate_id(session, "session id")?;
        if let Some(turn) = before_turn {
            validate_id(turn, "turn id")?;
        }

        const MAX_RECOVERY_BYTES: usize = 24 * 1024;
        const MAX_RECOVERY_MESSAGES: usize = 8;
        let connection = self.lock_connection()?;
        if let Some(turn) = before_turn
            && !exists(
                &connection,
                "SELECT 1 FROM turns WHERE id=?1 AND session_id=?2",
                params![turn, session],
            )?
        {
            return Err(Error::NotFound(format!("turn {turn} in session {session}")));
        }
        let latest: Option<(String, String, String)> = connection
            .query_row(
                "SELECT t.id,t.backend,t.status
                 FROM turns t JOIN messages marker ON marker.turn_id=t.id AND marker.role='user'
                 WHERE marker.session_id=?1 AND t.status NOT IN ('running','awaitingApproval')
                   AND marker.sequence>COALESCE((
                       SELECT sequence FROM native_context_boundaries WHERE session_id=?1
                   ),0)
                   AND (?2 IS NULL OR marker.sequence < (
                       SELECT sequence FROM messages WHERE turn_id=?2 AND role='user'
                   ))
                 ORDER BY marker.sequence DESC LIMIT 1",
                params![session, before_turn],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((turn, backend, status)) = latest else {
            return Ok(None);
        };
        if backend != "codex" || !matches!(status.as_str(), "interrupted" | "failed") {
            return Ok(None);
        }

        let errors = {
            let mut statement = connection.prepare(
                "SELECT text FROM messages WHERE turn_id=?1 AND role='error'
                 ORDER BY sequence DESC LIMIT ?2",
            )?;
            statement
                .query_map(params![turn, MAX_RECOVERY_MESSAGES as i64], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        if !errors.iter().any(|detail| {
            detail
                .split(|character: char| !character.is_ascii_alphanumeric() && character != '_')
                .any(|token| token.eq_ignore_ascii_case("max_output_tokens"))
        }) {
            return Ok(None);
        }

        let mut statement = connection.prepare(
            "SELECT id,text_bytes FROM messages WHERE turn_id=?1 AND role='assistant'
             ORDER BY sequence DESC LIMIT ?2",
        )?;
        let mut messages = statement
            .query_map(params![turn, (MAX_RECOVERY_MESSAGES + 1) as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as usize))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut history = NativeContextHistory {
            truncated: messages.len() > MAX_RECOVERY_MESSAGES,
            ..NativeContextHistory::default()
        };
        messages.truncate(MAX_RECOVERY_MESSAGES);
        drop(statement);

        let mut remaining = MAX_RECOVERY_BYTES;
        for (message_id, total_bytes) in messages {
            if remaining <= 64 {
                history.truncated = true;
                break;
            }
            let length = total_bytes.min(remaining - 64);
            let start = total_bytes - length;
            let text =
                native_context::read_context_tail(&connection, &message_id, start, total_bytes)?;
            history.truncated |= start != 0;
            remaining -= text.len() + 64;
            if !text.is_empty() {
                history.messages.push(NativeContextMessage {
                    role: "assistant".into(),
                    text,
                    truncated: start != 0,
                });
            }
        }
        history.messages.reverse();
        let Some(first) = history.messages.first_mut() else {
            return Ok(None);
        };
        first.text.insert_str(
            0,
            "[Saved partial reply from the previous Codex response interrupted by max_output_tokens.]\n",
        );
        Ok(Some(history))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TimelineEvent;
    use std::fs;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("oint-collaboration-output-{}", new_id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn turn_output_reads_full_message_chunks_and_preserves_the_tail() {
        let directory = TempDir::new();
        let store = Workbench::open(&directory.0).unwrap();
        let session = store.create_session("", "fixture", "Output").unwrap();
        let turn = store
            .start_turn(&session.id, "delegation-output", "Inspect")
            .unwrap();
        let text = format!("{}END-OF-OUTPUT", "a".repeat(20 * 1024));
        store
            .apply_timeline_events(
                &turn.id,
                &[TimelineEvent::Text {
                    delta: &text,
                    source_id: None,
                }],
            )
            .unwrap();
        store
            .finish_turn(&turn.id, TurnStatus::Interrupted)
            .unwrap();

        let output = store.turn_output(&turn.id).unwrap();
        assert!(output.ends_with("END-OF-OUTPUT"));
        assert!(output.len() > MAX_PREVIEW_BYTES);
        assert_eq!(
            store.turn_status(&turn.id).unwrap(),
            Some(TurnStatus::Interrupted)
        );
    }

    #[test]
    fn codex_output_limit_recovery_returns_bounded_partial_reply_for_latest_prior_turn() {
        let directory = TempDir::new();
        let store = Workbench::open(&directory.0).unwrap();
        let session = store
            .create_session("", "codex", "Output recovery")
            .unwrap();
        let interrupted = store
            .start_turn(&session.id, "codex-limit", "Continue work")
            .unwrap();
        let partial = format!("{}LAST-PARTIAL-TEXT", "partial 🙂 ".repeat(5_000));
        store
            .apply_timeline_events(
                &interrupted.id,
                &[TimelineEvent::Text {
                    delta: &partial,
                    source_id: None,
                }],
            )
            .unwrap();
        store
            .append_error(
                &interrupted.id,
                "Incomplete response returned, reason: max_output_tokens",
            )
            .unwrap();
        store
            .finish_turn(&interrupted.id, TurnStatus::Interrupted)
            .unwrap();

        let recovery = store
            .previous_codex_output_limit_context(&session.id, None)
            .unwrap()
            .unwrap();
        assert!(recovery.messages[0].text.contains("max_output_tokens"));
        assert!(recovery.messages[0].text.contains("LAST-PARTIAL-TEXT"));
        assert!(recovery.truncated);
        assert!(recovery.messages[0].truncated);
        assert!(recovery.messages[0].text.len() < 24 * 1024 + 512);

        let next = store
            .start_turn(&session.id, "codex-next", "Resume here")
            .unwrap();
        assert!(
            store
                .previous_codex_output_limit_context(&session.id, Some(&next.id))
                .unwrap()
                .unwrap()
                .messages[0]
                .text
                .contains("LAST-PARTIAL-TEXT")
        );
        store
            .append_error(&next.id, "ordinary failure without an output limit")
            .unwrap();
        store.finish_turn(&next.id, TurnStatus::Failed).unwrap();
        assert!(
            store
                .previous_codex_output_limit_context(&session.id, None)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn codex_output_limit_recovery_respects_latest_turn_reason_and_context_reset() {
        let directory = TempDir::new();
        let store = Workbench::open(&directory.0).unwrap();
        for (index, terminal) in [
            TurnStatus::Completed,
            TurnStatus::Cancelled,
            TurnStatus::Interrupted,
            TurnStatus::Failed,
        ]
        .into_iter()
        .enumerate()
        {
            let session = store
                .create_session("", "codex", "Terminal boundary")
                .unwrap();
            let first = store
                .start_turn(&session.id, &format!("limit-{index}"), "Work")
                .unwrap();
            store.append_text(&first.id, "Saved partial work").unwrap();
            store
                .append_error(
                    &first.id,
                    "Incomplete response returned, reason: max_output_tokens",
                )
                .unwrap();
            store.finish_turn(&first.id, TurnStatus::Failed).unwrap();
            assert!(
                store
                    .previous_codex_output_limit_context(&session.id, None)
                    .unwrap()
                    .is_some()
            );

            let next = store
                .start_turn(&session.id, &format!("terminal-{index}"), "Next request")
                .unwrap();
            store
                .append_error(
                    &next.id,
                    "Incomplete response returned, reason: content_filter",
                )
                .unwrap();
            store.finish_turn(&next.id, terminal).unwrap();
            assert!(
                store
                    .previous_codex_output_limit_context(&session.id, None)
                    .unwrap()
                    .is_none()
            );
        }

        let session = store.create_session("", "codex", "Reset boundary").unwrap();
        let turn = store
            .start_turn(&session.id, "reset-limit", "Work")
            .unwrap();
        store.append_error(&turn.id, "max_output_tokens").unwrap();
        store
            .finish_turn(&turn.id, TurnStatus::Interrupted)
            .unwrap();
        assert!(
            store
                .previous_codex_output_limit_context(&session.id, None)
                .unwrap()
                .is_none()
        );

        let turn = store
            .start_turn(&session.id, "reset-partial", "Work")
            .unwrap();
        store.append_text(&turn.id, "Partial before reset").unwrap();
        store.append_error(&turn.id, "max_output_tokens").unwrap();
        store
            .finish_turn(&turn.id, TurnStatus::Interrupted)
            .unwrap();
        store.reset_native_context(&session.id).unwrap();
        assert!(
            store
                .previous_codex_output_limit_context(&session.id, None)
                .unwrap()
                .is_none()
        );

        store
            .configure_session(&session.id, "pi", "", "ask-for-approval")
            .unwrap();
        let turn = store.start_turn(&session.id, "pi-limit", "Work").unwrap();
        store.append_text(&turn.id, "Pi partial reply").unwrap();
        store.append_error(&turn.id, "max_output_tokens").unwrap();
        store
            .finish_turn(&turn.id, TurnStatus::Interrupted)
            .unwrap();
        assert!(
            store
                .previous_codex_output_limit_context(&session.id, None)
                .unwrap()
                .is_none()
        );
    }
}
