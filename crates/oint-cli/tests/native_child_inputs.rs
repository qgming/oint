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
            .ingest(json!({"id":request["id"],"result":if backend == Backend::Codex { json!({"thread":{"id":"root"}}) } else { json!({"sessionId":"root"}) }}))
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
fn claude_child_initialization_preserves_parent_identity_and_existing_prompt_records() {
    let mut native = protocol(Backend::Claude);
    native
        .ingest(
            json!({"type":"system","subtype":"init","session_id":"root","model":"parent-model"}),
        )
        .unwrap();
    native
        .ingest(json!({"type":"assistant","message":{"id":"parent-message","content":[{"type":"text","text":"Parent context."}]}}))
        .unwrap();
    native
        .ingest(json!({"type":"assistant","message":{"id":"parent-message","content":[{"type":"tool_use","id":"dispatch","name":"Agent","input":{"prompt":"Review the parser.","description":"Reviewer"}}]}}))
        .unwrap();
    let initialized = native
        .ingest(json!({"type":"system","subtype":"init","parent_tool_use_id":"dispatch","agent_id":"native-child","session_id":"child-session","model":"child-model","task_description":"Reviewer"}))
        .unwrap();
    assert_eq!(native.session_id(), Some("root"));
    assert_eq!(native.turn_id(), None);
    assert!(initialized.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "dispatch" && update.model == "child-model"
                && update.instruction == "Review the parser."
                && update.parent_tool_id == "dispatch"
    )));
    assert!(initialized.events.iter().all(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch"
    )));
    let echoed = native
        .ingest(json!({"type":"user","agent_id":"native-child","uuid":"initial-echo","message":{"content":"Review the parser."}}))
        .unwrap();
    assert!(instructions(&echoed.events).is_empty());
    assert!(echoed.events.iter().all(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch"
    )));
    let followup = native
        .ingest(json!({"type":"user","agent_id":"native-child","uuid":"followup","message":{"content":"Also inspect failures."}}))
        .unwrap();
    assert_eq!(
        instructions(&followup.events),
        vec![("followup", "Also inspect failures.")]
    );
    assert!(followup.events.iter().all(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch"
    )));
    let report = native
        .ingest(json!({"type":"assistant","agent_id":"native-child","message":{"id":"child-report","content":[{"type":"text","text":"Review complete."}]}}))
        .unwrap();
    assert!(report.events.iter().all(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "dispatch"
    )));
    assert!(report.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { update, .. }
            if update.events.iter().any(|event| matches!(event, NativeEvent::TextDelta { text, .. } if text == "Review complete."))
    )));
    assert_eq!(native.session_id(), Some("root"));
    assert_eq!(native.turn_id(), None);
}

