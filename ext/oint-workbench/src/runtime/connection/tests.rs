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
        let (process, mut protocol) = launcher.launch(&root, options, &native_dir).unwrap();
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
            approvals: HashMap::new(),
            deadline: None,
            pending: None,
            context_history,
            context_dispatched: false,
            broken: false,
            cancelling: false,
            last_used: Instant::now(),
            bridge: Some(bridge),
            bridge_approvals: HashMap::new(),
            permission_gate,
            pi_startup,
            startup_notice: None,
            native_defaults: None,
            native_defaults_identity: None,
            persistent: None,
            enabled_backends: Vec::new(),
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
