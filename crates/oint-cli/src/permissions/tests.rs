use super::*;
use crate::{NativeEvent, Protocol, ProtocolError, ProtocolOptions};

fn bridge() -> BridgeConfig {
    BridgeConfig {
        endpoint: "http://127.0.0.1:32100/".into(),
        token: "a1b2c3d4".into(),
    }
}

fn hooks(trusted: bool) -> Value {
    json!({"data":[{"hooks":[
        {"command":"node permission-hook","source":"sessionFlags","enabled":true,"eventName":"preToolUse","key":"pre","currentHash":"pre-hash","trustStatus":if trusted {"trusted"} else {"untrusted"}},
        {"command":"node permission-hook","source":"sessionFlags","enabled":true,"eventName":"permissionRequest","key":"permission","currentHash":"permission-hash","trustStatus":if trusted {"trusted"} else {"untrusted"}}
    ]}]})
}

fn response(frame: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":frame["id"],"result":result})
}

fn restored(backend: Backend) -> (Protocol, Value) {
    let mut protocol = Protocol::new(
        backend,
        ProtocolOptions {
            session_id: Some("restored-session".into()),
            native_cli_version: Some("0.1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let initialize = protocol.initialize().unwrap().outbound.remove(0);
    protocol
        .ingest(response(
            &initialize,
            json!({"protocolVersion":1,"agentCapabilities":{"loadSession":true}}),
        ))
        .unwrap();
    let start = protocol
        .start(std::env::temp_dir().to_str().unwrap())
        .unwrap()
        .outbound
        .remove(0);
    (protocol, start)
}

#[test]
fn restored_codex_confirms_same_session_and_starts_gate_once() {
    let (mut protocol, start) = restored(Backend::Codex);
    assert_eq!(start["method"], "thread/resume");
    let acknowledgement = response(&start, json!({"thread":{"id":"restored-session"}}));
    let output = protocol.ingest(acknowledgement.clone()).unwrap();
    assert_eq!(
        output.events,
        vec![NativeEvent::SessionStarted {
            session_id: "restored-session".into()
        }]
    );
    assert_eq!(
        protocol.prompt("task"),
        Err(ProtocolError::RestrictedGateUnavailable)
    );
    let mut gate = PermissionGate::new(
        Backend::Codex,
        &bridge(),
        "node permission-hook".into(),
        json!({"features.hooks":true}),
    );
    let NativeEvent::SessionStarted { session_id } = &output.events[0] else {
        panic!("missing session confirmation")
    };
    let listing = gate.session_started(session_id).unwrap();
    assert_eq!(listing.outbound[0]["method"], "hooks/list");
    let resume = gate
        .ingest(&response(&listing.outbound[0], hooks(false)))
        .unwrap()
        .unwrap();
    let verify = gate
        .ingest(&response(
            &resume.outbound[0],
            json!({"thread":{"id":session_id}}),
        ))
        .unwrap()
        .unwrap();
    gate.ingest(&response(&verify.outbound[0], hooks(true)))
        .unwrap();
    protocol.confirm_permission_gate(&gate).unwrap();
    assert_eq!(
        protocol.prompt("task").unwrap().outbound[0]["method"],
        "turn/start"
    );
    assert_eq!(
        gate.session_started(session_id).unwrap(),
        ProtocolOutput::default()
    );
    assert_eq!(
        protocol.ingest(acknowledgement),
        Err(ProtocolError::UncorrelatedResponse)
    );
}

#[test]
fn restored_antigravity_confirms_same_session_and_requires_native_gate() {
    let (mut protocol, start) = restored(Backend::Antigravity);
    assert_eq!(start["method"], "session/load");
    let acknowledgement = response(
        &start,
        json!({"sessionId":"restored-session","modes":{"currentModeId":"yolo","availableModes":[{"id":"default"},{"id":"yolo"}]}}),
    );
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge(), String::new(), json!({}));
    assert!(gate.ingest(&acknowledgement).unwrap().is_none());
    let output = protocol.ingest(acknowledgement.clone()).unwrap();
    assert_eq!(
        output.events,
        vec![NativeEvent::SessionStarted {
            session_id: "restored-session".into()
        }]
    );
    assert_eq!(
        protocol.prompt("task"),
        Err(ProtocolError::RestrictedGateUnavailable)
    );
    let NativeEvent::SessionStarted { session_id } = &output.events[0] else {
        panic!("missing session confirmation")
    };
    let mode = gate.session_started(session_id).unwrap();
    assert_eq!(mode.outbound[0]["method"], "session/set_mode");
    assert!(!gate.verified());
    gate.ingest(&response(&mode.outbound[0], json!({})))
        .unwrap();
    protocol.confirm_permission_gate(&gate).unwrap();
    assert_eq!(
        protocol.prompt("task").unwrap().outbound[0]["method"],
        "session/prompt"
    );
    assert_eq!(
        gate.session_started(session_id).unwrap(),
        ProtocolOutput::default()
    );
    assert_eq!(
        protocol.ingest(acknowledgement),
        Err(ProtocolError::UncorrelatedResponse)
    );
}

#[test]
fn restored_acp_acknowledges_identity_when_load_result_omits_session_id() {
    let (mut protocol, start) = restored(Backend::OpenCode);
    let acknowledgement = response(&start, json!({}));
    let output = protocol.ingest(acknowledgement.clone()).unwrap();
    assert_eq!(
        output.events,
        vec![NativeEvent::SessionStarted {
            session_id: "restored-session".into()
        }]
    );
    assert_eq!(protocol.session_id(), Some("restored-session"));
    assert!(protocol.started());
    assert_eq!(
        protocol.ingest(acknowledgement),
        Err(ProtocolError::UncorrelatedResponse)
    );
}

#[test]
fn restored_antigravity_load_without_session_id_binds_mode_to_confirmed_identity() {
    let (mut protocol, start) = restored(Backend::Antigravity);
    let acknowledgement = response(
        &start,
        json!({"modes":{"currentModeId":"yolo","availableModes":[{"id":"default"},{"id":"yolo"}]}}),
    );
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge(), String::new(), json!({}));
    assert!(gate.ingest(&acknowledgement).unwrap().is_none());
    assert!(!gate.verified());
    let output = protocol.ingest(acknowledgement).unwrap();
    let [NativeEvent::SessionStarted { session_id }] = output.events.as_slice() else {
        panic!("missing confirmed native identity")
    };
    assert_eq!(session_id, "restored-session");
    let mode = gate.session_started(session_id).unwrap();
    assert_eq!(mode.outbound[0]["params"]["sessionId"], "restored-session");
    assert_eq!(mode.outbound[0]["params"]["modeId"], "default");
    assert_eq!(
        protocol.prompt("task"),
        Err(ProtocolError::RestrictedGateUnavailable)
    );
    gate.ingest(&response(&mode.outbound[0], json!({})))
        .unwrap();
    protocol.confirm_permission_gate(&gate).unwrap();
    assert_eq!(
        protocol.prompt("task").unwrap().outbound[0]["params"]["sessionId"],
        "restored-session"
    );
}

#[test]
fn antigravity_gate_rejects_mode_metadata_with_a_different_explicit_identity() {
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge(), String::new(), json!({}));
    gate.ingest(&json!({"id":"native-start","result":{"sessionId":"other-session","modes":{"currentModeId":"default","availableModes":[{"id":"default"}]}}})).unwrap();
    assert!(gate.session_started("restored-session").is_err());
    assert!(!gate.verified());
}

