use super::*;
use std::{fs, sync::atomic::AtomicU64};

const TEST_PROCESS_TIMEOUT: Duration = Duration::from_secs(30);
const PI_FAILURE: &str = "Error: Failed to load extension C:/isolated/extensions/user.mjs: spawn UNKNOWN\nHint: Start without extensions using pi -ne.";

#[test]
fn cli_working_directories_normalize_verbatim_disk_and_unc_paths() {
    for (source, expected) in [
        (r"C:\Users\Example", r"C:\Users\Example"),
        (r"\\?\C:\Users\Example", r"C:\Users\Example"),
        (r"\\server\share\project", r"\\server\share\project"),
        (r"\\?\UNC\server\share\project", r"\\server\share\project"),
    ] {
        assert_eq!(working_directory_text(Path::new(source)), expected);
        assert!(Path::new(expected).is_absolute());
    }
}

struct Case {
    root: PathBuf,
    connection: Connection,
}

impl Case {
    fn open(backend: BackendId, effort: &str, permission: PermissionMode, script: &str) -> Self {
        Self::open_with_history(backend, effort, permission, script, None)
    }

    fn open_with_history(
        backend: BackendId,
        effort: &str,
        permission: PermissionMode,
        script: &str,
        context_history: Option<oint_core::NativeContextHistory>,
    ) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "oint-native-startup-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(&root).unwrap();
        let entry = root.join("isolated-fake-cli.mjs");
        fs::write(&entry, script).unwrap();
        let native_backend = match backend {
            BackendId::Pi => oint_cli::Backend::Pi,
            BackendId::OpenCode => oint_cli::Backend::OpenCode,
            _ => panic!("unsupported test backend"),
        };
        let launcher = Launcher::resolve(native_backend, &entry).unwrap();
        let bridge = Bridge::bind().unwrap();
        let native_dir = root.join("native");
        let options = ProtocolOptions {
            reasoning_effort: effort.into(),
            restricted: true,
            full_access: permission == PermissionMode::FullAccess,
            permission_mode: Some(permission.as_str().into()),
            bridge: Some(bridge.config()),
            ..ProtocolOptions::default()
        };
        let pi_startup =
            (backend == BackendId::Pi).then(|| PiStartup::new(options.clone(), native_dir.clone()));
        let (process, mut protocol) = launcher
            .launch(&root, options.clone(), &native_dir)
            .unwrap();
        let permission_gate = protocol.take_permission_gate();
        let init = protocol.initialize().unwrap();
        Connection::send(&process, init, false).unwrap();
        let mut connection = Connection {
            process,
            driver: Driver::Native {
                protocol: Box::new(protocol),
                launcher,
            },
            configuration: TurnConfiguration {
                backend,
                model: String::new(),
                reasoning_effort: effort.into(),
                permission_mode: permission,
                execution_mode: oint_core::ExecutionMode::Native,
                session_mode: oint_core::SessionMode::Default,
            },
            commands: None,
            cwd: root.to_string_lossy().into_owned(),
            turn: None,
            last_turn: None,
            collab_tool_calls: HashMap::new(),
            native_plan_inputs: HashMap::new(),
            approvals: HashMap::new(),
            deadline: None,
            pending: None,
            context_history,
            context_dispatched: false,
            broken: false,
            cancelling: false,
            last_used: Instant::now(),
            output_speed: OutputSpeed::default(),
            telemetry: Telemetry::default(),
            bridge: Some(bridge),
            bridge_approvals: HashMap::new(),
            pending_host_tools: HashMap::new(),
            permission_gate,
            pi_startup,
            startup_notice: None,
            retry: None,
            native_options: Some(options),
            native_dir,
            native_defaults: None,
            native_defaults_identity: None,
            persistent: None,
            enabled_backends: Vec::new(),
            access: Default::default(),
            needs_instructions: true,
        };
        connection
            .begin(
                "turn",
                "original task",
                &[],
                None,
                None,
                Dispatch::default(),
            )
            .unwrap();
        Self { root, connection }
    }

    fn receive(&mut self) -> Vec<NativeEvent> {
        let event = self
            .connection
            .process
            .recv_timeout(TEST_PROCESS_TIMEOUT)
            .unwrap();
        let ProcessEvent::Frame(frame) = event else {
            panic!(
                "unexpected {event:?}: {}",
                self.connection.process.stderr_tail()
            )
        };
        let events = self.connection.frame(frame).unwrap();
        self.connection.dispatch_pending().unwrap();
        events
    }

    fn initialize(&mut self) {
        for _ in 0..8 {
            if matches!(&self.connection.driver, Driver::Native { protocol, .. } if protocol.started())
            {
                return;
            }
            self.receive();
        }
        panic!("fake CLI did not finish initialization")
    }

    fn recorded(&self, name: &str) -> Vec<Value> {
        fs::read_to_string(self.root.join(name))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

#[test]
fn native_history_is_sent_once_after_initialization_and_preserves_attachments() {
    let script = r#"
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  appendFileSync("inputs.jsonl", line + "\n");
  const data = frame.type === "get_state"
    ? { sessionId: "native" }
    : frame.type === "get_commands" ? { commands: [] } : { disposition: "handled" };
  process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data }) + "\n");
});
"#;
    let history = oint_core::NativeContextHistory {
        messages: vec![
            oint_core::NativeContextMessage {
                role: "user".into(),
                text: "previous request".into(),
                truncated: false,
            },
            oint_core::NativeContextMessage {
                role: "assistant".into(),
                text: "previous answer".into(),
                truncated: false,
            },
        ],
        truncated: false,
    };
    let mut case = Case::open_with_history(
        BackendId::Pi,
        "",
        PermissionMode::AutoEdit,
        script,
        Some(history),
    );
    let attachment = PromptAttachment {
        name: "note.txt".into(),
        media_type: "text/plain".into(),
        text_content: Some("attachment body".into()),
        ..PromptAttachment::default()
    };
    // Replace the unsent prompt to cover the same begin path used by prepared
    // attachments while the CLI is still waiting for its permission gate.
    case.connection
        .begin(
            "turn",
            "original task",
            std::slice::from_ref(&attachment),
            None,
            None,
            Dispatch::default(),
        )
        .unwrap();
    case.initialize();
    let token = case.connection.bridge.as_ref().unwrap().config().token;
    assert!(!case.connection.context_dispatched);
    case.connection.permission_ready("pi", &token).unwrap();
    while !case
        .receive()
        .iter()
        .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
    {}
    assert!(case.connection.context_dispatched);
    assert!(case.connection.context_history.is_none());
    case.connection.context_dispatched = false;
    // An already initialized connection dispatches synchronously in begin.
    case.connection
        .begin(
            "next-turn",
            "second task",
            &[],
            None,
            None,
            Dispatch::default(),
        )
        .unwrap();
    while !case
        .receive()
        .iter()
        .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
    {}
    assert!(!case.connection.context_dispatched);
    let prompts: Vec<_> = case
        .recorded("inputs.jsonl")
        .into_iter()
        .filter(|frame| frame["type"] == "prompt")
        .collect();
    assert_eq!(prompts.len(), 2);
    let first = prompts[0]["message"].as_str().unwrap();
    assert!(first.contains("previous request"));
    assert!(first.contains("previous answer"));
    assert_eq!(first.matches("original task").count(), 1);
    assert!(first.contains("attachment body"));
    assert_eq!(prompts[1]["message"], "second task");
}

