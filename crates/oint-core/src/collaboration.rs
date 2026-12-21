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
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare("SELECT text FROM messages WHERE turn_id=?1 AND role='assistant' ORDER BY sequence DESC LIMIT 8")?;
        let mut messages = statement
            .query_map([turn], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        messages.reverse();
        Ok(messages.join("\n"))
    }
}