#[test]
fn claude_child_initialization_with_either_scope_marker_never_starts_the_parent_session() {
    for marker in ["parent_tool_use_id", "agent_id"] {
        let mut native = protocol(Backend::Claude);
        let mut frame = json!({"type":"system","subtype":"init","session_id":"child-session","model":"child-model"});
        frame[marker] = json!("child");
        let output = native.ingest(frame).unwrap();
        assert_eq!(native.session_id(), None);
        assert!(!output.events.is_empty());
        assert!(output.events.iter().all(|event| matches!(event,
            NativeEvent::ChildSessionUpdate { session_id, update } if session_id == "child" && update.model == "child-model"
        )));
        let parent = native
            .ingest(json!({"type":"system","subtype":"init","session_id":"root","model":"parent-model"}))
            .unwrap();
        assert_eq!(native.session_id(), Some("root"));
        assert!(parent.events.iter().any(|event| matches!(event,
            NativeEvent::SessionStarted { session_id } if session_id == "root"
        )));
    }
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

fn codex_missing_prompt() -> (Protocol, Value) {
    let mut native = protocol(Backend::Codex);
    let output = native
        .ingest(json!({
            "method":"item/started","params":{"threadId":"root","item":{
                "id":"dispatch","type":"subAgentActivity","kind":"started",
                "agentThreadId":"child","agentPath":"/root/reviewer"
            }}
        }))
        .unwrap();
    let read = output
        .outbound
        .into_iter()
        .find(|frame| frame["method"] == "thread/read")
        .unwrap();
    assert_eq!(read["params"]["threadId"], "child");
    assert_eq!(read["params"]["includeTurns"], true);
    (native, read)
}

fn codex_child_thread(items: Vec<Value>) -> Value {
    json!({"id":"child","parentThreadId":"root",
        "source":{"subAgent":{"thread_spawn":{"parent_thread_id":"root","depth":1}}},
        "turns":[{"id":"child-turn","items":items}]})
}

#[test]
fn codex_thread_reads_recover_real_child_prompts_without_inherited_history() {
    let (mut native, read) = codex_missing_prompt();
    let instruction = "完整提示词。".repeat(8192);
    let inherited = json!({"id":"root-input","type":"userMessage","text":"Do actual work"});
    let child = codex_child_thread(vec![
        inherited.clone(),
        json!({"id":"initial","type":"userMessage","content":[{"type":"inputText","text":instruction},{"type":"image","text":"Not an instruction"}]}),
        json!({"id":"followup","type":"userMessage","text":"补充验证。"}),
        json!({"id":"result","type":"agentMessage","text":"Not an instruction"}),
    ]);
    let output = native
        .ingest(json!({"id":read["id"],"result":{"thread":child}}))
        .unwrap();
    assert!(instructions(&output.events).is_empty());
    assert_eq!(output.outbound.len(), 1);
    let parent = &output.outbound[0];
    assert_eq!(parent["params"]["threadId"], "root");
    let spawn = json!({"id":"dispatch","type":"collabAgentToolCall","tool":"functions.spawn_agent","receiverThreadIds":["child"],"prompt":instruction});
    let recovered = native
        .ingest(json!({"id":parent["id"],"result":{"thread":{
            "id":"root","turns":[{"id":"root-turn","items":[inherited,spawn]}]
        }}}))
        .unwrap();
    assert_eq!(
        instructions(&recovered.events),
        vec![
            ("dispatch", instruction.as_str()),
            ("followup", "补充验证。")
        ]
    );
    assert!(recovered.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
        if update.initial_instruction && update.instruction_source_id == "dispatch" && update.instruction == instruction
    )));
    assert!(recovered.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. }
        if !update.initial_instruction && update.instruction_source_id == "followup" && update.instruction == "补充验证。"
    )));
    assert!(recovered.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "child")));
}

#[test]
fn codex_thread_reads_recover_only_explicit_child_spawn_prompts() {
    let (mut native, read) = codex_missing_prompt();
    let thread = codex_child_thread(vec![
        json!({"id":"spawn","type":"collabAgentToolCall","tool":"functions.spawn_agent","receiverThreadIds":["child"],"prompt":"Review the parser"}),
        json!({"id":"first-user","type":"userMessage","text":"Review the parser"}),
        json!({"id":"followup","type":"userMessage","text":"Check edge cases"}),
    ]);
    let recovered = native
        .ingest(json!({"id":read["id"],"result":{"thread":thread}}))
        .unwrap();
    assert!(recovered.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, update }
        if session_id == "child" && update.initial_instruction && update.instruction_source_id == "spawn" && update.instruction == "Review the parser"
    )));
    assert_eq!(recovered.outbound.len(), 1);
    let parent = &recovered.outbound[0];
    let followup = native
        .ingest(json!({"id":parent["id"],"result":{"thread":{"id":"root","turns":[]}}}))
        .unwrap();
    assert!(followup.events.iter().any(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, update }
        if session_id == "child" && !update.initial_instruction && update.instruction_source_id == "followup" && update.instruction == "Check edge cases"
    )));
    assert!(recovered.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { session_id, .. } if session_id == "child")));
}