fn text_delta(text: &str) -> NativeEvent {
    NativeEvent::TextDelta {
        text: text.into(),
        source_id: None,
    }
}

fn output_usage(tokens: u64, turn_total: bool) -> NativeEvent {
    NativeEvent::TokenUsage {
        input_tokens: None,
        output_tokens: Some(tokens),
        cached_read_tokens: None,
        cached_write_tokens: None,
        context_used: None,
        context_size: None,
        context_estimated: false,
        turn_total,
    }
}

#[test]
fn telemetry_speed_uses_body_deltas_then_matching_backend_usage() {
    let script = r#"
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", () => {});
"#;
    let mut case = Case::open(BackendId::Pi, "", PermissionMode::AutoEdit, script);
    let connection = &mut case.connection;
    let started = Instant::now();
    connection.observe_usage_timing(
        &[
            NativeEvent::ModelResponseStarted,
            NativeEvent::TurnStarted { turn_id: None },
            NativeEvent::ReasoningDelta {
                text: "Thinking text".repeat(100),
                source_id: None,
            },
            output_usage(8, false),
        ],
        started,
    );
    assert!(connection.telemetry.output_speed.is_none());
    connection.observe_usage_timing(
        &[text_delta("First text")],
        started + Duration::from_secs(2),
    );
    assert!(connection.telemetry.output_speed.is_none());
    connection.observe_usage_timing(
        &[text_delta("其中答复abcdefgh")],
        started + Duration::from_secs(3),
    );
    let live = connection.telemetry.output_speed.unwrap();
    assert!(live.estimated);
    assert_eq!(live.tokens_per_second, 6.0);

    // Claude may emit the previous response's usage with the start of the next one.
    connection.observe_usage_timing(
        &[
            output_usage(20, false),
            NativeEvent::ModelResponseStarted,
            NativeEvent::TurnStarted { turn_id: None },
            output_usage(5, false),
        ],
        started + Duration::from_secs(8),
    );
    let reported = connection.telemetry.output_speed.unwrap();
    assert!(!reported.estimated);
    assert_eq!(reported.tokens_per_second, 20.0);
    assert_eq!(connection.telemetry.output_tokens, Some(5));

    // The next short response can only report an estimate at completion.
    connection.observe_usage_timing(&[text_delta("abcd")], started + Duration::from_secs(9));
    assert!(connection.telemetry.output_speed.is_none());
    connection.observe_usage_timing(
        &[
            text_delta("efgh"),
            output_usage(0, false),
            NativeEvent::TurnCompleted {
                status: oint_cli::TurnStatus::Completed,
                detail: None,
            },
        ],
        started + Duration::from_millis(9_200),
    );
    let last = connection.telemetry.output_speed.unwrap();
    assert!(last.estimated);
    assert_eq!(last.tokens_per_second, 10.0);
}

