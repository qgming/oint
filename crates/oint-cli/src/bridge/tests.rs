use super::*;
use std::io::{Read, Write};

#[test]
fn tool_schemas_advertise_supported_collaboration_configuration() {
    let definitions = tools::definitions();
    let delegate = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_delegate")
        .unwrap();
    assert_eq!(
        delegate["inputSchema"]["properties"]["sendMode"]["enum"],
        json!(["auto", "queue", "restart"])
    );
    let swarm = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_swarm")
        .unwrap();
    let properties = &swarm["inputSchema"]["properties"];
    assert_eq!(
        properties["workspace"]["enum"],
        json!(["shared", "worktree"])
    );
    assert_eq!(
        properties["role"]["enum"],
        json!(["worker", "verifier", "reviewer"])
    );
    assert!(properties["model"].is_null());
    for name in ["brief", "group", "result"] {
        assert_eq!(properties[name]["type"], "string");
    }
    let board_post = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_board_post")
        .unwrap();
    assert_eq!(board_post["inputSchema"]["required"], json!(["text"]));
    let board_read = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_board_read")
        .unwrap();
    assert_eq!(
        board_read["inputSchema"]["properties"]["sinceSeq"]["type"],
        "integer"
    );
    for tool in &definitions {
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        assert!(tool["inputSchema"]["properties"]["permissionMode"].is_null());
    }
    let search = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_search")
        .unwrap();
    assert_eq!(search["inputSchema"]["required"], json!(["query"]));
    assert_eq!(search["inputSchema"]["properties"]["limit"]["maximum"], 10);
    let fetch = definitions
        .iter()
        .find(|tool| tool["name"] == "oint_fetch")
        .unwrap();
    assert_eq!(fetch["inputSchema"]["required"], json!(["url"]));
    let fetch_options = &fetch["inputSchema"]["properties"];
    assert_eq!(fetch_options["format"]["enum"], json!(["markdown", "text"]));
    assert_eq!(fetch_options["format"]["default"], "markdown");
    assert_eq!(fetch_options["frontmatter"]["default"], false);
    assert_eq!(
        fetch["inputSchema"]["properties"]["maxChars"]["maximum"],
        20000
    );
}

fn post(config: &BridgeConfig, route: &str, authorization: &str, body: Value) -> String {
    let body = body.to_string();
    exchange(
        config,
        &format!(
            "POST {route} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {authorization}\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        ),
    )
}

fn exchange(config: &BridgeConfig, request: &str) -> String {
    let address = config
        .endpoint
        .strip_prefix("http://")
        .unwrap()
        .split('/')
        .next()
        .unwrap();
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut result = String::new();
    stream.read_to_string(&mut result).unwrap();
    result
}

fn next_request(bridge: &Bridge) -> BridgeRequest {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match bridge.try_recv() {
            Ok(request) => return request,
            Err(TryRecvError::Empty) if Instant::now() < deadline => thread::sleep(POLL_INTERVAL),
            Err(error) => panic!("bridge did not deliver a request: {error}"),
        }
    }
}

#[test]
fn authenticated_tool_delivers_a_correlated_reply() {
    let bridge = Bridge::bind().unwrap();
    let config = bridge.config();
    let worker = thread::spawn(move || {
        post(
            &config,
            "/tool",
            &config.token,
            json!({"requestId":"test-1","name":"oint_delegate","arguments":{"action":"list"}}),
        )
    });
    match next_request(&bridge) {
        BridgeRequest::ToolCall {
            request_id,
            name,
            input,
            reply,
        } => {
            assert_eq!(request_id, "test-1");
            assert_eq!(name, "oint_delegate");
            assert_eq!(input["action"], "list");
            reply
                .send(Ok(json!({"content":[],"isError":false})))
                .unwrap();
        }
        request => panic!("unexpected request: {request:?}"),
    }
    let result = worker.join().unwrap();
    assert!(result.starts_with("HTTP/1.1 200 OK"));
    assert!(result.contains("\"isError\":false"));
}

#[test]
fn authorization_failure_does_not_reach_the_owner() {
    let bridge = Bridge::bind().unwrap();
    let result = post(
        &bridge.config(),
        "/tool",
        "invalid",
        json!({"requestId":"bad","name":"oint_swarm"}),
    );
    assert!(result.contains("bridge authorization failed"));
    assert!(matches!(bridge.try_recv(), Err(TryRecvError::Empty)));
}

