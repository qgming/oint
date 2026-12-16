use super::{
    BackendId, Error, Result, SessionStatus, Workbench, bump_revision, exists, load_session,
    now_millis, validate_id, validate_text,
};
use rusqlite::{TransactionBehavior, params};

#[cfg(test)]
mod tests;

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
}
