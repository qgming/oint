use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, ProtocolOutput};
use serde_json::json;

fn protocol() -> Protocol {
    let mut native = Protocol::new(
        Backend::Pi,
        ProtocolOptions {
            restricted: false,
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    native
        .ingest(json!({
            "type":"response", "command":"get_state", "id":init["id"],
            "success":true, "data":{"sessionId":"pi-root"}
        }))
        .unwrap();
    native.start("D:/project").unwrap();
    native.prompt("Continue the task.").unwrap();
    native
}

fn tool(output: ProtocolOutput) -> (String, String, Option<String>, bool) {
    assert!(output.outbound.is_empty());
    assert_eq!(output.events.len(), 1);
    match output.events.into_iter().next().unwrap() {
        NativeEvent::ToolUpdate {
            call_id,
            name,
            input,
            output,
            status,
            append_output,
            ..
        } => {
            assert_eq!(name.as_deref(), Some("context_compaction"));
            assert_eq!(input, None);
            (call_id, status, output, append_output)
        }
        event => panic!("expected a compaction tool update, got {event:?}"),
    }
}

#[test]
fn pi_compaction_results_keep_full_markdown_for_manual_threshold_and_overflow() {
    // Current Pi: AgentSessionEvent in agent-session.ts, documented in json.md.
    // Legacy Pi v0.60.0: auto_compaction_start/end have the same result shape.
    let summary = format!(
        "# 保留上下文🙂\n\n{}\n\n```rust\nlet next = \"继续\";\n```\n",
        "历史决策与后续任务。\n".repeat(20_000)
    );
    for (start, end, reasons) in [
        (
            "compaction_start",
            "compaction_end",
            vec!["manual", "threshold", "overflow"],
        ),
        (
            "auto_compaction_start",
            "auto_compaction_end",
            vec!["threshold", "overflow"],
        ),
    ] {
        let mut native = protocol();
        let mut identities = Vec::new();
        for reason in reasons {
            let started = tool(
                native
                    .ingest(json!({"type":start,"reason":reason}))
                    .unwrap(),
            );
            assert_eq!(started.1, "running");
            assert_eq!(started.2, None);
            let completed = tool(native.ingest(json!({
                "type":end, "reason":reason, "aborted":false, "willRetry":reason == "overflow",
                "result":{
                    "summary":summary, "firstKeptEntryId":"entry-1", "tokensBefore":150000,
                    "estimatedTokensAfter":32000, "details":{"readFiles":["src/main.rs"]}
                }
            })).unwrap());
            assert_eq!(completed.0, started.0);
            assert_eq!(completed.1, "completed");
            assert_eq!(completed.2.as_deref(), Some(summary.as_str()));
            assert!(!completed.3);
            assert!(!identities.contains(&completed.0));
            identities.push(completed.0);
        }
    }
}

#[test]
fn pi_compaction_errors_cancellation_and_missing_summaries_are_not_invented() {
    let error = format!("Compaction failed:\n{}", "失败详情🙂\n".repeat(5000));
    for (start, end) in [
        ("compaction_start", "compaction_end"),
        ("auto_compaction_start", "auto_compaction_end"),
    ] {
        let mut native = protocol();
        for (fields, expected_status, expected_output) in [
            (
                json!({"aborted":true, "willRetry":false}),
                "cancelled",
                None,
            ),
            (
                json!({"aborted":false, "willRetry":false, "errorMessage":error}),
                "error",
                Some(error.as_str()),
            ),
            (json!({"aborted":false, "willRetry":false}), "error", None),
            (
                json!({"aborted":false, "result":{"tokensBefore":150000}}),
                "completed",
                None,
            ),
            (
                json!({"aborted":false, "result":{"summary":""}}),
                "completed",
                Some(""),
            ),
        ] {
            let started = tool(
                native
                    .ingest(json!({"type":start, "reason":"threshold"}))
                    .unwrap(),
            );
            let mut event = fields;
            event["type"] = json!(end);
            let completed = tool(native.ingest(event).unwrap());
            assert_eq!(completed.0, started.0);
            assert_eq!(completed.1, expected_status);
            assert_eq!(completed.2.as_deref(), expected_output);
            assert!(!completed.3);
        }
    }
}

#[test]
fn pi_overflow_failure_without_a_start_preserves_the_reported_result() {
    for end in ["compaction_end", "auto_compaction_end"] {
        let mut native = protocol();
        let completed = tool(native.ingest(json!({
            "type":end, "reason":"overflow", "aborted":false, "willRetry":false,
            "errorMessage":"Context overflow recovery failed after one compact-and-retry attempt."
        })).unwrap());
        assert!(!completed.0.is_empty());
        assert_eq!(completed.1, "error");
        assert_eq!(
            completed.2.as_deref(),
            Some("Context overflow recovery failed after one compact-and-retry attempt.")
        );
    }
}

#[test]
fn pi_compaction_events_outside_a_prompt_do_not_create_unowned_tools() {
    let mut native = protocol();
    native
        .ingest(json!({"type":"agent_settled", "aborted":false}))
        .unwrap();
    for event in [
        json!({"type":"compaction_start","reason":"manual"}),
        json!({"type":"auto_compaction_start","reason":"threshold"}),
        json!({"type":"compaction_end","result":{"summary":"unowned"},"aborted":false}),
        json!({"type":"auto_compaction_end","result":{"summary":"unowned"},"aborted":false}),
    ] {
        assert!(native.ingest(event).unwrap().events.is_empty());
    }
}
