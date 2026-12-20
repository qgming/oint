use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, ProtocolOutput};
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
    native
        .ingest(match backend {
            Backend::Claude => json!({
                "type":"control_response", "response": {
                    "subtype":"success", "request_id":init["request_id"], "response":{}
                }
            }),
            Backend::Pi => json!({
                "id":init["id"], "type":"response", "command":"get_state",
                "success":true, "data":{"sessionId":"root"}
            }),
            _ => json!({"id":init["id"], "result":{"protocolVersion":1}}),
        })
        .unwrap();
    let start = native.start("D:/project").unwrap();
    if matches!(
        backend,
        Backend::Codex | Backend::OpenCode | Backend::Antigravity
    ) {
        native
            .ingest(json!({
                "id":start.outbound[0]["id"],
                "result":if backend == Backend::Codex {
                    json!({"thread":{"id":"root"}})
                } else {
                    json!({"sessionId":"root"})
                }
            }))
            .unwrap();
    }
    native.prompt("Continue the task.").unwrap();
    native
}

fn fixtures(name: &str) -> Vec<Value> {
    let events: Value =
        serde_json::from_str(include_str!("fixtures/compaction_events.json")).unwrap();
    events[name].as_array().unwrap().clone()
}

fn tools(output: ProtocolOutput) -> Vec<(String, String, Option<String>, bool)> {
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

fn acp(update: Value) -> Value {
    json!({"method":"session/update", "params":{"sessionId":"root", "update":update}})
}

#[test]
fn documented_lifecycle_fixtures_share_one_timeline_identity() {
    for (backend, fixture) in [
        (Backend::Codex, "codex"),
        (Backend::Claude, "claude"),
        (Backend::Pi, "pi"),
    ] {
        let mut native = protocol(backend);
        let mut updates = fixtures(fixture)
            .into_iter()
            .flat_map(|event| tools(native.ingest(event).unwrap()));
        let started = updates.next().unwrap();
        let completed = updates.next().unwrap();
        assert_eq!(started.0, completed.0, "{backend:?}");
        assert_eq!(started.1, "running", "{backend:?}");
        assert_eq!(completed.1, "completed", "{backend:?}");
        assert_eq!(started.2, None);
        assert_eq!(
            completed.2.as_deref(),
            (backend == Backend::Pi).then_some("Retained context.")
        );
        assert!(!completed.3);
        assert!(updates.next().is_none());
    }
}

#[test]
fn acp_summary_fixtures_replace_chunks_and_preserve_terminal_status() {
    for backend in [Backend::OpenCode, Backend::Antigravity] {
        let mut native = protocol(backend);
        let mut summary = String::new();
        for (index, event) in fixtures("acp").into_iter().enumerate() {
            let mut updates = tools(native.ingest(event).unwrap());
            let (id, status, output, append) = updates.remove(0);
            assert!(updates.is_empty());
            assert_eq!(id, "context-compaction:compact-1");
            assert_eq!(status, if index < 2 { "running" } else { "completed" });
            if let Some(output) = output {
                if append {
                    summary.push_str(&output);
                } else {
                    summary = output;
                }
            }
        }
        assert_eq!(
            summary,
            "## Retained context\n\nAuthoritative summary.\nAdditional retained detail."
        );
        for clear in [Value::Null, json!([])] {
            let updates = tools(native.ingest(acp(json!({
                "sessionUpdate":"compaction_update", "compactionId":"compact-1", "summary":clear
            }))).unwrap());
            assert_eq!(updates[0].1, "completed");
            assert_eq!(updates[0].2.as_deref(), Some(""));
            assert!(!updates[0].3);
        }
    }
}

#[test]
fn acp_completion_omits_summary_without_losing_streamed_content() {
    let mut native = protocol(Backend::OpenCode);
    native.ingest(fixtures("acp")[1].clone()).unwrap();
    let completed = tools(native.ingest(acp(json!({
        "sessionUpdate":"compaction_update", "compactionId":"compact-1", "status":"completed"
    }))).unwrap());
    assert_eq!(completed[0].2, None);
    let late = tools(native.ingest(fixtures("acp")[0].clone()).unwrap());
    assert_eq!(late[0].1, "completed");
}

#[test]
fn pi_attempts_have_distinct_ids_and_never_fabricate_success() {
    let mut native = protocol(Backend::Pi);
    let mut identities = Vec::new();
    for (end, expected, detail) in [
        (
            fixtures("pi")[1].clone(),
            "completed",
            Some("Retained context."),
        ),
        (
            json!({"type":"compaction_end", "reason":"overflow", "aborted":true, "willRetry":false}),
            "cancelled",
            None,
        ),
        (
            json!({"type":"compaction_end", "reason":"threshold", "aborted":false, "willRetry":false, "errorMessage":"Summary failed."}),
            "error",
            Some("Summary failed."),
        ),
        (
            json!({"type":"compaction_end", "aborted":false}),
            "error",
            None,
        ),
    ] {
        let start = tools(native.ingest(fixtures("pi")[0].clone()).unwrap()).remove(0);
        let duplicate = tools(native.ingest(fixtures("pi")[0].clone()).unwrap()).remove(0);
        assert_eq!(start.0, duplicate.0);
        let end = tools(native.ingest(end).unwrap()).remove(0);
        assert_eq!(start.0, end.0);
        assert_eq!(end.1, expected);
        assert_eq!(end.2.as_deref(), detail);
        assert!(!identities.contains(&end.0));
        identities.push(end.0);
    }
}

#[test]
fn claude_status_reset_is_not_a_completion_signal() {
    let mut native = protocol(Backend::Claude);
    let events = fixtures("claude");
    let start = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
    let duplicate = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
    assert_eq!(start.0, duplicate.0);
    let reset = native.ingest(json!({
        "type":"system", "subtype":"status", "status":null, "uuid":"reset-1", "session_id":"root"
    })).unwrap();
    assert!(tools(reset).is_empty());
    let boundary = tools(native.ingest(events[1].clone()).unwrap()).remove(0);
    assert_eq!(start.0, boundary.0);
    let next = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
    assert_ne!(start.0, next.0);
}

#[test]
fn unsupported_codex_events_and_missing_ids_do_not_create_compactions() {
    let mut codex = protocol(Backend::Codex);
    for method in ["thread/compactionStarted", "thread/compactionCompleted"] {
        assert!(
            tools(
                codex
                    .ingest(json!({"method":method, "params":{"threadId":"root"}}))
                    .unwrap()
            )
            .is_empty()
        );
    }
    assert!(tools(codex.ingest(json!({
        "method":"item/completed", "params":{"threadId":"root", "item":{"type":"contextCompaction"}}
    })).unwrap()).is_empty());
    let mut native = protocol(Backend::OpenCode);
    assert!(
        tools(
            native
                .ingest(acp(json!({
                    "sessionUpdate":"compaction_update", "status":"completed"
                })))
                .unwrap()
        )
        .is_empty()
    );
}

#[test]
fn unknown_acp_statuses_are_not_inferred_as_completion() {
    let mut native = protocol(Backend::OpenCode);
    for status in ["_preparing", "future_state"] {
        let updates = tools(
            native
                .ingest(acp(json!({
                    "sessionUpdate":"compaction_update", "compactionId":status, "status":status
                })))
                .unwrap(),
        );
        assert_eq!(updates[0].1, status);
    }
    for (status, expected) in [("failed", "error"), ("cancelled", "cancelled")] {
        let updates = tools(native.ingest(acp(json!({
            "sessionUpdate":"compaction_update", "compactionId":status, "status":status, "error":"Summary unavailable."
        }))).unwrap());
        assert_eq!(updates[0].1, expected);
        assert_eq!(updates[0].2.as_deref(), Some("Summary unavailable."));
    }
}

#[test]
fn codex_late_start_never_reopens_a_completed_compaction() {
    let mut native = protocol(Backend::Codex);
    let events = fixtures("codex");
    native.ingest(events[1].clone()).unwrap();
    let late = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
    assert_eq!(late.1, "completed");
}

#[test]
fn claude_explicit_compact_summaries_attach_to_the_latest_boundary() {
    for flag in ["isCompactSummary", "is_compact_summary"] {
        let mut native = protocol(Backend::Claude);
        let events = fixtures("claude");
        native.ingest(events[0].clone()).unwrap();
        let boundary = tools(native.ingest(events[1].clone()).unwrap()).remove(0);
        let mut summary = json!({
            "type":"user", "uuid":"summary-1", "session_id":"root",
            "message":{"role":"user", "content":[
                {"type":"text", "text":"## Retained context"},
                {"type":"text", "text":"Only the verified result."}
            ]}
        });
        summary[flag] = json!(true);
        let detail = tools(native.ingest(summary).unwrap()).remove(0);
        assert_eq!(boundary.0, detail.0);
        assert_eq!(detail.1, "completed");
        assert_eq!(
            detail.2.as_deref(),
            Some("## Retained context\nOnly the verified result.")
        );
        assert!(!detail.3);
        assert!(
            tools(
                native
                    .ingest(json!({
                        "type":"user", "message":{"role":"user", "content":"Ordinary user message."}
                    }))
                    .unwrap()
            )
            .is_empty()
        );
    }
}

#[test]
fn claude_summary_before_boundary_retains_the_start_identity() {
    let mut native = protocol(Backend::Claude);
    let events = fixtures("claude");
    let start = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
    let summary = tools(
        native
            .ingest(json!({
                "type":"user", "uuid":"summary-1", "isCompactSummary":true,
                "message":{"role":"user", "content":"Completed context summary."}
            }))
            .unwrap(),
    )
    .remove(0);
    let boundary = tools(native.ingest(events[1].clone()).unwrap()).remove(0);
    assert_eq!(start.0, summary.0);
    assert_eq!(summary.0, boundary.0);
    assert_eq!(summary.1, "completed");
    assert_eq!(boundary.2, None);
}

#[test]
fn claude_child_compaction_markers_isolate_lifecycle_summaries_and_user_instructions() {
    for (marker, child_marker) in [
        ("parent_tool_use_id", "dispatch"),
        ("agent_id", "native-child"),
    ] {
        for flag in ["isCompactSummary", "is_compact_summary"] {
            let mut native = protocol(Backend::Claude);
            native
                .ingest(json!({
                    "type":"system", "subtype":"init", "session_id":"root"
                }))
                .unwrap();
            native
                .ingest(json!({
                    "type":"assistant", "message":{"id":"dispatch-message", "content":[{
                        "type":"tool_use", "id":"dispatch", "name":"Agent",
                        "input":{"prompt":"Review the child task.", "description":"Reviewer"}
                    }]}
                }))
                .unwrap();
            native
                .ingest(json!({
                    "type":"system", "subtype":"init",
                    "parent_tool_use_id":"dispatch", "agent_id":"native-child",
                    "session_id":"child-session"
                }))
                .unwrap();

            let child_compactions = |output: ProtocolOutput| {
                assert!(!output.events.is_empty());
                assert!(output.events.iter().all(|event| matches!(event,
                    NativeEvent::ChildSessionUpdate { session_id, update }
                        if session_id == "dispatch"
                            && update.instruction != "Retained child context."
                            && update.instruction_source_id.is_empty()
                            && !update.initial_instruction
                )));
                tools(ProtocolOutput {
                    events: output
                        .events
                        .into_iter()
                        .flat_map(|event| match event {
                            NativeEvent::ChildSessionUpdate { update, .. } => update.events,
                            _ => Vec::new(),
                        })
                        .collect(),
                    ..ProtocolOutput::default()
                })
            };
            let events = fixtures("claude");
            let parent_start = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
            let mut child_start = events[0].clone();
            child_start[marker] = json!(child_marker);
            child_start["session_id"] = json!("child-session");
            let started = child_compactions(native.ingest(child_start).unwrap());
            assert_eq!(started.len(), 1);
            assert_eq!(started[0].1, "running");

            let mut child_boundary = events[1].clone();
            child_boundary[marker] = json!(child_marker);
            child_boundary["session_id"] = json!("child-session");
            let completed = child_compactions(native.ingest(child_boundary).unwrap());
            assert_eq!(completed.len(), 1);
            assert_eq!(completed[0].0, started[0].0);
            assert_eq!(completed[0].1, "completed");

            let mut child_summary = json!({
                "type":"user", "uuid":"child-summary", "session_id":"child-session",
                "message":{"role":"user", "content":"Retained child context."}
            });
            child_summary[marker] = json!(child_marker);
            child_summary[flag] = json!(true);
            let summary = child_compactions(native.ingest(child_summary).unwrap());
            assert_eq!(summary.len(), 1);
            assert_eq!(summary[0].0, started[0].0);
            assert_eq!(summary[0].1, "completed");
            assert_eq!(summary[0].2.as_deref(), Some("Retained child context."));

            let parent_running = tools(native.ingest(events[0].clone()).unwrap()).remove(0);
            assert_eq!(parent_running.0, parent_start.0);
            assert_eq!(parent_running.1, "running");
            assert_eq!(parent_running.2, None);
            let parent_boundary = tools(native.ingest(events[1].clone()).unwrap()).remove(0);
            assert_eq!(parent_boundary.0, parent_start.0);
            let mut parent_summary = json!({
                "type":"user", "uuid":"parent-summary", "session_id":"root",
                "message":{"role":"user", "content":"Retained parent context."}
            });
            parent_summary[flag] = json!(true);
            let parent_summary = tools(native.ingest(parent_summary).unwrap()).remove(0);
            assert_eq!(parent_summary.0, parent_start.0);
            assert_eq!(parent_summary.1, "completed");
            assert_eq!(
                parent_summary.2.as_deref(),
                Some("Retained parent context.")
            );

            let mut followup = json!({
                "type":"user", "uuid":"child-followup", "session_id":"child-session",
                "message":{"role":"user", "content":"Check the next edge case."}
            });
            followup[marker] = json!(child_marker);
            let followup = native.ingest(followup).unwrap();
            assert!(followup.events.iter().all(|event| matches!(event,
                NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch"
            )));
            let instructions: Vec<_> = followup
                .events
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
                .collect();
            assert_eq!(
                instructions,
                vec![("child-followup", "Check the next edge case.")]
            );
            assert_eq!(native.session_id(), Some("root"));
        }
    }
}

#[test]
fn compaction_state_limit_does_not_prevent_existing_items_from_settling() {
    let mut native = protocol(Backend::OpenCode);
    for index in 0..128 {
        assert_eq!(tools(native.ingest(acp(json!({
            "sessionUpdate":"compaction_update", "compactionId":format!("compact-{index}"),
            "status":"in_progress"
        }))).unwrap()).len(), 1);
    }
    assert!(tools(native.ingest(acp(json!({
        "sessionUpdate":"compaction_update", "compactionId":"overflow", "status":"in_progress"
    }))).unwrap()).is_empty());
    let complete = tools(native.ingest(acp(json!({
        "sessionUpdate":"compaction_update", "compactionId":"compact-0", "status":"completed"
    }))).unwrap()).remove(0);
    assert_eq!(complete.1, "completed");
}
