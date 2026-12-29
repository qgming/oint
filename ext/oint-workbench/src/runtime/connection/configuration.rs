use super::*;

fn text(value: &Value, limit: usize) -> Option<String> {
    value
        .as_str()
        .filter(|value| {
            !value.is_empty()
                && value.len() <= limit
                && !value.starts_with('-')
                && !value.chars().any(char::is_control)
        })
        .map(str::to_owned)
}

fn option<'value>(value: &'value Value, category: &str) -> &'value Value {
    value["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|option| {
            option["type"] == "select"
                && (option["category"] == category || option["id"] == category)
        })
        .map(|option| &option["currentValue"])
        .unwrap_or(&Value::Null)
}

fn claude_parent(value: &Value) -> bool {
    ["parent_tool_use_id", "agent_id"]
        .iter()
        .all(|field| value.get(*field).is_none_or(Value::is_null))
}

fn acp_parent_update(value: &Value) -> bool {
    let update = &value["params"]["update"];
    update
        .pointer("/_meta/opencode~1child-session")
        .is_none_or(|metadata| !metadata.is_object())
}

pub(super) fn read(backend: BackendId, frame: &Value) -> Option<(Option<String>, Option<String>)> {
    let (model, effort) = match backend {
        BackendId::Pi => {
            let state = &frame["data"];
            let model = &state["model"];
            let selected = text(&model["provider"], 256).zip(text(&model["id"], 256));
            (
                selected.map(|(provider, model)| format!("{provider}/{model}")),
                text(&state["thinkingLevel"], 128),
            )
        }
        BackendId::Claude => {
            if !claude_parent(frame)
                || !(frame["type"] == "control_response"
                    || frame["type"] == "system" && frame["subtype"] == "init")
            {
                return None;
            }
            let state = if frame["type"] == "control_response" {
                &frame["response"]["response"]
            } else {
                frame
            };
            if !claude_parent(state) {
                return None;
            }
            (text(&state["model"], 512), text(&state["effortLevel"], 128))
        }
        BackendId::Codex => {
            let state = &frame["result"];
            (
                text(&state["model"], 512),
                text(&state["reasoningEffort"], 128),
            )
        }
        BackendId::OpenCode | BackendId::Antigravity | BackendId::Omp => {
            if frame["method"] == "session/update"
                && (!acp_parent_update(frame)
                    || frame["params"]["update"]["sessionUpdate"] != "config_option_update")
            {
                return None;
            }
            let state = if frame["method"] == "session/update" {
                &frame["params"]["update"]
            } else {
                &frame["result"]
            };
            (
                text(option(state, "model"), 512)
                    .or_else(|| text(&state["models"]["currentModelId"], 512)),
                text(option(state, "thought_level"), 128),
            )
        }
        BackendId::Fixture => return None,
    };
    (model.is_some() || effort.is_some()).then_some((model, effort))
}

pub(super) fn notification(backend: BackendId, frame: &Value, session: Option<&str>) -> bool {
    let Some(session) = session else {
        return false;
    };
    match backend {
        BackendId::OpenCode | BackendId::Antigravity => {
            frame.get("id").is_none()
                && frame["method"] == "session/update"
                && frame["params"]["sessionId"].as_str() == Some(session)
                && acp_parent_update(frame)
                && frame["params"]["update"]["sessionUpdate"] == "config_option_update"
        }
        BackendId::Claude => {
            frame["type"] == "system"
                && frame["subtype"] == "init"
                && frame["session_id"].as_str() == Some(session)
                && claude_parent(frame)
        }
        _ => false,
    }
}

