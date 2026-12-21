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
fn claude_child_command_initialization_never_changes_the_parent_catalog_or_session() {
    let mut native = protocol(Backend::Claude);
    native
        .ingest(json!({"type":"system","subtype":"init","session_id":"root","slash_commands":["parent"]}))
        .unwrap();
    for subtype in ["init", "commands_changed"] {
        let output = native
            .ingest(json!({"type":"system","subtype":subtype,"agent_id":"child","session_id":"child-session","slash_commands":["child-only"]}))
            .unwrap();
        assert_eq!(native.session_id(), Some("root"));
        assert!(!output.events.is_empty());
        assert!(output.events.iter().all(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "child"
        )));
        assert!(output.outbound.is_empty());
    }
    let parent = native
        .ingest(json!({"type":"system","subtype":"commands_changed","session_id":"root","slash_commands":["parent-next"]}))
        .unwrap();
    assert!(
        parent
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::CommandsChanged { .. }))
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
    assert_eq!(activity["agentPath"], "workers/reviewer");
    assert_eq!(activity["agentThreadId"], "child");
    assert_eq!(activity["kind"], "interacted");
    assert_eq!(activity["message"], "Please verify the edge cases.");
}

#[test]
fn codex_send_agent_tool_preserves_the_sent_prompt_as_tool_content() {
    for (tool, payload) in [
        (
            "functions.send_input",
            json!({"prompt":"Check interruption handling."}),
        ),
        (
            "functions.send_message",
            json!({"message":"Check permission handling."}),
        ),
        (
            "functions.followup_task",
            json!({"input":"{\"task\":\"Check recovery handling.\"}"}),
        ),
    ] {
        let mut native = protocol(Backend::Codex);
        native
            .ingest(json!({"method":"item/completed","params":{"threadId":"root","item":{
                "id":"dispatch","type":"subAgentActivity","kind":"started",
                "agentThreadId":"child","agentPath":"workers/reviewer","prompt":"Review the parser."
            }}}))
            .unwrap();
        let mut item = json!({"id":"send-42","type":"collabAgentToolCall","tool":tool,"receiverThreadIds":["child"],"agentsStates":{"child":{"status":"running"}}});
        item.as_object_mut()
            .unwrap()
            .extend(payload.as_object().unwrap().clone());
        let output = native
            .ingest(json!({"method":"item/completed","params":{"threadId":"root","item":item}}))
            .unwrap();
        assert!(output.events.iter().any(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, update }
                if session_id == "child" && update.instruction.starts_with("Check ") && update.instruction_source_id == "send-42"
        )));
        let input = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate { name, input, .. } if name.as_deref() == Some(tool) => {
                    input.as_deref()
                }
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        assert_eq!(
            input["content"],
            if tool.ends_with("followup_task") {
                "Check recovery handling."
            } else if tool.ends_with("send_message") {
                "Check permission handling."
            } else {
                "Check interruption handling."
            }
        );
    }
}

#[test]
fn codex_interacted_activity_accepts_prompt_and_nested_content_payloads() {
    let mut native = protocol(Backend::Codex);
    let output = native
        .ingest(
            json!({"method":"item/completed","params":{"threadId":"root","item":{
                "id":"send-42","type":"subAgentActivity","kind":"interacted",
                "agentThreadId":"child","agentPath":"workers/reviewer",
                "input":{"content":[{"type":"inputText","text":"Verify recovery."}]}
            }}}),
        )
        .unwrap();
    assert!(output.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "child" && update.instruction == "Verify recovery." && update.instruction_source_id == "send-42"
    )));
    let input = output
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
    let input: Value = serde_json::from_str(input).unwrap();
    assert_eq!(input["content"], "Verify recovery.");
}

