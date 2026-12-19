use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions};
use serde_json::{Value, json};

fn protocol(backend: Backend) -> Protocol {
    let mut native = Protocol::new(
        backend,
        ProtocolOptions {
            restricted: false,
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    let response = if backend == Backend::Claude {
        json!({"type":"control_response","response":{"subtype":"success","request_id":init["request_id"],"response":{}}})
    } else {
        json!({"id":init["id"],"result":{"protocolVersion":1}})
    };
    native.ingest(response).unwrap();
    let start = native.start("D:/project").unwrap();
    if let Some(frame) = start.outbound.first() {
        native.ingest(json!({"id":frame["id"],"result":if backend == Backend::Codex { json!({"thread":{"id":"root"}}) } else { json!({"sessionId":"root"}) }})).unwrap();
    }
    native.prompt("Do actual work").unwrap();
    native
}

fn acp(update: Value) -> Value {
    json!({"method":"session/update","params":{"sessionId":"root","update":update}})
}

fn child_events(events: Vec<NativeEvent>) -> Vec<NativeEvent> {
    events
        .into_iter()
        .flat_map(|event| match event {
            NativeEvent::ChildSessionUpdate { update, .. } => update.events,
            _ => Vec::new(),
        })
        .collect()
}

#[test]
fn acp_statuses_normalize_and_statusless_updates_do_not_fabricate_completion() {
    let mut native = protocol(Backend::OpenCode);
    for (status, expected) in [
        ("pending", "running"),
        ("in_progress", "running"),
        ("failed", "error"),
        ("completed", "completed"),
        ("cancelled", "cancelled"),
    ] {
        let output = native
            .ingest(acp(
                json!({"sessionUpdate":"tool_call_update","toolCallId":"tool","status":status}),
            ))
            .unwrap();
        assert!(
            matches!(&output.events[0], NativeEvent::ToolUpdate { status, .. } if status == expected)
        );
    }
    let output = native.ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"tool","rawInput":{"path":"file"}}))).unwrap();
    assert!(
        matches!(&output.events[0], NativeEvent::ToolUpdate { status, .. } if status == "running")
    );
}

#[test]
fn claude_child_stream_isolated_from_parent_with_reasoning_and_tools() {
    let mut native = protocol(Backend::Claude);
    native.ingest(json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"parent-message"}}})).unwrap();
    for frame in [
        json!({"type":"stream_event","parent_tool_use_id":"dispatch","event":{"type":"message_start","message":{"id":"child-message"}}}),
        json!({"type":"stream_event","parent_tool_use_id":"dispatch","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Child thought"}}}),
        json!({"type":"assistant","parent_tool_use_id":"dispatch","message":{"id":"child-message","content":[{"type":"text","text":"Child answer"},{"type":"tool_use","id":"read","name":"Read","input":{"path":"a.rs"}}]}}),
        json!({"type":"user","parent_tool_use_id":"dispatch","message":{"content":[{"type":"tool_result","tool_use_id":"read","is_error":true,"content":"Read failure"}]}}),
    ] {
        let events = native.ingest(frame).unwrap().events;
        assert!(
            events
                .iter()
                .all(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
        );
        assert!(!child_events(events).is_empty() || native.turn_id() == Some("parent-message"));
    }
    assert_eq!(native.turn_id(), Some("parent-message"));
    let parent = native.ingest(json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Parent answer"}}})).unwrap();
    assert!(
        matches!(&parent.events[0], NativeEvent::TextDelta { text, source_id } if text == "Parent answer" && source_id.as_deref() == Some("parent-message:0"))
    );
}

#[test]
fn codex_requires_known_child_invocation_before_consuming_foreign_thread() {
    let mut native = protocol(Backend::Codex);
    let delta = |id| json!({"method":"item/agentMessage/delta","params":{"threadId":id,"itemId":"message","delta":"Child answer"}});
    assert!(native.ingest(delta("foreign")).unwrap().events.is_empty());
    let started = native.ingest(json!({"method":"item/completed","params":{"threadId":"root","item":{"id":"spawn","type":"subAgentActivity","kind":"started","agentThreadId":"child","agentPath":"reviewer"}}})).unwrap();
    assert!(started.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "child")));
    let child = native.ingest(delta("child")).unwrap();
    assert!(
        matches!(&child_events(child.events)[0], NativeEvent::TextDelta { text, .. } if text == "Child answer")
    );
    assert!(native.ingest(delta("foreign")).unwrap().events.is_empty());
}

