use super::*;

pub(super) struct PiStartup {
    options: ProtocolOptions,
    native_dir: PathBuf,
    retried: bool,
}

impl PiStartup {
    pub(super) fn new(options: ProtocolOptions, native_dir: PathBuf) -> Self {
        Self {
            options,
            native_dir,
            retried: false,
        }
    }

    fn retryable(&self, diagnostic: &str) -> bool {
        !self.retried
            && self.options.restricted
            && self.options.bridge.is_some()
            && extension_failure(diagnostic)
    }
}

fn extension_failure(diagnostic: &str) -> bool {
    let diagnostic = diagnostic.to_ascii_lowercase().replace('\\', "/");
    diagnostic.contains("failed to load extension")
        && diagnostic.contains("hint: start without extensions")
        && !(diagnostic.contains("/permissions/") && diagnostic.contains("/pi.mjs"))
}

impl Connection {
    pub(in crate::runtime) fn retry_pi_startup(
        &mut self,
        diagnostic: &str,
    ) -> Result<bool, String> {
        if self.broken || self.cancelling || self.bridge.is_none() {
            return Ok(false);
        }
        let Some(startup) = self.pi_startup.as_mut() else {
            return Ok(false);
        };
        let launcher = match &self.driver {
            Driver::Native { launcher, .. } => launcher.clone(),
            #[cfg(test)]
            Driver::Fixture => return Ok(false),
        };
        if launcher.backend != oint_cli::Backend::Pi || !startup.retryable(diagnostic) {
            return Ok(false);
        }
        startup.retried = true;
        self.process
            .dispose()
            .map_err(|error| format!("Pi 扩展恢复前未能回收旧进程：{error}"))?;
        if let Some(bridge) = &mut self.bridge {
            bridge.close();
        }
        self.revoke_bridge_approvals();
        self.bridge = Some(Bridge::bind()?);
        let startup = self.pi_startup.as_mut().ok_or("Pi 初始化状态已失效")?;
        startup.options.bridge = self.bridge.as_ref().map(Bridge::config);
        let (process, mut protocol) = launcher.launch_pi_without_extensions(
            Path::new(&self.cwd),
            startup.options.clone(),
            &startup.native_dir,
        )?;
        self.process = process;
        self.permission_gate = protocol.take_permission_gate();
        let init = protocol.initialize().map_err(|error| error.to_string())?;
        Self::send(&self.process, init, false)?;
        self.driver = Driver::Native {
            protocol: Box::new(protocol),
            launcher,
        };
        self.commands = None;
        self.deadline = Some(Instant::now() + Duration::from_secs(45));
        self.startup_notice = Some(
            "Pi 的第三方扩展加载失败；本次已仅加载 Oint 权限扩展恢复启动，CLI 默认模型与权限策略保持不变。请修复 Pi 用户扩展后重试正常启动。".into(),
        );
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAILURE: &str = "Error: Failed to load extension \"C:\\home\\.pi\\agent\\extensions\\rtk.ts\": spawn UNKNOWN\nHint: Start without extensions using \"pi -ne\".";

    #[test]
    fn only_diagnosed_third_party_extension_failures_are_retryable() {
        assert!(extension_failure(FAILURE));
        assert!(!extension_failure(
            "Hint: Start without extensions using pi -ne"
        ));
        assert!(!extension_failure("Error: model not found"));
        assert!(!extension_failure(
            "Failed to load extension C:/native/pi/session/permissions/token/pi.mjs: syntax error\nHint: Start without extensions using pi -ne",
        ));
        assert!(!extension_failure(
            "Failed to load extension\nC:/native/pi/session/permissions/token/pi.mjs\nHint: Start without extensions using pi -ne",
        ));
    }

    #[test]
    fn extension_recovery_requires_gate_and_is_used_once() {
        let mut startup = PiStartup::new(
            ProtocolOptions {
                bridge: Some(oint_cli::bridge::BridgeConfig {
                    endpoint: "http://127.0.0.1:32100/".into(),
                    token: "0123456789abcdef".into(),
                }),
                ..ProtocolOptions::default()
            },
            std::env::temp_dir(),
        );
        assert!(startup.retryable(FAILURE));
        startup.retried = true;
        assert!(!startup.retryable(FAILURE));
        startup.retried = false;
        startup.options.restricted = false;
        assert!(!startup.retryable(FAILURE));
        startup.options.restricted = true;
        startup.options.bridge = None;
        assert!(!startup.retryable(FAILURE));
    }
}