#[test]
fn claude_send_message_records_the_instruction_for_the_known_child() {
    let mut native = protocol(Backend::Claude);
    native
        .ingest(json!({"type":"assistant","message":{"id":"dispatch-message","content":[{
            "type":"tool_use","id":"dispatch","name":"Agent","input":{
                "name":"reviewer","subagent_type":"general-purpose","prompt":"Review the parser."
            }
        }]}}))
        .unwrap();
    let sent = native
        .ingest(json!({"type":"assistant","message":{"id":"send-message","content":[{
            "type":"tool_use","id":"send-42","name":"SendMessage","input":{
                "type":"message","recipient":"reviewer","content":"Check recovery handling.","summary":"Recovery followup"
            }
        }]}}))
        .unwrap();
    assert!(sent.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "dispatch" && update.instruction == "Check recovery handling." && update.instruction_source_id == "send-42" && !update.initial_instruction
    )));
    let acknowledgement = native
        .ingest(json!({"type":"user","message":{"content":[{
            "type":"tool_result","tool_use_id":"send-42","content":"Message sent."
        }]}}))
        .unwrap();
    assert!(!acknowledgement.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { update, .. } if update.status.as_deref() == Some("completed")
    )));
    let unknown = native
        .ingest(
            json!({"type":"assistant","message":{"id":"foreign-message","content":[{
                "type":"tool_use","id":"send-foreign","name":"SendMessage","input":{
                    "type":"message","recipient":"foreign","content":"Do not consume."
                }
            }]}}),
        )
        .unwrap();
    assert!(
        !unknown
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
}

#[test]
fn acp_send_tool_retains_content_and_does_not_complete_its_child() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut native = protocol(backend);
        native
            .ingest(acp(json!({"sessionUpdate":"tool_call","toolCallId":"dispatch","name":"task","rawInput":{
                "subagent_type":"reviewer","sessionID":"child","prompt":"Review the parser."
            },"status":"in_progress"})))
            .unwrap();
        let sent = native
            .ingest(acp(json!({"sessionUpdate":"tool_call","toolCallId":"send-42","name":"send_message","rawInput":{
                "sessionId":"child","content":[{"type":"text","text":"Check recovery handling."}]
            },"status":"completed"})))
            .unwrap();
        assert!(sent.events.iter().any(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, update }
                if session_id == "child" && update.instruction == "Check recovery handling." && update.instruction_source_id == "send-42" && update.status.is_none() && !update.initial_instruction
        )));
    }
}

#[test]
fn codex_start_activity_preserves_the_task_and_child_identity() {
    for field in ["prompt", "task", "description"] {
        let mut native = protocol(Backend::Codex);
        let mut item = json!({
            "id": "dispatch-42",
            "type": "subAgentActivity",
            "kind": "started",
            "agentThreadId": "child",
            "agentPath": "/root/reviewer",
            "model": "native-model",
            "prompt": ""
        });
        item[field] = json!("Review the parser and report edge cases.");
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": item}
            }))
            .unwrap();
        assert!(output.events.iter().any(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, update }
                if session_id == "child"
                    && update.title == "/root/reviewer"
                    && update.instruction == "Review the parser and report edge cases."
                    && update.instruction_source_id == "dispatch-42"
                    && update.model == "native-model"
                    && update.status.as_deref() == Some("running")
        )));
        let input = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate { name, input, .. }
                    if name.as_deref() == Some("spawn_agent") =>
                {
                    input.as_deref()
                }
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        assert_eq!(input["agentThreadId"], "child");
        assert_eq!(input["agentPath"], "/root/reviewer");
        assert_eq!(input["name"], "/root/reviewer");
        assert_eq!(input["kind"], "started");
        assert_eq!(input["content"], "Review the parser and report edge cases.");
        assert_eq!(input[field], "Review the parser and report edge cases.");
    }
}

#[test]
fn codex_completion_activity_records_the_actual_child_report() {
    for (field, summary) in [
        ("result", None),
        ("message", None),
        ("content", None),
        ("result", Some("Parser review complete.")),
    ] {
        let mut native = protocol(Backend::Codex);
        native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": {
                    "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
                    "agentThreadId": "child", "agentPath": "/root/reviewer",
                    "prompt": "Review the parser."
                }}
            }))
            .unwrap();
        let mut item = json!({
            "id": "complete-42", "type": "subAgentActivity", "kind": "completed",
            "agentThreadId": "child", "agentPath": "/root/reviewer"
        });
        if let Some(summary) = summary {
            item["summary"] = json!(summary);
            item["message"] = json!("Previous report.");
            item["content"] = json!("Partial report.");
        }
        item[field] = json!("Verified all parser edge cases.");
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": item}
            }))
            .unwrap();
        let update = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ChildSessionUpdate { session_id, update } if session_id == "child" => {
                    Some(update)
                }
                _ => None,
            })
            .unwrap();
        assert_eq!(update.status.as_deref(), Some("completed"));
        assert!(update.instruction_source_id.is_empty());
        assert!(
            matches!(&update.events[0], NativeEvent::TextDelta { text, source_id }
                if text == "Verified all parser edge cases."
                    && source_id.as_deref() == Some("complete-42:result")
            )
        );
        let input = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate { name, input, .. }
                    if name.as_deref() == Some("subagent_result") =>
                {
                    input.as_deref()
                }
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        assert_eq!(input["content"], "Verified all parser edge cases.");
        assert_eq!(input["agentThreadId"], "child");
        assert_eq!(input[field], "Verified all parser edge cases.");
        if let Some(summary) = summary {
            assert_eq!(input["summary"], summary);
        }
    }
}

