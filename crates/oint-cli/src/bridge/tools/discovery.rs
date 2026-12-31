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
            let schema = &definition["inputSchema"];
            entry["inputSchema"] = schema.clone();
            if let Some(action) = action {
                let variant = schema["oneOf"].as_array().and_then(|variants| {
                    variants
                        .iter()
                        .find(|variant| variant["properties"]["action"]["enum"][0] == action)
                });
                if let Some(variant) = variant {
                    entry["inputSchema"] = variant.clone();
                } else {
                    entry["inputSchema"]["properties"]["action"]["enum"] = json!([action]);
                }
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
        "oint_parent_context" => json!({"limit":10}),
        "oint_kanban" => match action.unwrap_or("get_board") {
            "list_tasks" => json!({"action":"list_tasks", "statusId":"backlog"}),
            action @ ("get_task" | "run_task" | "stop_task") => {
                json!({"action":action, "taskId":"<taskId>"})
            }
            "create_task" => {
                json!({"action":"create_task", "title":"Review changes", "description":"Review the implementation"})
            }
            "update_task" => {
                json!({"action":"update_task", "taskId":"<taskId>", "priority":"high"})
            }
            "move_task" => {
                json!({"action":"move_task", "taskId":"<taskId>", "statusId":"review"})
            }
            "add_status" => json!({"action":"add_status", "title":"Ready for QA"}),
            "update_status" => {
                json!({"action":"update_status", "statusId":"<statusId>", "color":"#3578e5"})
            }
            "delete_status" => {
                json!({"action":"delete_status", "statusId":"<statusId>", "moveToStatusId":"backlog", "confirmed":true})
            }
            "delete_task" => {
                json!({"action":"delete_task", "taskId":"<taskId>", "confirmed":true})
            }
            "report_progress" => {
                json!({"action":"report_progress", "taskId":"<taskId>", "message":"Review is ready for feedback"})
            }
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
    use crate::bridge::tools::{catalog, published};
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
            ("oint_kanban", "get_board", ""),
            ("oint_kanban", "list_tasks", "/statusId"),
            ("oint_kanban", "get_task", "/taskId"),
            ("oint_kanban", "create_task", "/title /description"),
            ("oint_kanban", "update_task", "/taskId /priority"),
            ("oint_kanban", "move_task", "/taskId /statusId"),
            ("oint_kanban", "add_status", "/title"),
            ("oint_kanban", "update_status", "/statusId /color"),
            ("oint_kanban", "delete_status", "/statusId /moveToStatusId"),
            ("oint_kanban", "delete_task", "/taskId"),
            ("oint_kanban", "run_task", "/taskId"),
            ("oint_kanban", "stop_task", "/taskId"),
            ("oint_kanban", "report_progress", "/taskId /message"),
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

    #[test]
    fn parent_session_discovery_only_accepts_pagination() {
        let request = json!({"op":"describe", "group":"conversation"});
        let result = discover(&catalog(false, &[], &[]), &request).unwrap();
        let tool = &result["tools"][0];
        assert_eq!(tool["name"], "oint_parent_context");
        assert_eq!(tool["group"], "conversation");
        assert_eq!(
            tool["description"],
            "Read a page of messages and tool results from this side conversation’s bound main session"
        );
        assert_eq!(
            tool["example"],
            json!({"op":"call", "tool":"oint_parent_context", "input":{"limit":10}})
        );
        let schema = &tool["inputSchema"];
        assert!(schema.get("required").is_none());
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(schema["properties"].as_object().unwrap().len(), 2);
        assert_eq!(schema["properties"]["before"]["type"], "integer");
        assert_eq!(schema["properties"]["before"]["minimum"], 1);
        assert_eq!(
            schema["properties"]["limit"],
            json!({"type":"integer", "minimum":1, "maximum":30})
        );
    }

    #[test]
    fn disabling_parent_session_hides_it_from_discovery_and_router() {
        let disabled = ["oint_parent_context".to_owned()];
        for persistent in [false, true] {
            let filtered = catalog(persistent, &[], &disabled);
            assert!(discover(&filtered, &json!({"op":"list", "group":"conversation"})).is_err());
            assert!(
                discover(
                    &filtered,
                    &json!({"op":"describe", "tool":"oint_parent_context"})
                )
                .is_err()
            );
            let published = published(persistent, &[], &disabled);
            let fields = &published[0]["inputSchema"]["properties"];
            for (key, value) in [("group", "conversation"), ("tool", "oint_parent_context")] {
                assert!(
                    !fields[key]["enum"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(value))
                );
            }
        }
    }

    #[test]
    fn project_kanban_discovery_exposes_only_the_new_actions() {
        let catalog = catalog(true, &[], &[]);
        let listed = discover(&catalog, &json!({"op":"list", "group":"kanban"})).unwrap();
        assert_eq!(
            listed["tools"][0]["actions"],
            json!([
                "get_board",
                "list_tasks",
                "get_task",
                "create_task",
                "update_task",
                "move_task",
                "add_status",
                "update_status",
                "delete_status",
                "delete_task",
                "run_task",
                "stop_task",
                "report_progress"
            ])
        );
        for action in ["complete_task", "create_board", "set_plan"] {
            assert!(
                discover(
                    &catalog,
                    &json!({"op":"describe", "tool":"oint_kanban", "action":action})
                )
                .is_err()
            );
        }
    }

    #[test]
    fn project_kanban_describes_action_requirements_and_defaults() {
        let catalog = catalog(true, &[], &[]);
        let describe = |action| {
            let result = discover(
                &catalog,
                &json!({"op":"describe", "tool":"oint_kanban", "action":action}),
            )
            .unwrap();
            result["tools"][0].clone()
        };
        let created = describe("create_task");
        let schema = &created["inputSchema"];
        assert_eq!(schema["required"], json!(["action", "title"]));
        assert_eq!(schema["properties"]["statusId"]["default"], "backlog");
        assert_eq!(
            schema["properties"]["action"]["enum"],
            json!(["create_task"])
        );
        assert!(schema["properties"].get("taskId").is_none());
        assert_eq!(schema["additionalProperties"], false);
        for (action, id) in [("delete_status", "statusId"), ("delete_task", "taskId")] {
            let entry = describe(action);
            assert_eq!(
                entry["inputSchema"]["required"],
                json!(["action", id, "confirmed"])
            );
            assert_eq!(
                entry["inputSchema"]["properties"]["confirmed"]["enum"],
                json!([true])
            );
            assert_eq!(entry["example"]["input"]["confirmed"], true);
        }
        assert_eq!(
            describe("move_task")["inputSchema"]["required"],
            json!(["action", "taskId", "statusId"])
        );
        assert_eq!(
            describe("report_progress")["inputSchema"]["required"],
            json!(["action", "taskId", "message"])
        );
    }
}
