use super::*;
use serde_json::json;

fn transports(payload: &Value) -> Vec<Value> {
    let text = payload.to_string();
    vec![
        payload.clone(),
        json!([{"type": "text", "text": text}]),
        json!({"content": [{"type": "text", "text": text}], "isError": false}),
        json!({"tool_use_result": payload}),
        json!({"content": [
            {"type": "image", "data": "ignored"},
            {"type": "text", "text": "human-readable preamble"},
            {"type": "text", "text": text}
        ]}),
        json!({"content": [{"type": "content", "text": "", "content": {"type": "text", "text": text}}]}),
        json!(
            json!({"tool_use_result": {"content": [{"type": "text", "text": text}]}}).to_string()
        ),
    ]
}

#[test]
fn canonical_managed_names_accept_cli_prefixes_without_matching_other_tools() {
    for name in [
        "oint_delegate",
        "mcp__oint__oint_delegate",
        "functions.oint_delegate",
        "oint / oint_delegate",
        "  oint / OINT_DELEGATE  ",
        "oint:oint_delegate",
    ] {
        assert_eq!(canonical_managed_tool_name(name), Some("oint_delegate"));
    }
    for name in ["delegate", "oint_delegate_extra", "not_oint_delegate"] {
        assert_eq!(canonical_managed_tool_name(name), None);
    }
}

#[test]
fn managed_json_payloads_unwrap_all_cli_result_transports() {
    let payload = json!({"childSessionId": "child-1", "status": "completed", "result": "检查完成"});
    for transport in transports(&payload) {
        assert_eq!(
            parse_tool_json_payload(Some(&transport.to_string())),
            payload
        );
    }
    let unchanged = json!({"content": [{"type": "text", "text": "not JSON"}], "isError": true});
    assert_eq!(
        parse_tool_json_payload(Some(&unchanged.to_string())),
        unchanged
    );
    let with_primitive_preamble = json!({"content": [
        {"type": "text", "text": "42"},
        {"type": "text", "text": "true"},
        {"type": "text", "text": "null"},
        {"type": "content", "text": "   ", "content": {"type": "text", "text": payload.to_string()}}
    ]});
    assert_eq!(
        parse_tool_json_payload(Some(&with_primitive_preamble.to_string())),
        payload
    );
    let with_text_result_and_content = json!({
        "tool_use_result": "plain summary",
        "content": [{"type": "text", "text": payload.to_string()}]
    });
    assert_eq!(
        parse_tool_json_payload(Some(&with_text_result_and_content.to_string())),
        payload
    );
    assert_eq!(parse_tool_json_payload(Some("plain text")), Value::Null);
    assert_eq!(parse_tool_json_payload(Some("123")), Value::Null);
}

#[test]
fn managed_json_payloads_bound_bytes_and_wrapper_depth() {
    let oversized = " ".repeat(MAX_TOOL_JSON_BYTES + 1);
    assert_eq!(parse_tool_json_payload(Some(&oversized)), Value::Null);
    let payload = json!({"childSessionId": "child-1"});
    let mut wrapped = payload.clone();
    for _ in 0..MAX_TOOL_JSON_WRAPPERS {
        wrapped = json!({"tool_use_result": wrapped});
    }
    assert_eq!(parse_tool_json_payload(Some(&wrapped.to_string())), payload);
    wrapped = json!({"tool_use_result": wrapped});
    assert_ne!(parse_tool_json_payload(Some(&wrapped.to_string())), payload);
}

#[test]
fn managed_receipt_facts_are_persistable_across_cli_result_transports() {
    let receipt = json!({"taskId": "task-1", "childSessionId": "child-1", "status": "completed", "result": "检查完成"});
    for name in [
        "oint_delegate",
        "mcp__oint__oint_delegate",
        "oint / oint_delegate",
    ] {
        for output in transports(&receipt) {
            let mut calls = HashMap::new();
            let meta = synthesize_managed_tool_meta(
                &mut calls,
                "call-1",
                Some(name),
                Some(r#"{"action":"wait","taskId":"task-1"}"#),
                Some(&output.to_string()),
                "completed",
            )
            .unwrap();
            let meta: Value = serde_json::from_str(&meta).unwrap();
            assert_eq!(meta["kind"], "agent");
            assert_eq!(meta["action"], "received");
            assert_eq!(meta["source"], "managed_delegate");
            assert_eq!(meta["childSessionId"], "child-1");
            assert_eq!(meta["resultPreview"], "检查完成");
            assert_eq!(meta["callId"], "call-1");
        }
    }
}

#[test]
fn managed_input_facts_survive_split_updates_and_terminal_updates_clear_them() {
    let mut calls = HashMap::new();
    let running = synthesize_managed_tool_meta(
        &mut calls,
        "call-1",
        Some("oint / oint_delegate"),
        Some(r#"{"action":"delegate","task":"检查协议"}"#),
        None,
        "running",
    )
    .unwrap();
    let running: Value = serde_json::from_str(&running).unwrap();
    assert_eq!(running["taskPreview"], "检查协议");
    assert_eq!(calls.len(), 1);
    let terminal = synthesize_managed_tool_meta(
        &mut calls,
        "call-1",
        None,
        None,
        Some(r#"[{"type":"text","text":"{\"childSessionId\":\"child-1\",\"result\":\"检查完成\"}"}]"#),
        "completed",
    )
    .unwrap();
    let terminal: Value = serde_json::from_str(&terminal).unwrap();
    assert_eq!(terminal["action"], "dispatch");
    assert_eq!(terminal["taskPreview"], "检查协议");
    assert_eq!(terminal["resultPreview"], "检查完成");
    assert_eq!(terminal["childSessionId"], "child-1");
    assert!(calls.is_empty());
}

#[test]
fn managed_input_fact_cache_remains_bounded_and_failed_updates_clear_it() {
    let mut calls = HashMap::new();
    for index in 0..70 {
        synthesize_managed_tool_meta(
            &mut calls,
            &format!("call-{index}"),
            Some("oint_delegate"),
            Some(r#"{"action":"delegate","task":"检查协议"}"#),
            None,
            "running",
        );
        assert!(calls.len() <= 64);
    }
    let call_id = calls.keys().next().unwrap().clone();
    synthesize_managed_tool_meta(&mut calls, &call_id, None, None, None, "failed");
    assert!(!calls.contains_key(&call_id));
}

#[test]
fn board_receipt_facts_use_the_same_transport_normalization() {
    let receipt = json!({"latestSeq": 9, "posts": [{"seq": 9, "authorName": "reviewer", "text": "检查完成"}]});
    for output in transports(&receipt) {
        let mut calls = HashMap::new();
        let meta = synthesize_managed_tool_meta(
            &mut calls,
            "call-1",
            Some("oint / oint_board_read"),
            Some(r#"{"channel":"review"}"#),
            Some(&output.to_string()),
            "completed",
        )
        .unwrap();
        let meta: Value = serde_json::from_str(&meta).unwrap();
        assert_eq!(meta["action"], "received");
        assert_eq!(meta["source"], "managed_swarm");
        assert_eq!(meta["channel"], "review");
        assert_eq!(meta["postCount"], 1);
        assert_eq!(meta["latestSeq"], 9);
        assert_eq!(meta["resultPreview"], "#9 [reviewer] 检查完成");
    }
}
