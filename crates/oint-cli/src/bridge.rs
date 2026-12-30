//! Authenticated, per-connection loopback bridge used by native CLI helpers.

use serde_json::{Value, json};
use std::{
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender, TryRecvError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const MAX_CONNECTIONS: usize = 32;
const MAX_REQUESTS: usize = 128;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(3600);
const SLEEP_REQUEST_TIMEOUT: Duration = Duration::from_secs(3600 + 30);
const POLL_INTERVAL: Duration = Duration::from_millis(50);

mod http;
mod mcp;
mod sleep_mcp;
pub mod tools;
pub(crate) use mcp::install_filtered_mcp;
pub use mcp::{
    install_mcp, install_mcp_with_options, install_mcp_with_persistent, node_executable,
};
pub(crate) use sleep_mcp::{TOKEN_ENV as SLEEP_MCP_TOKEN_ENV, server_config as sleep_mcp_config};

#[derive(Clone, PartialEq, Eq)]
pub struct BridgeConfig {
    pub endpoint: String,
    pub token: String,
}

impl BridgeConfig {
    pub(crate) fn is_sleep_mcp(&self) -> bool {
        self.endpoint.ends_with(sleep_mcp::PATH)
    }
}

impl std::fmt::Debug for BridgeConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("BridgeConfig")
            .field("endpoint", &self.endpoint)
            .field("token", &"[redacted]")
            .finish()
    }
}

pub enum BridgeRequest {
    ToolCall {
        request_id: String,
        name: String,
        input: Value,
        reply: Sender<Result<Value, String>>,
    },
    Permission {
        request_id: String,
        kind: String,
        title: String,
        input: Value,
        reply: Sender<Result<Value, String>>,
    },
    Ready {
        backend: String,
        token: String,
    },
}

impl std::fmt::Debug for BridgeRequest {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ToolCall {
                request_id, name, ..
            } => formatter
                .debug_struct("ToolCall")
                .field("request_id", request_id)
                .field("name", name)
                .finish_non_exhaustive(),
            Self::Permission {
                request_id,
                kind,
                title,
                ..
            } => formatter
                .debug_struct("Permission")
                .field("request_id", request_id)
                .field("kind", kind)
                .field("title", title)
                .finish_non_exhaustive(),
            Self::Ready { backend, .. } => formatter
                .debug_struct("Ready")
                .field("backend", backend)
                .finish_non_exhaustive(),
        }
    }
}

pub struct Bridge {
    config: BridgeConfig,
    requests: Receiver<BridgeRequest>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl std::fmt::Debug for Bridge {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Bridge")
            .field("endpoint", &self.config.endpoint)
            .finish_non_exhaustive()
    }
}

impl Bridge {
    pub fn bind() -> Result<Self, String> {
        Self::bind_with_routes(false)
    }

    /// The credential for this listener only grants access to the wait tool.
    pub fn bind_sleep_mcp() -> Result<Self, String> {
        Self::bind_with_routes(true)
    }

    fn bind_with_routes(sleep_mcp: bool) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("无法启动本地 CLI 桥接：{error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("无法配置本地 CLI 桥接：{error}"))?;
        let address = listener
            .local_addr()
            .map_err(|error| format!("无法读取本地 CLI 桥接地址：{error}"))?;
        let path = if sleep_mcp { sleep_mcp::PATH } else { "/" };
        let config = BridgeConfig {
            endpoint: format!("http://127.0.0.1:{}{path}", address.port()),
            token: random_token(),
        };
        let (sender, requests) = mpsc::sync_channel(MAX_REQUESTS);
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = stop.clone();
        let thread_config = config.clone();
        let worker = thread::Builder::new()
            .name("oint-cli-bridge".into())
            .spawn(move || accept_loop(listener, thread_stop, thread_config, sender, sleep_mcp))
            .map_err(|error| format!("无法启动本地 CLI 桥接线程：{error}"))?;
        Ok(Self {
            config,
            requests,
            stop,
            worker: Some(worker),
        })
    }

    pub fn config(&self) -> BridgeConfig {
        self.config.clone()
    }

    pub fn try_recv(&self) -> Result<BridgeRequest, TryRecvError> {
        self.requests.try_recv()
    }

    pub fn close(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.close();
    }
}