#[test]
fn restored_native_protocols_reject_different_session_identity() {
    let (mut protocol, start) = restored(Backend::Codex);
    assert!(matches!(
        protocol.ingest(response(&start, json!({"thread":{"id":"other-session"}}))),
        Err(ProtocolError::Malformed(_))
    ));
    for backend in [Backend::Antigravity, Backend::OpenCode] {
        let (mut protocol, start) = restored(backend);
        assert!(matches!(
            protocol.ingest(response(&start, json!({"sessionId":"other-session"}))),
            Err(ProtocolError::Malformed(_))
        ));
        assert!(!protocol.started());
    }
}

#[test]
fn restored_claude_init_confirms_same_session_without_duplicate_events() {
    let mut protocol = Protocol::new(
        Backend::Claude,
        ProtocolOptions {
            session_id: Some("restored-session".into()),
            ..ProtocolOptions::default()
        },
    );
    let initialize = json!({"type":"system","subtype":"init","session_id":"restored-session"});
    assert_eq!(
        protocol.ingest(initialize.clone()).unwrap().events,
        vec![NativeEvent::SessionStarted {
            session_id: "restored-session".into()
        }]
    );
    assert!(protocol.ingest(initialize).unwrap().events.is_empty());
}

#[test]
fn only_installed_plugin_identity_can_confirm_ready() {
    for backend in [Backend::Claude, Backend::Pi, Backend::OpenCode] {
        let mut gate = PermissionGate::new(backend, &bridge(), String::new(), json!({}));
        assert!(!gate.verified());
        assert!(!gate.ready(backend.as_str(), "other-connection"));
        assert!(!gate.ready("unknown", &bridge().token));
        assert!(gate.ready(backend.as_str(), &bridge().token));
        assert!(gate.verified());
    }
    for backend in [Backend::Codex, Backend::Antigravity] {
        let mut gate = PermissionGate::new(backend, &bridge(), String::new(), json!({}));
        assert!(!gate.ready(backend.as_str(), &bridge().token));
        assert!(!gate.verified());
    }
}