#[test]
fn codex_mcp_bridge_exposes_only_authenticated_waits() {
    let bridge = Bridge::bind_sleep_mcp().unwrap();
    let config = bridge.config();
    let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    let unauthenticated = post(&config, "/mcp", "invalid", list.clone());
    assert!(unauthenticated.starts_with("HTTP/1.1 401 "));
    let listed = post(&config, "/mcp", &config.token, list);
    let (_, body) = listed.split_once("\r\n\r\n").unwrap();
    let listed: Value = serde_json::from_str(body).unwrap();
    assert_eq!(listed["id"], 1);
    let tools = listed["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0]["name"], "oint_sleep");
    assert_eq!(tools[0]["annotations"]["destructiveHint"], false);

    let gateway = post(
        &config,
        "/tool",
        &config.token,
        json!({"requestId":"legacy","name":"oint_tools"}),
    );
    assert!(gateway.starts_with("HTTP/1.1 404 "));
    let other_tool = post(
        &config,
        "/mcp",
        &config.token,
        json!({
            "jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"oint_tools"}
        }),
    );
    assert!(other_tool.contains("Unknown tool"));
    assert!(matches!(bridge.try_recv(), Err(TryRecvError::Empty)));

    let notified = post(
        &config,
        "/mcp",
        &config.token,
        json!({
            "jsonrpc":"2.0","method":"notifications/initialized"
        }),
    );
    assert!(notified.starts_with("HTTP/1.1 202 "));
    assert!(notified.ends_with("\r\n\r\n"));
    let stream = exchange(
        &config,
        &format!(
            "GET /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {}\r\n\r\n",
            config.token
        ),
    );
    assert!(stream.starts_with("HTTP/1.1 405 "));

    let worker = thread::spawn(move || {
        post(
            &config,
            "/mcp",
            &config.token,
            json!({
                "jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"oint_sleep","arguments":{"seconds":1}}
            }),
        )
    });
    let BridgeRequest::ToolCall {
        request_id,
        name,
        input,
        reply,
    } = next_request(&bridge)
    else {
        panic!("expected a wait request");
    };
    assert_eq!(request_id, "mcp:3");
    assert_eq!(name, "oint_sleep");
    assert_eq!(input, json!({"seconds":1}));
    let result = json!({"content":[{"type":"text","text":"completed"}],"isError":false});
    reply.send(Ok(result.clone())).unwrap();
    let response = worker.join().unwrap();
    let (_, body) = response.split_once("\r\n\r\n").unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({"jsonrpc":"2.0","id":3,"result":result})
    );
}

#[test]
fn readiness_is_forwarded_without_leaking_its_token_in_debug() {
    let bridge = Bridge::bind().unwrap();
    let config = bridge.config();
    let result = post(
        &config,
        "/ready",
        &config.token,
        json!({"backend":"claude","token":config.token}),
    );
    assert!(result.starts_with("HTTP/1.1 200 OK"));
    let request = next_request(&bridge);
    assert!(!format!("{request:?}").contains(&config.token));
    assert!(!format!("{config:?}").contains(&config.token));
    match request {
        BridgeRequest::Ready { backend, token } => {
            assert_eq!(backend, "claude");
            assert_eq!(token, config.token);
        }
        request => panic!("unexpected request: {request:?}"),
    }
}

#[test]
fn close_interrupts_a_pending_human_permission() {
    let mut bridge = Bridge::bind().unwrap();
    let config = bridge.config();
    let worker = thread::spawn(move || {
        post(
            &config,
            "/permission",
            &config.token,
            json!({"requestId":"permission-1","kind":"command","title":"Run command","input":{}}),
        )
    });
    let pending = next_request(&bridge);
    assert!(matches!(pending, BridgeRequest::Permission { .. }));
    let start = Instant::now();
    bridge.close();
    assert!(start.elapsed() < Duration::from_secs(3));
    assert!(worker.join().unwrap().contains("bridge is closed"));
    drop(pending);
}

#[test]
fn ambiguous_content_length_and_chunked_requests_are_rejected() {
    let bridge = Bridge::bind().unwrap();
    let duplicate = exchange(
        &bridge.config(),
        "POST /tool HTTP/1.1\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}",
    );
    assert!(duplicate.contains("content length repeated"));
    let chunked = exchange(
        &bridge.config(),
        "POST /tool HTTP/1.1\r\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n{}",
    );
    assert!(chunked.contains("transfer encoding unsupported"));
    assert!(matches!(bridge.try_recv(), Err(TryRecvError::Empty)));
}

#[test]
fn closing_an_incomplete_connection_does_not_wait_for_the_read_deadline() {
    let mut bridge = Bridge::bind().unwrap();
    let config = bridge.config();
    let address = config
        .endpoint
        .strip_prefix("http://")
        .unwrap()
        .trim_end_matches('/');
    let mut stream = TcpStream::connect(address).unwrap();
    stream.write_all(b"POST /tool HTTP/1.1\r\n").unwrap();
    thread::sleep(Duration::from_millis(100));
    let start = Instant::now();
    bridge.close();
    assert!(start.elapsed() < Duration::from_secs(3));
}
