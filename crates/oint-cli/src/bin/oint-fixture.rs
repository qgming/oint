//! Deterministic, local-only JSONL fixture used by NSH/UI integration tests.
//! Protocol is intentionally separate from native backend wire protocols.
//!
//! The prompt worker is deliberately asynchronous: the stdin reader remains
//! live while a turn is delayed or waiting for an approval, so tests exercise
//! the same cancel/approval races as a native long-lived CLI without a model,
//! network, credentials, or a paid service.
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    io::{self, BufRead, Write},
    process::{Command, Stdio},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

enum Message {
    Input(Result<Value, ()>),
    Eof,
    Output(Value),
    Finished(String),
}

#[derive(Clone, Copy)]
enum Decision {
    Allow,
    Deny,
    Cancel,
}

struct TurnControl {
    cancelled: AtomicBool,
    terminal: AtomicBool,
    decision: Mutex<Option<Decision>>,
    decision_ready: Condvar,
}

impl TurnControl {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            terminal: AtomicBool::new(false),
            decision: Mutex::new(None),
            decision_ready: Condvar::new(),
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.decide(Decision::Cancel);
    }

    fn decide(&self, decision: Decision) {
        let mut current = self.decision.lock().unwrap();
        if current.is_none() {
            *current = Some(decision);
        }
        self.decision_ready.notify_all();
    }

    fn wait_for_decision(&self) -> Decision {
        let mut current = self.decision.lock().unwrap();
        loop {
            if let Some(decision) = *current {
                return decision;
            }
            if self.cancelled.load(Ordering::Acquire) {
                return Decision::Cancel;
            }
            current = self.decision_ready.wait(current).unwrap();
        }
    }

    fn claim_terminal(&self) -> bool {
        self.terminal
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

fn main() {
    let mut args = env::args();
    let _program = args.next();
    match args.next().as_deref() {
        Some("--fixture-descendant") => descendant_process(),
        Some("--fixture-root") => root_with_descendant(),
        Some("--fixture-exit-with-frames") => root_exit_with_final_frames(),
        _ => run_protocol(),
    }
}

fn root_exit_with_final_frames() {
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for index in 0..256 {
        emit(&mut stdout, json!({"type":"chunk","index":index}));
    }
    emit(
        &mut stdout,
        json!({"type":"token_usage","input_tokens":512,"output_tokens":7}),
    );
    emit(
        &mut stdout,
        json!({"type":"turn_completed","status":"completed"}),
    );
}

fn descendant_process() {
    // The parent process owns the stdout pipe. Keeping this process alive keeps
    // that exact inherited pipe open after the root exits, which lets the
    // Windows Job integration test prove that dispose owns the descendant too.
    loop {
        thread::sleep(Duration::from_secs(60));
    }
}

fn root_with_descendant() {
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let child_result = env::current_exe().and_then(|exe| {
        Command::new(exe)
            .arg("--fixture-descendant")
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
    });
    match child_result {
        Ok(_child) => emit(&mut stdout, json!({"type":"root_spawned"})),
        Err(error) => emit(
            &mut stdout,
            json!({"type":"error","error":"spawn_descendant","detail":error.to_string()}),
        ),
    }
}

fn run_protocol() {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let (tx, rx) = mpsc::channel::<Message>();

    let input_tx = tx.clone();
    let reader = thread::spawn(move || {
        for line in stdin.lock().lines() {
            let parsed = line
                .map_err(|_| ())
                .and_then(|line| serde_json::from_str::<Value>(&line).map_err(|_| ()));
            if input_tx.send(Message::Input(parsed)).is_err() {
                return;
            }
        }
        let _ = input_tx.send(Message::Eof);
    });

    let mut active: HashMap<String, Arc<TurnControl>> = HashMap::new();
    let mut workers: Vec<JoinHandle<()>> = Vec::new();
    while let Ok(message) = rx.recv() {
        match message {
            Message::Input(Err(())) => {
                emit(&mut stdout, json!({"type":"error","error":"invalid_json"}))
            }
            Message::Input(Ok(frame)) => {
                handle_input(frame, &mut stdout, &tx, &mut active, &mut workers)
            }
            Message::Output(value) => emit(&mut stdout, value),
            Message::Finished(id) => {
                active.remove(&id);
            }
            Message::Eof => break,
        }
    }

    for control in active.values() {
        control.cancel();
    }
    for worker in workers {
        let _ = worker.join();
    }
    let _ = reader.join();
}

fn handle_input(
    frame: Value,
    stdout: &mut impl Write,
    tx: &Sender<Message>,
    active: &mut HashMap<String, Arc<TurnControl>>,
    workers: &mut Vec<JoinHandle<()>>,
) {
    match frame
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
    {
        "init" => emit(
            stdout,
            json!({"type":"ready","id":frame.get("id").cloned().unwrap_or(Value::Null),"backend":"oint-fixture","capabilities":{"approval":true,"cancel":true}}),
        ),
        "get_state" => emit(
            stdout,
            json!({"type":"state","id":frame.get("id").cloned().unwrap_or(Value::Null),"sessionId":"fixture-session","active":!active.is_empty()}),
        ),
        "prompt" => start_prompt(frame, tx, active, workers),
        "approval" => answer_approval(frame, stdout, active),
        "cancel" => cancel_prompt(frame, active),
        "dispose" => {
            for control in active.values() {
                control.cancel();
            }
            emit(stdout, json!({"type":"disposed"}));
            // The caller closes stdin after this response. The workers are
            // joined by run_protocol after the event loop exits.
            active.clear();
        }
        _ => emit(
            stdout,
            json!({"type":"error","id":frame.get("id").cloned().unwrap_or(Value::Null),"error":"unknown_type"}),
        ),
    }
}

fn start_prompt(
    frame: Value,
    tx: &Sender<Message>,
    active: &mut HashMap<String, Arc<TurnControl>>,
    workers: &mut Vec<JoinHandle<()>>,
) {
    let id = frame
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("fixture-turn")
        .to_owned();
    if active.contains_key(&id) {
        let _ = tx.send(Message::Output(json!({
            "type":"error", "id":id, "error":"duplicate_turn"
        })));
        return;
    }
    let text = frame
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let delay_ms = frame
        .get("delay_ms")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(10_000);
    let approval = frame
        .get("approval")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let control = Arc::new(TurnControl::new());
    active.insert(id.clone(), control.clone());
    let worker_tx = tx.clone();
    workers.push(thread::spawn(move || {
        if !wait_delay(&control, delay_ms) {
            complete(&control, &worker_tx, &id, "cancelled", None);
            return;
        }
        if approval {
            if control.is_cancelled() {
                complete(&control, &worker_tx, &id, "cancelled", None);
                return;
            }
            let _ = worker_tx.send(Message::Output(json!({
                "type":"permission",
                "id":format!("approval-{id}"),
                "turn_id":id,
                "tool":"fixture_write",
                "input":{},
                "options":[{"id":"allow","label":"Allow"},{"id":"deny","label":"Deny"}]
            })));
            match control.wait_for_decision() {
                Decision::Allow => {
                    complete(&control, &worker_tx, &id, "completed", Some("approved"))
                }
                Decision::Deny => complete(&control, &worker_tx, &id, "denied", None),
                Decision::Cancel => complete(&control, &worker_tx, &id, "cancelled", None),
            }
        } else if control.is_cancelled() {
            complete(&control, &worker_tx, &id, "cancelled", None);
        } else {
            complete(&control, &worker_tx, &id, "completed", Some(&text));
        }
    }));
}

fn wait_delay(control: &TurnControl, delay_ms: u64) -> bool {
    let deadline = Instant::now() + Duration::from_millis(delay_ms);
    while Instant::now() < deadline {
        if control.is_cancelled() {
            return false;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        thread::sleep(remaining.min(Duration::from_millis(10)));
    }
    !control.is_cancelled()
}

fn complete(
    control: &TurnControl,
    tx: &Sender<Message>,
    id: &str,
    status: &str,
    text: Option<&str>,
) {
    if control.claim_terminal() {
        if status == "completed" {
            let _ = tx.send(Message::Output(
                json!({"type":"text","id":id,"text":"fixture: "}),
            ));
            let _ = tx.send(Message::Output(
                json!({"type":"text","id":id,"text":text.unwrap_or_default()}),
            ));
        }
        let _ = tx.send(Message::Output(
            json!({"type":"done","id":id,"status":status}),
        ));
    }
    let _ = tx.send(Message::Finished(id.to_owned()));
}

fn answer_approval(
    frame: Value,
    stdout: &mut impl Write,
    active: &HashMap<String, Arc<TurnControl>>,
) {
    let approval_id = frame.get("id").and_then(Value::as_str).unwrap_or_default();
    let turn = frame
        .get("turn_id")
        .and_then(Value::as_str)
        .or_else(|| approval_id.strip_prefix("approval-"))
        .unwrap_or(approval_id);
    let Some(control) = active.get(turn) else {
        emit(
            stdout,
            json!({"type":"error","id":approval_id,"error":"unknown_approval"}),
        );
        return;
    };
    let decision = match frame.get("decision").and_then(Value::as_str) {
        Some("cancel") => Decision::Cancel,
        Some("deny") => Decision::Deny,
        Some("allow") => Decision::Allow,
        _ if frame.get("allow").and_then(Value::as_bool).unwrap_or(false) => Decision::Allow,
        _ => Decision::Deny,
    };
    control.decide(decision);
}

fn cancel_prompt(frame: Value, active: &HashMap<String, Arc<TurnControl>>) {
    let id = frame
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("fixture-turn");
    if let Some(control) = active.get(id) {
        control.cancel();
    }
}

fn emit(out: &mut impl Write, value: Value) {
    let _ = serde_json::to_writer(&mut *out, &value);
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}
