use super::*;
use std::{
    fs,
    io::{Read, Write},
};

const RETRY_SCRIPT: &str = r#"
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const resumed = process.argv.includes("--session");
const mode = readFileSync("retry-mode.txt", "utf8").trim();
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.type !== "prompt") {
    const data = frame.type === "get_state" ? { sessionId: "native-retry" }
      : frame.type === "get_commands" ? { commands: [] } : {};
    process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data }) + "\n");
    if (mode === "sleep" && frame.type === "abort") {
      process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: true }) + "\n");
    }
    return;
  }
  appendFileSync("prompts.jsonl", JSON.stringify({ resumed, message: frame.message }) + "\n");
  if ((mode === "recover" || mode === "cancel") && !resumed) { process.exit(17); return; }
  if (mode === "remote" && !resumed) {
    process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: false, code: 503, error: "Service temporarily unavailable" }) + "\n");
    return;
  }
  if (mode === "recover" || mode === "remote") {
    process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data: { disposition: "handled" } }) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data: {} }) + "\n");
  if (mode === "sleep") return;
  const errorMessage = mode === "auth" ? "HTTP 401: authentication required" : "HTTP 429: Too many requests";
  process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage, content: [] } }) + "\n");
  process.stdout.write(JSON.stringify({ type: "agent_settled" }) + "\n");
});
"#;

struct RetryActorCase {
    actor: Actor,
    session: String,
    turn: String,
    root: PathBuf,
}

impl RetryActorCase {
    fn open(mode: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "oint-retry-actor-{}-{}-{mode}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        fs::create_dir_all(&root).unwrap();
        let entry = root.join("isolated-retry-cli.mjs");
        fs::write(&entry, RETRY_SCRIPT).unwrap();
        fs::write(root.join("retry-mode.txt"), mode).unwrap();
        let store = Workbench::open(root.join("store")).unwrap();
        let project = store
            .add_project(root.to_str().unwrap(), "Retry fixture")
            .unwrap();
        let session = store
            .create_session_with_configuration(
                &project.id,
                BackendId::Pi,
                "",
                PermissionMode::AutoEdit,
                "Retry fixture",
            )
            .unwrap();
        let mut actor = crate::runtime::runtime_tests::make_actor(store, PathBuf::new());
        let launcher = Launcher::resolve(oint_cli::Backend::Pi, &entry).unwrap();
        let config = TurnConfiguration {
            backend: BackendId::Pi,
            model: String::new(),
            reasoning_effort: String::new(),
            permission_mode: PermissionMode::AutoEdit,
            execution_mode: oint_core::ExecutionMode::Native,
            session_mode: oint_core::SessionMode::Default,
        };
        let connection = Connection::open(
            &actor,
            &session.id,
            &config,
            Some(launcher),
            Default::default(),
        )
        .unwrap();
        actor.connections.insert(session.id.clone(), connection);
        let deadline = Instant::now() + Duration::from_secs(30);
        while !matches!(&actor.connections[&session.id].driver, Driver::Native { protocol, .. } if protocol.started())
        {
            assert!(Instant::now() < deadline, "fixture did not initialize");
            actor.pump();
            std::thread::sleep(Duration::from_millis(5));
        }
        let bridge = actor.connections[&session.id]
            .bridge
            .as_ref()
            .unwrap()
            .config();
        let body = json!({"backend":"pi","token":bridge.token}).to_string();
        let mut socket = std::net::TcpStream::connect(
            bridge
                .endpoint
                .strip_prefix("http://")
                .unwrap()
                .trim_end_matches('/'),
        )
        .unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let request = format!(
            "POST /ready HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{body}",
            bridge.token,
            body.len()
        );
        socket.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 200"));
        while !actor.connections[&session.id].prompt_ready() {
            assert!(Instant::now() < deadline, "fixture gate did not initialize");
            actor.pump();
            std::thread::sleep(Duration::from_millis(5));
        }
        let turn = actor
            .store
            .start_turn(&session.id, "retry-original", "Original request")
            .unwrap();
        actor
            .connections
            .get_mut(&session.id)
            .unwrap()
            .begin(
                &turn.id,
                "Original request",
                &[],
                None,
                None,
                Dispatch::default(),
            )
            .unwrap();
        Self {
            actor,
            session: session.id,
            turn: turn.id,
            root,
        }
    }

    fn messages(&self) -> Vec<oint_core::Message> {
        self.actor
            .store
            .read_messages(&self.session, None, 100)
            .unwrap()
            .items
    }

    fn tools(&self) -> Vec<oint_core::Message> {
        self.messages()
            .into_iter()
            .filter(|message| message.tool_name == "connection_retry")
            .collect()
    }

