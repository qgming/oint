use oint_cli::{ApprovalDecision, Backend, NativeEvent, Protocol, ProtocolOptions};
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
            .ingest(json!({"id":request["id"],"result":{"sessionId":"root"}}))
            .unwrap();
    }
    protocol.prompt("Run the parent task").unwrap();
    protocol
}

fn start_claude_child(protocol: &mut Protocol) {
    protocol
        .ingest(json!({"type":"assistant","message":{"id":"parent-message","content":[{"type":"tool_use","id":"dispatch","name":"Agent","input":{"prompt":"Review the parser","description":"Reviewer"}}]}}))
        .unwrap();
    protocol
        .ingest(json!({"type":"system","subtype":"init","parent_tool_use_id":"dispatch","agent_id":"native-child","session_id":"child-session"}))
        .unwrap();
}

fn has_child_detail(events: &[NativeEvent], child: &str) -> bool {
    events.iter().any(|event| matches!(event,
        NativeEvent::ChildSessionUpdate { session_id, update }
            if session_id == child && update.events.iter().any(|event| matches!(event, NativeEvent::TextDelta { text, .. } if text.contains("暂不支持")))
    ))
}

#[test]
fn claude_child_control_requests_are_rejected_without_registering_or_withdrawing_parent_approvals()
{
    let mut protocol = protocol(Backend::Claude);
    start_claude_child(&mut protocol);
    let parent_request = protocol
        .ingest(json!({"type":"control_request","request_id":"shared-wire-id","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{}}}))
        .unwrap();
    let approval_id = parent_request
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::PermissionRequested { request_id, .. } => Some(request_id.clone()),
            _ => None,
        })
        .expect("parent request must register");
    let child_request = protocol
        .ingest(json!({"type":"control_request","request_id":"shared-wire-id","parent_tool_use_id":"dispatch","agent_id":"native-child","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{}}}))
        .unwrap();
    assert!(
        child_request
            .events
            .iter()
            .all(|event| !matches!(event, NativeEvent::PermissionRequested { .. }))
    );
    assert_eq!(child_request.outbound.len(), 1);
    assert_eq!(child_request.outbound[0]["response"]["subtype"], "error");
    assert!(has_child_detail(&child_request.events, "dispatch"));

    for kind in ["control_cancel_request", "control_response"] {
        let mut frame = json!({"type":kind,"request_id":"shared-wire-id","parent_tool_use_id":"dispatch","agent_id":"native-child"});
        if kind == "control_response" {
            frame["response"] =
                json!({"subtype":"success","request_id":"shared-wire-id","response":{}});
        }
        let output = protocol.ingest(frame).unwrap();
        assert!(
            output
                .events
                .iter()
                .all(|event| !matches!(event, NativeEvent::PermissionRevoked { .. }))
        );
    }
    let response = protocol
        .approve(&approval_id, ApprovalDecision::Allow)
        .unwrap();
    assert_eq!(
        response.outbound[0]["response"]["request_id"],
        "shared-wire-id"
    );
}

fn start_acp_child(protocol: &mut Protocol) {
    protocol
        .ingest(json!({"method":"opencode/session/child_update","params":{"rootSessionId":"root","childSessionId":"child","parentSessionId":"root","type":"status","status":"running"}}))
        .unwrap();
}

fn child_permission(id: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"session/request_permission","params":params})
}

#[test]
fn acp_child_permission_request_with_root_session_and_child_metadata_is_not_a_parent_approval() {
    let mut protocol = protocol(Backend::OpenCode);
    start_acp_child(&mut protocol);
    let child = protocol
        .ingest(child_permission(
            "shared-wire-id",
            json!({"sessionId":"root","_meta":{"opencode/child-session":{"id":"child","parentID":"root"}},"toolCall":{"id":"child:tool-call","title":"Bash"}}),
        ))
        .unwrap();
    assert!(
        child
            .events
            .iter()
            .all(|event| !matches!(event, NativeEvent::PermissionRequested { .. }))
    );
    assert_eq!(child.outbound[0]["error"]["code"], -32601);
    assert!(has_child_detail(&child.events, "child"));

    let parent = protocol
        .ingest(child_permission(
            "shared-wire-id",
            json!({"sessionId":"root","toolCall":{"id":"parent-tool","title":"Bash"},"options":[{"optionId":"allow","kind":"allow_once"}]}),
        ))
        .unwrap();
    let approval_id = parent
        .events
        .iter()
        .find_map(|event| match event {
            NativeEvent::PermissionRequested { request_id, .. } => Some(request_id.clone()),
            _ => None,
        })
        .expect("parent request must register");
    let response = protocol
        .approve(&approval_id, ApprovalDecision::Allow)
        .unwrap();
    assert_eq!(response.outbound[0]["id"], "shared-wire-id");
}

#[test]
fn acp_unknown_child_permission_scope_is_rejected_without_fabricating_child_ownership() {
    let mut protocol = protocol(Backend::OpenCode);
    let output = protocol
        .ingest(child_permission(
            "unknown-child-request",
            json!({"sessionId":"root","_meta":{"opencode/child-session":{"id":"unknown-child","parentID":"root"}},"toolCallId":"unknown-child:tool"}),
        ))
        .unwrap();
    assert_eq!(output.outbound[0]["error"]["code"], -32601);
    assert!(output.events.iter().all(|event| !matches!(
        event,
        NativeEvent::ChildSessionUpdate { .. } | NativeEvent::PermissionRequested { .. }
    )));
}

#[test]
fn acp_prefixed_owned_child_permission_is_rejected_and_recorded() {
    let mut protocol = protocol(Backend::OpenCode);
    start_acp_child(&mut protocol);
    let output = protocol
        .ingest(child_permission(
            "prefixed-request",
            json!({"sessionId":"root","toolCallId":"child:tool-call","toolCall":{"title":"Bash"}}),
        ))
        .unwrap();
    assert_eq!(output.outbound[0]["error"]["code"], -32601);
    assert!(has_child_detail(&output.events, "child"));
    assert!(
        output
            .events
            .iter()
            .all(|event| !matches!(event, NativeEvent::PermissionRequested { .. }))
    );
}
