use super::group_for;
use serde_json::{Value, json};

pub fn discover(catalog: &[Value], input: &Value) -> Result<Value, String> {
    let describe = match input["op"].as_str() {
        Some("list") => false,
        Some("describe") => true,
        _ => return Err("Discovery requires op=list or op=describe".into()),
    };
    let selector = |key: &str| {
        input
            .get(key)
            .map(|value| {
                value
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .ok_or_else(|| format!("Invalid {key}"))
            })
            .transpose()
    };
    let group = selector("group")?;
    let tool = selector("tool")?;
    let action = selector("action")?;
    if describe && group.is_none() && tool.is_none() {
        return Err("Provide a group or tool to describe".into());
    }
    if !describe && action.is_some() {
        return Err("Use op=describe to select an action".into());
    }
    let mut tools = Vec::new();
    for definition in catalog {
        let Some(name) = definition["name"].as_str() else {
            continue;
        };
        let Some(category) = group_for(name) else {
            continue;
        };
        if tool.is_some_and(|value| value != name) || group.is_some_and(|value| value != category) {
            continue;
        }
        let actions = definition["inputSchema"]["properties"]["action"]["enum"].as_array();
        if action
            .is_some_and(|value| !actions.is_some_and(|list| list.iter().any(|item| item == value)))
        {
            continue;
        }
        let mut entry = json!({"name": name, "group":category});
        if describe {
            entry["description"] = definition["description"].clone();
            entry["inputSchema"] = definition["inputSchema"].clone();
            if let Some(action) = action {
                entry["inputSchema"]["properties"]["action"]["enum"] = json!([action]);
            }
            entry["example"] = example_for(name, action);
        } else {
            entry["summary"] = json!(
                definition["description"]
                    .as_str()
                    .unwrap_or_default()
                    .split('.')
                    .next()
            );
            if let Some(actions) = actions {
                entry["actions"] = json!(actions);
            }
        }
        tools.push(entry);
    }
    if tools.is_empty() && (describe || group.is_some() || tool.is_some()) {
        return Err("Unknown or unavailable group, tool or action; use op=list".into());
    }
    Ok(json!({"tools":tools}))
}