#[test]
fn codex_completion_summary_does_not_override_native_child_assistant_body() {
    let mut native = protocol(Backend::Codex);
    native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": {
                "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
                "agentThreadId": "child", "prompt": "Review the parser."
            }}
        }))
        .unwrap();
    let assistant = native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "child", "item": {
                "id": "native-final", "type": "agentMessage",
                "text": "Verified all parser edge cases with the complete findings."
            }}
        }))
        .unwrap();
    assert!(child_events(assistant.events).iter().any(
        |event| matches!(event, NativeEvent::TextDelta { text, source_id }
            if text == "Verified all parser edge cases with the complete findings."
                && source_id.as_deref() == Some("native-final")
        )
    ));
    let completed = native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": {
                "id": "complete-42", "type": "subAgentActivity", "kind": "completed",
                "agentThreadId": "child", "summary": "Parser review complete."
            }}
        }))
        .unwrap();
    assert!(completed.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, update }
        if session_id == "child" && update.status.as_deref() == Some("completed") && update.events.is_empty()
    )));
    assert!(child_events(completed.events.clone()).is_empty());
    let (input, output) = completed
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::ToolUpdate {
                name,
                input: Some(input),
                output: Some(output),
                ..
            } if name.as_deref() == Some("subagent_result") => Some((input, output)),
            _ => None,
        })
        .unwrap();
    let input: Value = serde_json::from_str(input).unwrap();
    let output: Value = serde_json::from_str(output).unwrap();
    assert_eq!(input["content"], "Parser review complete.");
    assert_eq!(input["summary"], "Parser review complete.");
    assert_eq!(output["summary"], "Parser review complete.");
}

#[test]
fn codex_completion_activity_normalizes_completed_timestamp() {
    for (timestamp, expected) in [
        (None, None),
        (Some(json!(456)), Some(456)),
        (Some(json!(456.0)), Some(456)),
        (
            Some(json!(9_007_199_254_740_991_u64)),
            Some(9_007_199_254_740_991_u64),
        ),
        (Some(json!(0)), None),
        (Some(json!(-1)), None),
        (Some(json!("456")), None),
        (Some(Value::Null), None),
        (Some(json!(true)), None),
        (Some(json!(123.5)), None),
        (Some(json!(9_007_199_254_740_992_u64)), None),
    ] {
        let mut native = protocol(Backend::Codex);
        native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": {
                    "id": "dispatch-time", "type": "subAgentActivity", "kind": "started",
                    "agentThreadId": "child", "prompt": "Review the parser."
                }}
            }))
            .unwrap();
        let mut completed = json!({
            "id": "complete-time", "type": "subAgentActivity", "kind": "completed",
            "agentThreadId": "child", "result": "Verified the parser."
        });
        if let Some(timestamp) = &timestamp {
            completed["completedAtMs"] = timestamp.clone();
        }
        let expected_output = completed.clone();
        let before = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": completed}
            }))
            .unwrap();
        let after = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let (input, raw_output) = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate {
                    name,
                    input: Some(input),
                    output: Some(output),
                    ..
                } if name.as_deref() == Some("subagent_result") => Some((input, output)),
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        let raw_output: Value = serde_json::from_str(raw_output).unwrap();
        let actual = input["completedAtMs"].as_f64().unwrap();
        assert!(actual > 0.0);
        assert_eq!(actual.fract(), 0.0);
        assert!(actual <= 9_007_199_254_740_991.0);
        if let Some(expected) = expected {
            assert_eq!(actual, expected as f64);
            assert_eq!(input["completedAtMs"], timestamp.unwrap());
        } else {
            assert!(actual >= before as f64 && actual <= after as f64);
        }
        assert_eq!(raw_output, expected_output);
        assert_eq!(input["result"], "Verified the parser.");
    }
}