pub(super) fn defaults(
    configuration: &TurnConfiguration,
    values: Option<(Option<String>, Option<String>)>,
) -> Option<(Option<String>, Option<String>)> {
    if !configuration.model.is_empty() {
        return None;
    }
    let (model, mut effort) = values?;
    if !configuration.reasoning_effort.is_empty() {
        effort = None;
    }
    (model.is_some() || effort.is_some()).then_some((model, effort))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_models_are_read_from_each_backend_response() {
        for (backend, frame, expected) in [
            (
                BackendId::Pi,
                json!({"data":{"model":{"provider":"provider","id":"model"},"thinkingLevel":"high"}}),
                (Some("provider/model".into()), Some("high".into())),
            ),
            (
                BackendId::Claude,
                json!({"type":"system","subtype":"init","model":"model","effortLevel":"low"}),
                (Some("model".into()), Some("low".into())),
            ),
            (
                BackendId::Codex,
                json!({"result":{"model":"model","reasoningEffort":"medium"}}),
                (Some("model".into()), Some("medium".into())),
            ),
            (
                BackendId::OpenCode,
                json!({"result":{"models":{"currentModelId":"provider/default"}}}),
                (Some("provider/default".into()), None),
            ),
            (
                BackendId::OpenCode,
                json!({"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"config_option_update","configOptions":[{"id":"model","type":"select","category":"model","currentValue":"provider/live"},{"id":"thought_level","type":"select","category":"thought_level","currentValue":"high"}]}}}),
                (Some("provider/live".into()), Some("high".into())),
            ),
            (
                BackendId::Antigravity,
                json!({"result":{"configOptions":[{"type":"select","category":"model","currentValue":"model"},{"type":"select","id":"thought_level","currentValue":"high"}]}}),
                (Some("model".into()), Some("high".into())),
            ),
        ] {
            assert_eq!(read(backend, &frame), Some(expected));
        }
    }

    #[test]
    fn missing_or_invalid_defaults_do_not_replace_cached_configuration() {
        assert!(read(BackendId::OpenCode, &json!({"result":{}})).is_none());
        assert!(
            read(
                BackendId::Codex,
                &json!({"result":{"model":"-invalid","reasoningEffort":"high\0"}})
            )
            .is_none()
        );
    }

    #[test]
    fn actual_default_model_is_preserved_when_only_effort_is_selected() {
        let mut configuration = TurnConfiguration {
            backend: BackendId::OpenCode,
            model: String::new(),
            reasoning_effort: "high".into(),
            permission_mode: PermissionMode::AskForApproval,
            execution_mode: oint_core::ExecutionMode::Native,
            session_mode: oint_core::SessionMode::Default,
        };
        let values = Some((Some("provider/actual".into()), Some("high".into())));
        assert_eq!(
            defaults(&configuration, values.clone()),
            Some((Some("provider/actual".into()), None))
        );
        assert!(defaults(&configuration, Some((None, Some("high".into())))).is_none());
        configuration.reasoning_effort.clear();
        assert_eq!(defaults(&configuration, values.clone()), values);
        configuration.model = "explicit-model".into();
        assert!(defaults(&configuration, values).is_none());
    }

    #[test]
    fn live_configuration_notifications_are_scoped_to_the_current_session() {
        let update = json!({
            "method":"session/update",
            "params":{"sessionId":"current","update":{
                "sessionUpdate":"config_option_update",
                "configOptions":[{"type":"select","category":"model","currentValue":"provider/actual"}]
            }}
        });
        assert!(notification(BackendId::OpenCode, &update, Some("current")));
        assert!(notification(
            BackendId::Antigravity,
            &update,
            Some("current")
        ));
        assert!(!notification(BackendId::OpenCode, &update, Some("child")));
        assert!(!notification(BackendId::OpenCode, &update, None));
        assert_eq!(
            read(BackendId::OpenCode, &update),
            Some((Some("provider/actual".into()), None))
        );
        let mut request = update.clone();
        request["id"] = json!("request");
        assert!(!notification(
            BackendId::OpenCode,
            &request,
            Some("current")
        ));
        let mut unrelated = update;
        unrelated["params"]["update"]["sessionUpdate"] = json!("agent_message_chunk");
        assert!(!notification(
            BackendId::OpenCode,
            &unrelated,
            Some("current")
        ));
        let mut child = json!({
            "method":"session/update",
            "params":{"sessionId":"current","update":{
                "sessionUpdate":"config_option_update",
                "configOptions":[{"type":"select","category":"model","currentValue":"provider/child"}],
                "_meta":{"opencode/child-session":{"id":"child","parentID":"current"}}
            }}
        });
        assert!(!notification(BackendId::OpenCode, &child, Some("current")));
        assert!(read(BackendId::OpenCode, &child).is_none());
        child["params"]["update"]
            .as_object_mut()
            .unwrap()
            .remove("_meta");
        assert!(notification(BackendId::OpenCode, &child, Some("current")));
        assert_eq!(
            read(BackendId::OpenCode, &child),
            Some((Some("provider/child".into()), None))
        );
    }

    #[test]
    fn claude_native_children_cannot_replace_the_parent_default() {
        let mut update =
            json!({"type":"system","subtype":"init","session_id":"current","model":"actual"});
        assert!(notification(BackendId::Claude, &update, Some("current")));
        assert!(!notification(BackendId::Claude, &update, Some("child")));
        assert_eq!(
            read(BackendId::Claude, &update),
            Some((Some("actual".into()), None))
        );
        update["parent_tool_use_id"] = json!("dispatch");
        assert!(!notification(BackendId::Claude, &update, Some("current")));
        assert!(read(BackendId::Claude, &update).is_none());
        update["parent_tool_use_id"] = Value::Null;
        update["agent_id"] = json!("native-child");
        assert!(!notification(BackendId::Claude, &update, Some("current")));
        assert!(read(BackendId::Claude, &update).is_none());
        update["agent_id"] = Value::Null;
        update["type"] = json!("assistant");
        assert!(read(BackendId::Claude, &update).is_none());
        let mut response =
            json!({"type":"control_response","response":{"response":{"model":"parent-model"}}});
        assert_eq!(
            read(BackendId::Claude, &response),
            Some((Some("parent-model".into()), None))
        );
        response["agent_id"] = json!("native-child");
        assert!(read(BackendId::Claude, &response).is_none());
        response["agent_id"] = Value::Null;
        response["response"]["response"]["agent_id"] = json!("native-child");
        assert!(read(BackendId::Claude, &response).is_none());
    }
}