#[test]
fn codex_requires_both_session_hooks_and_trusted_native_hashes() {
    assert!(codex_hooks(&hooks(false), "node permission-hook", false).is_ok());
    assert!(codex_hooks(&hooks(false), "node permission-hook", true).is_err());
    assert!(codex_hooks(&hooks(true), "node permission-hook", true).is_ok());
    assert!(codex_hooks(&hooks(true), "other-hook", true).is_err());
    let mut duplicate = hooks(true);
    duplicate["data"][0]["hooks"][1]["key"] = json!("pre");
    assert!(codex_hooks(&duplicate, "node permission-hook", false).is_err());
    let mut missing = hooks(true);
    missing["data"][0]["hooks"][1]["enabled"] = json!(false);
    assert!(codex_hooks(&missing, "node permission-hook", false).is_err());
}

#[test]
fn codex_gate_waits_for_resume_and_second_native_trust_check() {
    let mut gate = PermissionGate::new(
        Backend::Codex,
        &bridge(),
        "node permission-hook".into(),
        json!({"features.hooks":true}),
    );
    let first = gate.session_started("native-thread").unwrap();
    assert_eq!(first.outbound[0]["method"], "hooks/list");
    assert!(!gate.verified());
    assert!(
        gate.ingest(&json!({"id":"unrelated","result":{}}))
            .unwrap()
            .is_none()
    );
    let resume = gate
        .ingest(&json!({"id":first.outbound[0]["id"],"result":hooks(false)}))
        .unwrap()
        .unwrap();
    assert_eq!(resume.outbound[0]["method"], "thread/resume");
    assert_eq!(
        resume.outbound[0]["params"]["config"]["hooks.state"]["pre"]["trusted_hash"],
        "pre-hash"
    );
    assert!(!gate.verified());
    let verify = gate
        .ingest(&json!({"id":resume.outbound[0]["id"],"result":{"thread":{"id":"native-thread"}}}))
        .unwrap()
        .unwrap();
    assert_eq!(verify.outbound[0]["method"], "hooks/list");
    assert!(!gate.verified());
    gate.ingest(&json!({"id":verify.outbound[0]["id"],"result":hooks(true)}))
        .unwrap();
    assert!(gate.verified());
}

#[test]
fn antigravity_requires_advertised_default_mode_and_real_setter_acknowledgement() {
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge(), String::new(), json!({}));
    assert!(gate.session_started("native-session").is_err());
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge(), String::new(), json!({}));
    gate.ingest(&json!({"id":"native-start","result":{"sessionId":"native-session","modes":{"currentModeId":"yolo","availableModes":[{"id":"default"},{"id":"yolo"}]}}})).unwrap();
    let setting = gate.session_started("native-session").unwrap();
    assert_eq!(setting.outbound[0]["method"], "session/set_mode");
    assert_eq!(setting.outbound[0]["params"]["modeId"], "default");
    assert!(!gate.verified());
    gate.ingest(&json!({"id":setting.outbound[0]["id"],"result":{}}))
        .unwrap();
    assert!(gate.verified());
}

#[test]
fn generated_plugins_keep_tool_requests_separate_from_questions() {
    let pi = include_str!("pi.mjs");
    assert!(pi.contains("pi.on(\"tool_call\""));
    assert!(pi.contains("pi.registerTool("));
    assert!(pi.contains("request(\"/permission\""));
    assert!(pi.contains("request(\"/tool\""));
    assert!(pi.contains("event.toolName"));
    let opencode = include_str!("opencode.mjs");
    assert!(opencode.contains("context.permission.hook(\"evaluate\""));
    assert!(opencode.contains("event.effect = \"ask\""));
    let hook = include_str!("hook.cjs");
    assert!(hook.contains("AskUserQuestion"));
    assert!(hook.contains("request_user_input"));
    assert!(hook.contains("process.exitCode = 2"));
}