#[test]
fn codex_metadata_only_activities_keep_identity_without_fabricated_prose() {
    let mut native = protocol(Backend::Codex);
    for (kind, id, tool) in [
        ("started", "dispatch-42", "spawn_agent"),
        ("completed", "complete-42", "subagent_result"),
    ] {
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "root", "item": {
                    "id": id, "type": "subAgentActivity", "kind": kind,
                    "agentThreadId": "child", "agentPath": "/root/reviewer",
                    "startedAtMs": 123, "completedAtMs": 456, "model": null
                }}
            }))
            .unwrap();
        let update = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ChildSessionUpdate { session_id, update } if session_id == "child" => {
                    Some(update)
                }
                _ => None,
            })
            .unwrap();
        assert!(update.instruction.is_empty());
        assert!(update.events.is_empty());
        let input = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate { name, input, .. } if name.as_deref() == Some(tool) => {
                    input.as_deref()
                }
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        assert_eq!(input["agentThreadId"], "child");
        assert_eq!(input["agentPath"], "/root/reviewer");
        assert_eq!(input["kind"], kind);
        assert_eq!(input["content"], "");
    }
}

#[test]
fn codex_child_completed_user_messages_capture_tasks_and_followups() {
    let mut native = protocol(Backend::Codex);
    native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": {
                "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
                "agentThreadId": "child", "agentPath": "/root/reviewer"
            }}
        }))
        .unwrap();
    for (source, content, expected) in [
        (
            "initial-task",
            json!([{"type": "text", "text": "Review the parser."}, {"type": "image", "imageUrl": "fixture://image", "text": "Not a user instruction"}, {"type": "inputText", "text": "Include edge cases."}]),
            "Review the parser.\nInclude edge cases.",
        ),
        (
            "followup-task",
            json!("Check the error path too."),
            "Check the error path too.",
        ),
        (
            "repeated-task",
            json!([{"type": "input_text", "text": "Check the error path too."}]),
            "Check the error path too.",
        ),
    ] {
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "child", "item": {
                    "id": source, "type": "userMessage", "content": content
                }}
            }))
            .unwrap();
        assert!(output.events.iter().any(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, update }
                if session_id == "child"
                    && update.instruction == expected
                    && update.instruction_source_id == source
                    && update.parent_tool_id == "dispatch-42"
        )));
        assert!(
            output
                .events
                .iter()
                .all(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
        );
        assert!(child_events(output.events).is_empty());
    }
}

#[test]
fn codex_child_user_messages_ignore_partial_unknown_and_non_text_frames() {
    let mut native = protocol(Backend::Codex);
    let frame = |thread, method, item: Value| json!({"method": method, "params": {"threadId": thread, "item": item}});
    let task = json!({"id": "initial-task", "type": "userMessage", "text": "Review the parser."});
    assert!(
        native
            .ingest(frame("foreign", "item/completed", task.clone()))
            .unwrap()
            .events
            .is_empty()
    );
    native
        .ingest(frame(
            "root",
            "item/completed",
            json!({
                "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
                "agentThreadId": "child", "agentPath": "/root/reviewer"
            }),
        ))
        .unwrap();
    for item in [
        task.clone(),
        json!({"id": "image-task", "type": "userMessage", "content": [{"type": "image", "imageUrl": "fixture://image"}]}),
    ] {
        let method = if item["id"] == "initial-task" {
            "item/started"
        } else {
            "item/completed"
        };
        let output = native.ingest(frame("child", method, item)).unwrap();
        assert!(output.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. } if update.instruction.is_empty())));
    }
    for _ in 0..2 {
        let output = native
            .ingest(frame("child", "item/completed", task.clone()))
            .unwrap();
        assert!(output.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
            if update.instruction == "Review the parser." && update.instruction_source_id == "initial-task"
        )));
    }
}