#[test]
fn telemetry_retains_the_last_streaming_estimate_without_matching_usage() {
    let script = r#"
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", () => {});
"#;
    let mut case = Case::open(BackendId::Pi, "", PermissionMode::AutoEdit, script);
    let connection = &mut case.connection;
    let started = Instant::now();
    connection.observe_usage_timing(&[text_delta("First chunk")], started);
    connection.observe_usage_timing(&[text_delta("11112222")], started + Duration::from_secs(1));
    connection.observe_usage_timing(
        &[
            NativeEvent::TurnCompleted {
                status: oint_cli::TurnStatus::Completed,
                detail: None,
            },
            output_usage(100, false),
        ],
        started + Duration::from_secs(2),
    );
    let last = connection.telemetry.output_speed.unwrap();
    assert!(last.estimated);
    assert_eq!(last.tokens_per_second, 2.0);
    connection
        .begin("next", "next task", &[], None, None, Dispatch::default())
        .unwrap();
    assert!(connection.telemetry.output_speed.is_none());
}

#[test]
fn connection_retry_resumes_session_and_dispatches_continue_payload_once() {
    let script = r#"
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const resumed = process.argv.includes("--session");
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  appendFileSync("inputs.jsonl", line + "\n");
  const data = frame.type === "get_state"
    ? { sessionId: "native" }
    : frame.type === "get_commands" ? { commands: [] } : { disposition: "handled" };
  if (frame.type === "prompt" && !resumed) {
    process.exit(17);
    return;
  }
  process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data }) + "\n");
});
"#;
    let mut case = Case::open(BackendId::Pi, "", PermissionMode::AutoEdit, script);
    case.initialize();
    let first_token = case.connection.bridge.as_ref().unwrap().config().token;
    case.connection
        .permission_ready("pi", &first_token)
        .unwrap();

    while let ProcessEvent::Frame(frame) = case
        .connection
        .process
        .recv_timeout(TEST_PROCESS_TIMEOUT)
        .unwrap()
    {
        case.connection.frame(frame).unwrap();
        case.connection.dispatch_pending().unwrap();
    }
    case.connection.process.dispose().unwrap();
    assert!(case.connection.can_recover_active_turn());
    let started = Instant::now() - Duration::from_secs(30);
    case.connection
        .observe_usage_timing(&[text_delta("first")], started);
    case.connection
        .observe_usage_timing(&[text_delta("second")], started + Duration::from_secs(1));
    assert!(case.connection.telemetry.output_speed.is_some());

    let attempt = case
        .connection
        .schedule_retry(Instant::now() - Duration::from_secs(2))
        .expect("first retry is scheduled");
    assert_eq!(attempt.number, 1);
    assert!(case.connection.retry_due(Instant::now()));
    assert!(!case.connection.can_recover_active_turn());
    assert_eq!(
        case.connection.take_due_retry(Instant::now()),
        Some(attempt.clone())
    );
    case.connection.restart_native_and_continue().unwrap();
    assert!(case.connection.telemetry.output_speed.is_none());

    case.initialize();
    let pending = case
        .connection
        .pending
        .clone()
        .expect("continue prompt waits for gate");
    let payload: Value = serde_json::from_str(&pending).expect("continue payload is JSON");
    assert_eq!(
        payload["text"],
        "继续。请从中断处接着完成任务，检查已完成的操作，避免重复执行。"
    );
    assert!(payload["attachments"].as_array().is_some_and(Vec::is_empty));

    let second_token = case.connection.bridge.as_ref().unwrap().config().token;
    assert_ne!(second_token, first_token);
    case.connection
        .permission_ready("pi", &second_token)
        .unwrap();
    let mut completed = false;
    for _ in 0..4 {
        if case
            .receive()
            .iter()
            .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
        {
            completed = true;
            break;
        }
    }
    assert!(completed, "resumed prompt did not complete");
    assert!(case.connection.pending.is_none());
    assert_eq!(case.connection.current_retry_attempt(), Some(attempt));
    assert!(case.connection.can_recover_active_turn());

    let prompts: Vec<_> = case
        .recorded("inputs.jsonl")
        .into_iter()
        .filter(|frame| frame["type"] == "prompt")
        .collect();
    assert_eq!(prompts.len(), 2);
    assert_eq!(prompts[0]["message"], "original task");
    assert_eq!(
        prompts[1]["message"],
        "继续。请从中断处接着完成任务，检查已完成的操作，避免重复执行。"
    );
}

