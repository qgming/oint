use super::*;

fn protocol() -> Protocol {
    let mut native = Protocol::new(
        Backend::Pi,
        ProtocolOptions {
            restricted: false,
            ..ProtocolOptions::default()
        },
    );
    native.ready = true;
    native.started = true;
    native.prompt("Inspect").unwrap();
    native
}

fn delta(text: &str) -> Value {
    json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":text}})
}

fn end(id: Option<&str>, text: &str) -> Value {
    let mut message = json!({"role":"assistant","content":[{"type":"text","text":text}]});
    if let Some(id) = id {
        message["id"] = json!(id);
    }
    json!({"type":"message_end","message":message})
}

fn text_source(output: ProtocolOutput, expected: &str) -> String {
    assert_eq!(output.events.len(), 1);
    match output.events.into_iter().next().unwrap() {
        NativeEvent::TextDelta { text, source_id } => {
            assert_eq!(text, expected);
            source_id.filter(|source| !source.is_empty()).unwrap()
        }
        event => panic!("expected assistant text, got {event:?}"),
    }
}

#[test]
fn pi_consecutive_messages_without_ids_have_stable_distinct_sources() {
    let mut native = protocol();
    let start = json!({"type":"message_start","message":{"role":"assistant","content":[]}});
    native.ingest(start.clone()).unwrap();
    let first = text_source(native.ingest(delta("Same ")).unwrap(), "Same ");
    assert_eq!(
        text_source(native.ingest(delta("response🙂")).unwrap(), "response🙂"),
        first
    );
    assert!(
        native
            .ingest(end(None, "Same response🙂"))
            .unwrap()
            .events
            .is_empty()
    );
    assert!(
        native
            .ingest(end(None, "Same response🙂"))
            .unwrap()
            .events
            .is_empty()
    );
    assert!(
        native
            .ingest(delta("late duplicate"))
            .unwrap()
            .events
            .is_empty()
    );

    native.ingest(start).unwrap();
    let second = text_source(
        native.ingest(end(None, "Same response🙂")).unwrap(),
        "Same response🙂",
    );
    assert_ne!(first, second);
    assert!(
        native
            .ingest(end(None, "Same response🙂"))
            .unwrap()
            .events
            .is_empty()
    );
    assert!(
        native
            .ingest(json!({"type":"agent_settled"}))
            .unwrap()
            .events
            .iter()
            .any(|event| matches!(
                event,
                NativeEvent::TurnCompleted {
                    status: TurnStatus::Completed,
                    ..
                }
            ))
    );
}

#[test]
fn pi_native_message_ids_deduplicate_completed_fallbacks_and_late_streams() {
    let mut native = protocol();
    let first = text_source(native.ingest(end(Some("first"), "First")).unwrap(), "First");
    let second = text_source(
        native.ingest(end(Some("second"), "Second")).unwrap(),
        "Second",
    );
    assert_ne!(first, second);
    assert!(
        native
            .ingest(end(Some("first"), "First"))
            .unwrap()
            .events
            .is_empty()
    );
    assert!(
        native
            .ingest(end(Some("second"), "Second"))
            .unwrap()
            .events
            .is_empty()
    );

    native
        .ingest(json!({"type":"message_start","message":{"role":"assistant","id":"third"}}))
        .unwrap();
    let third = text_source(native.ingest(delta("Third")).unwrap(), "Third");
    assert_ne!(second, third);
    assert!(
        native
            .ingest(end(Some("third"), "Third"))
            .unwrap()
            .events
            .is_empty()
    );
    let mut late = delta("Third");
    late["message"] = json!({"role":"assistant","id":"first"});
    assert!(native.ingest(late).unwrap().events.is_empty());
}

#[test]
fn pi_completion_can_supply_an_id_after_streaming_without_replaying_text() {
    let mut native = protocol();
    native
        .ingest(json!({"type":"message_start","message":{"role":"assistant"}}))
        .unwrap();
    let first = text_source(native.ingest(delta("Partial")).unwrap(), "Partial");
    assert!(
        native
            .ingest(end(Some("late-id"), "Partial"))
            .unwrap()
            .events
            .is_empty()
    );
    assert!(
        native
            .ingest(end(Some("late-id"), "Partial"))
            .unwrap()
            .events
            .is_empty()
    );
    native
        .ingest(json!({"type":"message_start","message":{"role":"assistant","id":"next-id"}}))
        .unwrap();
    let second = text_source(native.ingest(end(Some("next-id"), "Next")).unwrap(), "Next");
    assert_ne!(first, second);
}

#[test]
fn pi_completion_preserves_all_blocks_and_replayed_starts_do_not_reset_streamed_content() {
    let mut native = protocol();
    let message = json!({"id":"fallback","role":"assistant","content":[
        {"type":"text","text":"First block"},
        {"type":"text","text":"Second block"},
        {"type":"thinking","thinking":"Reasoning block"}
    ]});
    let completed = json!({"type":"message_end","message":message});
    let output = native.ingest(completed.clone()).unwrap();
    assert_eq!(output.events.len(), 3);
    let source = match &output.events[0] {
        NativeEvent::TextDelta {
            source_id: Some(source),
            text,
        } if text == "First block" => source,
        event => panic!("expected first block, got {event:?}"),
    };
    assert!(
        matches!(&output.events[1], NativeEvent::TextDelta { source_id: Some(id), text }
        if id == source && text == "Second block")
    );
    assert!(
        matches!(&output.events[2], NativeEvent::ReasoningDelta { source_id: Some(id), text }
        if id == source && text == "Reasoning block")
    );
    assert!(native.ingest(completed).unwrap().events.is_empty());

    let start = json!({"type":"message_start","message":{"role":"assistant","id":"streamed"}});
    assert_eq!(
        native.ingest(start.clone()).unwrap().events,
        [NativeEvent::ModelResponseStarted]
    );
    let source = text_source(native.ingest(delta("Streamed")).unwrap(), "Streamed");
    assert!(native.ingest(start).unwrap().events.is_empty());
    let completed = json!({"type":"message_end","message":{"role":"assistant","id":"streamed","content":[
        {"type":"text","text":"Streamed"},
        {"type":"thinking","thinking":"Unstreamed reasoning"}
    ]}});
    let output = native.ingest(completed).unwrap();
    assert_eq!(output.events.len(), 1);
    assert!(
        matches!(&output.events[0], NativeEvent::ReasoningDelta { source_id: Some(id), text }
        if id == &source && text == "Unstreamed reasoning")
    );
}

