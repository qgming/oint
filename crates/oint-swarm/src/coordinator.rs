use oint_subagent::meta::{
    AgentAction, AgentActivityMeta, AgentSource, ToolMeta, bounded_preview, non_empty,
};
use serde_json::Value;

const PREVIEW_LIMIT: usize = 2048;

/// Builds authoritative `meta_json` for a managed `oint_swarm` tool call
/// (`spawn`, `respawn`, `status`, `stop`, `list`, `minutes`, etc.).
pub fn swarm_tool_meta(call_id: &str, input: &Value, output: &Value) -> Option<String> {
    let raw_action = input
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("status")
        .trim()
        .to_ascii_lowercase();

    let action = match raw_action.as_str() {
        "spawn" | "respawn" => AgentAction::Dispatch,
        "status" | "list" => AgentAction::Status,
        "stop" | "pause" | "resume" | "dissolve" | "minutes" | "kick" => AgentAction::Control,
        _ => AgentAction::Other,
    };

    let member = output
        .get("member")
        .or_else(|| output.get("members").and_then(|m| m.get(0)));

    let child_session_id = member
        .and_then(|m| m.get("id"))
        .or_else(|| output.get("childSessionId"))
        .or_else(|| input.get("memberId"))
        .and_then(Value::as_str)
        .and_then(non_empty);

    let mut member_names: Vec<String> = Vec::new();
    if let Some(name) = input
        .get("name")
        .and_then(Value::as_str)
        .and_then(non_empty)
    {
        member_names.push(name);
    }
    if let Some(names) = input.get("names").and_then(Value::as_array) {
        for entry in names {
            if let Some(name) = entry.as_str().and_then(non_empty)
                && !member_names.contains(&name)
            {
                member_names.push(name);
            }
        }
    }
    if member_names.is_empty()
        && let Some(members) = output.get("members").and_then(Value::as_array)
    {
        for entry in members {
            if let Some(name) = entry
                .get("name")
                .and_then(Value::as_str)
                .and_then(non_empty)
                && !member_names.contains(&name)
            {
                member_names.push(name);
            }
        }
    }

    let agent_name = member
        .and_then(|m| m.get("name"))
        .and_then(Value::as_str)
        .and_then(non_empty)
        .or_else(|| (!member_names.is_empty()).then(|| member_names.join(", ")));

    let brief = input
        .get("brief")
        .or_else(|| input.get("prompt"))
        .or_else(|| input.get("minutes"))
        .and_then(Value::as_str)
        .unwrap_or_default();

    let summary = output
        .get("summary")
        .or_else(|| output.get("message"))
        .or_else(|| output.get("status"))
        .and_then(Value::as_str)
        .unwrap_or_default();

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(action),
        source: Some(AgentSource::ManagedSwarm),
        child_session_id,
        agent_name,
        call_id: non_empty(call_id),
        model: member
            .and_then(|m| m.get("model"))
            .or_else(|| input.get("model"))
            .and_then(Value::as_str)
            .and_then(non_empty),
        backend: member
            .and_then(|m| m.get("backend"))
            .or_else(|| input.get("backend"))
            .and_then(Value::as_str)
            .and_then(non_empty),
        task_preview: (action == AgentAction::Dispatch)
            .then(|| bounded_preview(brief, PREVIEW_LIMIT))
            .flatten(),
        result_preview: bounded_preview(summary, PREVIEW_LIMIT),
        member_names: (!member_names.is_empty()).then_some(member_names),
        swarm_action: non_empty(&raw_action),
        ..Default::default()
    })
    .to_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn swarm_meta_captures_spawn_and_status_actions() {
        let spawn = swarm_tool_meta(
            "sw-1",
            &json!({"action": "spawn", "name": "reviewer", "brief": "Audit PR"}),
            &json!({"member": {"id": "sess-rev", "name": "reviewer", "backend": "claude"}}),
        )
        .unwrap();
        assert!(spawn.contains("\"action\":\"dispatch\""));
        assert!(spawn.contains("\"swarmAction\":\"spawn\""));
        assert!(spawn.contains("\"childSessionId\":\"sess-rev\""));

        let status = swarm_tool_meta(
            "sw-2",
            &json!({"action": "status"}),
            &json!({"status": "active", "members": [{"name": "reviewer"}]}),
        )
        .unwrap();
        assert!(status.contains("\"action\":\"status\""));
        assert!(status.contains("\"swarmAction\":\"status\""));
    }
}
