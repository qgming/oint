use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, TurnStatus, bridge::BridgeConfig};
use serde_json::json;

fn protocol() -> Protocol {
    let mut native = Protocol::new(
        Backend::Codex,
        ProtocolOptions {
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    native.ingest(json!({"id":init["id"],"result":{}})).unwrap();
    let start = native.start("D:/project").unwrap();
    native
        .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
        .unwrap();
    native.prompt("Continue the task.").unwrap();
    native
}

fn protocol_with_bridge() -> Protocol {
    let mut native = Protocol::new(
        Backend::Codex,
        ProtocolOptions {
            native_cli_version: Some("1.0".into()),
            bridge: Some(BridgeConfig {
                endpoint: "http://127.0.0.1:1".into(),
                token: "test-token".into(),
            }),
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    native.ingest(json!({"id":init["id"],"result":{}})).unwrap();
    let start = native.start("D:/project").unwrap();
    native
        .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
        .unwrap();
    native.prompt("Continue the task.").unwrap();
    native
}

fn compaction(output: oint_cli::ProtocolOutput) -> Vec<(String, String, Option<String>, bool)> {
    output
        .events
        .into_iter()
        .filter_map(|event| match event {
            NativeEvent::ToolUpdate {
                call_id,
                name,
                status,
                output,
                append_output,
                ..
            } if name.as_deref() == Some("context_compaction") => {
                Some((call_id, status, output, append_output))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn codex_raw_assistant_summary_is_attached_to_the_active_compaction() {
    let mut native = protocol();
    let started = compaction(native.ingest(json!({
        "method":"item/started","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-1"}}
    })).unwrap());
    assert_eq!(
        started[0],
        (
            "context-compaction:compact-1".into(),
            "running".into(),
            None,
            false
        )
    );
    let summary = compaction(native.ingest(json!({
        "method":"rawResponseItem/completed","params":{"threadId":"root","item":{
            "type":"assistant_message","role":"assistant","content":[{"type":"output_text","text":"## Retained context\n\nVerified state."}]
        }}
    })).unwrap());
    assert_eq!(
        summary[0].2.as_deref(),
        Some("## Retained context\n\nVerified state.")
    );
    assert!(!summary[0].3);
    let completed = compaction(native.ingest(json!({
        "method":"item/completed","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-1"}}
    })).unwrap());
    assert_eq!(completed[0].1, "completed");
    assert_eq!(completed[0].2, None);
}

#[test]
fn codex_explicit_completed_summary_is_preserved_and_unrelated_raw_text_is_ignored() {
    let mut native = protocol();
    let ordinary = native.ingest(json!({
        "method":"rawResponseItem/completed","params":{"item":{"type":"assistant_message","role":"assistant","text":"final reply"}}
    })).unwrap();
    assert!(ordinary.events.is_empty());
    let completed = compaction(native.ingest(json!({
        "method":"item/completed","params":{"threadId":"root","item":{
            "type":"contextCompaction","id":"compact-2","summary":"Retained context from Codex."
        }}
    })).unwrap());
    assert_eq!(completed[0].1, "completed");
    assert_eq!(
        completed[0].2.as_deref(),
        Some("Retained context from Codex.")
    );
}

#[test]
fn codex_raw_compaction_type_item_and_post_turn_compaction_preserve_summary_and_meta() {
    let mut native = protocol();
    let _ = native
        .ingest(json!({
            "method":"item/started","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-3"}}
        }))
        .unwrap();
    let summary_output = native
        .ingest(json!({
            "method":"rawResponseItem/completed","params":{"threadId":"root","item":{
                "type":"compaction","summary":"## Compaction\nRetained non-assistant summary."
            }}
        }))
        .unwrap();
    let summary_events = compaction(summary_output);
    assert_eq!(summary_events.len(), 1);
    assert_eq!(
        summary_events[0].2.as_deref(),
        Some("## Compaction\nRetained non-assistant summary.")
    );

    let completed = native
        .ingest(json!({
            "method":"item/completed","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-3"}}
        }))
        .unwrap();
    let completed_meta = completed.events.iter().find_map(|event| match event {
        NativeEvent::ToolUpdate {
            name,
            status,
            output,
            meta,
            ..
        } if name.as_deref() == Some("context_compaction") => {
            Some((status.clone(), output.clone(), meta.clone()))
        }
        _ => None,
    });
    let (status, output, meta) = completed_meta.expect("compaction completion");
    assert_eq!(status, "completed");
    assert_eq!(output, None);
    let meta: serde_json::Value = serde_json::from_str(meta.as_deref().unwrap()).unwrap();
    assert_eq!(meta["kind"], "compaction");
    assert_eq!(meta["hasSummary"], true);

    // Finish turn, then receive a post-turn compaction completion
    let _ = native
        .ingest(json!({"method":"turn/completed","params":{"turn":{"status":"completed"}}}))
        .unwrap();
    let post_turn = compaction(
        native
            .ingest(json!({
                "method":"item/completed","params":{"threadId":"root","item":{
                    "type":"contextCompaction","id":"compact-post","summary":"Post-turn summary."
                }}
            }))
            .unwrap(),
    );
    assert_eq!(post_turn.len(), 1);
    assert_eq!(post_turn[0].1, "completed");
    assert_eq!(post_turn[0].2.as_deref(), Some("Post-turn summary."));
}