fn example_for(name: &str, action: Option<&str>) -> Value {
    let input = match name {
        "oint_code_index" => match action.unwrap_or("explore") {
            action @ ("explore" | "search") => {
                json!({"action":action, "query":"session lifecycle"})
            }
            "grep" => json!({"action":"grep", "pattern":"start_turn"}),
            "batch_symbols" => {
                json!({"action":"batch_symbols", "names":["start_turn", "finish_turn"]})
            }
            action @ ("impact" | "symbol" | "call_graph") => {
                json!({"action":action, "name":"start_turn"})
            }
            "outline" => json!({"action":"outline", "path":"crates/oint-core/src/turns.rs"}),
            action => json!({"action":action}),
        },
        "oint_fetch" => json!({"url":"https://example.com"}),
        "oint_search" => json!({"query":"latest official API documentation"}),
        "oint_skills" => match action.unwrap_or("list") {
            "read" => json!({"action":"read", "id":"grilling"}),
            "create" => {
                json!({"action":"create", "name":"deployment-review", "description":"Review deployment readiness", "content":"Inspect configuration, run checks and summarize release risks."})
            }
            "update" => {
                json!({"action":"update", "id":"deployment-review", "name":"deployment-review", "description":"Review deployment readiness", "content":"Inspect configuration, run checks and summarize release risks."})
            }
            "delete" | "enable" | "disable" => {
                json!({"action":action.unwrap_or("delete"), "id":"deployment-review"})
            }
            _ => json!({"action":"list"}),
        },
        "oint_delegate" => match action.unwrap_or("delegate") {
            "delegate" => {
                json!({"action":"delegate", "task":"Review the implementation", "mode":"async"})
            }
            "send" => {
                json!({"action":"send", "childSessionId":"<childSessionId>", "task":"Review the latest changes"})
            }
            action @ ("read" | "status" | "wait" | "cancel") => {
                json!({"action":action, "taskId":"<taskId>"})
            }
            action => json!({"action":action}),
        },
        "oint_swarm" => match action.unwrap_or("status") {
            "spawn" => {
                json!({"action":"spawn", "name":"reviewer", "role":"reviewer", "brief":"Review the implementation"})
            }
            action @ ("shutdown" | "respawn") => json!({"action":action, "name":"reviewer"}),
            "set_coordinator" => json!({"action":"set_coordinator", "enabled":true}),
            "task_create" => json!({"action":"task_create", "subject":"Review the implementation"}),
            "task_update" => {
                json!({"action":"task_update", "taskId":"<taskId>", "status":"in_progress"})
            }
            "task_get" => json!({"action":"task_get", "taskId":"<taskId>"}),
            action => json!({"action":action}),
        },
        "oint_board_post" => json!({"text":"Implementation update"}),
        "oint_board_read" => json!({}),
        "oint_kanban" => match action.unwrap_or("get_board") {
            action @ ("create_board" | "add_stage") => json!({"action":action, "title":"Review"}),
            "set_plan" => json!({
                "action":"set_plan",
                "stages":[{"title":"Review", "modules":[{"title":"Check changes", "prompt":"Review the implementation"}]}]
            }),
            "add_module" => {
                json!({"action":"add_module", "stageId":"<stageId>", "title":"Check changes", "prompt":"Review the implementation"})
            }
            "update_module" => {
                json!({"action":"update_module", "moduleId":"<moduleId>", "title":"Review changes"})
            }
            action @ ("remove_module" | "read_module") => {
                json!({"action":action, "moduleId":"<moduleId>"})
            }
            "send_module" => {
                json!({"action":"send_module", "moduleId":"<moduleId>", "message":"Review the latest changes"})
            }
            "set_handoff" => {
                json!({"action":"set_handoff", "stageId":"<stageId>", "handoffBrief":"Review complete"})
            }
            "report_progress" => json!({"action":"report_progress", "summary":"Review complete"}),
            action => json!({"action":action}),
        },
        "oint_todo" => match action.unwrap_or("read") {
            "write" => {
                json!({"action":"write", "items":[{"id":"step-1", "content":"Review implementation", "status":"in_progress"}]})
            }
            action => json!({"action":action}),
        },
        _ => json!({}),
    };
    json!({"op":"call", "tool":name, "input":input})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::tools::catalog;
    use serde_json::json;

    #[test]
    fn describe_action_requires_a_group_or_tool_selector() {
        let catalog = catalog(false, &[], &[]);
        assert!(discover(&catalog, &json!({"op":"describe","action":"read"})).is_err());
        assert!(
            discover(
                &catalog,
                &json!({"op":"describe","group":"progress","action":"read"})
            )
            .is_ok()
        );
        assert!(
            discover(
                &catalog,
                &json!({"op":"describe","tool":"oint_todo","action":"read"})
            )
            .is_ok()
        );
    }

    #[test]
    fn descriptions_include_routable_examples_for_groups_and_actions() {
        let catalog = catalog(true, &["claude".into()], &[]);
        let value = discover(
            &catalog,
            &json!({"op":"describe", "group":"progress", "action":"write"}),
        )
        .unwrap();
        assert_eq!(value["tools"][0]["example"]["tool"], json!("oint_todo"));
        assert_eq!(
            value["tools"][0]["example"]["input"]["action"],
            json!("write")
        );
        let swarm = discover(&catalog, &json!({"op":"describe", "tool":"oint_swarm"})).unwrap();
        assert_eq!(swarm["tools"][0]["example"]["op"], json!("call"));
    }

    #[test]
    fn descriptions_include_action_specific_arguments() {
        let catalog = catalog(true, &["claude".into()], &[]);
        for (tool, action, paths) in [
            ("oint_code_index", "grep", "/pattern"),
            ("oint_code_index", "batch_symbols", "/names/0"),
            ("oint_code_index", "impact", "/name"),
            ("oint_code_index", "symbol", "/name"),
            ("oint_code_index", "call_graph", "/name"),
            ("oint_code_index", "outline", "/path"),
            ("oint_delegate", "send", "/childSessionId /task"),
            ("oint_delegate", "read", "/taskId"),
            ("oint_delegate", "status", "/taskId"),
            ("oint_delegate", "wait", "/taskId"),
            ("oint_delegate", "cancel", "/taskId"),
            ("oint_swarm", "spawn", "/name /brief"),
            ("oint_swarm", "shutdown", "/name"),
            ("oint_swarm", "respawn", "/name"),
            ("oint_swarm", "task_create", "/subject"),
            ("oint_swarm", "task_update", "/taskId /status"),
            ("oint_swarm", "task_get", "/taskId"),
            ("oint_kanban", "create_board", "/title"),
            ("oint_kanban", "add_stage", "/title"),
            (
                "oint_kanban",
                "set_plan",
                "/stages/0/title /stages/0/modules/0/title /stages/0/modules/0/prompt",
            ),
            ("oint_kanban", "add_module", "/stageId /title /prompt"),
            ("oint_kanban", "update_module", "/moduleId /title"),
            ("oint_kanban", "remove_module", "/moduleId"),
            ("oint_kanban", "send_module", "/moduleId /message"),
            ("oint_kanban", "read_module", "/moduleId"),
            ("oint_kanban", "set_handoff", "/stageId /handoffBrief"),
            ("oint_kanban", "report_progress", "/summary"),
            ("oint_todo", "write", "/items/0/content"),
        ] {
            let result = discover(
                &catalog,
                &json!({"op":"describe", "tool":tool, "action":action}),
            )
            .unwrap();
            let input = &result["tools"][0]["example"]["input"];
            assert_eq!(input["action"], action);
            for path in paths.split_whitespace() {
                assert!(
                    input
                        .pointer(path)
                        .and_then(Value::as_str)
                        .is_some_and(|text| !text.is_empty()),
                    "{tool}.{action} requires {path}"
                );
            }
        }
        assert_eq!(
            example_for("oint_swarm", Some("set_coordinator"))["input"]["enabled"],
            true
        );
        assert_eq!(
            example_for("oint_kanban", None)["input"],
            json!({"action":"get_board"})
        );
    }
}