#[test]
fn codex_child_task_echo_is_ignored_once_and_replays_remain_ignored() {
    let mut native = protocol(Backend::Codex);
    let dispatch = json!({
        "method": "item/started",
        "params": {"threadId": "root", "item": {
            "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
            "agentThreadId": "child", "agentPath": "/root/reviewer",
            "prompt": "Review the parser."
        }}
    });
    let initial = native.ingest(dispatch.clone()).unwrap();
    assert!(initial.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
        if update.instruction_source_id == "dispatch-42" && update.instruction == "Review the parser."
    )));
    for source in ["task-echo", "task-echo"] {
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "child", "item": {
                    "id": source, "type": "userMessage", "text": "Review the parser."
                }}
            }))
            .unwrap();
        assert!(output.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
            if update.instruction_source_id.is_empty() && update.instruction == "Review the parser."
        )));
    }
    for source in ["later-task", "another-task"] {
        native.ingest(dispatch.clone()).unwrap();
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "child", "item": {
                    "id": source, "type": "userMessage", "text": "Review the parser."
                }}
            }))
            .unwrap();
        assert!(output.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
            if update.instruction_source_id == source && update.instruction == "Review the parser."
        )));
    }
    let replay = native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "child", "item": {
                "id": "task-echo", "type": "userMessage", "text": "Review the parser."
            }}
        }))
        .unwrap();
    assert!(replay.events.iter().all(
        |event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
            if update.instruction_source_id.is_empty()
        )
    ));
}

#[test]
fn codex_child_non_matching_user_message_consumes_pending_task_echo() {
    let mut native = protocol(Backend::Codex);
    native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": {
                "id": "dispatch-42", "type": "subAgentActivity", "kind": "started",
                "agentThreadId": "child", "prompt": "Review the parser."
            }}
        }))
        .unwrap();
    for (source, instruction) in [
        ("different-task", "Check the UI."),
        ("later-task", "Review the parser."),
    ] {
        let output = native
            .ingest(json!({
                "method": "item/completed",
                "params": {"threadId": "child", "item": {
                    "id": source, "type": "userMessage", "text": instruction
                }}
            }))
            .unwrap();
        assert!(output.events.iter().any(
            |event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
                if update.instruction_source_id == source && update.instruction == instruction
            )
        ));
    }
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

#[test]
fn codex_raw_spawn_arguments_supply_instruction_without_child_read() {
    let mut native = protocol(Backend::Codex);
    let raw = native
        .ingest(json!({
            "method": "rawResponseItem/completed",
            "params": {
                "threadId": "root",
                "turnId": "turn",
                "item": {
                    "type": "function_call",
                    "name": "spawn_agent",
                    "namespace": "collaboration",
                    "arguments": "{\"message\":\"Review the parser\",\"task_name\":\"reviewer\"}",
                    "call_id": "dispatch-raw"
                }
            }
        }))
        .unwrap();
    assert!(raw.events.is_empty());
    assert!(raw.outbound.is_empty());

    let started = native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": {
                "id": "dispatch-raw",
                "type": "subAgentActivity",
                "kind": "started",
                "agentThreadId": "child",
                "agentPath": "/root/reviewer",
                "model": "native-model"
            }}
        }))
        .unwrap();
    assert!(started.outbound.is_empty());
    let input = started
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::ToolUpdate {
                call_id,
                name,
                input,
                ..
            } if call_id == "dispatch-raw" && name.as_deref() == Some("spawn_agent") => {
                input.as_deref()
            }
            _ => None,
        })
        .unwrap();
    let input: Value = serde_json::from_str(input).unwrap();
    assert_eq!(input["content"], "Review the parser");
    assert!(started.events.iter().any(|event| matches!(
        event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "child"
                && update.instruction == "Review the parser"
                && update.instruction_source_id == "dispatch-raw"
                && update.initial_instruction
                && update.model == "native-model"
    )));
}

