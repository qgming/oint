use crate::{Backend, ProtocolOutput, bridge::BridgeConfig};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

#[path = "permissions/install.rs"]
mod install;
#[cfg(test)]
#[path = "permissions/tests.rs"]
mod tests;

pub(crate) use install::prepare;

enum Stage {
    Waiting,
    Listing(String),
    Resuming(String),
    Verifying(String),
    NativeMode(String),
    Verified,
}

pub struct PermissionGate {
    backend: Backend,
    token: String,
    command: String,
    configuration: Value,
    stage: Stage,
    session: Option<String>,
    native_session: Option<Value>,
    next_id: u64,
}

impl PermissionGate {
    pub(crate) fn new(
        backend: Backend,
        bridge: &BridgeConfig,
        command: String,
        configuration: Value,
    ) -> Self {
        Self {
            backend,
            token: bridge.token.clone(),
            command,
            configuration,
            stage: Stage::Waiting,
            session: None,
            native_session: None,
            next_id: 0,
        }
    }

    pub fn verified(&self) -> bool {
        matches!(self.stage, Stage::Verified)
    }

    pub fn ready(&mut self, backend: &str, token: &str) -> bool {
        if !matches!(
            self.backend,
            Backend::Claude | Backend::Pi | Backend::OpenCode
        ) || backend != self.backend.as_str()
            || token != self.token
        {
            return false;
        }
        self.stage = Stage::Verified;
        true
    }

    fn request_id(&mut self) -> String {
        self.next_id += 1;
        format!("oint-policy-{}-{}", self.token, self.next_id)
    }

    fn listing(&mut self, verify: bool) -> ProtocolOutput {
        let request_id = self.request_id();
        self.stage = if verify {
            Stage::Verifying(request_id.clone())
        } else {
            Stage::Listing(request_id.clone())
        };
        ProtocolOutput {
            outbound: vec![
                json!({"id":request_id,"method":"hooks/list","params":{"threadId":self.session}}),
            ],
            events: vec![],
        }
    }

