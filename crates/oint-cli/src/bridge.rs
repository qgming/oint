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
const POLL_INTERVAL: Duration = Duration::from_millis(50);

mod http;
mod mcp;
pub mod tools;
pub(crate) use mcp::install_filtered_mcp;
pub use mcp::{
    install_mcp, install_mcp_with_options, install_mcp_with_persistent, node_executable,
};

#[derive(Clone, PartialEq, Eq)]
pub struct BridgeConfig {
    pub endpoint: String,
    pub token: String,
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
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("无法启动本地 CLI 桥接：{error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("无法配置本地 CLI 桥接：{error}"))?;
        let address = listener
            .local_addr()
            .map_err(|error| format!("无法读取本地 CLI 桥接地址：{error}"))?;
        let config = BridgeConfig {
            endpoint: format!("http://127.0.0.1:{}/", address.port()),
            token: random_token(),
        };
        let (sender, requests) = mpsc::sync_channel(MAX_REQUESTS);
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = stop.clone();
        let thread_config = config.clone();
        let worker = thread::Builder::new()
            .name("oint-cli-bridge".into())
            .spawn(move || accept_loop(listener, thread_stop, thread_config, sender))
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
                        handle_stream(stream, stop, config, sender);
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
) {
    let result = (|| -> Result<Value, String> {
        let request = http::read_request(&mut stream, &stop)?;
        if request.method != "POST" {
            return Err("bridge method not allowed".into());
        }
        let authorization = request
            .headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))
            .map(|(_, value)| value.as_str())
            .unwrap_or_default();
        if authorization != format!("Bearer {}", config.token) {
            return Err("bridge authorization failed".into());
        }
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
                let (reply, result) = mpsc::channel();
                sender
                    .try_send(BridgeRequest::ToolCall {
                        request_id,
                        name: name.into(),
                        input,
                        reply,
                    })
                    .map_err(queue_error)?;
                wait_reply(result, &stop, "tool")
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
                wait_reply(result, &stop, "permission")
            }
            _ => Err("bridge route not found".into()),
        }
    })();
    http::respond(&mut stream, result);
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
) -> Result<Value, String> {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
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
    if id.is_empty() || id.len() > 512 || id.chars().any(char::is_control) {
        return Err("bridge requestId invalid".into());
    }
    Ok(id.to_owned())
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
