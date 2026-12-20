use oint_cli::{Backend, Protocol, ProtocolOptions};
use serde_json::{Value, json};

fn response(frame: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":frame["id"],"result":result})
}

fn acp(options: ProtocolOptions) -> (Protocol, Value) {
    let mut protocol = Protocol::new(Backend::OpenCode, options);
    let init = protocol.initialize().unwrap().outbound.remove(0);
    protocol
        .ingest(response(
            &init,
            json!({"protocolVersion":1,"agentCapabilities":{}}),
        ))
        .unwrap();
    let start = protocol.start("D:/project").unwrap().outbound.remove(0);
    (protocol, start)
}

fn session(model: &str) -> Value {
    json!({"sessionId":"session","configOptions":[
        {"id":"model","type":"select","category":"model","currentValue":model,
            "options":[{"value":"first","name":"First"},{"value":"second","name":"Second"}]},
        {"id":"effort","type":"select","category":"thought_level","currentValue":"low",
            "options":[{"group":"supported","options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}]}
    ]})
}

#[test]
fn acp_empty_configuration_preserves_the_cli_model_and_current_effort() {
    let (mut protocol, start) = acp(ProtocolOptions::default());
    let mut defaults = session("first");
    defaults["configOptions"][1]["options"]
        .as_array_mut()
        .unwrap()
        .push(json!({"value":"default","name":"Default"}));
    let output = protocol.ingest(response(&start, defaults)).unwrap();
    assert!(protocol.started());
    assert!(output.outbound.is_empty());
}

#[test]
fn acp_applies_effort_after_selected_models_configuration() {
    let (mut protocol, start) = acp(ProtocolOptions {
        model: "second".into(),
        reasoning_effort: "high".into(),
        ..ProtocolOptions::default()
    });
    let model = protocol
        .ingest(response(&start, session("first")))
        .unwrap()
        .outbound
        .remove(0);
    assert_eq!(model["params"]["value"], "second");
    assert!(!protocol.started());
    let effort = protocol
        .ingest(response(&model, session("second")))
        .unwrap()
        .outbound
        .remove(0);
    assert_eq!(effort["method"], "session/set_config_option");
    assert_eq!(effort["params"]["configId"], "effort");
    assert_eq!(effort["params"]["value"], "high");
    assert!(!protocol.started());
    protocol
        .ingest(response(&effort, session("second")))
        .unwrap();
    assert!(protocol.started());
}

#[test]
fn acp_applies_effort_when_following_cli_default_model() {
    let (mut protocol, start) = acp(ProtocolOptions {
        reasoning_effort: "high".into(),
        ..ProtocolOptions::default()
    });
    let effort = protocol
        .ingest(response(&start, session("first")))
        .unwrap()
        .outbound
        .remove(0);
    assert_eq!(effort["params"]["value"], "high");
    protocol.ingest(response(&effort, json!({}))).unwrap();
    assert!(protocol.started());
}

#[test]
fn acp_rejects_effort_not_advertised_by_native_model() {
    let (mut protocol, start) = acp(ProtocolOptions {
        reasoning_effort: "unavailable".into(),
        ..ProtocolOptions::default()
    });
    assert!(protocol.ingest(response(&start, session("first"))).is_err());
    assert!(!protocol.started());
}

#[test]
fn codex_turn_carries_the_selected_reasoning_effort() {
    let mut protocol = Protocol::new(
        Backend::Codex,
        ProtocolOptions {
            native_cli_version: Some("0.1.0".into()),
            gate_verified: true,
            reasoning_effort: "high".into(),
            ..ProtocolOptions::default()
        },
    );
    let init = protocol.initialize().unwrap().outbound.remove(0);
    protocol.ingest(response(&init, json!({}))).unwrap();
    let start = protocol.start("D:/project").unwrap().outbound.remove(0);
    protocol
        .ingest(response(&start, json!({"thread":{"id":"thread"}})))
        .unwrap();
    let turn = protocol.prompt("task").unwrap().outbound.remove(0);
    assert_eq!(turn["method"], "turn/start");
    assert_eq!(turn["params"]["effort"], "high");
}