#[test]
fn pi_output_limit_interrupts_turn_and_next_successful_message_clears_failure() {
    for stop_reason in ["length", "max_tokens", "max_output_tokens", "incomplete"] {
        let mut native = protocol();
        native
            .ingest(json!({
                "type":"message_end",
                "message":{
                    "role":"assistant",
                    "stopReason":stop_reason,
                    "content":[{"type":"text","text":"Partial response"}]
                }
            }))
            .unwrap();
        let interrupted = native.ingest(json!({"type":"agent_settled"})).unwrap();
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

        if stop_reason == "length" {
            native.prompt("Continue").unwrap();
            native
                .ingest(end(Some("continued"), "Finished response"))
                .unwrap();
            let completed = native.ingest(json!({"type":"agent_settled"})).unwrap();
            assert!(matches!(
                completed.events.as_slice(),
                [NativeEvent::TurnCompleted {
                    status: TurnStatus::Completed,
                    detail: None,
                }]
            ));
        }
    }
}

#[test]
fn pi_streamed_message_records_output_limit_before_duplicate_end_is_deduplicated() {
    let mut native = protocol();
    native
        .ingest(json!({"type":"message_start","message":{"role":"assistant","id":"truncated"}}))
        .unwrap();
    text_source(
        native.ingest(delta("Partial response")).unwrap(),
        "Partial response",
    );

    native
        .ingest(end(Some("truncated"), "Partial response"))
        .unwrap();
    let duplicate_with_limit = native
        .ingest(json!({
            "type":"message_end",
            "message":{
                "id":"truncated",
                "role":"assistant",
                "stopReason":"length",
                "content":[{"type":"text","text":"Partial response"}]
            }
        }))
        .unwrap();
    assert!(duplicate_with_limit.events.is_empty());

    let interrupted = native.ingest(json!({"type":"agent_settled"})).unwrap();
    assert!(matches!(
        interrupted.events.as_slice(),
        [NativeEvent::TurnCompleted {
            status: TurnStatus::Interrupted,
            detail: Some(detail),
        }] if detail.contains("max_output_tokens") && detail.contains("length")
    ));
}

#[test]
fn pi_successful_message_end_clears_an_earlier_output_limit_stop() {
    let mut native = protocol();
    native
        .ingest(json!({
            "type":"message_end",
            "message":{"id":"limited","role":"assistant","stopReason":"length","content":[]}
        }))
        .unwrap();
    native
        .ingest(json!({
            "type":"message_end",
            "message":{"id":"recovered","role":"assistant","stopReason":"stop","content":[]}
        }))
        .unwrap();
    let completed = native.ingest(json!({"type":"agent_settled"})).unwrap();
    assert!(matches!(
        completed.events.as_slice(),
        [NativeEvent::TurnCompleted {
            status: TurnStatus::Completed,
            detail: None,
        }]
    ));
}

#[test]
fn pi_message_usage_emits_inclusive_input_and_deduplicates_replayed_end() {
    let mut native = protocol();
    let message = json!({
        "id": "usage-message",
        "role": "assistant",
        "usage": {"input": 100, "output": 25, "cacheRead": 40, "cacheWrite": 5},
        "content": [{"type": "text", "text": "done"}]
    });
    let first = native
        .ingest(json!({"type":"message_end","message":message}))
        .unwrap();
    assert!(first.events.iter().any(|event| matches!(
        event,
        NativeEvent::TokenUsage {
            input_tokens: Some(145),
            output_tokens: Some(25),
            cached_read_tokens: Some(40),
            cached_write_tokens: Some(5),
            ..
        }
    )));
    let second = native
        .ingest(json!({
            "type":"message_end",
            "message": {
                "id":"usage-message",
                "role":"assistant",
                "usage": {"input": 100, "output": 25, "cacheRead": 40, "cacheWrite": 5},
                "content": [{"type": "text", "text": "done"}]
            }
        }))
        .unwrap();
    assert!(
        !second
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::TokenUsage { .. }))
    );
}

#[test]
fn pi_settled_requests_session_stats_and_accepts_provider_context() {
    let mut native = protocol();
    native.ingest(end(Some("done"), "done")).unwrap();
    let settled = native.ingest(json!({"type":"agent_settled"})).unwrap();
    let stats = settled
        .outbound
        .iter()
        .find(|frame| frame["type"] == "get_session_stats")
        .expect("stats request");
    let output = native
        .ingest(json!({
            "type":"response",
            "id":stats["id"],
            "command":"get_session_stats",
            "success":true,
            "data":{"contextUsage":{"tokens":321,"contextWindow":4096}}
        }))
        .unwrap();
    assert!(matches!(
        output.events.as_slice(),
        [NativeEvent::TokenUsage {
            context_used: Some(321),
            context_size: Some(4096),
            context_estimated: false,
            ..
        }]
    ));
}
