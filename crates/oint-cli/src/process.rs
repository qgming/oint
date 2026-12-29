//! One writer, bounded queues, continuously drained diagnostics and explicit ownership.
//! Windows starts suspended, assigns an unnamed non-inheritable Job, then resumes.
//! A root exit is a notification, not disposal of its descendants.

use crate::jsonl::{DecodeError, JsonlDecoder};
use serde_json::Value;
use std::{
    collections::VecDeque,
    fmt,
    io::{self, Read, Write},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TrySendError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[path = "process/capture.rs"]
mod capture;
pub(crate) use capture::capture;

#[cfg(windows)]
#[path = "process_windows.rs"]
mod platform;
#[cfg(windows)]
pub use platform::Terminal;
#[cfg(not(windows))]
#[path = "process_unsupported.rs"]
mod platform;

#[derive(Debug, Clone)]
pub struct ProcessOptions {
    pub max_frame_bytes: usize,
    pub stdout_queue_frames: usize,
    pub stdin_queue_frames: usize,
    pub control_queue_frames: usize,
    pub stderr_tail_bytes: usize,
    pub send_timeout: Duration,
    pub dispose_timeout: Duration,
    /// Exact sensitive strings removed when diagnostics are requested. Diagnostics
    /// are never logged automatically; callers must also avoid exposing local paths.
    pub redact: Vec<String>,
}
impl Default for ProcessOptions {
    fn default() -> Self {
        Self {
            max_frame_bytes: 1024 * 1024,
            stdout_queue_frames: 64,
            stdin_queue_frames: 4,
            control_queue_frames: 4,
            stderr_tail_bytes: 16 * 1024,
            send_timeout: Duration::from_secs(5),
            dispose_timeout: Duration::from_secs(5),
            redact: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProcessError {
    InvalidInput(String),
    Io {
        operation: &'static str,
        code: Option<i32>,
    },
    Decode(DecodeError),
    StdoutBackpressure,
    FrameTooLarge {
        limit: usize,
    },
    QueueTimeout,
    /// Part of a frame may have been written. The connection has been stopped;
    /// the caller must not retry the operation automatically.
    SendTimeout {
        outcome_unknown: bool,
    },
    Timeout,
    Closed,
    CleanupUnconfirmed,
    UnsupportedPlatform,
}
impl fmt::Display for ProcessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for ProcessError {}
fn io_error(operation: &'static str, error: io::Error) -> ProcessError {
    ProcessError::Io {
        operation,
        code: error.raw_os_error(),
    }
}

// A root process may exit while the independent stdout reader is still
// delivering bytes already written to the pipe. Wait for EOF before reporting
// exit, with a bound for descendants that inherit and keep stdout open.
const STDOUT_EXIT_DRAIN_GRACE: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, PartialEq)]
pub enum ProcessEvent {
    Frame(Value),
    StdoutClosed,
    Exited { code: Option<i32> },
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisposeReport {
    pub root_exit_code: Option<i32>,
    pub active_processes: u32,
    pub forced: bool,
}

struct WriteRequest {
    bytes: Vec<u8>,
    complete: SyncSender<Result<(), ProcessError>>,
}
struct Shared {
    owner: Mutex<platform::Owner>,
    stopped: AtomicBool,
    fatal: Mutex<Option<ProcessError>>,
    stderr: Mutex<VecDeque<u8>>,
    root: Mutex<Option<Option<i32>>>,
    stdout_finished: AtomicBool,
}

#[derive(Clone)]
pub struct ProcessStop {
    shared: std::sync::Weak<Shared>,
}

impl ProcessStop {
    pub fn is_active(&self) -> bool {
        self.shared
            .upgrade()
            .is_some_and(|shared| !shared.stopped.load(Ordering::Acquire))
    }

    pub fn terminate(&self) -> Result<(), ProcessError> {
        let Some(shared) = self.shared.upgrade() else {
            return Ok(());
        };
        shared.stopped.store(true, Ordering::Release);
        let mut owner = shared
            .owner
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        owner.terminate()
    }
}
impl Shared {
    fn fail(&self, error: ProcessError) {
        let mut fatal = self.fatal.lock().unwrap();
        if fatal.is_none() {
            *fatal = Some(error);
        }
        drop(fatal);
        self.stopped.store(true, Ordering::Release);
        // Termination is limited to this exact retained Job, never a name/PID search.
        let _ = self.owner.lock().unwrap().terminate();
    }
}

pub struct ManagedProcess {
    shared: Arc<Shared>,
    normal: Option<SyncSender<WriteRequest>>,
    control: Option<SyncSender<WriteRequest>>,
    events: Mutex<Receiver<ProcessEvent>>,
    options: ProcessOptions,
    threads: Vec<JoinHandle<()>>,
    root_exit_drain: Mutex<Option<Instant>>,
    disposed: Option<DisposeReport>,
}

pub(crate) fn codex_version(exe: &Path) -> Result<String, String> {
    let cwd = exe.parent().ok_or("Codex 安装目录无效")?;
    let mut child = platform::spawn(exe, &["--version".into()], cwd)
        .map_err(|error| format!("无法探测 Codex 版本: {error}"))?;
    drop(child.stdin);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.owner.poll_exit().map_err(|error| error.to_string())? {
            Some(Some(0)) => break,
            Some(_) => return Err("Codex --version 失败".into()),
            None if Instant::now() >= deadline => return Err("Codex --version 超时".into()),
            None => thread::sleep(Duration::from_millis(5)),
        }
    }
    child.owner.release();
    let mut stdout = String::new();
    child
        .stdout
        .take(512)
        .read_to_string(&mut stdout)
        .map_err(|error| error.to_string())?;
    stdout
        .split_whitespace()
        .find(|part| part.starts_with(|ch: char| ch.is_ascii_digit()) && part.contains('.'))
        .map(str::to_owned)
        .ok_or_else(|| "无法识别 Codex 版本".into())
}

impl ManagedProcess {
    pub fn stop_handle(&self) -> ProcessStop {
        ProcessStop {
            shared: Arc::downgrade(&self.shared),
        }
    }

    pub fn spawn(
        exe: impl AsRef<Path>,
        argv: &[String],
        cwd: impl AsRef<Path>,
    ) -> Result<Self, ProcessError> {
        Self::spawn_with_options(exe, argv, cwd, ProcessOptions::default())
    }

    pub fn spawn_with_options(
        exe: impl AsRef<Path>,
        argv: &[String],
        cwd: impl AsRef<Path>,
        options: ProcessOptions,
    ) -> Result<Self, ProcessError> {
        Self::spawn_with_environment(exe.as_ref(), argv, cwd.as_ref(), options, &[])
    }

    pub(crate) fn spawn_with_environment(
        exe: &Path,
        argv: &[String],
        cwd: &Path,
        options: ProcessOptions,
        environment: &[(&str, &str)],
    ) -> Result<Self, ProcessError> {
        if !exe.is_absolute() || !cwd.is_absolute() || !exe.is_file() || !cwd.is_dir() {
            return Err(ProcessError::InvalidInput(
                "executable and cwd must be existing absolute paths".into(),
            ));
        }
        if options.max_frame_bytes == 0
            || options.stdout_queue_frames == 0
            || options.stdin_queue_frames == 0
            || options.control_queue_frames == 0
        {
            return Err(ProcessError::InvalidInput(
                "frame and queue limits must be positive".into(),
            ));
        }
        let spawned = platform::spawn_with_environment(exe, argv, cwd, environment)?;
        let shared = Arc::new(Shared {
            owner: Mutex::new(spawned.owner),
            stopped: AtomicBool::new(false),
            fatal: Mutex::new(None),
            stderr: Mutex::new(VecDeque::new()),
            root: Mutex::new(None),
            stdout_finished: AtomicBool::new(false),
        });
        let (events_tx, events_rx) = mpsc::sync_channel(options.stdout_queue_frames);
        let (normal_tx, normal_rx) = mpsc::sync_channel(options.stdin_queue_frames);
        let (control_tx, control_rx) = mpsc::sync_channel(options.control_queue_frames);
        let mut threads = Vec::new();
        {
            let state = shared.clone();
            let frame_limit = options.max_frame_bytes;
            threads.push(thread::spawn(move || {
                read_stdout(spawned.stdout, state, events_tx, frame_limit)
            }));
        }
        {
            let state = shared.clone();
            let limit = options.stderr_tail_bytes;
            threads.push(thread::spawn(move || {
                read_stderr(spawned.stderr, state, limit)
            }));
        }
        {
            let state = shared.clone();
            threads.push(thread::spawn(move || {
                write_stdin(spawned.stdin, state, normal_rx, control_rx)
            }));
        }
        Ok(Self {
            shared,
            normal: Some(normal_tx),
            control: Some(control_tx),
            events: Mutex::new(events_rx),
            options,
            threads,
            root_exit_drain: Mutex::new(None),
            disposed: None,
        })
    }

    pub fn send(&self, value: Value) -> Result<(), ProcessError> {
        self.send_on(value, false, self.options.send_timeout)
    }
    /// Reserved capacity for approvals/cancellation. Frames never interleave.
    pub fn send_control(&self, value: Value) -> Result<(), ProcessError> {
        self.send_on(value, true, self.options.send_timeout)
    }
    pub fn send_timeout(&self, value: Value, timeout: Duration) -> Result<(), ProcessError> {
        self.send_on(value, false, timeout)
    }
    fn send_on(&self, value: Value, priority: bool, timeout: Duration) -> Result<(), ProcessError> {
        if self.shared.stopped.load(Ordering::Acquire) {
            return Err(ProcessError::Closed);
        }
        let mut bytes = LimitedBuffer {
            bytes: Vec::new(),
            limit: self.options.max_frame_bytes,
        };
        serde_json::to_writer(&mut bytes, &value).map_err(|_| ProcessError::FrameTooLarge {
            limit: self.options.max_frame_bytes,
        })?;
        bytes.bytes.push(b'\n');
        let (tx, rx) = mpsc::sync_channel(1);
        let mut request = WriteRequest {
            bytes: bytes.bytes,
            complete: tx,
        };
        let sender = (if priority {
            &self.control
        } else {
            &self.normal
        })
        .as_ref()
        .ok_or(ProcessError::Closed)?;
        let deadline = Instant::now() + timeout;
        loop {
            if self.shared.stopped.load(Ordering::Acquire) {
                return Err(ProcessError::Closed);
            }
            match sender.try_send(request) {
                Ok(()) => break,
                Err(TrySendError::Disconnected(_)) => return Err(ProcessError::Closed),
                Err(TrySendError::Full(r)) => request = r,
            }
            if Instant::now() >= deadline {
                return Err(ProcessError::QueueTimeout);
            }
            thread::sleep(Duration::from_millis(1));
        }
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(ProcessError::Closed),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let error = ProcessError::SendTimeout {
                    outcome_unknown: true,
                };
                self.shared.fail(error.clone());
                Err(error)
            }
        }
    }

    /// Polls the root handle without releasing Job ownership. Buffered stdout is
    /// drained before root exit when possible, with a bounded grace for inherited
    /// descendant stdout that keeps the pipe open.
    pub fn recv_timeout(&self, timeout: Duration) -> Result<ProcessEvent, ProcessError> {
        let deadline = Instant::now() + timeout;
        let events = self.events.lock().unwrap();
        loop {
            match events.try_recv() {
                Ok(event) => return Ok(event),
                Err(mpsc::TryRecvError::Empty | mpsc::TryRecvError::Disconnected) => {}
            }
            if let Some(error) = self.shared.fatal.lock().unwrap().clone() {
                return Err(error);
            }
            let root_code = {
                let mut root = self.shared.root.lock().unwrap();
                if root.is_none()
                    && let Some(code) = self.shared.owner.lock().unwrap().poll_exit()?
                {
                    *root = Some(code);
                }
                *root
            };
            if let Some(code) = root_code {
                // The event queue is checked first on every pass so frames
                // already decoded are delivered before exit. This grace also
                // lets the reader consume frames still buffered in the OS pipe.
                let drain_deadline = self.root_exit_drain_deadline();
                if self.shared.stdout_finished.load(Ordering::Acquire)
                    || Instant::now() >= drain_deadline
                {
                    return Ok(ProcessEvent::Exited { code });
                }
            }
            if self.disposed.is_some() {
                return Err(ProcessError::Closed);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(ProcessError::Timeout);
            }
            let wait = root_code
                .map(|_| {
                    self.root_exit_drain_deadline()
                        .saturating_duration_since(now)
                })
                .unwrap_or(Duration::from_millis(5))
                .min(Duration::from_millis(5))
                .min(deadline.saturating_duration_since(now));
            match events.recv_timeout(wait) {
                Ok(event) => return Ok(event),
                Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {}
            }
        }
    }

    fn root_exit_drain_deadline(&self) -> Instant {
        let mut deadline = self.root_exit_drain.lock().unwrap();
        *deadline.get_or_insert_with(|| Instant::now() + STDOUT_EXIT_DRAIN_GRACE)
    }

    pub fn active_processes(&self) -> Result<u32, ProcessError> {
        self.shared.owner.lock().unwrap().active_processes()
    }
    pub fn root_exit_code(&self) -> Result<Option<Option<i32>>, ProcessError> {
        self.shared.owner.lock().unwrap().poll_exit()
    }

    /// Lossy UTF-8 is only used for diagnostics, never for wire frames. Known
    /// secrets and credential-bearing lines are redacted; output remains bounded.
    pub fn stderr_tail(&self) -> String {
        let bytes: Vec<u8> = self.shared.stderr.lock().unwrap().iter().copied().collect();
        let mut text = String::from_utf8_lossy(&bytes).into_owned();
        for secret in &self.options.redact {
            if !secret.is_empty() {
                text = text.replace(secret, "[redacted]");
            }
        }
        let text = text
            .lines()
            .map(|line| {
                let lower = line.to_ascii_lowercase();
                if [
                    "authorization",
                    "api_key",
                    "api-key",
                    "access_token",
                    "password",
                    "bearer ",
                    "sk-ant-",
                ]
                .iter()
                .any(|s| lower.contains(s))
                {
                    "[redacted credential-bearing diagnostic]"
                } else {
                    line
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let mut start = text.len().saturating_sub(self.options.stderr_tail_bytes);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text[start..].into()
    }

    /// Idempotent on success; cleanup failures retain Job ownership and can be
    /// retried. First closes stdin and waits briefly, then terminates only this Job.
    pub fn dispose(&mut self) -> Result<DisposeReport, ProcessError> {
        if let Some(report) = &self.disposed {
            return Ok(report.clone());
        }
        self.shared.stopped.store(true, Ordering::Release);
        self.normal.take();
        self.control.take();
        let deadline = Instant::now() + self.options.dispose_timeout;
        let grace =
            Instant::now() + Duration::from_millis(100).min(self.options.dispose_timeout / 2);
        while Instant::now() < grace && self.active_processes()? != 0 {
            thread::sleep(Duration::from_millis(2));
        }
        let forced = self.active_processes()? != 0;
        if forced {
            let mut owner = self.shared.owner.lock().unwrap();
            owner.terminate()?;
        }
        while self.active_processes()? != 0 {
            if Instant::now() >= deadline {
                return Err(ProcessError::CleanupUnconfirmed);
            }
            thread::sleep(Duration::from_millis(2));
        }
        let code = self.shared.owner.lock().unwrap().poll_exit()?.flatten();
        while let Some(worker) = self.threads.pop() {
            while !worker.is_finished() {
                if Instant::now() >= deadline {
                    self.threads.push(worker);
                    return Err(ProcessError::CleanupUnconfirmed);
                }
                thread::sleep(Duration::from_millis(2));
            }
            if worker.join().is_err() {
                return Err(ProcessError::CleanupUnconfirmed);
            }
        }
        self.shared.owner.lock().unwrap().release();
        let report = DisposeReport {
            root_exit_code: code,
            active_processes: 0,
            forced,
        };
        self.disposed = Some(report.clone());
        Ok(report)
    }
}
impl Drop for ManagedProcess {
    fn drop(&mut self) {
        let _ = self.dispose();
    }
}

struct LimitedBuffer {
    bytes: Vec<u8>,
    limit: usize,
}
impl Write for LimitedBuffer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.len() > self.limit.saturating_sub(self.bytes.len()) {
            return Err(io::Error::other("frame limit exceeded"));
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn read_stdout(
    mut pipe: impl Read,
    state: Arc<Shared>,
    tx: SyncSender<ProcessEvent>,
    limit: usize,
) {
    let mut decoder = JsonlDecoder::new(limit);
    let mut buf = [0; 8192];
    loop {
        let len = match pipe.read(&mut buf) {
            Ok(0) => {
                if let Err(e) = decoder.finish() {
                    state.fail(ProcessError::Decode(e));
                }
                let _ = tx.try_send(ProcessEvent::StdoutClosed);
                state.stdout_finished.store(true, Ordering::Release);
                return;
            }
            Ok(len) => len,
            Err(e) => {
                if !state.stopped.load(Ordering::Acquire) {
                    state.fail(io_error("read stdout", e));
                }
                state.stdout_finished.store(true, Ordering::Release);
                return;
            }
        };
        let frames = match decoder.push(&buf[..len]) {
            Ok(frames) => frames,
            Err(e) => {
                state.fail(ProcessError::Decode(e));
                state.stdout_finished.store(true, Ordering::Release);
                return;
            }
        };
        for frame in frames {
            let mut event = ProcessEvent::Frame(frame);
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match tx.try_send(event) {
                    Ok(()) => break,
                    Err(TrySendError::Disconnected(_)) => {
                        state.stdout_finished.store(true, Ordering::Release);
                        return;
                    }
                    Err(TrySendError::Full(pending)) => event = pending,
                }
                if state.stopped.load(Ordering::Acquire) {
                    state.stdout_finished.store(true, Ordering::Release);
                    return;
                }
                if Instant::now() >= deadline {
                    state.fail(ProcessError::StdoutBackpressure);
                    state.stdout_finished.store(true, Ordering::Release);
                    return;
                }
                thread::sleep(Duration::from_millis(1));
            }
        }
    }
}
fn read_stderr(mut pipe: impl Read, state: Arc<Shared>, limit: usize) {
    let mut buf = [0; 4096];
    while let Ok(len) = pipe.read(&mut buf) {
        if len == 0 {
            break;
        }
        let mut ring = state.stderr.lock().unwrap();
        for byte in &buf[..len] {
            if limit == 0 {
                continue;
            }
            if ring.len() == limit {
                ring.pop_front();
            }
            ring.push_back(*byte);
        }
    }
}
fn write_stdin(
    mut pipe: impl Write,
    state: Arc<Shared>,
    normal: Receiver<WriteRequest>,
    control: Receiver<WriteRequest>,
) {
    while !state.stopped.load(Ordering::Acquire) {
        let request = match control.try_recv() {
            Ok(request) => request,
            Err(_) => match normal.recv_timeout(Duration::from_millis(5)) {
                Ok(request) => request,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => match control.try_recv() {
                    Ok(r) => r,
                    Err(_) => return,
                },
            },
        };
        let result = pipe
            .write_all(&request.bytes)
            .and_then(|_| pipe.flush())
            .map_err(|e| io_error("write stdin", e));
        if let Err(error) = &result {
            state.fail(error.clone());
        }
        let failed = result.is_err();
        let _ = request.complete.send(result);
        if failed {
            return;
        }
    }
}
