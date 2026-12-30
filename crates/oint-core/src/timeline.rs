use super::*;

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS message_tools (
            message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            turn_id TEXT NOT NULL REFERENCES turns(id),
            call_id TEXT NOT NULL,
            name TEXT NOT NULL,
            input TEXT NOT NULL,
            status TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 0,
            completed_at INTEGER,
            meta_json TEXT NOT NULL DEFAULT '',
            UNIQUE(turn_id, call_id)
        );
        CREATE TABLE IF NOT EXISTS message_sources (
            message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            source_id TEXT NOT NULL
        );",
    )?;
    if !schema::table_has_column(connection, "message_tools", "completed_at")? {
        connection.execute_batch("ALTER TABLE message_tools ADD COLUMN completed_at INTEGER;")?;
    }
    if !schema::table_has_column(connection, "message_tools", "meta_json")? {
        connection.execute_batch(
            "ALTER TABLE message_tools ADD COLUMN meta_json TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

pub struct ToolUpdate<'a> {
    pub call_id: &'a str,
    pub name: Option<&'a str>,
    pub input: Option<&'a str>,
    pub output: Option<&'a str>,
    pub status: Option<&'a str>,
    pub append_output: bool,
    pub meta: Option<&'a str>,
}

pub enum TimelineEvent<'a> {
    Text {
        delta: &'a str,
        source_id: Option<&'a str>,
    },
    Reasoning {
        delta: &'a str,
    },
    Error {
        detail: &'a str,
    },
    Tool(ToolUpdate<'a>),
}

impl Workbench {
    pub fn append_text(&self, turn_id: &str, delta: &str) -> Result<()> {
        self.append_text_from_source(turn_id, delta, None)
    }

    /// Keeps consecutive native assistant items separate while appending deltas
    /// from the same item. Callers without native item IDs retain role grouping.
    pub fn append_text_from_source(
        &self,
        turn_id: &str,
        delta: &str,
        source_id: Option<&str>,
    ) -> Result<()> {
        self.apply_timeline_events(turn_id, &[TimelineEvent::Text { delta, source_id }])
    }

    pub fn append_reasoning(&self, turn_id: &str, delta: &str) -> Result<()> {
        self.apply_timeline_events(turn_id, &[TimelineEvent::Reasoning { delta }])
    }

    pub fn append_error(&self, turn_id: &str, detail: &str) -> Result<()> {
        self.apply_timeline_events(turn_id, &[TimelineEvent::Error { detail }])
    }

    pub fn update_tool(&self, turn_id: &str, update: ToolUpdate<'_>) -> Result<()> {
        self.apply_timeline_events(turn_id, &[TimelineEvent::Tool(update)])
    }

    /// Updates or appends a tool record on a turn even after the turn has settled
    /// (for post-turn context compaction summaries and late background subagent notifications).
    /// Returns the affected message sequence number.
    pub fn update_tool_post_turn(&self, turn_id: &str, update: ToolUpdate<'_>) -> Result<i64> {
        validate_text(update.call_id, "tool call id", MAX_PREVIEW_BYTES)?;
        validate_text_bytes(
            update.input.unwrap_or_default(),
            "tool input",
            MAX_INPUT_BYTES,
        )?;
        validate_text_bytes(
            update.meta.unwrap_or_default(),
            "tool meta",
            MAX_PREVIEW_BYTES,
        )?;
        let mut sequence = 0;
        self.record_event_with_mode(turn_id, true, |transaction, turn| {
            let (_id, seq, _existed) =
                apply_tool_tx(transaction, turn_id, &turn.session_id, &update)?;
            sequence = seq;
            Ok(())
        })?;
        Ok(sequence)
    }

    /// Persists a batch of timeline events for a single turn inside one SQLite
    /// transaction, coalescing adjacent same-role text/reasoning deltas.
    pub fn apply_timeline_events(&self, turn_id: &str, events: &[TimelineEvent<'_>]) -> Result<()> {
        self.apply_timeline_events_tracking(turn_id, events)
            .map(|_| ())
    }

    /// Like `apply_timeline_events`, returning the sequence numbers of any pre-existing
    /// messages that were mutated in place (e.g. tool output/status/meta backfills).
    pub fn apply_timeline_events_tracking(
        &self,
        turn_id: &str,
        events: &[TimelineEvent<'_>],
    ) -> Result<Vec<i64>> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        // Validate every event up front before opening a write transaction.
        let mut has_effective_event = false;
        for event in events {
            match event {
                TimelineEvent::Text { delta, source_id } => {
                    validate_text_bytes(delta, "text delta", MAX_DELTA_BYTES)?;
                    if let Some(src) = source_id.filter(|s| !s.is_empty()) {
                        validate_text_bytes(src, "text source id", MAX_PREVIEW_BYTES)?;
                    }
                    if !delta.is_empty() {
                        has_effective_event = true;
                    }
                }
                TimelineEvent::Reasoning { delta } => {
                    validate_text_bytes(delta, "text delta", MAX_DELTA_BYTES)?;
                    if !delta.is_empty() {
                        has_effective_event = true;
                    }
                }
                TimelineEvent::Error { detail } => {
                    let truncated = truncate_utf8_bytes(detail, MAX_PREVIEW_BYTES);
                    validate_text_bytes(&truncated, "text delta", MAX_DELTA_BYTES)?;
                    if !truncated.is_empty() {
                        has_effective_event = true;
                    }
                }
                TimelineEvent::Tool(update) => {
                    validate_text(update.call_id, "tool call id", MAX_PREVIEW_BYTES)?;
                    validate_text_bytes(
                        update.input.unwrap_or_default(),
                        "tool input",
                        MAX_INPUT_BYTES,
                    )?;
                    validate_text_bytes(
                        update.meta.unwrap_or_default(),
                        "tool meta",
                        MAX_PREVIEW_BYTES,
                    )?;
                    has_effective_event = true;
                }
            }
        }
        if !has_effective_event {
            return Ok(Vec::new());
        }
        let mut dirty_sequences = Vec::new();
        self.record_event_with_mode(turn_id, false, |transaction, turn| {
            let mut active_msg = turn.assistant_message_id.clone();
            let mut i = 0;
            while i < events.len() {
                match &events[i] {
                    TimelineEvent::Text { delta, source_id } => {
                        let source_id = source_id.filter(|s| !s.is_empty());
                        if delta.is_empty() {
                            i += 1;
                            continue;
                        }
                        // Coalesce consecutive Text deltas with the same source_id.
                        let mut combined: Option<String> = None;
                        let mut j = i + 1;
                        while j < events.len() {
                            if let TimelineEvent::Text {
                                delta: next_delta,
                                source_id: next_source,
                            } = &events[j]
                            {
                                let next_source = next_source.filter(|s| !s.is_empty());
                                if next_source == source_id {
                                    if !next_delta.is_empty() {
                                        let buf =
                                            combined.get_or_insert_with(|| (*delta).to_owned());
                                        buf.push_str(next_delta);
                                    }
                                    j += 1;
                                    continue;
                                }
                            }
                            break;
                        }
                        let text = combined.as_deref().unwrap_or(delta);
                        active_msg = Some(append_block_tx(
                            transaction,
                            turn_id,
                            &turn.session_id,
                            active_msg.as_deref(),
                            "assistant",
                            text,
                            source_id,
                        )?);
                        i = j;
                    }
                    TimelineEvent::Reasoning { delta } => {
                        if delta.is_empty() {
                            i += 1;
                            continue;
                        }
                        let mut combined: Option<String> = None;
                        let mut j = i + 1;
                        while j < events.len() {
                            if let TimelineEvent::Reasoning { delta: next_delta } = &events[j] {
                                if !next_delta.is_empty() {
                                    let buf = combined.get_or_insert_with(|| (*delta).to_owned());
                                    buf.push_str(next_delta);
                                }
                                j += 1;
                                continue;
                            }
                            break;
                        }
                        let text = combined.as_deref().unwrap_or(delta);
                        active_msg = Some(append_block_tx(
                            transaction,
                            turn_id,
                            &turn.session_id,
                            active_msg.as_deref(),
                            "reasoning",
                            text,
                            None,
                        )?);
                        i = j;
                    }
                    TimelineEvent::Error { detail } => {
                        let truncated = truncate_utf8_bytes(detail, MAX_PREVIEW_BYTES);
                        if !truncated.is_empty() {
                            active_msg = Some(append_block_tx(
                                transaction,
                                turn_id,
                                &turn.session_id,
                                active_msg.as_deref(),
                                "error",
                                &truncated,
                                None,
                            )?);
                        }
                        i += 1;
                    }
                    TimelineEvent::Tool(update) => {
                        let (id, seq, existed) =
                            apply_tool_tx(transaction, turn_id, &turn.session_id, update)?;
                        if existed && !dirty_sequences.contains(&seq) {
                            dirty_sequences.push(seq);
                        }
                        active_msg = Some(id);
                        i += 1;
                    }
                }
            }
            Ok(())
        })?;
        Ok(dirty_sequences)
    }

    pub fn read_tool_input(&self, message_id: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        validate_id(message_id, "message id")?;
        validate_read_range(offset, length)?;
        self.lock_connection()?
            .prepare_cached(
                "SELECT substr(CAST(input AS BLOB), ?2 + 1, ?3) FROM message_tools WHERE message_id = ?1",
            )?
            .query_row(
                params![message_id, offset.min(MAX_INPUT_BYTES as u64) as i64, length as i64],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("tool {message_id}")))
    }

    fn record_event_with_mode(
        &self,
        turn_id: &str,
        allow_terminal: bool,
        write: impl FnOnce(&Transaction<'_>, &TurnState) -> Result<()>,
    ) -> Result<()> {
        validate_id(turn_id, "turn id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if !allow_terminal && turn.status.is_terminal() {
            return Err(Error::InvalidState(format!(
                "turn {turn_id} is {}, not active",
                turn.status.as_str()
            )));
        }
        write(&transaction, &turn)?;
        transaction
            .prepare_cached("UPDATE sessions SET updated_at = ?2 WHERE id = ?1")?
            .execute(params![turn.session_id, now_millis()])?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }
}

fn is_terminal_tool_status(status: &str) -> bool {
    matches!(
        status.to_ascii_lowercase().as_str(),
        "completed"
            | "complete"
            | "success"
            | "succeeded"
            | "done"
            | "error"
            | "failed"
            | "errored"
            | "failure"
            | "denied"
            | "output-denied"
            | "rejected"
            | "cancelled"
            | "canceled"
            | "interrupted"
            | "stopped"
            | "killed"
    )
}

fn append_block_tx(
    transaction: &Transaction<'_>,
    turn_id: &str,
    session_id: &str,
    current_msg_id: Option<&str>,
    role: &str,
    delta: &str,
    source_id: Option<&str>,
) -> Result<String> {
    let continuing = if let Some(id) = current_msg_id {
        exists(
            transaction,
            "SELECT 1 FROM messages LEFT JOIN message_sources ON message_sources.message_id = messages.id
             WHERE messages.id = ?1 AND role = ?2
               AND (?3 IS NULL OR source_id IS NULL OR source_id = ?3)",
            params![id, role, source_id],
        )?
    } else {
        false
    };
    let message_id = if let Some(id) = current_msg_id
        && continuing
    {
        id.to_owned()
    } else {
        begin_block(transaction, turn_id, session_id, role)?
    };
    if let Some(source_id) = source_id {
        transaction
            .prepare_cached(
                "INSERT OR IGNORE INTO message_sources(message_id, source_id) VALUES (?1, ?2)",
            )?
            .execute(params![message_id, source_id])?;
    }
    write_content(transaction, &message_id, delta, true)?;
    Ok(message_id)
}

fn apply_tool_tx(
    transaction: &Transaction<'_>,
    turn_id: &str,
    session_id: &str,
    update: &ToolUpdate<'_>,
) -> Result<(String, i64, bool)> {
    let name = update.name.map(|value| truncate_utf8_bytes(value, 1024));
    let incoming_meta = update.meta.filter(|value| !value.trim().is_empty());
    let stamp_completed = update.status.is_some_and(is_terminal_tool_status);
    let now = now_millis();
    let existing: Option<(String, i64, String)> = transaction
        .prepare_cached(
            "SELECT mt.message_id, m.sequence, mt.status
             FROM message_tools mt
             JOIN messages m ON m.id = mt.message_id
             WHERE mt.turn_id = ?1 AND mt.call_id = ?2",
        )?
        .query_row(params![turn_id, update.call_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    let (id, sequence, existed) = if let Some((id, sequence, current_status)) = existing {
        let status = update.status.filter(|status| {
            !(status.eq_ignore_ascii_case("running") && is_terminal_tool_status(&current_status))
        });
        let merged_meta: Option<String> = if let Some(meta) = incoming_meta {
            let current_meta: String = transaction
                .prepare_cached("SELECT meta_json FROM message_tools WHERE message_id = ?1")?
                .query_row([&id], |row| row.get(0))?;
            if current_meta.is_empty() {
                Some(truncate_utf8_bytes(meta, MAX_PREVIEW_BYTES))
            } else {
                let patched: String = transaction
                    .prepare_cached(
                        "SELECT CASE WHEN json_valid(?1) AND json_valid(?2)
                         THEN json_patch(?1, ?2) ELSE ?2 END",
                    )?
                    .query_row(params![current_meta, meta], |row| row.get(0))?;
                Some(truncate_utf8_bytes(&patched, MAX_PREVIEW_BYTES))
            }
        } else {
            None
        };
        transaction
            .prepare_cached(
                "UPDATE message_tools SET name = COALESCE(?2, name), input = COALESCE(?3, input),
                    status = COALESCE(?4, status),
                    completed_at = CASE WHEN ?6 THEN ?7 ELSE completed_at END,
                    meta_json = COALESCE(?8, meta_json),
                    version = version + CASE
                        WHEN ?5
                          OR (?3 IS NOT NULL AND ?3 != input)
                          OR (?4 IS NOT NULL AND ?4 != status)
                          OR (?8 IS NOT NULL AND ?8 != meta_json)
                        THEN 1 ELSE 0 END
                 WHERE message_id = ?1",
            )?
            .execute(params![
                id,
                name,
                update.input,
                status,
                update.output.is_some(),
                stamp_completed,
                now,
                merged_meta,
            ])?;
        (id, sequence, true)
    } else {
        let id = begin_block(transaction, turn_id, session_id, "tool")?;
        let sequence: i64 = transaction
            .prepare_cached("SELECT sequence FROM messages WHERE id = ?1")?
            .query_row([&id], |row| row.get(0))?;
        let initial_status = update.status.unwrap_or("running");
        let completed_at = is_terminal_tool_status(initial_status).then_some(now);
        let initial_meta = incoming_meta
            .map(|value| truncate_utf8_bytes(value, MAX_PREVIEW_BYTES))
            .unwrap_or_default();
        transaction
            .prepare_cached(
                "INSERT INTO message_tools (message_id, turn_id, call_id, name, input, status, completed_at, meta_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?
            .execute(params![
                id,
                turn_id,
                update.call_id,
                name.unwrap_or_default(),
                update.input.unwrap_or_default(),
                initial_status,
                completed_at,
                initial_meta,
            ])?;
        (id, sequence, false)
    };
    if let Some(output) = update.output {
        write_content(transaction, &id, output, update.append_output)?;
    }
    Ok((id, sequence, existed))
}

fn begin_block(
    transaction: &Transaction<'_>,
    turn_id: &str,
    session_id: &str,
    role: &str,
) -> Result<String> {
    let id = new_id();
    let sequence = next_sequence(transaction, session_id)?;
    transaction
        .prepare_cached(
            "INSERT INTO messages(id, session_id, turn_id, sequence, role, text, text_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, '', 0, ?6)",
        )?
        .execute(params![id, session_id, turn_id, sequence, role, now_millis()])?;
    transaction
        .prepare_cached("UPDATE turns SET assistant_message_id = ?2 WHERE id = ?1")?
        .execute(params![turn_id, id])?;
    Ok(id)
}

fn write_content(transaction: &Transaction<'_>, id: &str, text: &str, append: bool) -> Result<()> {
    let (offset, mut preview): (i64, String) = if append {
        transaction
            .prepare_cached("SELECT text_bytes, text FROM messages WHERE id = ?1")?
            .query_row([id], |row| Ok((row.get(0)?, row.get(1)?)))?
    } else {
        transaction
            .prepare_cached("DELETE FROM message_chunks WHERE message_id = ?1")?
            .execute([id])?;
        (0, String::new())
    };
    let bytes = offset
        .checked_add(text.len() as i64)
        .filter(|size| *size <= MAX_BLOB_BYTES as i64)
        .ok_or_else(|| {
            Error::LimitExceeded(format!("message is larger than {MAX_BLOB_BYTES} bytes"))
        })?;
    if offset == preview.len() as i64 && preview.len() < MAX_PREVIEW_BYTES {
        preview.push_str(&truncate_utf8_bytes(
            text,
            MAX_PREVIEW_BYTES - preview.len(),
        ));
    }
    insert_message_chunks(transaction, id, offset, text.as_bytes())?;
    transaction
        .prepare_cached("UPDATE messages SET text = ?2, text_bytes = ?3 WHERE id = ?1")?
        .execute(params![id, preview, bytes])?;
    Ok(())
}

#[cfg(test)]
mod tests;