#[test]
fn codex_parent_thread_read_recovers_sent_prompt_using_parent_tool_source() {
    let (mut native, read) = codex_missing_prompt();
    let child = codex_child_thread(vec![
        json!({"id":"initial","type":"userMessage","text":"Review the parser"}),
        json!({"id":"followup-user","type":"userMessage","text":"Check recovery handling"}),
    ]);
    let output = native
        .ingest(json!({"id":read["id"],"result":{"thread":child}}))
        .unwrap();
    let parent_read = output
        .outbound
        .iter()
        .find(|frame| frame["params"]["threadId"] == "root")
        .unwrap();
    let parent = json!({"id":"root","turns":[{"id":"root-turn","items":[
        {"id":"dispatch","type":"subAgentActivity","kind":"started","agentThreadId":"child","prompt":"Review the parser"},
        {"id":"send-42","type":"collabAgentToolCall","tool":"functions.send_input","receiverThreadIds":["child"],"prompt":"Check recovery handling"}
    ]}]});
    let recovered = native
        .ingest(json!({"id":parent_read["id"],"result":{"thread":parent}}))
        .unwrap();
    assert!(recovered.events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == "child" && update.instruction == "Check recovery handling" && update.instruction_source_id == "send-42"
    )));
    assert!(recovered.events.iter().all(|event| !matches!(event,
        NativeEvent::ChildSessionUpdate { update, .. } if update.instruction_source_id == "followup-user"
    )));
}

#[test]
fn codex_empty_sent_prompt_can_retry_parent_read_for_a_later_interaction() {
    let (mut native, first) = codex_missing_prompt();
    let child = codex_child_thread(vec![
        json!({"id":"initial","type":"userMessage","text":"Review the parser"}),
    ]);
    let output = native
        .ingest(json!({"id":first["id"],"result":{"thread":child}}))
        .unwrap();
    let parent_read = output.outbound.first().unwrap();
    native
        .ingest(json!({"id":parent_read["id"],"result":{"thread":{"id":"root","turns":[]}}}))
        .unwrap();
    let sent = native
        .ingest(
            json!({"method":"item/completed","params":{"threadId":"root","item":{
                "id":"send-42","type":"collabAgentToolCall","tool":"send_input",
                "receiverThreadIds":["child"],"prompt":"Check recovery handling."
            }}}),
        )
        .unwrap();
    assert!(
        sent.outbound
            .iter()
            .any(|frame| frame["params"]["threadId"] == "child")
    );
}

#[test]
fn codex_thread_reads_do_not_guess_initial_from_first_user_or_wrong_child_spawn() {
    for spawn in [
        json!({"id":"dispatch","type":"collabAgentToolCall","tool":"wait","receiverThreadIds":["child"],"prompt":"not a spawn"}),
        json!({"id":"dispatch","type":"collabAgentToolCall","tool":"spawn_agent","receiverThreadIds":["other-child"],"prompt":"foreign child"}),
    ] {
        let (mut native, read) = codex_missing_prompt();
        let thread = codex_child_thread(vec![
            spawn,
            json!({"id":"first-user","type":"userMessage","text":"Do not infer initial"}),
        ]);
        let output = native
            .ingest(json!({"id":read["id"],"result":{"thread":thread}}))
            .unwrap();
        assert!(output.events.iter().all(|event| matches!(event, NativeEvent::ChildSessionUpdate { update, .. } if !update.initial_instruction)));
    }
}

#[test]
fn codex_thread_reads_validate_child_identity_source_and_parent() {
    let correct = codex_child_thread(vec![
        json!({"id":"task","type":"userMessage","text":"Review the parser"}),
    ]);
    let mut wrong_id = correct.clone();
    wrong_id["id"] = json!("foreign");
    let mut wrong_parent = correct.clone();
    wrong_parent["parentThreadId"] = json!("other-root");
    let mut wrong_source = correct.clone();
    wrong_source["source"]["subAgent"]["thread_spawn"]["parent_thread_id"] = json!("other-root");
    let mut no_source = correct.clone();
    no_source["source"] = json!("cli");
    let mut review = correct.clone();
    review["source"] = json!({"subAgent":"review"});
    for thread in [wrong_id, wrong_parent, wrong_source, no_source, review] {
        let (mut native, read) = codex_missing_prompt();
        let output = native
            .ingest(json!({"id":read["id"],"result":{"thread":thread}}))
            .unwrap();
        assert!(output.events.is_empty());
        assert!(output.outbound.is_empty());
    }
}