impl Drop for Case {
    fn drop(&mut self) {
        let _ = self.connection.process.dispose();
        if let Some(bridge) = &mut self.connection.bridge {
            bridge.close();
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn codex_output_limit_recovery_reaches_the_next_native_prompt_once() {
    let script = r#"
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  appendFileSync("inputs.jsonl", line + "\n");
  if (frame.method === "turn/start") {
    process.stdout.write(JSON.stringify({ id: frame.id, result: { turn: { id: "recovery-turn" } } }) + "\n");
    process.stdout.write(JSON.stringify({ method: "turn/completed", params: { turn: { id: "recovery-turn", status: "completed" } } }) + "\n");
    return;
  }
  const data = frame.type === "get_state" ? { sessionId: "native" }
    : frame.type === "get_commands" ? { commands: [] } : { disposition: "handled" };
  process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data }) + "\n");
});
"#;
    let mut case = Case::open(BackendId::Pi, "", PermissionMode::AutoEdit, script);
    case.initialize();
    let token = case.connection.bridge.as_ref().unwrap().config().token;
    case.connection.permission_ready("pi", &token).unwrap();
    while !case
        .receive()
        .iter()
        .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
    {}
    let store = Workbench::open(case.root.join("recovery-store")).unwrap();
    let session = store.create_session("", "codex", "Recovery").unwrap();
    let first = store
        .start_turn(&session.id, "limit", "Original request")
        .unwrap();
    store
        .append_text(&first.id, "LAST-SAVED-PARTIAL-REPLY")
        .unwrap();
    store
        .append_error(
            &first.id,
            "Incomplete response returned, reason: max_output_tokens",
        )
        .unwrap();
    store
        .finish_turn(&first.id, oint_core::TurnStatus::Failed)
        .unwrap();

    // Keep the isolated JSON transport and install the real Codex protocol.
    let mut protocol = Protocol::new(
        oint_cli::Backend::Codex,
        ProtocolOptions {
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let init = protocol.initialize().unwrap().outbound.remove(0);
    protocol
        .ingest(json!({"id":init["id"],"result":{}}))
        .unwrap();
    let start = protocol.start(case.root.to_str().unwrap()).unwrap();
    protocol
        .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
        .unwrap();
    let Driver::Native {
        protocol: current, ..
    } = &mut case.connection.driver
    else {
        panic!("expected native driver")
    };
    **current = protocol;
    case.connection.configuration.backend = BackendId::Codex;
    case.connection.permission_gate = None;
    case.connection.context_history = None;
    case.connection.needs_instructions = false;

    let next = store
        .start_turn(&session.id, "resume", "Continue current work")
        .unwrap();
    case.connection
        .recover_output_limit_context(&store, &session.id, Some(&next.id))
        .unwrap();
    case.connection
        .begin(
            &next.id,
            "Continue current work",
            &[],
            None,
            None,
            Dispatch::default(),
        )
        .unwrap();
    while !case
        .receive()
        .iter()
        .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
    {}
    assert!(case.connection.context_history.is_none());
    case.connection
        .begin(
            "following",
            "Follow-up question",
            &[],
            None,
            None,
            Dispatch::default(),
        )
        .unwrap();
    while !case
        .receive()
        .iter()
        .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
    {}

    let prompts: Vec<_> = case
        .recorded("inputs.jsonl")
        .into_iter()
        .filter(|frame| frame["method"] == "turn/start")
        .collect();
    assert_eq!(prompts.len(), 2);
    let recovered = prompts[0]["params"]["input"][0]["text"].as_str().unwrap();
    assert!(recovered.contains("LAST-SAVED-PARTIAL-REPLY"));
    assert!(recovered.contains("max_output_tokens"));
    assert!(recovered.contains("[assistant,"));
    assert!(recovered.ends_with("Continue current work"));
    assert_eq!(
        prompts[1]["params"]["input"][0]["text"],
        "Follow-up question"
    );

    let handoff = oint_core::NativeContextHistory {
        messages: vec![oint_core::NativeContextMessage {
            role: "assistant".into(),
            text: "Existing handoff".into(),
            truncated: false,
        }],
        truncated: false,
    };
    case.connection.context_history = Some(handoff.clone());
    case.connection
        .recover_output_limit_context(&store, &session.id, Some(&next.id))
        .unwrap();
    assert_eq!(case.connection.context_history.as_ref(), Some(&handoff));
}

#[test]
fn pi_extension_recovery_keeps_permissions_defaults_and_sends_the_task_once_after_ready() {
    let script = r#"
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
appendFileSync("launches.jsonl", JSON.stringify(args) + "\n");
const recovered = args.includes("--no-extensions");
const extension = args[args.indexOf("--extension") + 1];
if (!extension || !readFileSync(extension, "utf8").includes('"restricted":true')) {
  throw new Error("Oint permission extension missing");
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  appendFileSync("inputs.jsonl", line + "\n");
  if (!recovered) {
    process.stderr.write(__FAILURE__);
    process.exit(1);
  }
  const data = frame.type === "get_state"
    ? { sessionId: "native", model: { provider: "provider", id: "actual" }, thinkingLevel: "low" }
    : frame.type === "get_commands" ? { commands: [] } : { disposition: "handled" };
  process.stdout.write(JSON.stringify({ type: "response", id: frame.id, command: frame.type, success: true, data }) + "\n");
});
"#.replace("__FAILURE__", &serde_json::to_string(PI_FAILURE).unwrap());
    for permission in [
        PermissionMode::AskForApproval,
        PermissionMode::AutoEdit,
        PermissionMode::FullAccess,
    ] {
        let mut case = Case::open(BackendId::Pi, "", permission, &script);
        let original_token = case.connection.bridge.as_ref().unwrap().config().token;
        let closed = case
            .connection
            .process
            .recv_timeout(TEST_PROCESS_TIMEOUT)
            .unwrap();
        assert!(matches!(
            closed,
            ProcessEvent::Exited { .. } | ProcessEvent::StdoutClosed
        ));
        case.connection.process.dispose().unwrap();
        let diagnostic = case.connection.process.stderr_tail();
        assert!(case.connection.retry_pi_startup(&diagnostic).unwrap());
        assert_eq!(case.connection.configuration.permission_mode, permission);
        let token = case.connection.bridge.as_ref().unwrap().config().token;
        assert_ne!(token, original_token);
        case.initialize();
        assert_eq!(
            case.connection.native_defaults.take(),
            Some((Some("provider/actual".into()), Some("low".into())))
        );
        assert!(case.connection.pending.is_some());
        assert!(!case.connection.prompt_ready());
        assert!(
            case.recorded("inputs.jsonl")
                .iter()
                .all(|frame| frame["type"] != "prompt")
        );
        assert!(!case.connection.retry_pi_startup(PI_FAILURE).unwrap());
        assert!(
            case.connection
                .permission_ready("pi", &original_token)
                .is_err()
        );
        assert!(case.connection.pending.is_some());
        case.connection.permission_ready("pi", &token).unwrap();
        for _ in 0..4 {
            if case
                .receive()
                .iter()
                .any(|event| matches!(event, NativeEvent::TurnCompleted { .. }))
            {
                break;
            }
        }
        assert!(case.connection.pending.is_none());
        assert!(case.connection.prompt_ready());
        assert!(!case.connection.retry_pi_startup(PI_FAILURE).unwrap());
        let inputs = case.recorded("inputs.jsonl");
        let prompts: Vec<_> = inputs
            .iter()
            .filter(|frame| frame["type"] == "prompt")
            .collect();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0]["message"], "original task");
        let launches = case.recorded("launches.jsonl");
        assert_eq!(launches.len(), 2);
        assert!(
            !launches[0]
                .as_array()
                .unwrap()
                .iter()
                .any(|arg| arg == "--no-extensions")
        );
        assert!(
            launches[1]
                .as_array()
                .unwrap()
                .iter()
                .any(|arg| arg == "--no-extensions")
        );
        assert!(launches.iter().all(|launch| {
            launch
                .as_array()
                .unwrap()
                .iter()
                .all(|arg| arg != "--model" && arg != "--thinking")
        }));
    }
}

