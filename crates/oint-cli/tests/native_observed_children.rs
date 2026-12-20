use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, protocol::ChildUpdate};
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
    let initialize = native.initialize().unwrap().outbound.remove(0);
    native
        .ingest(if backend == Backend::Claude {
            json!({"type":"control_response","response":{"subtype":"success","request_id":initialize["request_id"],"response":{}}})
        } else {
            json!({"id":initialize["id"],"result":{"protocolVersion":1}})
        })
        .unwrap();
    let started = native.start("D:/project").unwrap();
    if let Some(request) = started.outbound.first() {
        native
            .ingest(json!({"id":request["id"],"result":if backend == Backend::Codex { json!({"thread":{"id":"root"}}) } else { json!({"sessionId":"root"}) }}))
            .unwrap();
    }
    native.prompt("Run the parent task").unwrap();
    native
}

fn child(events: Vec<NativeEvent>, expected: &str) -> ChildUpdate {
    events
        .into_iter()
        .filter_map(|event| match event {
            NativeEvent::ChildSessionUpdate { session_id, update } if session_id == expected => {
                Some(update)
            }
            _ => None,
        })
        .next_back()
        .expect("child session update")
}

fn acp(update: Value) -> Value {
    json!({"method":"session/update","params":{"sessionId":"root","update":update}})
}

fn start_claude(native: &mut Protocol, name: &str) -> ChildUpdate {
    child(
        native
            .ingest(json!({"type":"assistant","message":{"id":"parent-message","content":[{"type":"tool_use","id":"dispatch","name":name,"input":{"prompt":"Review the parser","description":"Parser review","subagent_type":"reviewer"}}]}}))
            .unwrap()
            .events,
        "dispatch",
    )
}

#[test]
fn claude_agent_and_task_completion_record_the_real_report() {
    for name in ["Agent", "Task"] {
        for content in [
            json!("Parser review complete"),
            json!([{"type":"text","text":"Parser review"},{"type":"image","text":"Not a report"},{"type":"text","text":"complete"}]),
        ] {
            let mut native = protocol(Backend::Claude);
            let started = start_claude(&mut native, name);
            assert_eq!(started.instruction, "Review the parser");
            assert_eq!(started.parent_tool_id, "dispatch");
            let report = if content.is_string() {
                "Parser review complete"
            } else {
                "Parser review\ncomplete"
            };
            let completed = child(
                native
                    .ingest(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"dispatch","content":content}]}}))
                    .unwrap()
                    .events,
                "dispatch",
            );
            assert_eq!(completed.status.as_deref(), Some("completed"));
            assert!(matches!(&completed.events[..],
                [NativeEvent::TextDelta { text, source_id }]
                    if text == report && source_id.as_deref() == Some("dispatch:result")
            ));
        }
    }
}

#[test]
fn claude_failed_child_result_preserves_the_report_and_status() {
    let mut native = protocol(Backend::Claude);
    start_claude(&mut native, "Task");
    let completed = child(
        native
            .ingest(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"dispatch","is_error":true,"content":"The parser could not be loaded"}]}}))
            .unwrap()
            .events,
        "dispatch",
    );
    assert_eq!(completed.status.as_deref(), Some("failed"));
    assert!(matches!(&completed.events[..],
        [NativeEvent::TextDelta { text, .. }] if text == "The parser could not be loaded"
    ));
}

