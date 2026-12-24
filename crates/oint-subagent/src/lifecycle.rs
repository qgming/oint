use crate::meta::{
    AgentAction, AgentActivityMeta, AgentSource, ToolMeta, bounded_preview, non_empty,
};
use serde_json::Value;

const PREVIEW_LIMIT: usize = 2048;

/// Result of analyzing a Claude Code `user` `tool_result` block together with its
/// optional top-level `tool_use_result` envelope.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ClaudeToolResultAnalysis {
    pub agent_id: Option<String>,
    pub is_async_launched: bool,
    pub status: String,
    pub output_text: Option<String>,
}

/// Analyzes a Claude Code `tool_result` block and its sibling top-level `tool_use_result`
/// object (which carries `agentId` and `status: "async_launched"` for background Agents).
pub fn analyze_claude_tool_result(
    block: &Value,
    top_level_result: Option<&Value>,
    is_error: bool,
) -> ClaudeToolResultAnalysis {
    let content = block.get("content");
    let raw_output = content.map(extract_content_text).unwrap_or_default();
    let parsed_content = content
        .and_then(Value::as_str)
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .or_else(|| content.filter(|v| v.is_object()).cloned());

    let result_obj = top_level_result
        .filter(|v| v.is_object())
        .or(parsed_content.as_ref());

    let agent_id = result_obj
        .and_then(|v| {
            string(v, "agentId")
                .or_else(|| string(v, "agent_id"))
                .or_else(|| string(v, "taskId"))
                .or_else(|| string(v, "task_id"))
                .or_else(|| string(v, "sessionId"))
                .or_else(|| string(v, "session_id"))
        })
        .and_then(non_empty)
        .or_else(|| extract_agent_id_from_text(&raw_output));

    let envelope_status = result_obj
        .and_then(|v| string(v, "status"))
        .unwrap_or_default()
        .to_ascii_lowercase();

    let is_async_flag = result_obj
        .and_then(|v| v.get("isAsync").or_else(|| v.get("is_async")))
        .and_then(Value::as_bool)
        == Some(true);

    let is_async_launched = !is_error
        && (is_async_flag
            || matches!(
                envelope_status.as_str(),
                "async_launched" | "launched" | "background" | "running" | "queued"
            )
            || raw_output.contains("Async agent launched successfully"));

    let status = if is_error {
        "error".to_owned()
    } else if is_async_launched {
        "running".to_owned()
    } else {
        "completed".to_owned()
    };

    let output_text = if !raw_output.is_empty() {
        Some(raw_output)
    } else {
        result_obj
            .and_then(|v| {
                string(v, "result")
                    .or_else(|| string(v, "summary"))
                    .or_else(|| string(v, "content"))
            })
            .and_then(non_empty)
    };

    ClaudeToolResultAnalysis {
        agent_id,
        is_async_launched,
        status,
        output_text,
    }
}

/// Builds authoritative `meta_json` for a Claude `Agent` / `Task` dispatch tool call.
pub fn claude_agent_dispatch_meta(
    call_id: &str,
    args: &Value,
    child_session_id: Option<&str>,
    is_async: bool,
) -> Option<String> {
    let prompt = string(args, "prompt")
        .or_else(|| string(args, "description"))
        .unwrap_or_default();
    let name = string(args, "name")
        .or_else(|| string(args, "description"))
        .or_else(|| string(args, "subagent_type"))
        .and_then(non_empty);
    ToolMeta::Agent(AgentActivityMeta {
        action: Some(AgentAction::Dispatch),
        source: Some(AgentSource::NativeClaude),
        child_session_id: child_session_id
            .and_then(non_empty)
            .or_else(|| non_empty(call_id)),
        agent_name: name,
        call_id: non_empty(call_id),
        model: string(args, "model").and_then(non_empty),
        backend: Some("claude".into()),
        task_preview: bounded_preview(prompt, PREVIEW_LIMIT),
        is_async: is_async.then_some(true),
        ..Default::default()
    })
    .to_json()
}