#[test]
fn codex_thread_read_errors_and_mismatched_parent_reads_do_not_fail_parent_turn() {
    let (mut native, read) = codex_missing_prompt();
    let failed = native
        .ingest(json!({"id":read["id"],"error":{"code":-32601,"message":"Not supported"}}))
        .unwrap();
    assert!(failed.events.is_empty());
    let parent = native.ingest(json!({"method":"item/completed","params":{
        "threadId":"root","item":{"id":"parent-answer","type":"agentMessage","text":"Parent output"}
    }})).unwrap();
    assert!(
        matches!(&parent.events[..], [NativeEvent::TextDelta { text, .. }] if text == "Parent output")
    );
    for response in [
        json!({"result":{"thread":{"id":"foreign","turns":[]}}}),
        json!({"error":{"code":-32601,"message":"Not supported"}}),
    ] {
        let (mut native, read) = codex_missing_prompt();
        let output = native.ingest(json!({"id":read["id"],"result":{"thread":codex_child_thread(vec![json!({"id":"task","type":"userMessage","text":"Review"})])}})).unwrap();
        let mut response = response;
        response["id"] = output.outbound[0]["id"].clone();
        let ignored = native.ingest(response).unwrap();
        assert!(ignored.events.is_empty());
        assert!(ignored.outbound.is_empty());
    }
}

#[test]
fn codex_thread_prompt_reads_are_deduplicated_and_bounded_per_child() {
    let (mut native, first) = codex_missing_prompt();
    let activity = |call, kind| {
        json!({"method":"item/completed","params":{"threadId":"root","item":{
            "id":call,"type":"subAgentActivity","kind":kind,"agentThreadId":"child"
        }}})
    };
    let pending = native.ingest(activity("pending", "started")).unwrap();
    assert!(pending.outbound.is_empty());
    native
        .ingest(json!({"id":first["id"],"error":{"code":-32000,"message":"Not persisted yet"}}))
        .unwrap();
    let second = native.ingest(activity("completion", "completed")).unwrap();
    assert_eq!(second.outbound.len(), 1);
    native.ingest(json!({"id":second.outbound[0]["id"],"error":{"code":-32000,"message":"Not persisted yet"}})).unwrap();
    let next_interaction = native.ingest(activity("retry", "interacted")).unwrap();
    assert_eq!(next_interaction.outbound.len(), 1);
    let pending_interaction = native
        .ingest(activity("pending-send", "interacted"))
        .unwrap();
    assert!(pending_interaction.outbound.is_empty());
}

#[test]
fn codex_thread_prompt_snapshots_do_not_reemit_already_recovered_instructions() {
    let (mut native, read) = codex_missing_prompt();
    let thread = codex_child_thread(vec![
        json!({"id":"task","type":"userMessage","text":"Review the parser"}),
    ]);
    let first = native
        .ingest(json!({"id":read["id"],"result":{"thread":thread}}))
        .unwrap();
    let recovered = native
        .ingest(json!({"id":first.outbound[0]["id"],"result":{"thread":{"id":"root","turns":[]}}}))
        .unwrap();
    assert_eq!(
        instructions(&recovered.events),
        vec![("task", "Review the parser")]
    );
    let next = native.ingest(json!({"method":"item/completed","params":{"threadId":"root","item":{
        "id":"completion","type":"subAgentActivity","kind":"completed","agentThreadId":"child"
    }}})).unwrap();
    let repeated = native
        .ingest(json!({"id":next.outbound[0]["id"],"result":{"thread":thread}}))
        .unwrap();
    assert!(instructions(&repeated.events).is_empty());
    assert!(repeated.outbound.is_empty());
}

#[test]
fn codex_server_request_cannot_consume_outbound_child_read_correlation() {
    let (mut native, read) = codex_missing_prompt();
    let request = native
        .ingest(json!({"id":read["id"],"method":"unknown/request","params":{}}))
        .unwrap();
    assert!(request.outbound[0].get("error").is_some());
    let output = native.ingest(json!({"id":read["id"],"result":{"thread":codex_child_thread(vec![json!({"id":"task","type":"userMessage","text":"Review"})])}})).unwrap();
    assert_eq!(output.outbound.len(), 1);
    assert_eq!(output.outbound[0]["params"]["threadId"], "root");
}