#[test]
fn claude_unrelated_tool_result_does_not_create_a_child() {
    let mut native = protocol(Backend::Claude);
    let completed = native
        .ingest(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"read-file","content":"File contents"}]}}))
        .unwrap();
    assert!(
        completed
            .events
            .iter()
            .all(|event| !matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
}

#[test]
fn acp_child_tool_completion_preserves_input_metadata_and_body() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        for (name, agent_field) in [
            ("think", "agent"),
            ("task", "subagent_type"),
            ("subagent", "agent"),
            ("Parser review", "agent"),
        ] {
            let mut native = protocol(backend);
            let mut input = json!({"prompt":"Review the parser","description":"Parser review"});
            input[agent_field] = json!("reviewer");
            native
                .ingest(acp(json!({"sessionUpdate":"tool_call","toolCallId":"dispatch","title":name,"kind":"think","status":"in_progress","rawInput":input})))
                .unwrap();
            let output = native
                .ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"dispatch","status":"completed","rawOutput":{"metadata":{"sessionID":"child"}},"content":[{"type":"content","content":{"type":"text","text":"Parser review complete"}},{"type":"content","content":{"type":"image","text":"Not a report"}}]})))
                .unwrap();
            let tool_output = output
                .events
                .iter()
                .find_map(|event| match event {
                    NativeEvent::ToolUpdate { output, .. } => output.as_deref(),
                    _ => None,
                })
                .unwrap();
            let tool_output: Value = serde_json::from_str(tool_output).unwrap();
            assert_eq!(tool_output["metadata"]["sessionID"], "child");
            assert_eq!(
                tool_output["content"][0]["content"]["text"],
                "Parser review complete"
            );
            let completed = child(output.events, "child");
            assert_eq!(completed.instruction, "Review the parser");
            assert_eq!(completed.parent_tool_id, "dispatch");
            assert_eq!(completed.status.as_deref(), Some("completed"));
            assert!(matches!(&completed.events[..],
                [NativeEvent::TextDelta { text, source_id }]
                    if text == "Parser review complete" && source_id.as_deref() == Some("dispatch:result")
            ));
        }
    }
}

#[test]
fn acp_known_child_accepts_completion_without_repeated_metadata() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut native = protocol(backend);
        native
            .ingest(acp(json!({"sessionUpdate":"tool_call","toolCallId":"dispatch","title":"task","status":"in_progress","rawInput":{"subagent_type":"reviewer","prompt":"Review the parser"},"rawOutput":{"metadata":{"sessionID":"child"}}})))
            .unwrap();
        let completed = child(
            native
                .ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"dispatch","status":"completed","content":[{"type":"content","content":{"type":"text","text":"Parser review complete"}}]})))
                .unwrap()
                .events,
            "child",
        );
        assert_eq!(completed.status.as_deref(), Some("completed"));
        assert!(matches!(&completed.events[..],
            [NativeEvent::TextDelta { text, .. }] if text == "Parser review complete"
        ));
    }
}

#[test]
fn acp_metadata_only_results_do_not_fabricate_report_text() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut native = protocol(backend);
        let completed = child(
            native
                .ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"dispatch","title":"think","status":"completed","rawInput":{"agent":"reviewer","prompt":"Review the parser"},"rawOutput":{"metadata":{"sessionID":"child"}}})))
                .unwrap()
                .events,
            "child",
        );
        assert_eq!(completed.status.as_deref(), Some("completed"));
        assert!(completed.events.is_empty());
    }
}

#[test]
fn acp_background_dispatch_receipt_does_not_finish_the_child() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut native = protocol(backend);
        let running = child(
            native
                .ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"dispatch","name":"subagent","status":"completed","rawInput":{"agent":"reviewer","prompt":"Review the parser"},"rawOutput":{"metadata":{"sessionID":"child","status":"running"}},"content":[{"type":"content","content":{"type":"text","text":"Started the background subagent"}}]})))
                .unwrap()
                .events,
            "child",
        );
        assert_eq!(running.status.as_deref(), Some("running"));
        assert!(running.events.is_empty());
    }
}

#[test]
fn acp_failed_child_results_preserve_terminal_status() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        for (status, expected) in [("failed", "failed"), ("cancelled", "cancelled")] {
            let mut native = protocol(backend);
            let completed = child(
                native
                    .ingest(acp(json!({"sessionUpdate":"tool_call_update","toolCallId":"dispatch","title":"task","status":status,"rawInput":{"subagent_type":"reviewer","prompt":"Review the parser"},"rawOutput":{"metadata":{"sessionID":"child"}},"content":[{"type":"content","content":{"type":"text","text":"The parser could not be loaded"}}]})))
                    .unwrap()
                    .events,
                "child",
            );
            assert_eq!(completed.status.as_deref(), Some(expected));
            assert!(matches!(&completed.events[..],
                [NativeEvent::TextDelta { text, .. }] if text == "The parser could not be loaded"
            ));
        }
    }
}
