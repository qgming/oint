use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, ProtocolOutput, TurnStatus};
use serde_json::{Value, json};

fn session(backend: Backend) -> (Protocol, Value, Value) {
    let mut native = Protocol::new(
        backend,
        ProtocolOptions {
            restricted: false,
            ..ProtocolOptions::default()
        },
    );
    let initialize = native.initialize().unwrap().outbound.remove(0);
    native
        .ingest(json!({
            "id":initialize["id"],
            "result":{"protocolVersion":1}
        }))
        .unwrap();
    let start = native.start("D:/project").unwrap().outbound.remove(0);
    native
        .ingest(json!({
            "id":start["id"],
            "result":{"sessionId":"root"}
        }))
        .unwrap();
    let prompt = native
        .prompt("Continue the task.")
        .unwrap()
        .outbound
        .remove(0);
    (native, initialize, prompt["id"].clone())
}

fn update(native: &mut Protocol, update: Value) -> (String, String, Option<String>, bool) {
    let ProtocolOutput { mut events, .. } = native
        .ingest(json!({
            "method":"session/update",
            "params":{"sessionId":"root","update":update}
        }))
        .unwrap();
    assert_eq!(events.len(), 1, "summary must remain on its tool card");
    match events.remove(0) {
        NativeEvent::ToolUpdate {
            call_id,
            name,
            status,
            output,
            append_output,
            ..
        } => {
            assert_eq!(name.as_deref(), Some("context_compaction"));
            (call_id, status, output, append_output)
        }
        event => panic!("expected compaction tool, received {event:?}"),
    }
}

#[test]
fn acp_negotiates_compaction_and_retains_the_actual_completed_result() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let (mut native, initialize, prompt_id) = session(backend);
        assert_eq!(
            initialize.pointer("/params/clientCapabilities/session/compaction"),
            Some(&json!({})),
            "{backend:?} must opt in before an ACP agent may send compaction notifications"
        );
        let started = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-1",
                "status":"in_progress"
            }),
        );
        assert_eq!(started.1, "running");
        assert_eq!(started.2, None);
        let streamed = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_summary_chunk",
                "compactionId":"compact-1",
                "content":{"type":"text","text":"Draft summary."}
            }),
        );
        assert_eq!(streamed.0, started.0);
        assert_eq!(streamed.2.as_deref(), Some("Draft summary."));
        assert!(streamed.3);
        let completed = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-1",
                "status":"completed",
                "summary":[
                    {"type":"text","text":"## Retained context\n\n"},
                    {"type":"text","text":"User requested the verified fix."}
                ]
            }),
        );
        assert_eq!(completed.0, started.0);
        assert_eq!(completed.1, "completed");
        assert_eq!(
            completed.2.as_deref(),
            Some("## Retained context\n\nUser requested the verified fix.")
        );
        assert!(!completed.3, "the authoritative summary replaces its draft");
        let settled = native
            .ingest(json!({"id":prompt_id,"result":{"stopReason":"end_turn"}}))
            .unwrap();
        assert!(matches!(
            settled.events.as_slice(),
            [NativeEvent::TurnCompleted {
                status: TurnStatus::Completed,
                ..
            }]
        ));
    }
}

#[test]
fn acp_terminal_null_summary_preserves_streamed_chunks_and_accepts_post_turn_updates() {
    let (mut native, _initialize, prompt_id) = session(Backend::OpenCode);
    let started = update(
        &mut native,
        json!({
            "sessionUpdate":"compaction_update",
            "compactionId":"compact-null",
            "status":"in_progress"
        }),
    );
    assert_eq!(started.1, "running");
    let chunk = update(
        &mut native,
        json!({
            "sessionUpdate":"compaction_summary_chunk",
            "compactionId":"compact-null",
            "content":{"type":"text","text":"Streamed summary body."}
        }),
    );
    assert!(chunk.3);
    let terminal = native
        .ingest(json!({
            "method":"session/update",
            "params":{"sessionId":"root","update":{
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-null",
                "status":"completed",
                "summary":null
            }}
        }))
        .unwrap();
    let (status, output, meta) = terminal
        .events
        .iter()
        .find_map(|event| match event {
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
        })
        .expect("terminal compaction event");
    assert_eq!(status, "completed");
    assert_eq!(
        output, None,
        "null terminal summary must not wipe streamed chunks"
    );
    let meta: serde_json::Value = serde_json::from_str(meta.as_deref().unwrap()).unwrap();
    assert_eq!(meta["kind"], "compaction");
    assert_eq!(meta["hasSummary"], true);

    // Finish turn, then receive a post-turn compaction update
    let _ = native
        .ingest(json!({"id":prompt_id,"result":{"stopReason":"end_turn"}}))
        .unwrap();
    let post_turn = update(
        &mut native,
        json!({
            "sessionUpdate":"compaction_update",
            "compactionId":"compact-after-turn",
            "status":"completed",
            "summary":[{"type":"text","text":"Post-turn ACP summary."}]
        }),
    );
    assert_eq!(post_turn.1, "completed");
    assert_eq!(post_turn.2.as_deref(), Some("Post-turn ACP summary."));
}

#[test]
fn acp_completed_summary_can_arrive_without_a_start_notification() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let (mut native, _, _) = session(backend);
        let completed = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-completed-only",
                "status":"completed",
                "summary":[{"type":"text","text":"The actual retained context."}]
            }),
        );
        assert_eq!(completed.0, "context-compaction:compact-completed-only");
        assert_eq!(completed.1, "completed");
        assert_eq!(completed.2.as_deref(), Some("The actual retained context."));
        assert!(!completed.3);
    }
}

#[test]
fn acp_status_only_compaction_does_not_fabricate_a_summary() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let (mut native, _, _) = session(backend);
        let started = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-status-only",
                "status":"in_progress"
            }),
        );
        let completed = update(
            &mut native,
            json!({
                "sessionUpdate":"compaction_update",
                "compactionId":"compact-status-only",
                "status":"completed"
            }),
        );
        assert_eq!(completed.0, started.0);
        assert_eq!(completed.1, "completed");
        assert_eq!(completed.2, None);
        assert!(!completed.3);
    }
}

#[test]
fn acp_output_limit_stop_reasons_are_interrupted_and_do_not_leak_into_next_turn() {
    for stop_reason in ["length", "max_tokens", "max_output_tokens", "incomplete"] {
        let (mut native, _, prompt_id) = session(Backend::OpenCode);
        let interrupted = native
            .ingest(json!({
                "id":prompt_id,
                "result":{"stopReason":stop_reason}
            }))
            .unwrap();
        assert!(
            matches!(
                interrupted.events.as_slice(),
                [NativeEvent::TurnCompleted {
                    status: TurnStatus::Interrupted,
                    detail: Some(detail),
                }] if detail.contains("max_output_tokens") && detail.contains(stop_reason)
            ),
            "unexpected result for {stop_reason}: {:?}",
            interrupted.events
        );

        let next_prompt = native.prompt("Continue").unwrap().outbound.remove(0);
        let completed = native
            .ingest(json!({
                "id":next_prompt["id"],
                "result":{"stopReason":"end_turn"}
            }))
            .unwrap();
        assert!(matches!(
            completed.events.as_slice(),
            [NativeEvent::TurnCompleted {
                status: TurnStatus::Completed,
                detail: Some(detail),
            }] if detail == "end_turn"
        ));
    }
}