#[test]
fn opencode_negotiates_and_scopes_real_child_updates_with_prefix_tool_routing() {
    let mut capability = Protocol::new(Backend::OpenCode, ProtocolOptions::default());
    assert_eq!(
        capability.initialize().unwrap().outbound[0]
            .pointer("/params/clientCapabilities/_meta/opencode~1child-session-updates"),
        Some(&Value::Bool(true))
    );
    let mut native = protocol(Backend::OpenCode);
    let child = |root, typ, fields: Value| {
        let mut params = json!({"rootSessionId":root,"childSessionId":"child","parentSessionId":"root","title":"Reviewer","type":typ});
        params
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        json!({"method":"opencode/session/child_update","params":params})
    };
    assert!(
        native
            .ingest(child("foreign", "status", json!({"status":"running"})))
            .unwrap()
            .events
            .is_empty()
    );
    let created = native
        .ingest(child("root", "status", json!({"status":"created"})))
        .unwrap();
    assert!(
        matches!(&created.events[0], NativeEvent::ChildSessionUpdate { update, .. } if update.status.as_deref() == Some("starting"))
    );
    let thought = native.ingest(child("root", "update", json!({"update":{"sessionUpdate":"agent_thought_chunk","content":{"text":"Child thought"}}}))).unwrap();
    assert!(
        matches!(&child_events(thought.events)[0], NativeEvent::ReasoningDelta { text, .. } if text == "Child thought")
    );
    let tool = native.ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"child:read","status":"failed","rawOutput":"Native error"}))).unwrap();
    assert!(
        tool.events
            .iter()
            .all(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
    assert!(
        matches!(&child_events(tool.events)[0], NativeEvent::ToolUpdate { status, output, .. } if status == "error" && output.as_deref() == Some(r#""Native error""#))
    );
}

#[test]
fn claude_native_background_shell_is_not_an_agent_and_notification_is_not_a_parent_answer() {
    let mut native = protocol(Backend::Claude);
    let shell = native.ingest(json!({"type":"system","subtype":"task_started","task_id":"shell","task_type":"local_bash","description":"Build"})).unwrap();
    assert!(
        !shell
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
    let started = native.ingest(json!({"type":"system","subtype":"task_started","task_id":"worker","task_type":"local_agent","status":"running","description":"Review"})).unwrap();
    assert!(
        started
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
    let done = native.ingest(json!({"type":"system","subtype":"task_notification","task_id":"worker","status":"completed","summary":"Verified result"})).unwrap();
    assert!(
        done.events
            .iter()
            .all(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
    assert!(
        matches!(&child_events(done.events)[0], NativeEvent::TextDelta { text, .. } if text == "Verified result")
    );
}

#[test]
fn child_instruction_identity_is_explicit_and_not_replayed_with_cached_metadata() {
    let mut native = protocol(Backend::Codex);
    for request_id in ["first-request", "first-request", "second-request"] {
        let invocation = native
            .ingest(json!({
                "method": "item/started",
                "params": {
                    "threadId": "root",
                    "item": {
                        "id": request_id,
                        "type": "collabAgentToolCall",
                        "receiverThreadIds": ["child"],
                        "prompt": "Repeat the inspection"
                    }
                }
            }))
            .unwrap();
        let updates = invocation
            .events
            .iter()
            .filter_map(|event| match event {
                NativeEvent::ChildSessionUpdate { update, .. } => Some(update),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert!(!updates.is_empty());
        assert!(updates.iter().all(|update| {
            update.instruction == "Repeat the inspection"
                && update.instruction_source_id == request_id
        }));
        let stream = native
            .ingest(json!({
                "method": "item/agentMessage/delta",
                "params": {
                    "threadId": "child",
                    "itemId": "answer",
                    "delta": "Verified result"
                }
            }))
            .unwrap();
        let updates = stream
            .events
            .iter()
            .filter_map(|event| match event {
                NativeEvent::ChildSessionUpdate { update, .. } => Some(update),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert!(!updates.is_empty());
        assert!(updates.iter().all(|update| {
            update.instruction == "Repeat the inspection"
                && update.parent_tool_id == request_id
                && update.instruction_source_id.is_empty()
        }));
        assert!(child_events(stream.events).iter().any(|event| {
            matches!(event, NativeEvent::TextDelta { text, .. } if text == "Verified result")
        }));
    }
}

#[test]
fn codex_interaction_is_recorded_as_a_distinct_child_user_message() {
    let mut native = protocol(Backend::Codex);
    let update = native
        .ingest(json!({
            "method": "item/completed",
            "params": {
                "threadId": "root",
                "item": {
                    "id": "message-42",
                    "type": "subAgentActivity",
                    "kind": "interacted",
                    "agentThreadId": "child",
                    "agentPath": "workers/reviewer",
                    "message": "Please verify the edge cases."
                }
            }
        }))
        .unwrap();
    assert!(update.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "child"
                && update.title == "workers/reviewer"
                && update.instruction == "Please verify the edge cases."
                && update.instruction_source_id == "message-42"
    )));
    let activity = update
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::ToolUpdate { name, input, .. }
                if name.as_deref() == Some("send_message") =>
            {
                input.as_deref()
            }
            _ => None,
        })
        .unwrap();
    let activity: serde_json::Value = serde_json::from_str(activity).unwrap();
    assert_eq!(activity["content"], "Please verify the edge cases.");
    assert_eq!(activity["name"], "workers/reviewer");
}

#[test]
fn legacy_child_updates_deserialize_without_an_instruction_identity() {
    let update: oint_cli::protocol::ChildUpdate = serde_json::from_value(json!({
        "title": "Reviewer",
        "instruction": "Inspect the parser",
        "parentToolId": "request",
        "parentId": "root",
        "model": "",
        "status": null,
        "events": []
    }))
    .unwrap();
    assert!(update.instruction_source_id.is_empty());
    assert_eq!(update.instruction, "Inspect the parser");
}