fn accept_loop(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    config: BridgeConfig,
    sender: SyncSender<BridgeRequest>,
    sleep_mcp: bool,
) {
    let active = Arc::new(AtomicUsize::new(0));
    let mut workers: Vec<JoinHandle<()>> = Vec::new();
    while !stop.load(Ordering::Acquire) {
        let mut pending = Vec::with_capacity(workers.len());
        for worker in workers.drain(..) {
            if worker.is_finished() {
                let _ = worker.join();
            } else {
                pending.push(worker);
            }
        }
        workers = pending;
        match listener.accept() {
            Ok((mut stream, _)) => {
                if active.load(Ordering::Acquire) >= MAX_CONNECTIONS {
                    http::respond(&mut stream, Err("bridge connection limit reached".into()));
                    continue;
                }
                let stop = stop.clone();
                let config = config.clone();
                let sender = sender.clone();
                let active = active.clone();
                active.fetch_add(1, Ordering::AcqRel);
                let worker_active = active.clone();
                match thread::Builder::new()
                    .name("oint-cli-bridge-request".into())
                    .spawn(move || {
                        handle_stream(stream, stop, config, sender, sleep_mcp);
                        worker_active.fetch_sub(1, Ordering::AcqRel);
                    }) {
                    Ok(worker) => workers.push(worker),
                    Err(_) => {
                        active.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(4));
            }
            Err(_) => break,
        }
    }
    for worker in workers {
        let _ = worker.join();
    }
}

fn handle_stream(
    mut stream: TcpStream,
    stop: Arc<AtomicBool>,
    config: BridgeConfig,
    sender: SyncSender<BridgeRequest>,
    sleep_mcp: bool,
) {
    let request = match http::read_request(&mut stream, &stop) {
        Ok(request) => request,
        Err(error) => return http::respond(&mut stream, Err(error)),
    };
    if sleep_mcp {
        sleep_mcp::respond(&mut stream, request, &stop, &config, &sender);
        return;
    }
    let result = (|| -> Result<Value, String> {
        if request.method != "POST" {
            return Err("bridge method not allowed".into());
        }
        authenticate(&request, &config)?;
        let value: Value = serde_json::from_slice(&request.body)
            .map_err(|error| format!("bridge request is not JSON: {error}"))?;
        if stop.load(Ordering::Acquire) {
            return Err("bridge is closed".into());
        }
        match request.path.as_str() {
            "/ready" => {
                let backend = value
                    .get("backend")
                    .and_then(Value::as_str)
                    .ok_or("bridge ready backend missing")?;
                let token = value
                    .get("token")
                    .and_then(Value::as_str)
                    .ok_or("bridge ready token missing")?;
                sender
                    .try_send(BridgeRequest::Ready {
                        backend: backend.into(),
                        token: token.into(),
                    })
                    .map_err(queue_error)?;
                Ok(json!({"ready": true}))
            }
            "/tool" => {
                let request_id = request_id(&value)?;
                let name = value
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or("bridge tool name missing")?;
                let input = value.get("arguments").cloned().unwrap_or_else(|| json!({}));
                call_tool(&sender, &stop, request_id, name, input)
            }
            "/permission" => {
                let request_id = request_id(&value)?;
                let kind = value
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("permission");
                let title = value
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("CLI 权限请求");
                let input = value.get("input").cloned().unwrap_or_else(|| json!({}));
                let (reply, result) = mpsc::channel();
                sender
                    .try_send(BridgeRequest::Permission {
                        request_id,
                        kind: kind.into(),
                        title: title.into(),
                        input,
                        reply,
                    })
                    .map_err(queue_error)?;
                wait_reply(result, &stop, "permission", REQUEST_TIMEOUT)
            }
            _ => Err("bridge route not found".into()),
        }
    })();
    http::respond(&mut stream, result);
}

fn authenticate(request: &http::Request, config: &BridgeConfig) -> Result<(), String> {
    let expected = format!("Bearer {}", config.token);
    if request
        .headers
        .iter()
        .any(|(name, value)| name.eq_ignore_ascii_case("authorization") && value == &expected)
    {
        Ok(())
    } else {
        Err("bridge authorization failed".into())
    }
}

fn call_tool(
    sender: &SyncSender<BridgeRequest>,
    stop: &AtomicBool,
    request_id: String,
    name: &str,
    input: Value,
) -> Result<Value, String> {
    if stop.load(Ordering::Acquire) {
        return Err("bridge is closed".into());
    }
    let timeout = if name == "oint_sleep" {
        SLEEP_REQUEST_TIMEOUT
    } else {
        REQUEST_TIMEOUT
    };
    let (reply, result) = mpsc::channel();
    sender
        .try_send(BridgeRequest::ToolCall {
            request_id,
            name: name.into(),
            input,
            reply,
        })
        .map_err(queue_error)?;
    wait_reply(result, stop, "tool", timeout)
}

fn queue_error(error: mpsc::TrySendError<BridgeRequest>) -> String {
    match error {
        mpsc::TrySendError::Full(_) => "bridge request queue is full".into(),
        mpsc::TrySendError::Disconnected(_) => "bridge owner is gone".into(),
    }
}

fn wait_reply(
    result: Receiver<Result<Value, String>>,
    stop: &AtomicBool,
    kind: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if stop.load(Ordering::Acquire) {
            return Err("bridge is closed".into());
        }
        if Instant::now() >= deadline {
            return Err(format!("bridge {kind} timed out"));
        }
        match result.recv_timeout(POLL_INTERVAL) {
            Ok(value) => return value,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                return Err(format!("bridge {kind} owner closed"));
            }
        }
    }
}

fn request_id(value: &Value) -> Result<String, String> {
    let id = value
        .get("requestId")
        .and_then(Value::as_str)
        .ok_or("bridge requestId missing")?;
    validate_request_id(id)?;
    Ok(id.to_owned())
}

fn validate_request_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 512 || id.chars().any(char::is_control) {
        return Err("bridge requestId invalid".into());
    }
    Ok(())
}

fn random_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

#[cfg(test)]
mod tests;