    pub fn session_started(&mut self, session: &str) -> Result<ProtocolOutput, String> {
        if self
            .session
            .as_deref()
            .is_some_and(|current| current != session)
        {
            return Err("权限控制的原生会话身份发生变化。".into());
        }
        self.session = Some(session.to_owned());
        if !matches!(self.stage, Stage::Waiting) {
            return Ok(ProtocolOutput::default());
        }
        if self.backend == Backend::Codex {
            return Ok(self.listing(false));
        }
        if self.backend != Backend::Antigravity {
            return Ok(ProtocolOutput::default());
        }
        let result = self
            .native_session
            .take()
            .ok_or("Antigravity 未返回原生权限模式。")?;
        if let Some(identity) = result.get("sessionId")
            && identity.as_str() != Some(session)
        {
            return Err("Antigravity 权限模式不属于当前会话。".into());
        }
        let option = result["configOptions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|option| {
                option["type"] == "select"
                    && (option["category"] == "mode" || option["id"] == "mode")
            });
        let (method, parameters, current) = if let Some(option) = option {
            if !contains_default(&option["options"]) || !option["id"].is_string() {
                return Err("Antigravity CLI 未提供可供统一权限控制的 default 模式。".into());
            }
            (
                "session/set_config_option",
                json!({"sessionId":session,"configId":option["id"],"value":"default"}),
                option["currentValue"] == "default",
            )
        } else {
            if !result["modes"]["availableModes"]
                .as_array()
                .is_some_and(|modes| modes.iter().any(|mode| mode["id"] == "default"))
            {
                return Err("Antigravity CLI 未提供可供统一权限控制的 default 模式。".into());
            }
            (
                "session/set_mode",
                json!({"sessionId":session,"modeId":"default"}),
                result["modes"]["currentModeId"] == "default",
            )
        };
        if current {
            self.stage = Stage::Verified;
            return Ok(ProtocolOutput::default());
        }
        let request_id = self.request_id();
        self.stage = Stage::NativeMode(request_id.clone());
        Ok(ProtocolOutput {
            outbound: vec![
                json!({"jsonrpc":"2.0","id":request_id,"method":method,"params":parameters}),
            ],
            events: vec![],
        })
    }

    pub fn ingest(&mut self, value: &Value) -> Result<Option<ProtocolOutput>, String> {
        if self.backend == Backend::Antigravity
            && matches!(self.stage, Stage::Waiting)
            && value.get("id").is_some()
            && value.get("method").is_none()
            && value.get("error").is_none()
            && (value["result"]["modes"].is_object() || value["result"]["configOptions"].is_array())
        {
            self.native_session = Some(value["result"].clone());
        }
        let expected = match &self.stage {
            Stage::Listing(request)
            | Stage::Resuming(request)
            | Stage::Verifying(request)
            | Stage::NativeMode(request) => request,
            _ => return Ok(None),
        };
        if value["id"].as_str() != Some(expected) {
            return Ok(None);
        }
        if value.get("error").is_some() || !value.get("result").is_some() {
            return Err("CLI 未能确认统一权限门控，请升级 CLI 并重新检测。".into());
        }
        let stage = std::mem::replace(&mut self.stage, Stage::Waiting);
        let result = &value["result"];
        let output = match stage {
            Stage::Listing(_) => {
                let hooks = codex_hooks(result, &self.command, false)?;
                let mut trusted = json!({});
                for hook in hooks {
                    trusted[hook["key"].as_str().ok_or("Codex 权限钩子缺少身份。")?] =
                        json!({"enabled":true,"trusted_hash":hook["currentHash"]});
                }
                self.configuration["hooks.state"] = trusted;
                let request_id = self.request_id();
                self.stage = Stage::Resuming(request_id.clone());
                ProtocolOutput {
                    outbound: vec![
                        json!({"id":request_id,"method":"thread/resume","params":{"threadId":self.session,"config":self.configuration}}),
                    ],
                    events: vec![],
                }
            }
            Stage::Resuming(_) => {
                if result.pointer("/thread/id").and_then(Value::as_str) != self.session.as_deref() {
                    return Err("Codex 权限钩子确认返回了其他会话。".into());
                }
                self.listing(true)
            }
            Stage::Verifying(_) => {
                codex_hooks(result, &self.command, true)?;
                self.stage = Stage::Verified;
                ProtocolOutput::default()
            }
            Stage::NativeMode(_) => {
                if let Some(current) = result["configOptions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|option| option["category"] == "mode" || option["id"] == "mode")
                    && current["currentValue"] != "default"
                {
                    return Err("Antigravity 未启用统一权限所需的 default 模式。".into());
                }
                if result["modes"]["currentModeId"].is_string()
                    && result["modes"]["currentModeId"] != "default"
                {
                    return Err("Antigravity 未启用统一权限所需的 default 模式。".into());
                }
                self.stage = Stage::Verified;
                ProtocolOutput::default()
            }
            _ => return Err("权限门控状态已过期。".into()),
        };
        Ok(Some(output))
    }
}

fn contains_default(options: &Value) -> bool {
    options.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            if item["options"].is_array() {
                contains_default(&item["options"])
            } else {
                item["value"] == "default"
            }
        })
    })
}

fn codex_hooks<'value>(
    result: &'value Value,
    command: &str,
    require_trusted: bool,
) -> Result<Vec<&'value Value>, String> {
    let hooks: Vec<_> = result["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|entry| entry["hooks"].as_array().into_iter().flatten())
        .filter(|hook| {
            hook["command"] == command
                && hook["source"] == "sessionFlags"
                && hook["enabled"] == true
        })
        .collect();
    if !["preToolUse", "permissionRequest"]
        .into_iter()
        .all(|event| hooks.iter().any(|hook| hook["eventName"] == event))
    {
        return Err("Codex 未加载统一权限钩子，请升级 CLI 后重试。".into());
    }
    let mut keys = HashSet::new();
    for hook in &hooks {
        let key = hook["key"]
            .as_str()
            .filter(|key| !key.is_empty())
            .ok_or("Codex 权限钩子缺少身份。")?;
        if !keys.insert(key)
            || hook["currentHash"].as_str().is_none_or(str::is_empty)
            || (require_trusted && hook["trustStatus"] != "trusted")
        {
            return Err("Codex 未启用可信的统一权限钩子。".into());
        }
    }
    Ok(hooks)
}
