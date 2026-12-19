use super::{CatalogProcess, ModelCatalog, ModelChoice};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

fn choices(config: &Value) -> Vec<(String, String)> {
    fn walk(value: &Value, output: &mut Vec<(String, String)>) {
        let Some(items) = value.as_array() else {
            return;
        };
        for item in items {
            if item["options"].is_array() {
                walk(&item["options"], output);
            } else if let Some(id) = item["value"].as_str().filter(|value| !value.is_empty()) {
                output.push((
                    id.to_owned(),
                    item["name"].as_str().unwrap_or(id).to_owned(),
                ));
            }
        }
    }
    let mut output = Vec::new();
    walk(&config["options"], &mut output);
    output
}

fn config_option(session: &Value, category: &str) -> Value {
    session["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| {
            item["type"] == "select"
                && (item["category"].as_str() == Some(category)
                    || item["id"].as_str() == Some(category))
        })
        .cloned()
        .unwrap_or(Value::Null)
}

fn native_models(session: &Value) -> Vec<(String, String)> {
    if config_option(session, "model").is_object() {
        return choices(&config_option(session, "model"));
    }
    session["models"]["availableModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item["modelId"].as_str().filter(|value| !value.is_empty())?;
            Some((
                id.to_owned(),
                item["name"].as_str().unwrap_or(id).to_owned(),
            ))
        })
        .collect()
}

fn current_model(session: &Value) -> String {
    let config = config_option(session, "model");
    config["currentValue"]
        .as_str()
        .filter(|value| !value.is_empty())
        .or_else(|| session["models"]["currentModelId"].as_str())
        .unwrap_or_default()
        .to_owned()
}

pub(super) fn read(
    process: &mut CatalogProcess,
    capabilities: &Value,
    cwd: &str,
    selected: &str,
) -> Result<ModelCatalog, String> {
    let mut session = process.request("session/new", json!({"cwd":cwd,"mcpServers":[]}))?;
    let session_id = string(&session, "sessionId");
    if session_id.is_empty() {
        return Err("ACP 未返回配置会话 ID。".into());
    }
    process.set_command_session(&session_id);
    let sessions = &capabilities["agentCapabilities"]["sessionCapabilities"];
    let dispose = if sessions
        .get("delete")
        .is_some_and(|value| value != &Value::Bool(false))
    {
        Some("session/delete")
    } else if sessions
        .get("close")
        .is_some_and(|value| value != &Value::Bool(false))
    {
        Some("session/close")
    } else {
        None
    };
    let result = read_session(process, &mut session, &session_id, selected);
    process.wait_for_commands();
    if let Some(method) = dispose {
        let deadline = Instant::now() + Duration::from_secs(2);
        let _ = process.request_until(method, json!({"sessionId":session_id}), deadline);
    }
    result
}

fn read_session(
    process: &mut CatalogProcess,
    session: &mut Value,
    session_id: &str,
    selected: &str,
) -> Result<ModelCatalog, String> {
    let model_config = config_option(session, "model");
    let effort_config = config_option(session, "thought_level");
    let mut current = current_model(session);
    let models = native_models(session);
    let efforts: Vec<_> = choices(&effort_config)
        .into_iter()
        .map(|item| item.0)
        .collect();
    let mut default_effort = catalog_default_effort(&effort_config);
    if !models.iter().any(|(id, _)| id == &current)
        && let Some((id, variant)) = models
            .iter()
            .filter_map(|(id, _)| {
                current
                    .strip_prefix(&format!("{id}/"))
                    .map(|variant| (id, variant))
            })
            .filter(|(_, variant)| efforts.iter().any(|effort| effort == variant))
            .max_by_key(|(id, _)| id.len())
    {
        if default_effort.is_empty() {
            default_effort = variant.to_owned();
        }
        current = id.clone();
    }
    let mut catalog = ModelCatalog {
        default_model: current.clone(),
        default_reasoning_effort: default_effort.clone(),
        models: models
            .iter()
            .map(|(id, label)| {
                let mut choice = ModelChoice::new(id.clone(), label.clone(), String::new());
                if *id == current {
                    choice.reasoning_efforts.clone_from(&efforts);
                    choice.default_reasoning_effort.clone_from(&default_effort);
                }
                choice
            })
            .collect(),
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    let model_id = model_config["id"].as_str().unwrap_or_default().to_owned();
    if !model_id.is_empty() {
        let selected = models.iter().find(|(id, _)| id == selected);
        for (id, _) in
            selected
                .into_iter()
                .chain(models.iter().filter(|(id, _)| {
                    id != &current && selected.is_none_or(|model| model.0 != *id)
                }))
                .filter(|(id, _)| id != &current)
                .take(128)
        {
            if process.timed_out(deadline) {
                break;
            }
            let updated = process.request_until(
                "session/set_config_option",
                json!({"sessionId":session_id,"configId":model_id,"value":id}),
                deadline,
            );
            let Ok(updated) = updated else {
                if process.timed_out(deadline) {
                    break;
                }
                continue;
            };
            *session = updated;
            if current_model(session) != *id {
                continue;
            }
            let effort = config_option(session, "thought_level");
            if let Some(model) = catalog.models.iter_mut().find(|model| &model.id == id) {
                model.reasoning_efforts = choices(&effort).into_iter().map(|item| item.0).collect();
                model.default_reasoning_effort = catalog_default_effort(&effort);
            }
        }
    }
    Ok(catalog)
}

fn catalog_default_effort(config: &Value) -> String {
    string(config, "currentValue")
}