#[test]
fn codex_incomplete_turn_surfaces_structured_output_limit_reason() {
    let mut native = protocol();
    let output = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {
                "turn": {
                    "status": "incomplete",
                    "incomplete_details": {"reason": "max_output_tokens"}
                }
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Interrupted,
            detail: Some(detail),
        } if detail.contains("max_output_tokens")
    )));
}

#[test]
fn codex_output_limit_failed_turn_is_interrupted_and_preserves_failure_reason() {
    let turn = json!({
        "status": "failed",
        "error": {"message": "Incomplete response returned"},
        "incompleteDetails": {"reason": "max_output_tokens"}
    });

    let mut native = protocol();
    let output = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {"turn": turn}
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Interrupted,
            detail: Some(detail),
        } if detail.contains("Incomplete response returned") && detail.contains("max_output_tokens")
    )));
}

#[test]
fn codex_other_failed_turns_remain_errors() {
    let mut native = protocol();
    let output = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {
                "turn": {
                    "status": "failed",
                    "error": {"message": "Provider unavailable", "reason": "rate_limit"}
                }
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Error,
            detail: Some(detail),
        } if detail.contains("Provider unavailable")
    )));
}

#[test]
fn codex_completed_turn_with_incomplete_reason_is_not_reported_as_completed() {
    let mut native = protocol();
    let output = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {
                "turn": {
                    "status": "completed",
                    "error": {"incomplete_details": {"reason": "max_output_tokens"}}
                }
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Interrupted,
            detail: Some(detail),
        } if detail.contains("max_output_tokens")
    )));
}

#[test]
fn codex_output_limit_reason_survives_top_level_and_null_metadata() {
    for turn in [
        json!({
            "status": "completed",
            "reason": "max_output_tokens"
        }),
        json!({
            "status": "completed",
            "incomplete_details": null,
            "error": {"incompleteDetails": {"reason": "max_output_tokens"}}
        }),
        json!({
            "status": "completed",
            "incomplete_details": {},
            "incompleteDetails": {"reason": "max_output_tokens"}
        }),
        json!({
            "status": "completed",
            "error": {"message": "Incomplete response returned, reason: max_output_tokens"}
        }),
    ] {
        let mut native = protocol();
        let output = native
            .ingest(json!({
                "method": "turn/completed",
                "params": {"turn": turn}
            }))
            .unwrap();

        assert!(
            output.events.iter().any(|event| matches!(
                event,
                NativeEvent::TurnCompleted {
                    status: TurnStatus::Interrupted,
                    detail: Some(detail),
                } if detail.contains("max_output_tokens")
            )),
            "{turn}"
        );
    }
}

#[test]
fn codex_completed_turn_with_message_only_output_limit_reason_is_interrupted() {
    let mut native = protocol();
    let output = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {
                "turn": {
                    "status": "completed",
                    "error": {"message": "Incomplete response returned, reason: max_output_tokens"}
                }
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Interrupted,
            detail: Some(detail),
        } if detail.contains("max_output_tokens")
    )));
}

#[test]
fn codex_output_limit_keeps_partial_text_and_accepts_a_host_augmented_continuation() {
    let mut native = protocol_with_bridge();
    let partial = native
        .ingest(json!({
            "method": "item/agentMessage/delta",
            "params": {"itemId": "partial", "delta": "Completed the first step."}
        }))
        .unwrap();
    assert!(partial.events.iter().any(|event| matches!(
        event,
        NativeEvent::TextDelta { text, .. } if text == "Completed the first step."
    )));
    let finished = native
        .ingest(json!({
            "method": "turn/completed",
            "params": {"turn": {
                "status": "incomplete",
                "incomplete_details": {"reason": "max_output_tokens"}
            }}
        }))
        .unwrap();
    assert!(finished.outbound.is_empty());

    let continuation = native
        .prompt("Continue from the completed first step.")
        .unwrap();
    assert_eq!(continuation.outbound[0]["method"], "turn/start");
    assert_eq!(continuation.outbound[0]["params"]["threadId"], "root");
    assert_eq!(
        continuation.outbound[0]["params"]["input"][0]["text"],
        "Continue from the completed first step."
    );
}

#[test]
fn codex_dynamic_oint_tools_request_is_forwarded_to_the_host() {
    let mut native = protocol_with_bridge();
    let turn_id = native.turn_id().map(str::to_owned);
    let output = native
        .ingest(json!({
            "id": "dynamic-call-1",
            "method": "item/tool/call",
            "params": {
                "threadId": "root",
                "turnId": turn_id,
                "tool": "oint_tools",
                "arguments": {
                    "op": "call",
                    "tool": "oint_code_index",
                    "input": {"action": "explore", "query": "runtime"}
                }
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::HostToolRequested {
            name,
            input,
            ..
        } if name == "oint_tools"
            && input["op"] == "call"
            && input["tool"] == "oint_code_index"
            && input["input"]["action"] == "explore"
    )));
}

#[test]
fn codex_oint_skills_request_is_forwarded_to_the_host() {
    let mut native = protocol_with_bridge();
    let turn_id = native.turn_id().map(str::to_owned);
    let output = native
        .ingest(json!({
            "id": "skill-call-1",
            "method": "item/tool/call",
            "params": {
                "threadId": "root",
                "turnId": turn_id,
                "tool": "oint_skills",
                "arguments": {"action": "list"}
            }
        }))
        .unwrap();

    assert!(output.events.iter().any(|event| matches!(
        event,
        NativeEvent::HostToolRequested { name, input, .. }
            if name == "oint_skills" && input["action"] == "list"
    )));
}
