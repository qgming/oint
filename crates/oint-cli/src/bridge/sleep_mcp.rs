use super::{BridgeConfig, BridgeRequest, SLEEP_REQUEST_TIMEOUT, authenticate, call_tool, http};
use serde_json::{Value, json};
use std::{
    net::TcpStream,
    sync::{atomic::AtomicBool, mpsc::SyncSender},
};

pub(super) const PATH: &str = "/mcp";
const TOOL: &str = "oint_sleep";
const SERVER: &str = "oint_native_sleep";
pub(crate) const TOKEN_ENV: &str = "OINT_SLEEP_MCP_TOKEN";

pub(crate) fn server_config(bridge: &BridgeConfig) -> Value {
    json!({
        (format!("mcp_servers.{SERVER}")): {
            "url": bridge.endpoint,
            "bearer_token_env_var": TOKEN_ENV,
            "enabled_tools": [TOOL],
            "tool_timeout_sec": SLEEP_REQUEST_TIMEOUT.as_secs() + 30,
        }
    })
}

pub(super) fn respond(
    stream: &mut TcpStream,
    request: http::Request,
    stop: &AtomicBool,
    config: &BridgeConfig,
    sender: &SyncSender<BridgeRequest>,
) {
    if request.path != PATH {
        return http::respond_with_status(stream, "404 Not Found", "", None);
    }
    // The bridge is a native client endpoint. Browsers send an Origin header.
    if request
        .headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("origin"))
    {
        return http::respond_with_status(stream, "403 Forbidden", "", None);
    }
    if authenticate(&request, config).is_err() {
        return http::respond_with_status(
            stream,
            "401 Unauthorized",
            "WWW-Authenticate: Bearer\r\n",
            None,
        );
    }
    if request.method != "POST" {
        return http::respond_with_status(
            stream,
            "405 Method Not Allowed",
            "Allow: POST\r\n",
            None,
        );
    }
    let message: Value = match serde_json::from_slice(&request.body) {
        Ok(message) => message,
        Err(_) => return invalid_request(stream, -32700, "Parse error"),
    };
    let Some(method) = message["method"]
        .as_str()
        .filter(|_| message["jsonrpc"] == "2.0")
    else {
        return invalid_request(stream, -32600, "Invalid Request");
    };
    let Some(id) = message.get("id") else {
        return http::respond_with_status(stream, "202 Accepted", "", None);
    };
    if !id.is_string() && !id.is_number() {
        return invalid_request(stream, -32600, "Invalid Request");
    }

    let mut reply = match method {
        "initialize" => json!({"result": {
            "protocolVersion": "2025-06-18",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER, "version": env!("CARGO_PKG_VERSION")},
        }}),
        "ping" => json!({"result": {}}),
        "tools/list" => {
            let mut tool = super::tools::sleep_definition();
            tool["annotations"] =
                json!({"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false});
            json!({"result": {"tools": [tool]}})
        }
        "tools/call" if message["params"]["name"] == TOOL => {
            let request_id = format!("mcp:{id}");
            let result = super::validate_request_id(&request_id).and_then(|()| {
                let input = message["params"]
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                call_tool(sender, stop, request_id, TOOL, input)
            });
            json!({"result": result.unwrap_or_else(|error| json!({"content": [{"type": "text", "text": error}], "isError": true}))})
        }
        "tools/call" => json!({"error": {"code": -32602, "message": "Unknown tool"}}),
        _ => json!({"error": {"code": -32601, "message": "Method not found"}}),
    };
    reply["jsonrpc"] = json!("2.0");
    reply["id"] = id.clone();
    http::respond_with_status(stream, "200 OK", "", Some(reply));
}

fn invalid_request(stream: &mut TcpStream, code: i32, message: &str) {
    http::respond_with_status(
        stream,
        "400 Bad Request",
        "",
        Some(json!({"jsonrpc": "2.0", "id": null, "error": {"code": code, "message": message}})),
    );
}