#[test]
fn codex_raw_late_event_enriches_completed_collab_tool_once() {
    let mut native = protocol(Backend::Codex);
    let item = json!({
        "id": "send-raw",
        "type": "collabAgentToolCall",
        "tool": "functions.send_message",
        "receiverThreadIds": ["child"],
        "agentsStates": {"child": {"status": "running"}}
    });
    native
        .ingest(json!({
            "method": "item/started",
            "params": {"threadId": "root", "item": item}
        }))
        .unwrap();
    native
        .ingest(json!({
            "method": "item/completed",
            "params": {"threadId": "root", "item": item}
        }))
        .unwrap();
    let raw = json!({
        "method": "rawResponseItem/completed",
        "params": {
            "threadId": "root",
            "turnId": "turn",
            "item": {
                "type": "function_call",
                "name": "send_message",
                "namespace": "collaboration",
                "arguments": "{\"target\":\"child\",\"message\":\"Check recovery handling.\"}",
                "call_id": "send-raw"
            }
        }
    });
    let late = native.ingest(raw.clone()).unwrap();
    let input = late
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::ToolUpdate {
                call_id,
                name,
                input,
                status,
                ..
            } if call_id == "send-raw"
                && name.as_deref() == Some("functions.send_message")
                && status == "completed" =>
            {
                input.as_deref()
            }
            _ => None,
        })
        .unwrap();
    let input: Value = serde_json::from_str(input).unwrap();
    assert_eq!(input["content"], "Check recovery handling.");
    assert_eq!(input["message"], "Check recovery handling.");
    assert_eq!(input["receiverThreadIds"], json!(["child"]));
    assert_eq!(input["agentsStates"]["child"]["status"], json!("running"));
    assert!(late.events.iter().any(|event| matches!(
        event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "child"
                && update.instruction == "Check recovery handling."
                && update.instruction_source_id == "send-raw"
                && update.parent_tool_id == "send-raw"
    )));

    let duplicate = native.ingest(raw).unwrap();
    assert!(duplicate.events.is_empty());
    assert!(duplicate.outbound.is_empty());
}

#[test]
fn codex_raw_collab_arguments_accept_objects_and_nested_json() {
    for (tool, namespace, standard_tool, arguments, expected) in [
        (
            "send_message",
            "collaboration",
            "functions.send_message",
            json!({"target": "child", "message": "Check permissions."}),
            "Check permissions.",
        ),
        (
            "followup_task",
            "delegation",
            "functions.followup_task",
            Value::String(
                serde_json::to_string(
                    &serde_json::to_string(&json!({
                        "target": "child",
                        "task": "Check recovery handling."
                    }))
                    .unwrap(),
                )
                .unwrap(),
            ),
            "Check recovery handling.",
        ),
        (
            "spawn_agent",
            "custom_agents",
            "functions.spawn_agent",
            json!({"task_name": "reviewer", "message": "Review object arguments."}),
            "Review object arguments.",
        ),
    ] {
        let mut native = protocol(Backend::Codex);
        native
            .ingest(json!({
                "method": "item/started",
                "params": {"threadId": "root", "item": {
                    "id": "raw-42",
                    "type": "collabAgentToolCall",
                    "tool": standard_tool,
                    "receiverThreadIds": ["child"],
                    "agentsStates": {"child": {"status": "running"}}
                }}
            }))
            .unwrap();
        let output = native
            .ingest(json!({
                "method": "rawResponseItem/completed",
                "params": {
                    "threadId": "root",
                    "turnId": "turn",
                    "item": {
                        "type": "function_call",
                        "name": tool,
                        "namespace": namespace,
                        "arguments": arguments,
                        "call_id": "raw-42"
                    }
                }
            }))
            .unwrap();
        let input = output
            .events
            .iter()
            .find_map(|event| match event {
                NativeEvent::ToolUpdate {
                    call_id,
                    name,
                    input,
                    ..
                } if call_id == "raw-42" && name.as_deref() == Some(standard_tool) => {
                    input.as_deref()
                }
                _ => None,
            })
            .unwrap();
        let input: Value = serde_json::from_str(input).unwrap();
        assert_eq!(input["content"], expected);
    }
}

#[test]
fn codex_raw_ignores_unrelated_tools_and_function_output() {
    let mut native = protocol(Backend::Codex);
    for item in [
        json!({
            "type": "function_call",
            "name": "spawn_agent",
            "namespace": "mcp__slack",
            "arguments": "{\"message\":\"Do not show\"}",
            "call_id": "foreign"
        }),
        json!({
            "type": "function_call_output",
            "call_id": "dispatch-raw",
            "output": "Tool output"
        }),
    ] {
        let output = native
            .ingest(json!({
                "method": "rawResponseItem/completed",
                "params": {"threadId": "root", "turnId": "turn", "item": item}
            }))
            .unwrap();
        assert!(output.events.is_empty());
        assert!(output.outbound.is_empty());
    }
    let raw_response = native
        .ingest(json!({
            "method": "rawResponse/completed",
            "params": {"threadId": "root", "turnId": "turn", "responseId": "response"}
        }))
        .unwrap();
    assert!(raw_response.events.is_empty());
    assert!(raw_response.outbound.is_empty());
}
