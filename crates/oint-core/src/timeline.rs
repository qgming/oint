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
            UNIQUE(turn_id, call_id)
        );
        CREATE TABLE IF NOT EXISTS message_sources (
            message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            source_id TEXT NOT NULL
        );",
    )?;
    Ok(())
}

pub struct ToolUpdate<'a> {
    pub call_id: &'a str,
    pub name: Option<&'a str>,
    pub input: Option<&'a str>,
    pub output: Option<&'a str>,
    pub status: Option<&'a str>,
    pub append_output: bool,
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
        self.append_block(turn_id, "assistant", delta, source_id)
    }

    pub fn append_reasoning(&self, turn_id: &str, delta: &str) -> Result<()> {
        self.append_block(turn_id, "reasoning", delta, None)
    }

    pub fn append_error(&self, turn_id: &str, detail: &str) -> Result<()> {
        self.append_block(
            turn_id,
            "error",
            &truncate_utf8_bytes(detail, MAX_PREVIEW_BYTES),
            None,
        )
    }

    fn append_block(
        &self,
        turn_id: &str,
        role: &str,
        delta: &str,
        source_id: Option<&str>,
    ) -> Result<()> {
        validate_text_bytes(delta, "text delta", MAX_DELTA_BYTES)?;
        let source_id = source_id.filter(|source| !source.is_empty());
        if let Some(source_id) = source_id {
            validate_text_bytes(source_id, "text source id", MAX_PREVIEW_BYTES)?;
        }
        if delta.is_empty() {
            return Ok(());
        }
        self.record_event(turn_id, |transaction, turn| {
            let continuing = if let Some(id) = &turn.assistant_message_id {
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
            let message_id = if let Some(id) = &turn.assistant_message_id
                && continuing
            {
                id.clone()
            } else {
                begin_block(transaction, turn_id, &turn.session_id, role)?
            };
            if let Some(source_id) = source_id {
                transaction.execute(
                    "INSERT OR IGNORE INTO message_sources(message_id, source_id) VALUES (?1, ?2)",
                    params![message_id, source_id],
                )?;
            }
            write_content(transaction, &message_id, delta, true)
        })
    }

    pub fn update_tool(&self, turn_id: &str, update: ToolUpdate<'_>) -> Result<()> {
        validate_text(update.call_id, "tool call id", MAX_PREVIEW_BYTES)?;
        validate_text_bytes(
            update.input.unwrap_or_default(),
            "tool input",
            MAX_INPUT_BYTES,
        )?;
        let name = update.name.map(|value| truncate_utf8_bytes(value, 1024));
        self.record_event(turn_id, |transaction, turn| {
            let existing: Option<String> = transaction.query_row(
                "SELECT message_id FROM message_tools WHERE turn_id = ?1 AND call_id = ?2",
                params![turn_id, update.call_id],
                |row| row.get(0),
            ).optional()?;
            let id = if let Some(id) = existing {
                transaction.execute(
                    "UPDATE message_tools SET name = COALESCE(?2, name), input = COALESCE(?3, input),
                        status = CASE WHEN status != 'running' AND ?4 = 'running' THEN status ELSE COALESCE(?4, status) END,
                        version = version + CASE WHEN ?5 OR (?3 IS NOT NULL AND ?3 != input) THEN 1 ELSE 0 END
                     WHERE message_id = ?1",
                    params![id, name, update.input, update.status, update.output.is_some() && !update.append_output],
                )?;
                id
            } else {
                let id = begin_block(transaction, turn_id, &turn.session_id, "tool")?;
                transaction.execute(
                    "INSERT INTO message_tools (message_id, turn_id, call_id, name, input, status)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, turn_id, update.call_id, name.unwrap_or_default(), update.input.unwrap_or_default(), update.status.unwrap_or("running")],
                )?;
                id
            };
            if let Some(output) = update.output {
                write_content(transaction, &id, output, update.append_output)?;
            }
            Ok(())
        })
    }

    pub fn read_tool_input(&self, message_id: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        validate_id(message_id, "message id")?;
        validate_read_range(offset, length)?;
        self.lock_connection()?.query_row(
            "SELECT substr(CAST(input AS BLOB), ?2 + 1, ?3) FROM message_tools WHERE message_id = ?1",
            params![message_id, offset.min(MAX_INPUT_BYTES as u64) as i64, length as i64],
            |row| row.get(0),
        ).optional()?.ok_or_else(|| Error::NotFound(format!("tool {message_id}")))
    }

    fn record_event(
        &self,
        turn_id: &str,
        write: impl FnOnce(&Transaction<'_>, &TurnState) -> Result<()>,
    ) -> Result<()> {
        validate_id(turn_id, "turn id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if turn.status.is_terminal() {
            return Err(Error::InvalidState(format!(
                "turn {turn_id} is {}, not active",
                turn.status.as_str()
            )));
        }
        write(&transaction, &turn)?;
        transaction.execute(
            "UPDATE sessions SET updated_at = ?2 WHERE id = ?1",
            params![turn.session_id, now_millis()],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }
}

fn begin_block(
    transaction: &Transaction<'_>,
    turn_id: &str,
    session_id: &str,
    role: &str,
) -> Result<String> {
    let id = new_id();
    let sequence = next_sequence(transaction, session_id)?;
    transaction.execute(
        "INSERT INTO messages(id, session_id, turn_id, sequence, role, text, text_bytes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, '', 0, ?6)",
        params![id, session_id, turn_id, sequence, role, now_millis()],
    )?;
    transaction.execute(
        "UPDATE turns SET assistant_message_id = ?2 WHERE id = ?1",
        params![turn_id, id],
    )?;
    Ok(id)
}

fn write_content(transaction: &Transaction<'_>, id: &str, text: &str, append: bool) -> Result<()> {
    let (offset, mut preview): (i64, String) = if append {
        transaction.query_row(
            "SELECT text_bytes, text FROM messages WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?
    } else {
        transaction.execute("DELETE FROM message_chunks WHERE message_id = ?1", [id])?;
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
    transaction.execute(
        "UPDATE messages SET text = ?2, text_bytes = ?3 WHERE id = ?1",
        params![id, preview, bytes],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
