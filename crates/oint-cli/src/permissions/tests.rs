use super::*;
use crate::{NativeEvent, Protocol, ProtocolError, ProtocolOptions};

fn bridge() -> BridgeConfig {
    BridgeConfig {
        endpoint: "http://127.0.0.1:32100/".into(),
        token: "a1b2c3d4".into(),
    }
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
fn restored_codex_uses_native_permission_policy_without_hook_gate() {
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
        protocol.prompt("task").unwrap().outbound[0]["method"],
        "turn/start"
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
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge());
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
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge());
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
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge());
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
        let mut gate = PermissionGate::new(backend, &bridge());
        assert!(!gate.verified());
        assert!(!gate.ready(backend.as_str(), "other-connection"));
        assert!(!gate.ready("unknown", &bridge().token));
        assert!(gate.ready(backend.as_str(), &bridge().token));
        assert!(gate.verified());
    }
    for backend in [Backend::Codex, Backend::Antigravity] {
        let mut gate = PermissionGate::new(backend, &bridge());
        assert!(!gate.ready(backend.as_str(), &bridge().token));
        assert!(!gate.verified());
    }
}

#[test]
fn antigravity_requires_advertised_default_mode_and_real_setter_acknowledgement() {
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge());
    assert!(gate.session_started("native-session").is_err());
    let mut gate = PermissionGate::new(Backend::Antigravity, &bridge());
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
    assert!(pi.contains("tool_name: event.toolName, tool_input: event.input"));
    let opencode = include_str!("opencode.mjs");
    assert!(opencode.contains("context.permission.hook(\"evaluate\""));
    assert!(opencode.contains("event.effect = \"ask\""));
    let hook = include_str!("hook.cjs");
    assert!(hook.contains("AskUserQuestion"));
    assert!(hook.contains("request_user_input"));
    assert!(hook.contains("const questions = new Set("));
    assert!(hook.contains(r#"request("/permission""#));
    assert!(hook.contains("input: { ...payload, backend: configuration.backend }"));
    for script in [hook, pi] {
        assert!(script.contains("mcp__oint__oint_tools"));
        assert!(script.contains("oint__oint_tools"));
        assert!(!script.contains("automaticOintCalls"));
    }
    assert!(hook.contains("process.exitCode = 2"));
}

fn claude_hook_configuration(dir: &Path) -> Value {
    let path = dir
        .join("permissions")
        .join(bridge().token)
        .join("hook.cjs");
    let source = std::fs::read_to_string(path).unwrap();
    let configuration = source
        .strip_prefix("const configuration = ")
        .unwrap()
        .strip_suffix(include_str!("hook.cjs"))
        .unwrap()
        .strip_suffix(';')
        .unwrap();
    serde_json::from_str(configuration).unwrap()
}

#[test]
fn claude_settings_allows_builtin_oint_tools_and_wires_permission_request_hook() {
    let dir = std::env::temp_dir().join(format!("oint-claude-perm-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let prepared = prepare(Backend::Claude, &dir, &bridge(), true, false, &[], &[]).unwrap();
    let settings_index = prepared
        .args
        .iter()
        .position(|arg| arg == "--settings")
        .expect("Claude args should include --settings");
    let settings_path = &prepared.args[settings_index + 1];
    let settings: Value =
        serde_json::from_str(&std::fs::read_to_string(settings_path).unwrap()).unwrap();
    let allow = settings["permissions"]["allow"]
        .as_array()
        .expect("Claude settings should allow built-in Oint MCP tools");
    assert_eq!(
        allow.len(),
        1,
        "Claude should only expose the current gateway schema"
    );
    assert_eq!(allow[0].as_str(), Some("mcp__oint__oint_tools"));
    assert!(settings["hooks"]["PreToolUse"].is_array());
    assert!(settings["hooks"]["PermissionRequest"].is_array());
    let configuration = claude_hook_configuration(&dir);
    assert_eq!(configuration["publishedTools"], json!(["oint_tools"]));
    let available = configuration["availableTools"].as_array().unwrap();
    assert!(available.contains(&json!("oint_todo")));
    assert!(!available.contains(&json!("oint_clock")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn claude_permissions_only_allow_the_published_tool_gateway() {
    let dir =
        std::env::temp_dir().join(format!("oint-claude-filtered-perm-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let prepared = prepare(
        Backend::Claude,
        &dir,
        &bridge(),
        true,
        true,
        &["claude".into()],
        &["oint_swarm".into(), "oint_checkpoint".into()],
    )
    .unwrap();
    let settings_index = prepared
        .args
        .iter()
        .position(|arg| arg == "--settings")
        .unwrap();
    let settings: Value =
        serde_json::from_slice(&std::fs::read(&prepared.args[settings_index + 1]).unwrap())
            .unwrap();
    assert_eq!(
        settings["permissions"]["allow"],
        json!([
            "mcp__oint__oint_tools",
            "mcp__oint__oint_clock",
            "mcp__oint__oint_sleep"
        ])
    );
    let configuration = claude_hook_configuration(&dir);
    assert_eq!(
        configuration["publishedTools"],
        json!(["oint_tools", "oint_clock", "oint_sleep"])
    );
    let available = configuration["availableTools"].as_array().unwrap();
    assert!(available.contains(&json!("oint_todo")));
    assert!(!available.contains(&json!("oint_swarm")));
    assert!(!available.contains(&json!("oint_checkpoint")));
    let _ = std::fs::remove_dir_all(&dir);
}
