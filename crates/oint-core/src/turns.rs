use super::*;

impl Workbench {
    /// Returns the stored input and attachments for a turn that can be recovered.
    pub fn active_turn_input(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<(String, Vec<MessageAttachment>)> {
        validate_id(session_id, "session id")?;
        validate_id(turn_id, "turn id")?;
        let connection = self.lock_connection()?;
        let row: Option<(String, String)> = connection
            .query_row(
                "SELECT input, status FROM turns WHERE id = ?1 AND session_id = ?2",
                params![turn_id, session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (input, status) =
            row.ok_or_else(|| Error::NotFound(format!("turn {turn_id} in session {session_id}")))?;
        if status != TurnStatus::Running.as_str() {
            return Err(Error::InvalidState(format!(
                "turn {turn_id} is not running and cannot be retried"
            )));
        }
        let mut statement = connection.prepare_cached(
            "SELECT id, name, media_type, size, hash FROM message_attachments
             WHERE message_id = (SELECT id FROM messages WHERE turn_id = ?1 AND role = 'user' ORDER BY sequence LIMIT 1)
             ORDER BY position",
        )?;
        let attachments = statement
            .query_map([turn_id], |row| {
                Ok(MessageAttachment {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    media_type: row.get(2)?,
                    size: u64::try_from(row.get::<_, i64>(3)?).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            3,
                            rusqlite::types::Type::Integer,
                            error.into(),
                        )
                    })?,
                    hash: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((input, attachments))
    }

    /// Reads one bounded keyset page. Items within a page are chronological;
    /// `next_before` is an exclusive cursor for the next older page.
    pub fn read_messages(
        &self,
        session_id: &str,
        before: Option<i64>,
        limit: usize,
    ) -> Result<MessagePage> {
        validate_id(session_id, "session id")?;
        if limit > MAX_PAGE_ITEMS {
            return Err(Error::LimitExceeded(format!(
                "message page limit is at most {MAX_PAGE_ITEMS}"
            )));
        }
        let connection = self.lock_connection()?;
        if limit == 0 {
            if !exists(
                &connection,
                "SELECT 1 FROM sessions WHERE id = ?1",
                [session_id],
            )? {
                return Err(Error::NotFound(format!("session {session_id}")));
            }
            return Ok(MessagePage {
                items: Vec::new(),
                next_before: None,
            });
        }
        let cursor = before.unwrap_or(i64::MAX);
        let mut statement = connection.prepare_cached(
            "SELECT messages.id, sequence, messages.session_id, role,
                    substr(messages.text, 1, ?3), text_bytes, messages.created_at,
                    COALESCE(messages.turn_id, ''), turns.started_at, turns.finished_at,
                    COALESCE(turns.backend, ''), COALESCE(turns.status, ''), COALESCE(tools.name, ''),
                    COALESCE(tools.status, ''), COALESCE(substr(tools.input, 1, ?3), ''),
                    COALESCE(length(CAST(tools.input AS BLOB)), 0), COALESCE(tools.version, 0),
                    COALESCE(tools.call_id, ''), tools.completed_at, COALESCE(tools.meta_json, '')
             FROM messages
             LEFT JOIN turns ON turns.id = messages.turn_id
             LEFT JOIN message_tools tools ON tools.message_id = messages.id
             WHERE messages.session_id = ?1 AND sequence < ?2
             ORDER BY sequence DESC LIMIT ?4",
        )?;
        let rows = statement
            .query_map(
                params![
                    session_id,
                    cursor,
                    MAX_PREVIEW_BYTES as i64,
                    (limit + 1) as i64
                ],
                message_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty()
            && !exists(
                &connection,
                "SELECT 1 FROM sessions WHERE id = ?1",
                [session_id],
            )?
        {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let has_older = rows.len() > limit;
        let mut items = rows.into_iter().take(limit).collect::<Vec<_>>();
        items.reverse();
        attachments::load_message_attachments(&connection, &mut items)?;
        let next_before = if has_older {
            items.first().map(|item| item.sequence)
        } else {
            None
        };
        Ok(MessagePage { items, next_before })
    }

    /// Reads messages with `sequence >= from_sequence` in ascending order for incremental tail sync.
    pub fn read_messages_from(
        &self,
        session_id: &str,
        from_sequence: i64,
        limit: usize,
    ) -> Result<Vec<Message>> {
        validate_id(session_id, "session id")?;
        if limit > MAX_PAGE_ITEMS {
            return Err(Error::LimitExceeded(format!(
                "message page limit is at most {MAX_PAGE_ITEMS}"
            )));
        }
        let connection = self.lock_connection()?;
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut statement = connection.prepare_cached(
            "SELECT messages.id, sequence, messages.session_id, role,
                    substr(messages.text, 1, ?3), text_bytes, messages.created_at,
                    COALESCE(messages.turn_id, ''), turns.started_at, turns.finished_at,
                    COALESCE(turns.backend, ''), COALESCE(turns.status, ''), COALESCE(tools.name, ''),
                    COALESCE(tools.status, ''), COALESCE(substr(tools.input, 1, ?3), ''),
                    COALESCE(length(CAST(tools.input AS BLOB)), 0), COALESCE(tools.version, 0),
                    COALESCE(tools.call_id, ''), tools.completed_at, COALESCE(tools.meta_json, '')
             FROM messages
             LEFT JOIN turns ON turns.id = messages.turn_id
             LEFT JOIN message_tools tools ON tools.message_id = messages.id
             WHERE messages.session_id = ?1 AND sequence >= ?2
             ORDER BY sequence ASC LIMIT ?4",
        )?;
        let mut items = statement
            .query_map(
                params![
                    session_id,
                    from_sequence,
                    MAX_PREVIEW_BYTES as i64,
                    limit as i64
                ],
                message_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if items.is_empty()
            && !exists(
                &connection,
                "SELECT 1 FROM sessions WHERE id = ?1",
                [session_id],
            )?
        {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        attachments::load_message_attachments(&connection, &mut items)?;
        Ok(items)
    }

    /// Returns the whole input-independent message body in a bounded byte range.
    pub fn read_message_text(
        &self,
        message_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>> {
        validate_id(message_id, "message id")?;
        validate_read_range(offset, length)?;
        let connection = self.lock_connection()?;
        let total: Option<i64> = connection
            .query_row(
                "SELECT text_bytes FROM messages WHERE id = ?1",
                [message_id],
                |row| row.get(0),
            )
            .optional()?;
        let total = total.ok_or_else(|| Error::NotFound(format!("message {message_id}")))?;
        let start = offset.min(total as u64) as i64;
        let end = start + (length as i64).min(total - start);
        if start == end {
            return Ok(Vec::new());
        }
        // Seek to the one chunk containing the requested offset, then walk only
        // the chunks in this range. The full message is never materialized.
        let first: i64 = connection.query_row(
            "SELECT COALESCE(MAX(byte_offset), 0) FROM message_chunks
             WHERE message_id = ?1 AND byte_offset <= ?2",
            params![message_id, start],
            |row| row.get(0),
        )?;
        let mut statement = connection.prepare(
            "SELECT substr(content, MAX(?2 - byte_offset, 0) + 1,
                           MIN(length(content), ?3 - byte_offset) - MAX(?2 - byte_offset, 0))
             FROM message_chunks
             WHERE message_id = ?1 AND byte_offset >= ?4 AND byte_offset < ?3
             ORDER BY byte_offset",
        )?;
        let mut rows = statement.query(params![message_id, start, end, first])?;
        let mut output = Vec::with_capacity((end - start) as usize);
        while let Some(row) = rows.next()? {
            let part: Vec<u8> = row.get(0)?;
            output.extend_from_slice(&part);
        }
        if output.len() != (end - start) as usize {
            return Err(Error::Integrity(format!(
                "message {message_id} has missing chunks"
            )));
        }
        Ok(output)
    }

    /// Starts exactly one serial turn per session. A repeated command id with
    /// the same input fingerprint returns the original turn and never re-sends it.
    pub fn start_turn(&self, session_id: &str, command_id: &str, input: &str) -> Result<Turn> {
        self.start_turn_with_attachments(session_id, command_id, input, &[])
    }

    pub fn replay_turn(
        &self,
        session_id: &str,
        command_id: &str,
        input: &str,
        attachments: &[MessageAttachment],
    ) -> Result<Option<Turn>> {
        let fingerprint = validate_turn_input(session_id, command_id, input, attachments)?;
        let connection = self.lock_connection()?;
        let archived: bool = connection
            .query_row(
                "SELECT archived FROM sessions WHERE id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("session {session_id}")))?;
        if archived {
            return Err(Error::InvalidState(format!(
                "cannot start a turn in archived session {session_id}"
            )));
        }
        for attachment in attachments {
            attachments::validate_stored_attachment(&connection, &self.inner.blob_dir, attachment)?;
        }
        replay_turn_by_command(&connection, session_id, command_id, &fingerprint)
    }

    pub fn start_turn_with_attachments(
        &self,
        session_id: &str,
        command_id: &str,
        input: &str,
        attachments: &[MessageAttachment],
    ) -> Result<Turn> {
        let fingerprint = validate_turn_input(session_id, command_id, input, attachments)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (session_status, archived, configuration): (String, bool, TurnConfiguration) =
            transaction
                .query_row(
                    "SELECT status, archived, backend, model, permission_mode, execution_mode, reasoning_effort, session_mode
                 FROM sessions WHERE id = ?1",
                    [session_id],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            TurnConfiguration {
                                backend: BackendId::from_db(&row.get::<_, String>(2)?)?,
                                model: row.get(3)?,
                                permission_mode: PermissionMode::from_db(
                                    &row.get::<_, String>(4)?,
                                )?,
                                execution_mode: ExecutionMode::from_db(&row.get::<_, String>(5)?)?,
                                reasoning_effort: row.get(6)?,
                                session_mode: SessionMode::from_db(&row.get::<_, String>(7)?)?,
                            },
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| Error::NotFound(format!("session {session_id}")))?;

        if archived {
            return Err(Error::InvalidState(format!(
                "cannot start a turn in archived session {session_id}"
            )));
        }
        for attachment in attachments {
            attachments::validate_stored_attachment(
                &transaction,
                &self.inner.blob_dir,
                attachment,
            )?;
        }
        if let Some(turn) =
            replay_turn_by_command(&transaction, session_id, command_id, &fingerprint)?
        {
            transaction.commit()?;
            return Ok(turn);
        }
        let active: Option<String> = transaction
            .query_row(
                "SELECT id FROM turns
                 WHERE session_id = ?1 AND status IN ('running', 'awaitingApproval')
                 LIMIT 1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        if active.is_some() {
            return Err(Error::Conflict(format!(
                "session {session_id} already has an active turn"
            )));
        }
        let turn_id = new_id();
        let message_id = new_id();
        let sequence = next_sequence(&transaction, session_id)?;
        let timestamp = now_millis();
        transaction.execute(
            "INSERT INTO turns(id, session_id, command_id, input, input_hash, backend, model,
                               permission_mode, execution_mode, session_mode, status, assistant_message_id,
                               started_at, finished_at, reasoning_effort)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'running', NULL, ?11, NULL, ?12)",
            params![
                turn_id,
                session_id,
                command_id,
                input,
                fingerprint,
                configuration.backend.as_str(),
                configuration.model,
                configuration.permission_mode.as_str(),
                configuration.execution_mode.as_str(),
                configuration.session_mode.as_str(),
                timestamp,
                configuration.reasoning_effort
            ],
        )?;
        transaction.execute(
            "INSERT INTO messages(id, session_id, turn_id, sequence, role, text, text_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, 'user', ?5, ?6, ?7)",
            params![message_id, session_id, turn_id, sequence,
                    truncate_utf8_bytes(input, MAX_PREVIEW_BYTES), input.len() as i64, timestamp],
        )?;
        attachments::insert_message_attachments(&transaction, &message_id, attachments)?;
        insert_message_chunks(&transaction, &message_id, 0, input.as_bytes())?;
        transaction.execute(
            "UPDATE sessions SET status = 'running', updated_at = ?2 WHERE id = ?1",
            params![session_id, timestamp],
        )?;
        let title = input.lines().next().unwrap_or_default().trim();
        let fallback_title = attachments
            .first()
            .map(|attachment| format!("附件：{}", attachment.name));
        let current_title: String = transaction.query_row(
            "SELECT title FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )?;
        if current_title == DEFAULT_SESSION_TITLE && (!title.is_empty() || fallback_title.is_some())
        {
            let title = if title.is_empty() {
                fallback_title.unwrap_or_default()
            } else {
                title.to_owned()
            };
            let title = title.chars().take(60).collect::<String>();
            transaction.execute(
                "UPDATE sessions SET title = ?2 WHERE id = ?1",
                params![session_id, title],
            )?;
        }
        bump_revision(&transaction)?;
        transaction.commit()?;
        let _ = session_status; // The value also validates the session row above.
        Ok(Turn {
            id: turn_id,
            session_id: session_id.to_owned(),
            status: TurnStatus::Running,
            command_id: command_id.to_owned(),
            configuration,
            replayed: false,
        })
    }

    pub fn finish_turn(&self, turn_id: &str, status: TurnStatus) -> Result<()> {
        validate_id(turn_id, "turn id")?;
        if !status.is_terminal() {
            return Err(Error::InvalidInput("finish status must be terminal".into()));
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if turn.status.is_terminal() {
            if turn.status == status {
                transaction.commit()?;
                return Ok(());
            }
            return Err(Error::Conflict(format!(
                "turn {turn_id} is already {}",
                turn.status.as_str()
            )));
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE turns SET status = ?2, finished_at = ?3 WHERE id = ?1",
            params![turn_id, status.as_str(), timestamp],
        )?;
        transaction.execute(
            "UPDATE approvals SET state = 'cancelled'
             WHERE turn_id = ?1 AND state = 'pending'",
            [turn_id],
        )?;
        let session_status = if status == TurnStatus::Interrupted {
            SessionStatus::Interrupted
        } else {
            SessionStatus::Idle
        };
        transaction.execute(
            "UPDATE sessions SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![turn.session_id, session_status.as_str(), timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn request_approval(
        &self,
        turn_id: &str,
        native_request_id: &str,
        summary: &str,
    ) -> Result<Approval> {
        validate_id(turn_id, "turn id")?;
        validate_text(native_request_id, "native request id", 512)?;
        validate_text(summary, "approval summary", 64 * 1024)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let turn = load_turn_state(&transaction, turn_id)?
            .ok_or_else(|| Error::NotFound(format!("turn {turn_id}")))?;
        if !matches!(
            turn.status,
            TurnStatus::Running | TurnStatus::AwaitingApproval
        ) {
            return Err(Error::InvalidState(format!(
                "turn {turn_id} is not awaiting an approval"
            )));
        }
        if let Some(existing) =
            load_approval_by_native_id(&transaction, turn_id, native_request_id)?
        {
            if existing.summary != summary {
                return Err(Error::Conflict(format!(
                    "native request id {native_request_id} was already bound to another approval"
                )));
            }
            transaction.commit()?;
            return Ok(existing);
        }
        let pending: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM approvals WHERE turn_id = ?1 AND state = 'pending'",
            [turn_id],
            |row| row.get(0),
        )?;
        if pending >= MAX_PENDING_APPROVALS as i64 {
            return Err(Error::LimitExceeded(format!(
                "at most {MAX_PENDING_APPROVALS} pending approvals per turn"
            )));
        }
        let approval = Approval {
            id: new_id(),
            turn_id: turn_id.to_owned(),
            session_id: turn.session_id.clone(),
            summary: summary.to_owned(),
            state: ApprovalState::Pending,
        };
        transaction.execute(
            "INSERT INTO approvals(id, turn_id, session_id, native_request_id, summary, state, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)",
            params![
                approval.id,
                approval.turn_id,
                approval.session_id,
                native_request_id,
                approval.summary,
                now_millis()
            ],
        )?;
        transaction.execute(
            "UPDATE turns SET status = 'awaitingApproval' WHERE id = ?1",
            [turn_id],
        )?;
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE sessions SET status = 'awaitingApproval', updated_at = ?2 WHERE id = ?1",
            params![turn.session_id, timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(approval)
    }

    pub fn answer_approval(&self, approval_id: &str, turn_id: &str, allow: bool) -> Result<()> {
        let state = if allow {
            ApprovalState::Allowed
        } else {
            ApprovalState::Denied
        };
        self.resolve_approval(approval_id, turn_id, state)
    }

    pub fn revoke_approval(&self, approval_id: &str, turn_id: &str) -> Result<()> {
        self.resolve_approval(approval_id, turn_id, ApprovalState::Cancelled)
    }

    fn resolve_approval(
        &self,
        approval_id: &str,
        turn_id: &str,
        wanted: ApprovalState,
    ) -> Result<()> {
        validate_id(approval_id, "approval id")?;
        validate_id(turn_id, "turn id")?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (session_id, state): (String, ApprovalState) = transaction
            .query_row(
                "SELECT session_id, state FROM approvals WHERE id = ?1 AND turn_id = ?2",
                params![approval_id, turn_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        ApprovalState::from_db(&row.get::<_, String>(1)?)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| {
                Error::Conflict(format!(
                    "approval {approval_id} is not bound to turn {turn_id}"
                ))
            })?;
        if state != ApprovalState::Pending {
            return Err(Error::Conflict(format!(
                "approval {approval_id} was already answered as {}",
                state.as_str()
            )));
        }
        let timestamp = now_millis();
        transaction.execute(
            "UPDATE approvals SET state = ?2, answered_at = ?3 WHERE id = ?1",
            params![approval_id, wanted.as_str(), timestamp],
        )?;
        let pending: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM approvals WHERE turn_id = ?1 AND state = 'pending')",
            [turn_id],
            |row| row.get(0),
        )?;
        let next_status = if pending {
            "awaitingApproval"
        } else {
            "running"
        };
        transaction.execute(
            "UPDATE turns SET status = ?2 WHERE id = ?1 AND status = 'awaitingApproval'",
            params![turn_id, next_status],
        )?;
        transaction.execute(
            "UPDATE sessions SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![session_id, next_status, timestamp],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn pending_approvals(&self, session_id: &str) -> Result<Vec<Approval>> {
        validate_id(session_id, "session id")?;
        let connection = self.lock_connection()?;
        if !exists(
            &connection,
            "SELECT 1 FROM sessions WHERE id = ?1",
            [session_id],
        )? {
            return Err(Error::NotFound(format!("session {session_id}")));
        }
        let mut statement = connection.prepare(
            "SELECT id, turn_id, session_id, summary, state
             FROM approvals WHERE session_id = ?1 AND state = 'pending'
             ORDER BY created_at ASC, id ASC LIMIT ?2",
        )?;
        let approvals = statement
            .query_map(params![session_id, MAX_PENDING_APPROVALS as i64], |row| {
                Ok(Approval {
                    id: row.get(0)?,
                    turn_id: row.get(1)?,
                    session_id: row.get(2)?,
                    summary: row.get(3)?,
                    state: ApprovalState::from_db(&row.get::<_, String>(4)?)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(approvals)
    }
}
