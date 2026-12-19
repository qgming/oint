use crate::{
    Backend, ManagedProcess, ProcessError, ProcessEvent, commands::CommandCatalog,
    launcher::Launcher,
};
use serde_json::{Value, json};
use std::{
    path::Path,
    time::{Duration, Instant},
};

const TIMEOUT: &str = "读取 CLI 选项超时，请重试。";
const CLOSED: &str = "CLI 已退出，请检查启动配置和登录状态后重试。";

pub(super) struct CatalogProcess {
    process: ManagedProcess,
    pub(super) backend: Backend,
    deadline: Instant,
    next_id: u32,
    commands: Option<CommandCatalog>,
    command_session: Option<String>,
    advertised_session: Option<String>,
}

impl CatalogProcess {
    pub fn initialize(
        launcher: &Launcher,
        cwd: &Path,
        model: String,
    ) -> Result<(Self, Value), String> {
        let (process, mut protocol) = launcher.launch_catalog(cwd, model)?;
        let mut catalog = Self {
            process,
            backend: launcher.backend,
            deadline: Instant::now() + Duration::from_secs(30),
            next_id: 0,
            commands: None,
            command_session: None,
            advertised_session: None,
        };
        let frame = protocol
            .initialize()
            .map_err(|error| error.to_string())?
            .outbound
            .pop()
            .ok_or("CLI 初始化请求为空。")?;
        let capabilities = catalog.exchange(frame, "initialize")?;
        if launcher.backend == Backend::Claude {
            catalog.commands = crate::commands::claude(&capabilities);
        }
        if launcher.backend == Backend::Codex {
            catalog.send(json!({"method":"initialized", "params":{}}))?;
        }
        Ok((catalog, capabilities))
    }

    pub fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.request_until(method, params, self.deadline)
    }

    pub fn request_until(
        &mut self,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> Result<Value, String> {
        self.next_id += 1;
        let id = format!("catalog-{}", self.next_id);
        let frame = match self.backend {
            Backend::Claude => {
                let mut request = params;
                request["subtype"] = json!(method);
                json!({"type":"control_request","request_id":id,"request":request})
            }
            Backend::Pi => {
                let mut frame = params;
                frame["id"] = json!(id);
                frame["type"] = json!(method);
                frame
            }
            Backend::Codex => json!({"id":id,"method":method,"params":params}),
            _ => json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        };
        self.exchange_until(frame, method, deadline.min(self.deadline))
    }

    pub fn timed_out(&self, deadline: Instant) -> bool {
        Instant::now() >= deadline.min(self.deadline)
    }

    pub fn command_catalog(&self) -> Option<CommandCatalog> {
        self.commands.clone()
    }

    pub fn set_command_session(&mut self, session: &str) {
        if self
            .advertised_session
            .as_deref()
            .is_some_and(|advertised| advertised != session)
        {
            self.commands = None;
        }
        self.command_session = Some(session.to_owned());
    }

    pub fn wait_for_commands(&mut self) {
        let deadline = (Instant::now() + Duration::from_millis(300)).min(self.deadline);
        while self.commands.is_none() {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let Ok(ProcessEvent::Frame(frame)) = self.process.recv_timeout(remaining) else {
                break;
            };
            self.observe(&frame);
            let _ = self.reject_request(&frame);
        }
    }

    fn observe(&mut self, frame: &Value) {
        if self.backend == Backend::Claude && frame["type"] == "system" {
            if matches!(frame["subtype"].as_str(), Some("init" | "commands_changed"))
                && let Some(catalog) = crate::commands::claude_update(frame, self.commands.as_ref())
            {
                self.commands = Some(catalog);
            }
        } else if frame["method"] == "session/update" {
            let params = &frame["params"];
            if let Some(session) = params["sessionId"].as_str()
                && self
                    .command_session
                    .as_deref()
                    .is_none_or(|current| current == session)
                && let Some(catalog) = crate::commands::acp(&params["update"])
            {
                self.commands = Some(catalog);
                self.advertised_session = Some(session.to_owned());
            }
        }
    }

    fn reject_request(&self, frame: &Value) -> Result<(), String> {
        if frame.get("method").is_some()
            && let Some(request) = frame.get("id")
        {
            self.send(json!({"jsonrpc":"2.0","id":request,"error":{"code":-32601,"message":"Unsupported client method"}}))?;
        } else if frame["type"] == "control_request" {
            self.send(json!({"type":"control_response","response":{"subtype":"error","request_id":frame["request_id"],"error":"Catalog queries do not run host tools"}}))?;
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<(), String> {
        self.process
            .dispose()
            .map(|_| ())
            .map_err(|_| "CLI 配置进程未确认完全退出，请重试。".into())
    }

    fn remaining(&self) -> Result<Duration, String> {
        self.deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| TIMEOUT.to_owned())
    }

    fn send(&self, frame: Value) -> Result<(), String> {
        self.process
            .send_timeout(frame, self.remaining()?)
            .map_err(|_| CLOSED.to_owned())
    }

    fn exchange(&mut self, frame: Value, method: &str) -> Result<Value, String> {
        self.exchange_until(frame, method, self.deadline)
    }

    fn exchange_until(
        &mut self,
        frame: Value,
        method: &str,
        deadline: Instant,
    ) -> Result<Value, String> {
        let id = frame.get("id").unwrap_or(&frame["request_id"]).clone();
        let remaining = || {
            deadline
                .checked_duration_since(Instant::now())
                .ok_or_else(|| TIMEOUT.to_owned())
        };
        self.process
            .send_timeout(frame, remaining()?)
            .map_err(|_| CLOSED.to_owned())?;
        loop {
            let mut response = match self.process.recv_timeout(remaining()?) {
                Ok(ProcessEvent::Frame(frame)) => frame,
                Err(ProcessError::Timeout) => return Err(TIMEOUT.into()),
                _ => return Err(CLOSED.into()),
            };
            self.observe(&response);
            self.reject_request(&response)?;
            if response.get("method").is_some() {
                continue;
            }
            match self.backend {
                Backend::Claude => {
                    if response["type"] != "control_response"
                        || (response["response"]["request_id"] != id
                            && response["request_id"] != id)
                    {
                        continue;
                    }
                    if response["response"]["subtype"] == "success" {
                        return Ok(response["response"]["response"].take());
                    }
                }
                Backend::Pi => {
                    if response["id"] != id || response["type"] != "response" {
                        continue;
                    }
                    if response["success"] != false {
                        return Ok(response["data"].take());
                    }
                }
                _ => {
                    if response["id"] != id {
                        continue;
                    }
                    if response["error"]["code"] == -32000 {
                        return Err("CLI 需要认证，请检查启动配置和登录状态。".into());
                    }
                    if response.get("result").is_some() {
                        return Ok(response["result"].take());
                    }
                }
            }
            return Err(format!(
                "{} 未能读取 CLI 选项（{method}）。",
                self.backend.as_str()
            ));
        }
    }
}
