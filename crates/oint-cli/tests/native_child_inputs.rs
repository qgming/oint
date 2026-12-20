use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions};
use serde_json::{Value, json};

fn protocol(backend: Backend) -> Protocol {
    let mut protocol = Protocol::new(
        backend,
        ProtocolOptions {
            restricted: false,
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let initialize = protocol.initialize().unwrap().outbound.remove(0);
    let ready = if backend == Backend::Claude {
        json!({"type":"control_response","response":{"subtype":"success","request_id":initialize["request_id"],"response":{}}})
    } else {
        json!({"id":initialize["id"],"result":{"protocolVersion":1}})
    };
    protocol.ingest(ready).unwrap();
    let start = protocol.start("D:/project").unwrap();
    if let Some(request) = start.outbound.first() {
        protocol
            .ingest(json!({"id":request["id"],"result":{"sessionId":"root"}}))
            .unwrap();
    }
    protocol.prompt("Do actual work").unwrap();
    protocol
}

fn instructions(events: &[NativeEvent]) -> Vec<(&str, &str)> {
    events
        .iter()
        .filter_map(|event| match event {
            NativeEvent::ChildSessionUpdate { update, .. }
                if !update.instruction_source_id.is_empty() =>
            {
                Some((
                    update.instruction_source_id.as_str(),
                    update.instruction.as_str(),
                ))
            }
            _ => None,
        })
        .collect()
}

fn acp_child(update: Value) -> Value {
    json!({"method":"opencode/session/child_update","params":{"rootSessionId":"root","childSessionId":"child","parentSessionId":"root","title":"Reviewer","type":"update","update":update}})
}

#[test]
fn claude_user_messages_preserve_initial_prompt_and_followups_with_distinct_sources() {
    let mut protocol = protocol(Backend::Claude);
    for (source, content, expected) in [
        ("initial", json!("检查保存链路。"), "检查保存链路。"),
        (
            "followup",
            json!([{"type":"text","text":"补充检查。"},{"type":"image","text":"不是任务正文"},{"type":"text","text":"包含异常情况。"}]),
            "补充检查。\n包含异常情况。",
        ),
        (
            "repeat",
            json!([{"type":"text","text":"补充检查。\n包含异常情况。"}]),
            "补充检查。\n包含异常情况。",
        ),
    ] {
        let output = protocol
            .ingest(json!({"type":"user","parent_tool_use_id":"dispatch","message":{"id":source,"content":content}}))
            .unwrap();
        assert_eq!(instructions(&output.events), vec![(source, expected)]);
        assert!(output.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch")));
    }
}

#[test]
fn claude_parent_prompt_echo_does_not_hide_later_identical_user_messages() {
    let mut protocol = protocol(Backend::Claude);
    protocol.ingest(json!({"type":"assistant","message":{"id":"parent","content":[{"type":"tool_use","id":"dispatch","name":"Agent","input":{"prompt":"Inspect the parser.","description":"Reviewer"}}]}})).unwrap();
    for (source, echoed) in [
        ("first-echo", true),
        ("first-echo", true),
        ("later-input", false),
    ] {
        let output = protocol
            .ingest(json!({"type":"user","parent_tool_use_id":"dispatch","uuid":source,"message":{"content":[{"type":"text","text":"Inspect the parser."}]}}))
            .unwrap();
        if echoed {
            assert!(instructions(&output.events).is_empty());
        } else {
            assert_eq!(
                instructions(&output.events),
                vec![(source, "Inspect the parser.")]
            );
        }
    }
}

#[test]
fn claude_mixed_user_content_keeps_tool_result_and_plain_instruction_separate() {
    let mut protocol = protocol(Backend::Claude);
    let output = protocol
        .ingest(json!({"type":"user","agent_id":"child","uuid":"followup","message":{"content":[{"type":"text","text":"Continue the review."},{"type":"tool_result","tool_use_id":"read","content":"File contents"}]}}))
        .unwrap();
    assert_eq!(
        instructions(&output.events),
        vec![("followup", "Continue the review.")]
    );
    assert!(output.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. } if update.events.iter().any(|event| matches!(event, NativeEvent::ToolUpdate { call_id, .. } if call_id == "read")))));
    assert!(
        output
            .events
            .iter()
            .all(|event| matches!(event, NativeEvent::ChildSessionUpdate { .. }))
    );
}

#[test]
fn acp_child_metadata_prompt_and_streamed_user_messages_survive_both_backends() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut protocol = protocol(backend);
        let started = protocol
            .ingest(json!({"method":"opencode/session/child_update","params":{"rootSessionId":"root","childSessionId":"child","parentSessionId":"root","type":"status","status":"created","prompt":"检查保存链路。"}}))
            .unwrap();
        assert_eq!(
            instructions(&started.events),
            vec![("initial-instruction", "检查保存链路。")]
        );
        for text in ["检查", "保存链路。"] {
            let output = protocol
                .ingest(acp_child(json!({"sessionUpdate":"user_message_chunk","messageId":"initial-echo","content":{"type":"text","text":text}})))
                .unwrap();
            assert!(instructions(&output.events).is_empty());
        }
        let answer = protocol
            .ingest(acp_child(json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"已检查。"}})))
            .unwrap();
        assert!(instructions(&answer.events).is_empty());
        for text in ["补充检查。", "包含异常情况。"] {
            protocol
                .ingest(acp_child(json!({"sessionUpdate":"user_message_chunk","messageId":"followup","content":{"type":"text","text":text}})))
                .unwrap();
        }
        let output = protocol
            .ingest(acp_child(json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"已补充。"}})))
            .unwrap();
        assert_eq!(
            instructions(&output.events),
            vec![("followup", "补充检查。包含异常情况。")]
        );
        let prompt_index = output.events.iter().position(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. } if update.instruction_source_id == "followup")).unwrap();
        let answer_index = output.events.iter().position(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. } if update.events.iter().any(|event| matches!(event, NativeEvent::TextDelta { text, .. } if text == "已补充。")))).unwrap();
        assert!(prompt_index < answer_index);
    }
}

#[test]
fn acp_child_input_chunks_without_ids_are_complete_and_distinct_between_turns() {
    let mut protocol = protocol(Backend::OpenCode);
    for expected_source in ["native-user-1", "native-user-2"] {
        for text in ["检查", "中文任务。"] {
            protocol
                .ingest(acp_child(json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":text}})))
                .unwrap();
        }
        let output = protocol
            .ingest(acp_child(json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Reviewing."}})))
            .unwrap();
        assert_eq!(
            instructions(&output.events),
            vec![(expected_source, "检查中文任务。")]
        );
    }
}

#[test]
fn acp_metadata_scoped_input_flushes_before_completion_and_ignores_foreign_sessions() {
    let mut protocol = protocol(Backend::OpenCode);
    let input = |session, parent, text| json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":text},"_meta":{"opencode/child-session":{"id":session,"parentID":parent}}}}});
    assert!(
        protocol
            .ingest(input("foreign", "other-root", "Do not consume."))
            .unwrap()
            .events
            .is_empty()
    );
    protocol
        .ingest(input("child", "root", "Complete task."))
        .unwrap();
    let output = protocol
        .ingest(json!({"method":"opencode/session/child_update","params":{"rootSessionId":"root","childSessionId":"child","parentSessionId":"root","type":"status","status":"completed"}}))
        .unwrap();
    assert_eq!(
        instructions(&output.events),
        vec![("native-user-1", "Complete task.")]
    );
    assert!(
        matches!(output.events.last().unwrap(), NativeEvent::ChildSessionUpdate { update, .. } if update.status.as_deref() == Some("completed"))
    );
}
