use super::*;

impl Workbench {
    pub fn agent_settings(&self) -> Result<AgentSettings> {
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare(
            "SELECT id, enabled, configured_path, default_model, launch_mode, magpie_executable
             FROM backend_settings ORDER BY ordinal ASC",
        )?;
        let backends = statement
            .query_map([], |row| {
                let id = BackendId::from_db(&row.get::<_, String>(0)?)?;
                Ok(BackendSettings {
                    id,
                    enabled: row.get(1)?,
                    configured_path: row.get(2)?,
                    default_model: row.get(3)?,
                    launch_mode: LaunchMode::from_db(&row.get::<_, String>(4)?)?,
                    magpie_executable: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let (default_backend, default_permission_mode): (String, String) = connection.query_row(
            "SELECT default_backend, default_permission_mode FROM agent_defaults WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(AgentSettings {
            backends,
            default_backend: BackendId::parse(&default_backend)?,
            default_permission_mode: PermissionMode::parse(&default_permission_mode)?,
        })
    }

    pub fn configure_backend(
        &self,
        backend: &str,
        enabled: bool,
        configured_path: &str,
        model: &str,
    ) -> Result<AgentSettings> {
        self.configure_backend_with_launch(backend, enabled, configured_path, model, "direct", "")
    }

    pub fn configure_backend_with_launch(
        &self,
        backend: &str,
        enabled: bool,
        configured_path: &str,
        model: &str,
        launch_mode: &str,
        magpie_executable: &str,
    ) -> Result<AgentSettings> {
        validate_text(backend, "backend", 64)?;
        let backend = BackendId::parse(backend)?;
        validate_configuration_text(configured_path, "configured path", 4096)?;
        if backend == BackendId::Fixture && (!configured_path.is_empty() || !enabled) {
            return Err(Error::InvalidInput(
                "the validation fixture cannot be disabled or redirected to a backend executable"
                    .into(),
            ));
        }
        if !configured_path.is_empty() && !Path::new(configured_path).is_absolute() {
            return Err(Error::InvalidInput(
                "configured executable path must be absolute".into(),
            ));
        }
        validate_configuration_text(model, "model", 512)?;
        validate_configuration_text(magpie_executable, "Magpie executable", 4096)?;
        let launch_mode = LaunchMode::parse(launch_mode)?;
        if (launch_mode == LaunchMode::Magpie || !magpie_executable.is_empty())
            && backend != BackendId::Antigravity
        {
            return Err(Error::InvalidInput(
                "Magpie launch mode is only supported by Antigravity".into(),
            ));
        }
        if !magpie_executable.is_empty() && !Path::new(magpie_executable).is_absolute() {
            return Err(Error::InvalidInput(
                "Magpie executable path must be absolute".into(),
            ));
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let previous: Option<(bool, String, String, LaunchMode, String)> = transaction
            .query_row(
                "SELECT enabled, configured_path, default_model, launch_mode, magpie_executable
             FROM backend_settings WHERE id = ?1",
                [backend.as_str()],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        LaunchMode::from_db(&row.get::<_, String>(3)?)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()?;
        let previous = previous.ok_or_else(|| Error::NotFound(format!("backend {backend:?}")))?;
        if previous
            != (
                enabled,
                configured_path.to_owned(),
                model.to_owned(),
                launch_mode,
                magpie_executable.to_owned(),
            )
        {
            transaction.execute(
                "UPDATE backend_settings SET enabled = ?2, configured_path = ?3,
                                             default_model = ?4, launch_mode = ?5,
                                             magpie_executable = ?6 WHERE id = ?1",
                params![
                    backend.as_str(),
                    enabled,
                    configured_path,
                    model,
                    launch_mode.as_str(),
                    magpie_executable
                ],
            )?;
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        drop(connection);
        self.agent_settings()
    }

    pub fn set_defaults(&self, backend: &str, permission_mode: &str) -> Result<AgentSettings> {
        validate_text(backend, "backend", 64)?;
        validate_text(permission_mode, "permission mode", 64)?;
        let backend = BackendId::parse(backend)?;
        let permission_mode = PermissionMode::parse(permission_mode)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "UPDATE agent_defaults SET default_backend = ?1, default_permission_mode = ?2
             WHERE id = 1 AND (default_backend != ?1 OR default_permission_mode != ?2)",
            params![backend.as_str(), permission_mode.as_str()],
        )?;
        if changed != 0 {
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        drop(connection);
        self.agent_settings()
    }
}
