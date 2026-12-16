use super::*;

impl Protocol {
    pub(super) fn authenticate_magpie(
        &mut self,
        result: Value,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        if result["protocolVersion"] != 1 {
            return Err(ProtocolError::Antigravity(
                "Antigravity CLI 返回了不支持的 ACP 版本。",
            ));
        }
        if !result["authMethods"].as_array().is_some_and(|methods| {
            methods
                .iter()
                .any(|method| method["id"] == "gemini-api-key")
        }) {
            return Err(ProtocolError::Antigravity(
                "当前 Antigravity CLI 未提供 API Key 认证，请升级后再使用 Magpie。",
            ));
        }
        self.capabilities = result;
        let id = self.request(Request::Authenticate)?;
        out.outbound.push(json!({
            "jsonrpc": "2.0", "id": id, "method": "authenticate",
            "params": {"methodId": "gemini-api-key"}
        }));
        Ok(())
    }

    pub(super) fn antigravity_error(&self, error: &Value) -> ProtocolError {
        let auth = error["code"] == -32000
            || string(error, "message").is_some_and(|message| {
                message
                    .to_ascii_lowercase()
                    .contains("authentication required")
            });
        if self.gateway.is_some() {
            if auth || !self.ready {
                ProtocolError::Antigravity(
                    "Magpie 认证失败，请检查 Magpie 中 Antigravity CLI 的连接与网关状态。",
                )
            } else {
                ProtocolError::Antigravity(
                    "Antigravity 请求失败，请检查 Magpie 网关、所选模型和会话状态。",
                )
            }
        } else if auth {
            ProtocolError::Antigravity(
                "请在设置中为 Antigravity 选择“通过 Magpie”，或在终端运行 agy 登录。",
            )
        } else {
            remote_error(error)
        }
    }
}

pub(super) fn model_option(result: &Value) -> Option<&Value> {
    result["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == "model" || option["id"] == "model")
}

fn contains_model(options: &Value, name: &str) -> bool {
    options.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            if item["options"].is_array() {
                contains_model(&item["options"], name)
            } else {
                item["value"] == name || item["modelId"] == name
            }
        })
    })
}

pub(super) fn verify_model(
    result: &Value,
    name: &str,
    check_current: bool,
) -> Result<(), ProtocolError> {
    let (choices, current) = if let Some(option) = model_option(result) {
        (&option["options"], &option["currentValue"])
    } else {
        let models = &result["models"];
        (&models["availableModels"], &models["currentModelId"])
    };
    if !contains_model(choices, name) || (check_current && current != name) {
        return Err(ProtocolError::Antigravity(
            "Antigravity 未启用所选的 Magpie 模型，请检查网关配置并重新检测。",
        ));
    }
    Ok(())
}