/// Builds authoritative `meta_json` for a Claude `SendMessage` tool call.
pub fn claude_send_message_meta(
    call_id: &str,
    args: &Value,
    resolved_child_id: Option<&str>,
) -> Option<String> {
    let text = string(args, "content")
        .or_else(|| string(args, "message"))
        .or_else(|| string(args, "prompt"))
        .or_else(|| string(args, "text"))
        .unwrap_or_default();
    let recipient = string(args, "recipient").and_then(non_empty);
    ToolMeta::Agent(AgentActivityMeta {
        action: Some(AgentAction::Sent),
        source: Some(AgentSource::NativeClaude),
        child_session_id: resolved_child_id
            .and_then(non_empty)
            .or_else(|| recipient.clone()),
        agent_name: recipient,
        call_id: non_empty(call_id),
        backend: Some("claude".into()),
        message_preview: bounded_preview(text, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

/// Builds authoritative `meta_json` for a Claude `task_notification` parent timeline update.
pub fn claude_task_notification_meta(
    call_id: &str,
    child_session_id: &str,
    agent_name: Option<&str>,
    summary: &str,
) -> Option<String> {
    ToolMeta::Agent(AgentActivityMeta {
        action: Some(AgentAction::Received),
        source: Some(AgentSource::NativeClaude),
        child_session_id: non_empty(child_session_id),
        agent_name: agent_name.and_then(non_empty),
        call_id: non_empty(call_id),
        backend: Some("claude".into()),
        result_preview: bounded_preview(summary, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

/// Builds authoritative `meta_json` for Codex `collabAgentToolCall` / `subAgentActivity`.
pub fn codex_collab_meta(call_id: &str, item: &Value) -> Option<String> {
    let item_type = string(item, "type").unwrap_or_default();
    if !matches!(item_type, "collabAgentToolCall" | "subAgentActivity") {
        return None;
    }
    let kind = string(item, "kind").unwrap_or_default();
    let tool = string(item, "tool").unwrap_or_default();
    let action = match kind {
        "started" => AgentAction::Dispatch,
        "interacted" => AgentAction::Sent,
        "completed" => AgentAction::Received,
        _ => {
            let lowered = tool.to_ascii_lowercase().replace(['_', '-'], "");
            if matches!(lowered.as_str(), "spawnagent" | "spawn") {
                AgentAction::Dispatch
            } else if matches!(
                lowered.as_str(),
                "sendinput" | "sendmessage" | "followuptask"
            ) {
                AgentAction::Sent
            } else if matches!(lowered.as_str(), "wait" | "waitagent" | "subagentresult") {
                AgentAction::Received
            } else {
                AgentAction::Other
            }
        }
    };

    let receiver_id = item
        .get("receiverThreadIds")
        .and_then(Value::as_array)
        .and_then(|arr| arr.iter().find_map(Value::as_str))
        .and_then(non_empty);
    let states = item.get("agentsStates").and_then(Value::as_object);
    let child_id = string(item, "agentThreadId")
        .or_else(|| string(item, "childSessionId"))
        .or_else(|| string(item, "sessionId"))
        .and_then(non_empty)
        .or(receiver_id)
        .or_else(|| states.and_then(|m| m.keys().next().cloned()));

    let state_msg = child_id
        .as_deref()
        .and_then(|id| states.and_then(|m| m.get(id)))
        .and_then(|s| string(s, "message"))
        .unwrap_or_default();

    let name = string(item, "agentName")
        .or_else(|| string(item, "agentPath"))
        .or_else(|| string(item, "name"))
        .and_then(non_empty);

    let prompt = string(item, "prompt")
        .or_else(|| string(item, "task"))
        .or_else(|| string(item, "message"))
        .or_else(|| string(item, "content"))
        .unwrap_or_default();

    let result = if !state_msg.is_empty() {
        state_msg
    } else if action == AgentAction::Received {
        string(item, "result")
            .or_else(|| string(item, "message"))
            .or_else(|| string(item, "summary"))
            .or_else(|| string(item, "content"))
            .unwrap_or_default()
    } else {
        ""
    };

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(action),
        source: Some(AgentSource::NativeCodex),
        child_session_id: child_id,
        agent_name: name,
        call_id: non_empty(call_id),
        model: string(item, "model").and_then(non_empty),
        backend: Some("codex".into()),
        task_preview: if action == AgentAction::Dispatch {
            bounded_preview(prompt, PREVIEW_LIMIT)
        } else {
            None
        },
        message_preview: if action == AgentAction::Sent {
            bounded_preview(prompt, PREVIEW_LIMIT)
        } else {
            None
        },
        result_preview: bounded_preview(result, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

/// Builds authoritative `meta_json` for ACP (OpenCode / Antigravity) native subagent calls.
pub fn acp_subagent_meta(
    backend: &str,
    call_id: &str,
    tool_name: &str,
    args: &Value,
    result: &Value,
) -> Option<String> {
    let lowered = tool_name
        .rsplit(['.', '/'])
        .next()
        .unwrap_or(tool_name)
        .to_ascii_lowercase()
        .replace(['_', '-'], "");
    let is_dispatch = matches!(lowered.as_str(), "task" | "subagent")
        || (lowered == "think" && string(args, "agent").is_some_and(|s| !s.is_empty()));
    let is_send = matches!(
        lowered.as_str(),
        "sendmessage" | "sendinput" | "followuptask"
    );
    if !is_dispatch && !is_send {
        return None;
    }
    let child_id = result
        .pointer("/metadata/sessionID")
        .or_else(|| result.pointer("/metadata/sessionId"))
        .or_else(|| result.get("sessionID"))
        .or_else(|| result.get("sessionId"))
        .and_then(Value::as_str)
        .and_then(non_empty)
        .or_else(|| {
            string(args, "sessionID")
                .or_else(|| string(args, "sessionId"))
                .or_else(|| string(args, "session_id"))
                .or_else(|| string(args, "childSessionId"))
                .or_else(|| string(args, "taskId"))
                .or_else(|| string(args, "task_id"))
                .and_then(non_empty)
        })
        .or_else(|| non_empty(call_id));

    let name = string(args, "agent")
        .or_else(|| string(args, "subagent_type"))
        .or_else(|| string(args, "name"))
        .or_else(|| string(args, "description"))
        .and_then(non_empty);

    let prompt = string(args, "prompt")
        .or_else(|| string(args, "message"))
        .or_else(|| string(args, "content"))
        .or_else(|| string(args, "task"))
        .or_else(|| string(args, "description"))
        .unwrap_or_default();

    let result_text = extract_content_text(result);
    let action = if is_send {
        AgentAction::Sent
    } else {
        AgentAction::Dispatch
    };

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(action),
        source: Some(AgentSource::NativeAcp),
        child_session_id: child_id,
        agent_name: name,
        call_id: non_empty(call_id),
        model: string(args, "model").and_then(non_empty),
        backend: non_empty(backend),
        task_preview: (action == AgentAction::Dispatch)
            .then(|| bounded_preview(prompt, PREVIEW_LIMIT))
            .flatten(),
        message_preview: (action == AgentAction::Sent)
            .then(|| bounded_preview(prompt, PREVIEW_LIMIT))
            .flatten(),
        result_preview: bounded_preview(&result_text, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

/// Normalizes child subagent statuses across Claude, Codex, ACP, and managed tools.
pub fn normalize_child_status(raw: &str) -> Option<String> {
    let status = match raw.trim().to_ascii_lowercase().as_str() {
        "running" | "in_progress" | "inprogress" | "active" | "started" | "async_launched" => {
            "running"
        }
        "starting" | "queued" | "pending" | "dispatching" => "starting",
        "waiting" | "idle" => "waiting",
        "paused" => "paused",
        "completed" | "complete" | "success" | "succeeded" | "done" => "completed",
        "failed" | "error" | "errored" | "failure" => "failed",
        "cancelled" | "canceled" | "interrupted" | "stopped" | "killed" => "interrupted",
        _ => return None,
    };
    Some(status.to_owned())
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn extract_content_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| {
                if let Some(text) = block.as_str() {
                    Some(text.to_owned())
                } else if block.get("type").and_then(Value::as_str) == Some("text") {
                    block.get("text").and_then(Value::as_str).map(str::to_owned)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(map) => {
            for key in ["result", "text", "output", "message", "summary", "content"] {
                if let Some(v) = map.get(key) {
                    let s = extract_content_text(v);
                    if !s.trim().is_empty() {
                        return s;
                    }
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

fn extract_agent_id_from_text(text: &str) -> Option<String> {
    for prefix in ["agentId:", "agent_id:", "Agent ID:"] {
        if let Some(pos) = text.find(prefix) {
            let tail = text[pos + prefix.len()..].trim_start();
            let id: String = tail
                .chars()
                .take_while(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
                .collect();
            if !id.is_empty() {
                return Some(id);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn claude_async_launch_stays_running_and_extracts_agent_id() {
        let block = json!({
            "type": "tool_result",
            "tool_use_id": "toolu_123",
            "content": [{"type": "text", "text": "Async agent launched successfully.\nagentId: abc123def"}]
        });
        let envelope = json!({
            "isAsync": true,
            "status": "async_launched",
            "agentId": "abc123def"
        });
        let analysis = analyze_claude_tool_result(&block, Some(&envelope), false);
        assert!(analysis.is_async_launched);
        assert_eq!(analysis.status, "running");
        assert_eq!(analysis.agent_id.as_deref(), Some("abc123def"));
    }

    #[test]
    fn claude_sync_completion_extracts_agent_id_and_completes() {
        let block = json!({
            "type": "tool_result",
            "tool_use_id": "toolu_456",
            "content": [{"type": "text", "text": "Done auditing"}]
        });
        let envelope = json!({
            "status": "completed",
            "agentId": "agent-sync-9"
        });
        let analysis = analyze_claude_tool_result(&block, Some(&envelope), false);
        assert!(!analysis.is_async_launched);
        assert_eq!(analysis.status, "completed");
        assert_eq!(analysis.agent_id.as_deref(), Some("agent-sync-9"));
    }

    #[test]
    fn codex_collab_meta_extracts_wait_result_as_received() {
        let item = json!({
            "type": "collabAgentToolCall",
            "tool": "wait",
            "receiverThreadIds": ["thr-9"],
            "agentsStates": {
                "thr-9": {"status": "completed", "message": "Found 2 bugs"}
            }
        });
        let meta = codex_collab_meta("call-w1", &item).unwrap();
        assert!(meta.contains("\"action\":\"received\""));
        assert!(meta.contains("\"childSessionId\":\"thr-9\""));
        assert!(meta.contains("Found 2 bugs"));
    }
}