    fn pump_until(&mut self, timeout: Duration, ready: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + timeout;
        while !ready(self) {
            assert!(
                Instant::now() < deadline,
                "retry fixture timeout: {:?}",
                self.actor.failures
            );
            self.actor.pump();
            self.actor.pump_native_tools();
            if self.actor.connections[&self.session].retrying()
                && self.actor.connections[&self.session]
                    .retry_deadline()
                    .is_none()
            {
                let connection = self.actor.connections.get_mut(&self.session).unwrap();
                if matches!(&connection.driver, Driver::Native { protocol, .. } if protocol.started() && !protocol.gate_verified())
                {
                    let token = connection.bridge.as_ref().unwrap().config().token;
                    connection.permission_ready("pi", &token).unwrap();
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn prompts(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("prompts.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

impl Drop for RetryActorCase {
    fn drop(&mut self) {
        let _ = self.actor.shutdown();
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn actor_connection_retry_is_visible_pending_then_completed_only_after_real_success() {
    let mut case = RetryActorCase::open("recover");
    case.pump_until(Duration::from_secs(30), |case| !case.tools().is_empty());
    let tools = case.tools();
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].tool_status, "pending");
    let input: Value = serde_json::from_str(&tools[0].tool_input).unwrap();
    assert_eq!(input["attempt"], 1);
    assert_eq!(input["maxAttempts"], 5);
    assert_eq!(input["delaySeconds"], 1);
    assert!(case.actor.failures.is_empty());
    assert!(
        !case
            .messages()
            .iter()
            .any(|message| message.role == "error")
    );
    case.pump_until(Duration::from_secs(30), |case| {
        case.actor.last.get(&case.session).map(String::as_str) == Some("completed")
    });
    assert_eq!(case.tools()[0].tool_status, "completed");
    assert!(case.tools()[0].tool_completed_at.is_some());
    let prompts = case.prompts();
    assert_eq!(prompts.len(), 2);
    assert_eq!(prompts[0]["resumed"], false);
    assert_eq!(prompts[1]["resumed"], true);
    assert_eq!(
        prompts[1]["message"],
        "继续。请从中断处接着完成任务，检查已完成的操作，避免重复执行。"
    );
}

#[test]
fn actor_provider_failures_share_five_attempts_and_publish_final_error_only_when_exhausted() {
    let mut case = RetryActorCase::open("provider");
    let deadline = Instant::now() + Duration::from_secs(75);
    while case.actor.connections[&case.session].turn.is_some() {
        assert!(Instant::now() < deadline, "five retries did not finish");
        case.pump_until(Duration::from_secs(50), |case| {
            case.actor.connections[&case.session]
                .retry_deadline()
                .is_some()
                || case.actor.connections[&case.session].turn.is_none()
        });
        if case.actor.connections[&case.session].turn.is_none() {
            break;
        }
        assert!(case.actor.failures.is_empty());
        assert!(
            !case
                .messages()
                .iter()
                .any(|message| message.role == "error")
        );
        let pending = case.tools();
        assert!(pending.len() <= 5);
        assert_eq!(pending.last().unwrap().tool_status, "pending");
        let previous = pending.len();
        case.pump_until(Duration::from_secs(50), |case| {
            case.tools().len() > previous || case.actor.connections[&case.session].turn.is_none()
        });
    }
    let tools = case.tools();
    assert_eq!(tools.len(), 5);
    for (index, tool) in tools.iter().enumerate() {
        assert_eq!(tool.tool_status, "error");
        assert!(tool.tool_completed_at.is_some());
        let input: Value = serde_json::from_str(&tool.tool_input).unwrap();
        assert_eq!(input["attempt"], index + 1);
        assert_eq!(input["maxAttempts"], 5);
    }
    assert_eq!(
        case.prompts().len(),
        6,
        "initial request plus at most five recovery prompts"
    );
    assert_eq!(
        case.messages()
            .iter()
            .filter(|message| message.role == "error")
            .count(),
        1
    );
    assert!(case.actor.failures[&case.session].contains("已尝试 5 次"));
    assert!(
        case.actor.connections[&case.session]
            .retry_deadline()
            .is_none()
    );
}

#[test]
fn actor_retry_can_be_cancelled_during_backoff_without_starting_another_process() {
    let mut case = RetryActorCase::open("cancel");
    case.pump_until(Duration::from_secs(30), |case| !case.tools().is_empty());
    assert_eq!(case.tools()[0].tool_status, "pending");
    case.actor.cancel(&case.session, &case.turn).unwrap();
    assert_eq!(case.tools()[0].tool_status, "stopped");
    assert_eq!(case.actor.last[&case.session], "cancelled");
    assert!(
        case.actor.connections[&case.session]
            .retry_deadline()
            .is_none()
    );
    assert!(
        case.actor.connections[&case.session]
            .current_retry_attempt()
            .is_none()
    );
    assert!(case.actor.failures.is_empty());
    assert_eq!(case.prompts().len(), 1);
}

#[test]
fn actor_retry_stays_running_after_dispatch_and_shutdown_preserves_a_terminal_card() {
    let mut case = RetryActorCase::open("cancel");
    case.pump_until(Duration::from_secs(30), |case| !case.tools().is_empty());
    case.pump_until(Duration::from_secs(30), |case| {
        case.tools()
            .first()
            .is_some_and(|tool| tool.tool_status == "running")
            && case.prompts().len() == 2
    });
    // A successful stdin write is only a connection attempt. The model has not
    // produced a final response, so the card must not claim recovery succeeded.
    assert_eq!(case.tools()[0].tool_status, "running");
    assert!(case.tools()[0].tool_completed_at.is_none());
    assert!(case.actor.failures.is_empty());
    case.actor.shutdown().unwrap();
    assert_eq!(case.tools()[0].tool_status, "stopped");
    assert!(case.tools()[0].tool_completed_at.is_some());
    assert_eq!(case.prompts().len(), 2);
}

#[test]
fn actor_remote_network_error_can_recover_but_authentication_errors_do_not_retry() {
    let mut recover = RetryActorCase::open("remote");
    recover.pump_until(Duration::from_secs(30), |case| {
        case.actor.last.get(&case.session).map(String::as_str) == Some("completed")
    });
    assert_eq!(recover.tools().len(), 1);
    assert_eq!(recover.tools()[0].tool_status, "completed");
    assert!(
        !recover
            .messages()
            .iter()
            .any(|message| message.role == "error")
    );

    let mut auth = RetryActorCase::open("auth");
    auth.pump_until(Duration::from_secs(30), |case| {
        case.actor.connections[&case.session].turn.is_none()
    });
    assert!(auth.tools().is_empty());
    assert_eq!(auth.prompts().len(), 1);
    assert!(auth.actor.failures[&auth.session].contains("401"));
}

#[test]
fn actor_recovery_does_not_restart_when_its_visible_tool_cannot_be_persisted() {
    let mut case = RetryActorCase::open("cancel");
    case.pump_until(Duration::from_secs(30), |case| !case.tools().is_empty());
    // Make the workbench turn terminal while the native connection still has a
    // pending retry. A later timeline update must fail instead of silently
    // launching a process the user cannot see in the conversation.
    case.actor
        .store
        .finish_turn(&case.turn, oint_core::TurnStatus::Interrupted)
        .unwrap();
    case.pump_until(Duration::from_secs(30), |case| {
        case.actor.connections[&case.session].turn.is_none()
    });
    assert_eq!(case.prompts().len(), 1);
    assert!(case.actor.failures[&case.session].contains("保存自动重试状态失败"));
    assert!(
        case.actor.connections[&case.session]
            .retry_deadline()
            .is_none()
    );
}

#[test]
fn default_mode_wait_can_complete_or_be_cancelled() {
    let mut case = RetryActorCase::open("sleep");
    let (reply, response) = std::sync::mpsc::channel();
    case.actor.bridge_tool(
        &case.session,
        "short-wait".into(),
        "oint_sleep".into(),
        json!({"seconds": 1, "reason": "Wait for a build"}),
        reply,
    );
    assert!(
        case.actor
            .persistent_status(&case.session)
            .unwrap()
            .sleeping
    );
    case.pump_until(Duration::from_secs(10), |case| {
        !case.actor.has_active_native_tools(&case.session)
    });
    let response = response.try_recv().unwrap().unwrap();
    assert_eq!(response["isError"], false);
    let result: Value =
        serde_json::from_str(response["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["status"], "completed");
    assert_eq!(result["reason"], "Wait for a build");
    assert!(result.get("budgetRemainingSeconds").is_none());

    let (reply, _response) = std::sync::mpsc::channel();
    case.actor.bridge_tool(
        &case.session,
        "long-wait".into(),
        "oint_sleep".into(),
        json!({"seconds": 3600}),
        reply,
    );
    assert!(case.actor.has_active_native_tools(&case.session));
    assert!(case.actor.cancel(&case.session, &case.turn).unwrap());
    case.pump_until(Duration::from_secs(10), |case| {
        !case.actor.has_active_native_tools(&case.session)
            && case.actor.last.get(&case.session).map(String::as_str) == Some("cancelled")
    });
    assert!(
        !case
            .actor
            .persistent_status(&case.session)
            .unwrap()
            .sleeping
    );
}

#[test]
fn actor_does_not_replay_a_failed_turn_with_an_unconfirmed_host_tool() {
    let mut case = RetryActorCase::open("provider");
    // The fixture has accepted the original prompt, but its queued failure has
    // not been consumed. Hold a real interruptible host tool open at that point.
    let connection = case.actor.connections.get_mut(&case.session).unwrap();
    connection.configuration.session_mode = oint_core::SessionMode::Persistent;
    connection.access.persistent = true;
    connection.persistent = Some(super::super::persistent::PersistentState::new());
    let (reply, _response) = std::sync::mpsc::channel();
    case.actor.bridge_tool(
        &case.session,
        "pending-host-tool".into(),
        "oint_sleep".into(),
        json!({"seconds":30,"reason":"Hold an unconfirmed host result"}),
        reply,
    );
    assert!(case.actor.has_active_native_tools(&case.session));
    case.pump_until(Duration::from_secs(30), |case| {
        case.actor.connections[&case.session].turn.is_none()
    });
    assert!(case.tools().is_empty());
    assert_eq!(case.prompts().len(), 1);
    assert!(case.actor.failures[&case.session].contains("429"));
}
