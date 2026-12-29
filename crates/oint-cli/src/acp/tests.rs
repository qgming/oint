use super::*;

fn protocol(backend: Backend) -> Protocol {
    let mut protocol = Protocol::new(
        backend,
        ProtocolOptions {
            gate_verified: true,
            ..ProtocolOptions::default()
        },
    );
    let init = protocol.initialize().unwrap().outbound.remove(0);
    protocol
        .ingest(json!({"id": init["id"], "result": {"agentCapabilities": {}}}))
        .unwrap();
    let start = protocol
        .start(std::env::temp_dir().to_str().unwrap())
        .unwrap()
        .outbound
        .remove(0);
    protocol
        .ingest(json!({"id": start["id"], "result": {"sessionId": "main"}}))
        .unwrap();
    protocol
}

fn update(protocol: &mut Protocol, session: Value, update: Value) -> Vec<NativeEvent> {
    protocol
        .ingest(json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {"sessionId": session, "update": update}
        }))
        .unwrap()
        .events
}

fn pending_protocol(backend: Backend) -> (Protocol, Value) {
    let mut protocol = Protocol::new(
        backend,
        ProtocolOptions {
            gate_verified: true,
            ..ProtocolOptions::default()
        },
    );
    let init = protocol.initialize().unwrap().outbound.remove(0);
    protocol
        .ingest(json!({"id": init["id"], "result": {"agentCapabilities": {}}}))
        .unwrap();
    let start = protocol
        .start(std::env::temp_dir().to_str().unwrap())
        .unwrap()
        .outbound
        .remove(0);
    (protocol, start["id"].clone())
}

#[test]
fn context_can_change_without_a_turn_and_ignores_cumulative_usage() {
    let mut protocol = protocol(Backend::Omp);
    for used in [53_000, 6_000, 0] {
        let events = update(
            &mut protocol,
            json!("main"),
            json!({
                "sessionUpdate": "usage_update",
                "used": used,
                "size": 200_000,
                "cumulativeUsage": {"inputTokens": 410_000, "outputTokens": 70_000}
            }),
        );
        assert_eq!(
            events,
            [NativeEvent::TokenUsage {
                input_tokens: None,
                output_tokens: None,
                cached_read_tokens: None,
                cached_write_tokens: None,
                context_used: Some(used),
                context_size: Some(200_000),
                context_estimated: false,
                turn_total: false,
            }]
        );
    }
}

#[test]
fn antigravity_context_updates_use_standard_usage_update_fields() {
    let mut protocol = protocol(Backend::Antigravity);
    let events = update(
        &mut protocol,
        json!("main"),
        json!({
            "sessionUpdate": "usage_update",
            "used": 32_768,
            "size": 1_048_576
        }),
    );
    assert_eq!(
        events,
        [NativeEvent::TokenUsage {
            input_tokens: None,
            output_tokens: None,
            cached_read_tokens: None,
            cached_write_tokens: None,
            context_used: Some(32_768),
            context_size: Some(1_048_576),
            context_estimated: false,
            turn_total: false,
        }]
    );
}

#[test]
fn early_antigravity_context_update_survives_session_start_handshake() {
    let (mut protocol, start_id) = pending_protocol(Backend::Antigravity);
    let events = update(
        &mut protocol,
        json!("pending-session"),
        json!({
            "sessionUpdate": "usage_update",
            "used": 4_096,
            "size": 131_072
        }),
    );
    assert!(
        events.is_empty(),
        "pending usage must wait for session binding"
    );
    let started = protocol
        .ingest(json!({
            "jsonrpc": "2.0",
            "id": start_id,
            "result": {"sessionId": "pending-session"}
        }))
        .unwrap();
    assert!(started.events.iter().any(|event| matches!(
        event,
        NativeEvent::SessionStarted { session_id } if session_id == "pending-session"
    )));
    assert!(started.events.iter().any(|event| matches!(
        event,
        NativeEvent::TokenUsage {
            context_used: Some(4_096),
            context_size: Some(131_072),
            ..
        }
    )));
}

