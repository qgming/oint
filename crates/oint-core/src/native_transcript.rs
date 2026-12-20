use super::*;

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS native_transcript_messages (
            id TEXT PRIMARY KEY NOT NULL,
            owner_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            backend TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            sequence INTEGER NOT NULL,
            source TEXT NOT NULL,
            role TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            text TEXT NOT NULL,
            text_bytes INTEGER NOT NULL CHECK(text_bytes >= 0),
            tool_name TEXT NOT NULL,
            tool_status TEXT NOT NULL,
            tool_input TEXT NOT NULL,
            tool_input_bytes INTEGER NOT NULL CHECK(tool_input_bytes >= 0),
            content_version INTEGER NOT NULL,
            dedupe_key TEXT NOT NULL DEFAULT '',
            UNIQUE(owner_session_id, backend, agent_id, sequence)
        );
        CREATE INDEX IF NOT EXISTS native_transcript_agent_sequence_idx
            ON native_transcript_messages(owner_session_id, backend, agent_id, sequence DESC);
        CREATE TABLE IF NOT EXISTS native_transcript_chunks (
            message_id TEXT NOT NULL REFERENCES native_transcript_messages(id) ON DELETE CASCADE,
            byte_offset INTEGER NOT NULL CHECK(byte_offset >= 0),
            content BLOB NOT NULL CHECK(length(content) > 0 AND length(content) <= 65536),
            PRIMARY KEY(message_id, byte_offset)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS native_transcript_tool_chunks (
            message_id TEXT NOT NULL REFERENCES native_transcript_messages(id) ON DELETE CASCADE,
            byte_offset INTEGER NOT NULL CHECK(byte_offset >= 0),
            content BLOB NOT NULL CHECK(length(content) > 0 AND length(content) <= 65536),
            PRIMARY KEY(message_id, byte_offset)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

fn insert_chunks(
    transaction: &Transaction<'_>,
    table: &str,
    id: &str,
    offset: i64,
    bytes: &[u8],
) -> Result<()> {
    for (index, chunk) in bytes.chunks(64 * 1024).enumerate() {
        transaction.execute(
            &format!("INSERT INTO {table}(message_id, byte_offset, content) VALUES (?1, ?2, ?3)"),
            params![id, offset + (index * 64 * 1024) as i64, chunk],
        )?;
    }
    Ok(())
}

fn append_content(transaction: &Transaction<'_>, id: &str, text: &str, append: bool) -> Result<()> {
    let (offset, old_preview): (i64, String) = transaction.query_row(
        "SELECT text_bytes,text FROM native_transcript_messages WHERE id=?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let start = if append { offset } else { 0 };
    if !append {
        transaction.execute(
            "DELETE FROM native_transcript_chunks WHERE message_id=?1",
            [id],
        )?;
    }
    let total = start
        .checked_add(text.len() as i64)
        .filter(|size| *size <= MAX_BLOB_BYTES as i64)
        .ok_or_else(|| {
            Error::LimitExceeded(format!(
                "native transcript body exceeds {MAX_BLOB_BYTES} bytes"
            ))
        })?;
    insert_chunks(
        transaction,
        "native_transcript_chunks",
        id,
        start,
        text.as_bytes(),
    )?;
    let preview = if append && offset == old_preview.len() as i64 {
        format!(
            "{}{}",
            old_preview,
            truncate_utf8_bytes(text, MAX_PREVIEW_BYTES.saturating_sub(old_preview.len()))
        )
    } else if append {
        old_preview
    } else {
        truncate_utf8_bytes(text, MAX_PREVIEW_BYTES)
    };
    transaction.execute(
        "UPDATE native_transcript_messages SET text=?2,text_bytes=?3,content_version=content_version+1,dedupe_key='' WHERE id=?1",
        params![id, preview, total],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn next_message(
    transaction: &Transaction<'_>,
    owner: &str,
    backend: &str,
    agent_id: &str,
    source: &str,
    role: &str,
    created_at: i64,
    initial_instruction: bool,
) -> Result<String> {
    let initial_created_at = if initial_instruction
        && role == "user"
        && !exists(
            transaction,
            "SELECT 1 FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='user'",
            params![owner, backend, agent_id],
        )? {
        transaction
            .query_row(
                "SELECT created_at FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 ORDER BY sequence LIMIT 1",
                params![owner, backend, agent_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
    } else {
        None
    };
    let sequence = if initial_created_at.is_some() {
        0
    } else {
        transaction.query_row(
            "SELECT COALESCE(MAX(sequence),0)+1 FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3",
            params![owner, backend, agent_id],
            |row| row.get::<_, i64>(0),
        )?
    };
    let created_at = initial_created_at.unwrap_or(created_at);
    let id = new_id();
    transaction.execute(
        "INSERT INTO native_transcript_messages(id,owner_session_id,backend,agent_id,sequence,source,role,created_at,text,text_bytes,tool_name,tool_status,tool_input,tool_input_bytes,content_version,dedupe_key) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'',0,'','','',0,0,'')",
        params![id, owner, backend, agent_id, sequence, source, role, created_at],
    )?;
    Ok(id)
}

fn bump(transaction: &Transaction<'_>, owner: &str) -> Result<()> {
    transaction.execute(
        "UPDATE sessions SET updated_at=?2 WHERE id=?1",
        params![owner, now_millis()],
    )?;
    bump_revision(transaction)?;
    Ok(())
}

fn same_native_text(
    transaction: &Transaction<'_>,
    owner: &str,
    backend: &str,
    agent_id: &str,
    role: &str,
    text: &str,
    latest_only: bool,
) -> Result<bool> {
    let preview = truncate_utf8_bytes(text, MAX_PREVIEW_BYTES);
    let mut statement = transaction.prepare("SELECT id,text,text_bytes FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role=?4 AND (?7 OR (text_bytes=?5 AND text=?6 AND sequence>(SELECT COALESCE(MAX(sequence),0) FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='user'))) ORDER BY sequence DESC LIMIT ?8")?;
    let candidates = statement
        .query_map(
            params![
                owner,
                backend,
                agent_id,
                role,
                text.len() as i64,
                preview,
                latest_only,
                if latest_only { 1 } else { -1 }
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, candidate_preview, bytes) in candidates {
        if bytes != text.len() as i64 || candidate_preview != preview {
            continue;
        }
        if text.len() <= MAX_PREVIEW_BYTES {
            return Ok(true);
        }
        let mut chunks = transaction.prepare("SELECT byte_offset,content FROM native_transcript_chunks WHERE message_id=?1 ORDER BY byte_offset")?;
        let mut rows = chunks.query([id])?;
        let mut offset = 0;
        let mut matches = true;
        while let Some(row) = rows.next()? {
            let stored_offset: i64 = row.get(0)?;
            let chunk: Vec<u8> = row.get(1)?;
            if stored_offset != offset as i64
                || offset + chunk.len() > text.len()
                || chunk != text.as_bytes()[offset..offset + chunk.len()]
            {
                matches = false;
                break;
            }
            offset += chunk.len();
        }
        if matches && offset == text.len() {
            return Ok(true);
        }
    }
    Ok(false)
}

impl Workbench {
    #[allow(clippy::too_many_arguments)]
    pub fn append_native_transcript(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        source: &str,
        role: &str,
        text: &str,
        append_output: bool,
        deduplicate: bool,
    ) -> Result<()> {
        self.append_native_transcript_inner(
            owner,
            backend,
            agent_id,
            source,
            role,
            text,
            append_output,
            deduplicate,
            false,
        )
    }

    pub fn append_native_initial_instruction(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        source: &str,
        text: &str,
        deduplicate: bool,
    ) -> Result<()> {
        self.append_native_transcript_inner(
            owner,
            backend,
            agent_id,
            source,
            "user",
            text,
            false,
            deduplicate,
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn append_native_transcript_inner(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        source: &str,
        role: &str,
        text: &str,
        append_output: bool,
        deduplicate: bool,
        initial_instruction: bool,
    ) -> Result<()> {
        validate_id(owner, "owner session id")?;
        validate_text(backend, "native backend", 64)?;
        validate_text(agent_id, "native agent id", 512)?;
        validate_text_bytes(source, "native event source", 512)?;
        validate_text(role, "native message role", 32)?;
        validate_text_bytes(text, "native transcript text", MAX_BLOB_BYTES)?;
        if !matches!(role, "user" | "assistant" | "reasoning" | "error") {
            return Err(Error::InvalidInput("invalid native transcript role".into()));
        }
        if text.is_empty() && append_output {
            return Ok(());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(&transaction, "SELECT 1 FROM sessions WHERE id=?1", [owner])? {
            return Err(Error::NotFound(format!("session {owner}")));
        }
        if role == "user" {
            let repeated = if deduplicate && !source.is_empty() {
                exists(
                    &transaction,
                    "SELECT 1 FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='user' AND source=?4",
                    params![owner, backend, agent_id, source],
                )?
            } else {
                same_native_text(&transaction, owner, backend, agent_id, role, text, true)?
            };
            if repeated {
                transaction.commit()?;
                return Ok(());
            }
        }
        let deduplicate = deduplicate && role != "user";
        let key = if deduplicate {
            digest_hex(format!("{role}\0{}", text.trim()).as_bytes())
        } else {
            String::new()
        };
        if deduplicate
            && (exists(
                &transaction,
                "SELECT 1 FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND dedupe_key=?4 AND sequence>(SELECT COALESCE(MAX(sequence),0) FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='user')",
                params![owner, backend, agent_id, key],
            )? || same_native_text(&transaction, owner, backend, agent_id, role, text, false)?)
        {
            transaction.commit()?;
            return Ok(());
        }
        let existing: Option<(String, String, String)> = transaction.query_row(
            "SELECT id,role,source FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 ORDER BY sequence DESC LIMIT 1",
            params![owner, backend, agent_id],
            |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)),
        ).optional()?;
        let id = match existing {
            Some((id, last_role, last_source))
                if role != "user" && last_role == role && last_source == source =>
            {
                id
            }
            _ => next_message(
                &transaction,
                owner,
                backend,
                agent_id,
                source,
                role,
                now_millis(),
                initial_instruction,
            )?,
        };
        append_content(&transaction, &id, text, append_output)?;
        if deduplicate {
            transaction.execute(
                "UPDATE native_transcript_messages SET dedupe_key=?2 WHERE id=?1",
                params![id, key],
            )?;
        }
        bump(&transaction, owner)?;
        transaction.commit()?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_native_tool(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        call_id: &str,
        name: Option<&str>,
        input: Option<&str>,
        output: Option<&str>,
        status: &str,
        append_output: bool,
    ) -> Result<()> {
        validate_id(owner, "owner session id")?;
        validate_text(backend, "native backend", 64)?;
        validate_text(agent_id, "native agent id", 512)?;
        validate_text(call_id, "native tool call id", 512)?;
        validate_text_bytes(
            input.unwrap_or_default(),
            "native tool input",
            MAX_BLOB_BYTES,
        )?;
        validate_text_bytes(
            output.unwrap_or_default(),
            "native tool output",
            MAX_BLOB_BYTES,
        )?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<String> = transaction.query_row(
            "SELECT id FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='tool' AND source=?4 AND sequence>(SELECT COALESCE(MAX(sequence),0) FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND role='user') ORDER BY sequence LIMIT 1",
            params![owner,backend,agent_id,call_id], |row| row.get(0),
        ).optional()?;
        let id = match existing {
            Some(id) => id,
            None => next_message(
                &transaction,
                owner,
                backend,
                agent_id,
                call_id,
                "tool",
                now_millis(),
                false,
            )?,
        };
        if let Some(input) = input {
            transaction.execute(
                "DELETE FROM native_transcript_tool_chunks WHERE message_id=?1",
                [&id],
            )?;
            insert_chunks(
                &transaction,
                "native_transcript_tool_chunks",
                &id,
                0,
                input.as_bytes(),
            )?;
            transaction.execute("UPDATE native_transcript_messages SET tool_input=?2,tool_input_bytes=?3 WHERE id=?1", params![id,truncate_utf8_bytes(input,MAX_PREVIEW_BYTES),input.len() as i64])?;
        }
        transaction.execute("UPDATE native_transcript_messages SET tool_name=CASE WHEN ?2 IS NULL OR ?2='' THEN tool_name ELSE ?2 END,tool_status=?3 WHERE id=?1", params![id,name,status])?;
        if let Some(output) = output {
            append_content(&transaction, &id, output, append_output)?;
        } else {
            transaction.execute("UPDATE native_transcript_messages SET content_version=content_version+1 WHERE id=?1", [&id])?;
        }
        bump(&transaction, owner)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn import_native_transcript(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        messages: &[NativeTranscriptImportMessage],
    ) -> Result<()> {
        if messages.is_empty() {
            return Ok(());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(&transaction, "SELECT 1 FROM sessions WHERE id=?1", [owner])? {
            return Err(Error::NotFound(format!("session {owner}")));
        }
        for message in messages {
            if exists(
                &transaction,
                "SELECT 1 FROM native_transcript_messages WHERE id=?1",
                [&message.id],
            )? {
                continue;
            }
            let sequence: i64 = transaction.query_row("SELECT COALESCE(MAX(sequence),0)+1 FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3", params![owner,backend,agent_id], |row| row.get(0))?;
            transaction.execute("INSERT INTO native_transcript_messages(id,owner_session_id,backend,agent_id,sequence,source,role,created_at,text,text_bytes,tool_name,tool_status,tool_input,tool_input_bytes,content_version,dedupe_key) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'',0,?9,?10,'',0,?11,'')", params![message.id,owner,backend,agent_id,sequence,message.source,message.role,message.created_at,message.tool_name,message.tool_status,message.version])?;
            append_content(&transaction, &message.id, &message.text, true)?;
            if !message.tool_input.is_empty() {
                insert_chunks(
                    &transaction,
                    "native_transcript_tool_chunks",
                    &message.id,
                    0,
                    message.tool_input.as_bytes(),
                )?;
                transaction.execute("UPDATE native_transcript_messages SET tool_input=?2,tool_input_bytes=?3 WHERE id=?1", params![message.id,truncate_utf8_bytes(&message.tool_input,MAX_PREVIEW_BYTES),message.tool_input.len() as i64])?;
            }
        }
        bump(&transaction, owner)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn read_native_transcript(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        before: Option<i64>,
        limit: usize,
    ) -> Result<NativeTranscriptPage> {
        validate_id(owner, "owner session id")?;
        validate_text(backend, "native backend", 64)?;
        validate_text(agent_id, "native agent id", 512)?;
        if limit > MAX_PAGE_ITEMS {
            return Err(Error::LimitExceeded(format!(
                "native transcript page limit is at most {MAX_PAGE_ITEMS}"
            )));
        }
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare("SELECT id,sequence,source,role,created_at,text,text_bytes,tool_name,tool_status,tool_input,tool_input_bytes,content_version FROM native_transcript_messages WHERE owner_session_id=?1 AND backend=?2 AND agent_id=?3 AND sequence<?4 ORDER BY sequence DESC LIMIT ?5")?;
        let rows = statement
            .query_map(
                params![
                    owner,
                    backend,
                    agent_id,
                    before.unwrap_or(i64::MAX),
                    (limit + 1) as i64
                ],
                |row| {
                    let text: String = row.get(5)?;
                    Ok(NativeTranscriptMessage {
                        id: row.get(0)?,
                        sequence: row.get(1)?,
                        source: row.get(2)?,
                        role: row.get(3)?,
                        created_at: row.get(4)?,
                        text_truncated: row.get::<_, i64>(6)? as usize > text.len(),
                        text,
                        text_bytes: row.get::<_, i64>(6)?.max(0) as u64,
                        tool_name: row.get(7)?,
                        tool_status: row.get(8)?,
                        tool_input: row.get(9)?,
                        tool_input_bytes: row.get::<_, i64>(10)?.max(0) as u64,
                        content_version: row.get(11)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let has_older = rows.len() > limit;
        let mut items = rows.into_iter().take(limit).collect::<Vec<_>>();
        items.reverse();
        let next_before = if has_older {
            items.first().map(|item| item.sequence)
        } else {
            None
        };
        Ok(NativeTranscriptPage { items, next_before })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn read_native_transcript_text(
        &self,
        owner: &str,
        backend: &str,
        agent_id: &str,
        message_id: &str,
        offset: u64,
        length: usize,
        tool_input: bool,
    ) -> Result<Vec<u8>> {
        validate_id(owner, "owner session id")?;
        validate_text(backend, "native backend", 64)?;
        validate_text(agent_id, "native agent id", 512)?;
        validate_id(message_id, "message id")?;
        validate_read_range(offset, length)?;
        let connection = self.lock_connection()?;
        let (size_column, table) = if tool_input {
            ("tool_input_bytes", "native_transcript_tool_chunks")
        } else {
            ("text_bytes", "native_transcript_chunks")
        };
        let total:Option<i64>=connection.query_row(&format!("SELECT {size_column} FROM native_transcript_messages WHERE id=?1 AND owner_session_id=?2 AND backend=?3 AND agent_id=?4"),params![message_id,owner,backend,agent_id],|row|row.get(0)).optional()?;
        let total = total.ok_or_else(|| Error::NotFound(format!("native message {message_id}")))?;
        let start = offset.min(total as u64) as i64;
        let end = start + (length as i64).min(total - start);
        if start == end {
            return Ok(Vec::new());
        }
        let first:i64=connection.query_row(&format!("SELECT COALESCE(MAX(byte_offset),0) FROM {table} WHERE message_id=?1 AND byte_offset<=?2"),params![message_id,start],|row|row.get(0))?;
        let mut statement=connection.prepare(&format!("SELECT substr(content,MAX(?2-byte_offset,0)+1,MIN(length(content),?3-byte_offset)-MAX(?2-byte_offset,0)) FROM {table} WHERE message_id=?1 AND byte_offset>=?4 AND byte_offset<?3 ORDER BY byte_offset"))?;
        let mut rows = statement.query(params![message_id, start, end, first])?;
        let mut output = Vec::with_capacity((end - start) as usize);
        while let Some(row) = rows.next()? {
            let part: Vec<u8> = row.get(0)?;
            output.extend_from_slice(&part)
        }
        if output.len() != (end - start) as usize {
            return Err(Error::Integrity(format!(
                "native transcript {message_id} has missing chunks"
            )));
        }
        Ok(output)
    }
}
