use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions, ProtocolOutput, TurnStatus};
use serde_json::{Value, json};

fn initialized(backend: Backend, capabilities: Value) -> (Protocol, ProtocolOutput) {
    let mut native = Protocol::new(
        backend,
        ProtocolOptions {
            restricted: false,
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    let response = match backend {
        Backend::Claude => {
            json!({"type":"control_response","response":{"subtype":"success","request_id":init["request_id"],"response":capabilities}})
        }
        Backend::Pi => {
            json!({"id":init["id"],"type":"response","command":"get_state","success":true,"data":capabilities})
        }
        _ => json!({"id":init["id"],"result":capabilities}),
    };
    let output = native.ingest(response).unwrap();
    (native, output)
}

fn commands(output: &ProtocolOutput) -> &oint_cli::commands::CommandCatalog {
    output
        .events
        .iter()
        .find_map(|event| {
            if let NativeEvent::CommandsChanged { catalog } = event {
                Some(catalog)
            } else {
                None
            }
        })
        .expect("command catalog event")
}

#[test]
fn claude_commands_are_initialized_updated_deduplicated_and_sent_as_native_prompts() {
    let (mut native, initial) = initialized(
        Backend::Claude,
        json!({"commands":[{"name":"review","description":"Review changes","argumentHint":"<file>"}]}),
    );
    assert_eq!(commands(&initial).commands[0].description, "Review changes");
    native.start("D:/project").unwrap();
    let frame = native
        .prompt("/review src/main.rs")
        .unwrap()
        .outbound
        .remove(0);
    assert_eq!(
        frame["message"]["content"][0]["text"],
        "/review src/main.rs"
    );
    let names = native.ingest(json!({"type":"system","subtype":"init","session_id":"root","slash_commands":["review"]})).unwrap();
    assert!(
        !names
            .events
            .iter()
            .any(|event| matches!(event, NativeEvent::CommandsChanged { .. }))
    );
    let update = json!({"type":"system","subtype":"commands_changed","session_id":"root","commands":[{"name":"updated"}]});
    assert_eq!(
        commands(&native.ingest(update.clone()).unwrap()).commands[0].name,
        "updated"
    );
    assert!(native.ingest(update).unwrap().events.is_empty());
    let foreign = native.ingest(json!({"type":"system","subtype":"commands_changed","session_id":"other","commands":[]})).unwrap();
    assert!(foreign.events.is_empty());
    let cleared = native
        .ingest(
            json!({"type":"system","subtype":"commands_changed","session_id":"root","commands":[]}),
        )
        .unwrap();
    assert!(commands(&cleared).commands.is_empty());
}

#[test]
fn pi_discovers_rpc_commands_and_preserves_handled_command_completion() {
    let (mut native, _) = initialized(Backend::Pi, json!({"sessionId":"root"}));
    let request = native.start("D:/project").unwrap().outbound.remove(0);
    assert_eq!(request["type"], "get_commands");
    let result = native.ingest(json!({"id":request["id"],"type":"response","command":"get_commands","success":true,"data":{"commands":[{"name":"skill:review","source":"skill"}]}})).unwrap();
    assert_eq!(commands(&result).commands[0].name, "skill:review");
    let prompt = native
        .prompt("/skill:review changes")
        .unwrap()
        .outbound
        .remove(0);
    assert_eq!(prompt["message"], "/skill:review changes");
    let completed = native.ingest(json!({"id":prompt["id"],"type":"response","command":"prompt","success":true,"data":{"disposition":"handled"}})).unwrap();
    assert!(completed.events.iter().any(|event| matches!(
        event,
        NativeEvent::TurnCompleted {
            status: TurnStatus::Completed,
            ..
        }
    )));
}

#[test]
fn command_query_errors_do_not_interrupt_normal_codex_or_pi_turns() {
    for backend in [Backend::Codex, Backend::Pi] {
        let (mut native, _) = initialized(backend, json!({"sessionId":"root"}));
        let start = native.start("D:/project").unwrap();
        if backend == Backend::Codex {
            assert_eq!(start.outbound[0]["method"], "thread/start");
            native
                .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
                .unwrap();
        }
        let request = start.outbound.last().unwrap();
        native.prompt("Normal prompt").unwrap();
        let error = if backend == Backend::Codex {
            json!({"id":request["id"],"error":{"code":-32601,"message":"Unsupported method"}})
        } else {
            json!({"id":request["id"],"type":"response","success":false,"error":"Unsupported command"})
        };
        let result = native.ingest(error).unwrap();
        assert!(!commands(&result).supported);
        assert!(
            !result
                .events
                .iter()
                .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
        );
        let delta = if backend == Backend::Codex {
            json!({"method":"item/agentMessage/delta","params":{"threadId":"root","itemId":"answer","delta":"Normal output"}})
        } else {
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"Normal output"}})
        };
        let result = native.ingest(delta).unwrap();
        assert!(result.events.iter().any(
            |event| matches!(event, NativeEvent::TextDelta { text, .. } if text == "Normal output")
        ));
    }
}

#[test]
fn codex_discovers_skills_without_changing_the_native_turn_input() {
    let (mut native, _) = initialized(Backend::Codex, json!({}));
    let start = native.start("D:/project").unwrap();
    assert_eq!(start.outbound[1]["method"], "skills/list");
    assert_eq!(start.outbound[1]["params"]["cwds"][0], "D:/project");
    native
        .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
        .unwrap();
    let result = native.ingest(json!({"id":start.outbound[1]["id"],"result":{"data":[{"skills":[{"name":"review","enabled":true}]}]}})).unwrap();
    assert_eq!(commands(&result).commands[0].insert_text, "$review");
    let prompt = native.prompt("$review changes").unwrap().outbound.remove(0);
    assert_eq!(prompt["method"], "turn/start");
    assert_eq!(prompt["params"]["input"][0]["text"], "$review changes");
}

#[test]
fn acp_commands_before_session_start_are_scoped_then_dynamically_replaced() {
    let (mut native, _) = initialized(Backend::OpenCode, json!({"protocolVersion":1}));
    let start = native.start("D:/project").unwrap().outbound.remove(0);
    let update = |session: &str, names: Vec<&str>| json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"available_commands_update","availableCommands":names.into_iter().map(|name| json!({"name":name})).collect::<Vec<_>>()}}});
    assert!(
        native
            .ingest(update("root", vec!["review"]))
            .unwrap()
            .events
            .is_empty()
    );
    let started = native
        .ingest(json!({"id":start["id"],"result":{"sessionId":"root"}}))
        .unwrap();
    assert_eq!(commands(&started).commands[0].name, "review");
    assert!(
        native
            .ingest(update("foreign", vec!["other"]))
            .unwrap()
            .events
            .is_empty()
    );
    let replaced = native.ingest(update("root", vec!["updated"])).unwrap();
    assert_eq!(commands(&replaced).commands[0].name, "updated");
    let prompt = native.prompt("/updated args").unwrap().outbound.remove(0);
    assert_eq!(prompt["params"]["prompt"][0]["text"], "/updated args");
    assert!(
        commands(&native.ingest(update("root", vec![])).unwrap())
            .commands
            .is_empty()
    );
}
