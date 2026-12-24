use crate::meta::{
    AgentAction, AgentActivityMeta, AgentSource, DeliveryMode, ToolMeta, bounded_preview, non_empty,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const PREVIEW_LIMIT: usize = 2048;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionReceipt {
    pub caller: String,
    pub request: String,
    pub fingerprint: String,
    pub result: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delegation {
    pub task_id: String,
    pub parent: String,
    pub child_session_id: String,
    pub request_id: String,
    pub task: String,
    pub status: String,
    pub result: String,
    pub turn: String,
    pub created_at: u64,
    pub finished_at: Option<u64>,
    pub notify: bool,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub fresh_context: bool,
    #[serde(default)]
    pub restart: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendMode {
    Queue,
    Steer,
}

impl SendMode {
    pub fn parse(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(str::trim).filter(|s| !s.is_empty()) {
            None | Some("queue") => Ok(Self::Queue),
            Some("steer") => Ok(Self::Steer),
            Some(other) => Err(format!("sendMode 只支持 queue 或 steer，不支持：{other}")),
        }
    }
}

/// Resolution of a mid-run `send` request against the child backend's live-steering
/// capability. Rather than hard-failing when a backend doesn't support mid-turn steer,
/// Oint gracefully falls back to `queue` and surfaces `degraded_from: Some(DeliveryMode::Steer)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeliveryResolution {
    pub effective: DeliveryMode,
    pub degraded_from: Option<DeliveryMode>,
}

pub fn resolve_send_mode(requested: SendMode, supports_steer: bool) -> DeliveryResolution {
    match requested {
        SendMode::Queue => DeliveryResolution {
            effective: DeliveryMode::Queue,
            degraded_from: None,
        },
        SendMode::Steer if supports_steer => DeliveryResolution {
            effective: DeliveryMode::Steer,
            degraded_from: None,
        },
        SendMode::Steer => DeliveryResolution {
            effective: DeliveryMode::Queue,
            degraded_from: Some(DeliveryMode::Steer),
        },
    }
}

/// Builds authoritative `meta_json` for a managed `oint_delegate` tool execution
/// from the tool input and parsed JSON output.
pub fn delegate_meta(call_id: &str, input: &Value, output: &Value) -> Option<String> {
    let raw_action = input
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("delegate")
        .trim()
        .to_ascii_lowercase();

    let status_str = output
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let result_text = output
        .get("result")
        .or_else(|| output.get("message"))
        .or_else(|| output.get("content"))
        .and_then(Value::as_str)
        .unwrap_or_default();

    let is_terminal_receipt = matches!(
        status_str.as_str(),
        "completed" | "failed" | "error" | "cancelled" | "interrupted"
    ) || !result_text.trim().is_empty();

    let action = match raw_action.as_str() {
        "delegate" => AgentAction::Dispatch,
        "send" => AgentAction::Sent,
        "wait" | "read" if is_terminal_receipt => AgentAction::Received,
        "wait" | "read" | "status" | "list" => AgentAction::Status,
        "cancel" | "stop" => AgentAction::Control,
        _ => AgentAction::Other,
    };

    let child_session_id = output
        .get("childSessionId")
        .or_else(|| output.get("child_session_id"))
        .or_else(|| input.get("childSessionId"))
        .or_else(|| input.get("child_session_id"))
        .and_then(Value::as_str)
        .and_then(non_empty);

    let agent_name = output
        .get("agentName")
        .or_else(|| output.get("name"))
        .or_else(|| input.get("name"))
        .or_else(|| input.get("agentName"))
        .and_then(Value::as_str)
        .and_then(non_empty);

    let task_id = output
        .get("taskId")
        .or_else(|| input.get("taskId"))
        .and_then(Value::as_str)
        .and_then(non_empty);

    let request_id = output
        .get("requestId")
        .or_else(|| input.get("requestId"))
        .and_then(Value::as_str)
        .and_then(non_empty);

    let prompt_text = input
        .get("task")
        .or_else(|| input.get("prompt"))
        .or_else(|| input.get("message"))
        .or_else(|| input.get("brief"))
        .and_then(Value::as_str)
        .unwrap_or_default();

    let delivery_mode = output
        .get("deliveryMode")
        .or_else(|| input.get("sendMode"))
        .and_then(Value::as_str)
        .and_then(|m| match m {
            "steer" => Some(DeliveryMode::Steer),
            "queue" => Some(DeliveryMode::Queue),
            "follow_up" | "followUp" => Some(DeliveryMode::FollowUp),
            _ => None,
        });

    let degraded_from = output
        .get("degradedFrom")
        .and_then(Value::as_str)
        .and_then(|m| match m {
            "steer" => Some(DeliveryMode::Steer),
            "queue" => Some(DeliveryMode::Queue),
            _ => None,
        });

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(action),
        source: Some(AgentSource::ManagedDelegate),
        child_session_id,
        agent_name,
        task_id,
        request_id,
        call_id: non_empty(call_id),
        model: output
            .get("model")
            .or_else(|| input.get("model"))
            .and_then(Value::as_str)
            .and_then(non_empty),
        backend: output
            .get("backend")
            .or_else(|| input.get("backend"))
            .and_then(Value::as_str)
            .and_then(non_empty),
        task_preview: (action == AgentAction::Dispatch)
            .then(|| bounded_preview(prompt_text, PREVIEW_LIMIT))
            .flatten(),
        message_preview: (action == AgentAction::Sent)
            .then(|| bounded_preview(prompt_text, PREVIEW_LIMIT))
            .flatten(),
        result_preview: bounded_preview(result_text, PREVIEW_LIMIT),
        delivery_mode,
        degraded_from,
        ..Default::default()
    })
    .to_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn send_mode_gracefully_degrades_steer_to_queue() {
        let ok = resolve_send_mode(SendMode::Steer, true);
        assert_eq!(ok.effective, DeliveryMode::Steer);
        assert_eq!(ok.degraded_from, None);

        let degraded = resolve_send_mode(SendMode::Steer, false);
        assert_eq!(degraded.effective, DeliveryMode::Queue);
        assert_eq!(degraded.degraded_from, Some(DeliveryMode::Steer));
    }

    #[test]
    fn delegate_wait_with_result_emits_received_meta() {
        let meta = delegate_meta(
            "call-1",
            &json!({"action": "wait", "taskId": "task-7"}),
            &json!({"taskId": "task-7", "childSessionId": "sess-9", "status": "completed", "result": "All green"}),
        )
        .unwrap();
        assert!(meta.contains("\"action\":\"received\""));
        assert!(meta.contains("\"childSessionId\":\"sess-9\""));
        assert!(meta.contains("All green"));
    }
}