#[test]
fn opencode_default_model_is_read_without_selection_and_refreshes_from_scoped_live_updates() {
    let script = r#"
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  appendFileSync("inputs.jsonl", line + "\n");
  const result = frame.method === "initialize" ? { protocolVersion: 1 }
    : frame.method === "session/new" ? { sessionId: "native", configOptions: [
      { id: "model", type: "select", category: "model", currentValue: "provider/actual", options: [{ value: "provider/actual", name: "Actual" }] },
      { id: "effort", type: "select", category: "thought_level", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }
    ] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\n");
});
"#;
    let mut case = Case::open(
        BackendId::OpenCode,
        "high",
        PermissionMode::AutoEdit,
        script,
    );
    case.initialize();
    assert_eq!(
        case.connection.native_defaults.take(),
        Some((Some("provider/actual".into()), None))
    );
    let inputs = case.recorded("inputs.jsonl");
    assert!(
        inputs
            .iter()
            .all(|frame| frame["method"] != "session/set_model"
                && !(frame["method"] == "session/set_config_option"
                    && frame["params"]["configId"] == "model"))
    );
    let update = |session: &str, model: &str| {
        json!({
            "method":"session/update", "params":{"sessionId":session, "update":{
                "sessionUpdate":"config_option_update", "configOptions":[{
                    "id":"model", "type":"select", "category":"model", "currentValue":model
                }]
            }}
        })
    };
    case.connection
        .frame(update("foreign", "foreign-model"))
        .unwrap();
    assert!(case.connection.native_defaults.is_none());
    case.connection
        .frame(update("native", "provider/live"))
        .unwrap();
    assert_eq!(
        case.connection.native_defaults.take(),
        Some((Some("provider/live".into()), None))
    );
    assert!(case.connection.pending.is_some());
    assert!(!case.connection.prompt_ready());
}