#[test]
fn early_usage_for_a_different_session_is_discarded_on_start_mismatch() {
    let (mut protocol, start_id) = pending_protocol(Backend::Antigravity);
    assert!(
        update(
            &mut protocol,
            json!("old-session"),
            json!({"sessionUpdate": "usage_update", "used": 4_096, "size": 131_072})
        )
        .is_empty()
    );
    let result = protocol.ingest(json!({
        "jsonrpc": "2.0",
        "id": start_id,
        "result": {"sessionId": "new-session"}
    }));
    assert!(matches!(
        result,
        Err(ProtocolError::Malformed("ACP pending session mismatch"))
    ));
}

#[test]
fn usage_updates_require_the_bound_acp_session() {
    let mut protocol = protocol(Backend::OpenCode);
    for session in [json!("other-session"), Value::Null] {
        for data in [
            json!({"sessionUpdate": "usage_update", "used": 53_000, "size": 200_000}),
            json!({"sessionUpdate": "token_usage", "usage": {"outputTokens": 8}}),
        ] {
            assert!(update(&mut protocol, session.clone(), data).is_empty());
        }
    }
}

#[test]
fn acp_reports_latest_per_call_usage_without_adding_included_fields() {
    let mut protocol = protocol(Backend::Antigravity);
    for output_tokens in [13, 30] {
        // ACP may report model calls between prompts.
        let events = update(
            &mut protocol,
            json!("main"),
            json!({
                "sessionUpdate": "token_usage",
                "usage": {
                    "totalTokens": 200 + output_tokens,
                    "inputTokens": 200,
                    "outputTokens": output_tokens,
                    "cachedReadTokens": 70,
                    "thoughtTokens": 10
                }
            }),
        );
        assert_eq!(
            events,
            [NativeEvent::TokenUsage {
                input_tokens: Some(200),
                output_tokens: Some(output_tokens),
                cached_read_tokens: Some(70),
                cached_write_tokens: None,
                context_used: None,
                context_size: None,
                context_estimated: false,
                turn_total: false,
            }]
        );
    }
}

#[test]
fn legacy_prompt_usage_fills_the_gap_only_for_turns_without_per_call_usage() {
    for (backend, thought) in [(Backend::Omp, None), (Backend::OpenCode, Some(40))] {
        let mut protocol = protocol(backend);
        for per_call in [true, false] {
            let prompt = protocol.prompt("test prompt").unwrap().outbound.remove(0);
            if per_call {
                let events = update(
                    &mut protocol,
                    json!("main"),
                    json!({
                        "sessionUpdate": "token_usage",
                        "usage": {"totalTokens": 5, "outputTokens": 5}
                    }),
                );
                assert!(matches!(
                    events.as_slice(),
                    [NativeEvent::TokenUsage {
                        turn_total: false,
                        ..
                    }]
                ));
            }
            let events = protocol
                .ingest(json!({
                    "jsonrpc": "2.0",
                    "id": prompt["id"],
                    "result": {"stopReason": "end_turn", "usage": {
                        "inputTokens": 150,
                        "outputTokens": 32,
                        "totalTokens": 252 + thought.unwrap_or_default(),
                        "cachedReadTokens": 70,
                        "thoughtTokens": thought
                    }}
                }))
                .unwrap()
                .events;
            let mut expected = Vec::new();
            if !per_call {
                expected.push(NativeEvent::TokenUsage {
                    input_tokens: Some(220),
                    output_tokens: Some(32 + thought.unwrap_or_default()),
                    cached_read_tokens: Some(70),
                    cached_write_tokens: None,
                    context_used: None,
                    context_size: None,
                    context_estimated: false,
                    turn_total: true,
                });
            }
            expected.push(NativeEvent::TurnCompleted {
                status: TurnStatus::Completed,
                detail: Some("end_turn".to_owned()),
            });
            assert_eq!(events, expected, "{backend:?}, per_call={per_call}");
        }
    }
}
