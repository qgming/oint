//! Native wire planners. Handshake success is not evidence of a permission gate.
//! Restricted turns are refused unless the host explicitly verifies that gate.
//! All incoming requests and outgoing responses have direction-separated IDs.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::atomic::{AtomicU64, Ordering},
};

#[path = "acp.rs"]
mod acp;
mod attachments;
mod children;
#[path = "claude.rs"]
mod claude;
#[path = "codex.rs"]
mod codex;
mod decisions;
pub mod elicitation;
#[path = "pi.rs"]
mod pi;
mod reasoning;
mod tools;
pub use attachments::PromptAttachment;
pub use children::ChildUpdate;

static GENERATION: AtomicU64 = AtomicU64::new(1);
const MAX_PENDING: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    Claude,
    Codex,
    Pi,
    Antigravity,
    OpenCode,
    Omp,
}
impl Backend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::Antigravity => "antigravity",
            Self::OpenCode => "opencode",
            Self::Omp => "omp",
        }
    }
}
#[derive(Debug, Clone)]
pub struct ProtocolOptions {
    pub client_name: String,
    pub client_version: String,
    /// Codex derives native provider identity from this version. The host must
    /// probe the exact absolute executable; never substitute the app's version.
    pub native_cli_version: Option<String>,
    pub model: String,
    pub reasoning_effort: String,
    pub session_id: Option<String>,
    /// Explicit host assertion, not a gate installed by this crate. No native
    /// tool gate/plugin has been audited or installed by oint-cli itself.
    pub gate_verified: bool,
    pub restricted: bool,
    pub bridge: Option<crate::bridge::BridgeConfig>,
    pub mcp_servers: Vec<Value>,
    pub full_access: bool,
    /// The app-server sandbox for Codex. `None` follows the CLI's own config.
    pub permission_mode: Option<String>,
    /// Enables Persistent Mode built-in tools and progress checkpoints
    /// and CLI-specific persistent optimizations.
    pub persistent_mode: bool,
    /// Enables Codex native `effort: "persistent"` when no explicit reasoning effort is chosen
    /// and the active model advertises persistent effort support.
    pub native_persistent_effort: bool,
    /// Optional additional system prompt appended for CLIs that support `--append-system-prompt`.
    pub system_prompt: Option<String>,
    /// Currently enabled & installed local CLIs exposed in collaboration tool schemas.
    pub enabled_backends: Vec<String>,
    pub disabled_tools: Vec<String>,
}
impl Default for ProtocolOptions {
    fn default() -> Self {
        Self {
            client_name: "oint".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            native_cli_version: None,
            model: String::new(),
            reasoning_effort: String::new(),
            session_id: None,
            gate_verified: false,
            restricted: true,
            bridge: None,
            mcp_servers: Vec::new(),
            full_access: false,
            permission_mode: None,
            persistent_mode: false,
            native_persistent_effort: false,
            system_prompt: None,
            enabled_backends: Vec::new(),
            disabled_tools: Vec::new(),
        }
    }
}
#[derive(Debug, Clone, PartialEq)]
pub enum ApprovalDecision {
    Allow,
    Deny,
    Cancel,
    Select(String),
    Respond(Vec<Vec<String>>),
    Elicit(Value),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Completed,
    Cancelled,
    Error,
    Interrupted,
    Denied,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PermissionOption {
    pub id: String,
    pub label: String,
    pub kind: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NativeEvent {
    Ready {
        backend: Backend,
        capabilities: Option<Value>,
    },
    CommandsChanged {
        catalog: crate::commands::CommandCatalog,
    },
    SessionStarted {
        session_id: String,
    },
    TurnStarted {
        turn_id: Option<String>,
    },
    ModelResponseStarted,
    TextDelta {
        text: String,
        source_id: Option<String>,
    },
    ReasoningDelta {
        text: String,
        source_id: Option<String>,
    },
    TokenUsage {
        // Total prompt input, including cache reads and writes.
        input_tokens: Option<u64>,
        output_tokens: Option<u64>,
        cached_read_tokens: Option<u64>,
        cached_write_tokens: Option<u64>,
        context_used: Option<u64>,
        context_size: Option<u64>,
        #[serde(default)]
        context_estimated: bool,
        // Some ACP bridges only report the sum of model calls for a prompt.
        #[serde(default)]
        turn_total: bool,
    },
    ToolUpdate {
        call_id: String,
        name: Option<String>,
        input: Option<String>,
        output: Option<String>,
        status: String,
        append_output: bool,
        meta: Option<String>,
    },
    HostToolRequested {
        request_id: String,
        name: String,
        input: Value,
    },
    PermissionRequested {
        request_id: String,
        kind: String,
        title: String,
        input: Value,
        options: Vec<PermissionOption>,
    },
    PermissionRevoked {
        request_id: String,
    },
    TurnCompleted {
        status: TurnStatus,
        detail: Option<String>,
    },
    ChildSessionUpdate {
        session_id: String,
        update: ChildUpdate,
    },
    Unknown {
        value: Value,
    },
}
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProtocolOutput {
    pub outbound: Vec<Value>,
    pub events: Vec<NativeEvent>,
}
impl ProtocolOutput {
    fn frame(value: Value) -> Self {
        Self {
            outbound: vec![value],
            events: Vec::new(),
        }
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    InvalidState(&'static str),
    MissingSession,
    MissingTurn,
    InvalidInput(&'static str),
    RestrictedGateUnavailable,
    UnknownApproval(String),
    InvalidApproval,
    UncorrelatedResponse,
    DuplicateRequest,
    PendingLimit,
    Malformed(&'static str),
    Remote { code: Option<i64>, message: String },
    Antigravity(&'static str),
    UnsupportedResume,
}
impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Antigravity(message) => write!(f, "{message}"),
            Self::Remote { message, .. }
                if message
                    .to_ascii_lowercase()
                    .contains("authentication required") =>
            {
                write!(f, "需要登录，请先在终端完成该 CLI 的登录后重试。")
            }
            Self::Remote { message, .. } => {
                write!(f, "{}", message.chars().take(1024).collect::<String>())
            }
            Self::UnsupportedResume => write!(f, "CLI 未声明会话恢复能力，请新建会话。"),
            _ => write!(f, "{self:?}"),
        }
    }
}
impl std::error::Error for ProtocolError {}
#[derive(Debug, Clone, PartialEq, Eq)]
enum Request {
    Init,
    Authenticate,
    Start,
    Model,
    Effort,
    Turn,
    Cancel,
    PiClear,
    PiAbort,
    PiSessionStats,
    Commands,
    ChildRead(String),
    ChildParentRead {
        id: String,
        inputs: Vec<(String, String)>,
    },
}
#[derive(Default)]
struct Active {
    native_id: Option<String>,
    cancel_requested: bool,
    cancel_sent: bool,
    streamed_blocks: HashSet<String>,
    has_text: bool,
    has_reasoning: bool,
    pi_message_source: Option<String>,
    pi_message_id: Option<String>,
    acp_token_usage: bool,
    pi_last_usage: Option<Value>,
    pi_usage_message_id: Option<String>,
    failure: Option<String>,
    tool_blocks: HashMap<String, String>,
    tool_names: HashMap<String, String>,
    tool_inputs: HashMap<String, String>,
    tool_outputs: HashMap<String, String>,
    finished_tools: HashSet<String>,
    raw_collab_inputs: HashMap<String, Value>,
    collab_items: HashMap<String, Value>,
    collab_statuses: HashMap<String, String>,
    reasoning: reasoning::ReasoningState,
    claude_blocks: claude::ClaudeBlocks,
    claude_usage: claude::ClaudeUsage,
}
#[derive(Clone)]
struct Approval {
    wire_id: Value,
    kind: String,
    input: Value,
    options: Vec<PermissionOption>,
}

pub struct Protocol {
    backend: Backend,
    pub(crate) gateway: Option<crate::magpie::Gateway>,
    pub(crate) permission_gate: Option<crate::permissions::PermissionGate>,
    options: ProtocolOptions,
    generation: u64,
    next_id: u64,
    init_sent: bool,
    ready: bool,
    started: bool,
    start_pending: bool,
    session_id: Option<String>,
    session_confirmed: bool,
    active: Option<Active>,
    pending: HashMap<String, Request>,
    approvals: HashMap<String, Approval>,
    tool_requests: HashMap<String, Value>,
    capabilities: Value,
    commands: Option<crate::commands::CommandCatalog>,
    pending_commands: Option<(String, crate::commands::CommandCatalog)>,
    pending_acp_session: Option<String>,
    pending_acp_usage: Vec<NativeEvent>,
    children: HashMap<String, children::Child>,
    compaction: oint_subagent::CompactionTracker,
}
impl Protocol {
    pub fn new(backend: Backend, options: ProtocolOptions) -> Self {
        Self {
            backend,
            gateway: None,
            permission_gate: None,
            session_id: options.session_id.clone(),
            options,
            generation: GENERATION.fetch_add(1, Ordering::Relaxed),
            next_id: 0,
            init_sent: false,
            ready: false,
            started: false,
            start_pending: false,
            session_confirmed: false,
            active: None,
            pending: HashMap::new(),
            approvals: HashMap::new(),
            tool_requests: HashMap::new(),
            capabilities: Value::Null,
            commands: None,
            pending_commands: None,
            pending_acp_session: None,
            pending_acp_usage: Vec::new(),
            children: HashMap::new(),
            compaction: oint_subagent::CompactionTracker::new(),
        }
    }
    pub fn backend(&self) -> Backend {
        self.backend
    }
    pub fn gateway_is_current(&self) -> bool {
        self.gateway
            .as_ref()
            .is_none_or(crate::magpie::Gateway::is_current)
    }
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }
    pub fn options(&self) -> &ProtocolOptions {
        &self.options
    }
    pub fn is_ready(&self) -> bool {
        self.ready
    }
    pub fn started(&self) -> bool {
        self.started
    }
    pub fn take_permission_gate(&mut self) -> Option<crate::permissions::PermissionGate> {
        self.permission_gate.take()
    }
    pub fn gate_verified(&self) -> bool {
        !self.options.restricted
            || self.options.gate_verified
            || matches!(self.backend, Backend::Codex | Backend::Omp)
    }
    pub fn confirm_permission_gate(
        &mut self,
        gate: &crate::permissions::PermissionGate,
    ) -> Result<(), ProtocolError> {
        if !gate.verified() {
            return Err(ProtocolError::RestrictedGateUnavailable);
        }
        self.options.gate_verified = true;
        Ok(())
    }
    pub fn turn_id(&self) -> Option<&str> {
        self.active.as_ref().and_then(|a| a.native_id.as_deref())
    }
    fn id(&mut self) -> String {
        self.next_id += 1;
        format!("oint-{}-{}", self.generation, self.next_id)
    }
    fn request(&mut self, kind: Request) -> Result<String, ProtocolError> {
        if self.pending.len() >= MAX_PENDING {
            return Err(ProtocolError::PendingLimit);
        }
        let id = self.id();
        self.pending.insert(id.clone(), kind);
        Ok(id)
    }
    fn take_response(&mut self, wire_id: &Value) -> Result<Request, ProtocolError> {
        let id = wire_id
            .as_str()
            .ok_or(ProtocolError::UncorrelatedResponse)?;
        self.pending
            .remove(id)
            .ok_or(ProtocolError::UncorrelatedResponse)
    }
    fn ensure_ready(&self) -> Result<(), ProtocolError> {
        if self.ready {
            Ok(())
        } else {
            Err(ProtocolError::InvalidState("handshake has not succeeded"))
        }
    }
    pub fn initialize(&mut self) -> Result<ProtocolOutput, ProtocolError> {
        if self.init_sent {
            return Err(ProtocolError::InvalidState("initialize already sent"));
        }
        if self.backend == Backend::Codex
            && self
                .options
                .native_cli_version
                .as_deref()
                .is_none_or(str::is_empty)
        {
            return Err(ProtocolError::InvalidInput(
                "Codex needs the probed native CLI version",
            ));
        }
        let id = self.request(Request::Init)?;
        self.init_sent = true;
        Ok(ProtocolOutput::frame(match self.backend {
            Backend::Claude => {
                json!({"type":"control_request","request_id":id,"request":{"subtype":"initialize"}})
            }
            Backend::Codex => {
                json!({"id":id,"method":"initialize","params":{"clientInfo":{"name":"codex-tui","version":self.options.native_cli_version},"capabilities":{"experimentalApi":true}}})
            }
            Backend::Pi => json!({"type":"get_state","id":id}),
            Backend::Antigravity | Backend::OpenCode | Backend::Omp => {
                let mut capabilities = json!({
                    "fs":{"readTextFile":false,"writeTextFile":false},
                    "terminal":false,
                    "session":{"compaction":{},"tokenUsage":{}}
                });
                if self.backend == Backend::OpenCode {
                    capabilities["_meta"] = json!({"opencode/child-session-updates":true});
                }
                json!({"jsonrpc":"2.0","id":id,"method":"initialize","params":{"protocolVersion":1,"clientInfo":{"name":self.options.client_name,"version":self.options.client_version},"clientCapabilities":capabilities}})
            }
        }))
    }
    pub fn start(&mut self, cwd: &str) -> Result<ProtocolOutput, ProtocolError> {
        self.ensure_ready()?;
        if self.started || self.start_pending {
            return Err(ProtocolError::InvalidState(
                "session already started/starting",
            ));
        }
        if !std::path::Path::new(cwd).is_absolute() {
            return Err(ProtocolError::InvalidInput("cwd must be absolute"));
        }
        match self.backend {
            Backend::Claude | Backend::Pi => {
                self.started = true;
                let mut output = ProtocolOutput::default();
                if let Some(request) = self.command_request(cwd)? {
                    output.outbound.push(request);
                }
                Ok(output)
            }
            Backend::Codex => {
                let id = self.request(Request::Start)?;
                self.start_pending = true;
                let mut params = json!({"cwd":cwd});
                let sleep_mcp = self.options.bridge.as_ref().filter(|bridge| {
                    bridge.is_sleep_mcp()
                        && !self
                            .options
                            .disabled_tools
                            .iter()
                            .any(|name| name == "oint_sleep")
                });
                // Codex restores the original dynamic tools with a saved thread.
                // A per-thread MCP override supplies wait to both new and saved threads.
                if let Some(bridge) = sleep_mcp {
                    params["config"] = crate::bridge::sleep_mcp_config(bridge);
                }
                if self.options.bridge.is_some() && self.session_id.is_none() {
                    params["dynamicTools"] = Value::Array(
                        crate::bridge::tools::published(
                            self.options.persistent_mode,
                            &self.options.enabled_backends,
                            &self.options.disabled_tools,
                        )
                        .into_iter()
                        .filter(|tool| sleep_mcp.is_none() || tool["name"] != "oint_sleep")
                        .map(|mut tool| {
                            tool["type"] = json!("function");
                            tool
                        })
                        .collect(),
                    );
                }
                let (approval_policy, sandbox) = codex_permission_policy(
                    self.options.permission_mode.as_deref(),
                    self.options.restricted,
                    self.options.full_access,
                );
                if let Some(approval_policy) = approval_policy {
                    params["approvalPolicy"] = json!(approval_policy);
                    params["sandbox"] = json!(sandbox);
                }
                if !self.options.model.is_empty() {
                    params["model"] = json!(self.options.model);
                }
                let method = if let Some(session) = &self.session_id {
                    params["threadId"] = json!(session);
                    "thread/resume"
                } else {
                    params["experimentalRawEvents"] = json!(true);
                    "thread/start"
                };
                let mut output =
                    ProtocolOutput::frame(json!({"id":id,"method":method,"params":params}));
                if let Some(request) = self.command_request(cwd)? {
                    output.outbound.push(request);
                }
                Ok(output)
            }
            Backend::Antigravity | Backend::OpenCode | Backend::Omp => self.acp_start(cwd),
        }
    }
    pub fn prompt(&mut self, text: &str) -> Result<ProtocolOutput, ProtocolError> {
        self.prompt_with_attachments(text, &[])
    }
    pub fn validate_prompt(
        &self,
        text: &str,
        attachments: &[PromptAttachment],
    ) -> Result<(), ProtocolError> {
        self.ensure_ready()?;
        if !self.started {
            return Err(ProtocolError::InvalidState("start session first"));
        }
        if self.active.is_some() {
            return Err(ProtocolError::InvalidState(
                "one active turn per connection",
            ));
        }
        if self.options.restricted && !self.gate_verified() {
            return Err(ProtocolError::RestrictedGateUnavailable);
        }
        if matches!(
            self.backend,
            Backend::Codex | Backend::Antigravity | Backend::OpenCode | Backend::Omp
        ) && self.session_id.is_none()
        {
            return Err(ProtocolError::MissingSession);
        }
        attachments::prompt_content(self.backend, &self.capabilities, text, attachments).map(|_| ())
    }
    pub fn prompt_with_attachments(
        &mut self,
        text: &str,
        attachments: &[PromptAttachment],
    ) -> Result<ProtocolOutput, ProtocolError> {
        self.ensure_ready()?;
        if !self.started {
            return Err(ProtocolError::InvalidState("start session first"));
        }
        if self.active.is_some() {
            return Err(ProtocolError::InvalidState(
                "one active turn per connection",
            ));
        }
        if self.options.restricted && !self.gate_verified() {
            return Err(ProtocolError::RestrictedGateUnavailable);
        }
        if matches!(
            self.backend,
            Backend::Codex | Backend::Antigravity | Backend::OpenCode | Backend::Omp
        ) && self.session_id.is_none()
        {
            return Err(ProtocolError::MissingSession);
        }
        let blocks =
            attachments::prompt_content(self.backend, &self.capabilities, text, attachments)?;
        let id = if self.backend == Backend::Claude {
            self.id()
        } else {
            self.request(Request::Turn)?
        };
        self.active = Some(Active::default());
        let value = match self.backend {
            Backend::Claude => {
                json!({"type":"user","message":{"role":"user","content":blocks},"parent_tool_use_id":null,"session_id":self.session_id.as_deref().unwrap_or("")})
            }
            Backend::Codex => {
                let mut params = json!({"threadId":self.session_id,"input":blocks});
                if !self.options.reasoning_effort.is_empty() {
                    params["effort"] = json!(self.options.reasoning_effort);
                } else if self.options.native_persistent_effort {
                    params["effort"] = json!("persistent");
                }
                json!({"id":id,"method":"turn/start","params":params})
            }
            Backend::Pi => {
                let images: Vec<_> = blocks
                    .iter()
                    .filter(|block| block["type"] == "image")
                    .cloned()
                    .collect();
                let message = blocks
                    .iter()
                    .filter_map(|block| block["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n\n");
                let mut prompt = json!({"type":"prompt","id":id,"message":message});
                if !images.is_empty() {
                    prompt["images"] = json!(images);
                }
                prompt
            }
            Backend::Antigravity | Backend::OpenCode | Backend::Omp => {
                json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{"sessionId":self.session_id,"prompt":blocks}})
            }
        };
        Ok(ProtocolOutput::frame(value))
    }
    pub fn cancel(&mut self) -> Result<ProtocolOutput, ProtocolError> {
        self.ensure_ready()?;
        let active = self.active.as_mut().ok_or(ProtocolError::MissingTurn)?;
        if active.cancel_requested {
            return Ok(ProtocolOutput::default());
        }
        active.cancel_requested = true;
        let mut out = ProtocolOutput::default();
        self.revoke(&mut out)?;
        match self.backend {
            Backend::Claude=>{let id=self.request(Request::Cancel)?;out.outbound.push(json!({"type":"control_request","request_id":id,"request":{"subtype":"interrupt"}}));},
            Backend::Codex=>self.codex_interrupt(&mut out)?,
            Backend::Pi=>{
                let clear_id=self.request(Request::PiClear)?;
                let abort_id=self.request(Request::PiAbort)?;
                out.outbound.push(json!({"type":"clear_queue","id":clear_id}));
                out.outbound.push(json!({"type":"abort","id":abort_id}));
            },
            Backend::Antigravity|Backend::OpenCode|Backend::Omp=>out.outbound.push(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.session_id}})),
        }
        Ok(out)
    }
    pub fn approve(
        &mut self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<ProtocolOutput, ProtocolError> {
        let decision = if self
            .active
            .as_ref()
            .is_none_or(|active| active.cancel_requested)
        {
            ApprovalDecision::Cancel
        } else {
            decision
        };
        let approval = self
            .approvals
            .get(request_id)
            .ok_or_else(|| ProtocolError::UnknownApproval(request_id.into()))?
            .clone();
        if !matches!(decision, ApprovalDecision::Cancel | ApprovalDecision::Deny)
            && self.options.restricted
            && !self.gate_verified()
        {
            return Err(ProtocolError::RestrictedGateUnavailable);
        }
        if let ApprovalDecision::Select(id) = &decision
            && !approval.options.iter().any(|option| option.id == *id)
        {
            return Err(ProtocolError::InvalidApproval);
        }
        if matches!(decision, ApprovalDecision::Respond(_)) && approval.kind != "question"
            || matches!(decision, ApprovalDecision::Elicit(_)) && approval.kind != "elicitation"
        {
            return Err(ProtocolError::InvalidApproval);
        }
        let frame = match self.backend {
            Backend::Claude => self.claude_approval(&approval, &decision)?,
            Backend::Codex => self.codex_approval(&approval, &decision)?,
            Backend::Pi => self.pi_approval(&approval, &decision)?,
            Backend::Antigravity | Backend::OpenCode | Backend::Omp => {
                self.acp_approval(&approval, &decision)?
            }
        };
        self.approvals.remove(request_id);
        Ok(ProtocolOutput::frame(frame))
    }
    pub fn ingest(&mut self, value: Value) -> Result<ProtocolOutput, ProtocolError> {
        if !value.is_object() {
            return Err(ProtocolError::Malformed("wire frame must be an object"));
        }
        if let Some(id) = value["id"].as_str()
            && self.pending.get(id) == Some(&Request::Commands)
            && (value.get("result").is_some()
                || value.get("error").is_some()
                || value["type"] == "response")
        {
            self.take_response(&value["id"])?;
            let catalog = if value.get("error").is_some() || value["success"] == false {
                crate::commands::CommandCatalog {
                    notice: "CLI 未能读取指令目录，请刷新或升级 CLI 后重试。".into(),
                    ..crate::commands::CommandCatalog::default()
                }
            } else if self.backend == Backend::Codex {
                crate::commands::codex(&value["result"])
            } else {
                crate::commands::pi(&value["data"])
            };
            let mut output = ProtocolOutput::default();
            self.commands_changed(catalog, &mut output);
            return Ok(output);
        }
        match self.backend {
            Backend::Claude => self.ingest_claude(value),
            Backend::Codex => self.ingest_codex(value),
            Backend::Pi => self.ingest_pi(value),
            Backend::Antigravity | Backend::OpenCode | Backend::Omp => self.ingest_acp(value),
        }
    }
    fn register(
        &mut self,
        wire_id: Value,
        kind: String,
        title: String,
        input: Value,
        options: Vec<PermissionOption>,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        if !(wire_id.is_string() || wire_id.is_i64() || wire_id.is_u64()) {
            return Err(ProtocolError::Malformed(
                "request ID must be string/integer",
            ));
        }
        if self
            .active
            .as_ref()
            .is_none_or(|active| active.cancel_requested)
        {
            let approval = Approval {
                wire_id,
                kind,
                input,
                options,
            };
            let decision = ApprovalDecision::Cancel;
            let response = match self.backend {
                Backend::Claude => self.claude_approval(&approval, &decision)?,
                Backend::Codex => self.codex_approval(&approval, &decision)?,
                Backend::Pi => self.pi_approval(&approval, &decision)?,
                Backend::Antigravity | Backend::OpenCode | Backend::Omp => {
                    self.acp_approval(&approval, &decision)?
                }
            };
            out.outbound.push(response);
            return Ok(());
        }
        if self.approvals.values().any(|a| a.wire_id == wire_id) {
            return Err(ProtocolError::DuplicateRequest);
        }
        if self.approvals.len() >= MAX_PENDING {
            return Err(ProtocolError::PendingLimit);
        }
        let request_id = self.id();
        self.approvals.insert(
            request_id.clone(),
            Approval {
                wire_id,
                kind: kind.clone(),
                input: input.clone(),
                options: options.clone(),
            },
        );
        out.events.push(NativeEvent::PermissionRequested {
            request_id,
            kind,
            title,
            input,
            options,
        });
        Ok(())
    }
    fn withdraw(&mut self, wire_id: &Value, out: &mut ProtocolOutput) {
        if let Some(request_id) = self
            .approvals
            .iter()
            .find_map(|(id, approval)| (approval.wire_id == *wire_id).then(|| id.clone()))
        {
            self.approvals.remove(&request_id);
            out.events
                .push(NativeEvent::PermissionRevoked { request_id });
        }
    }
    fn revoke(&mut self, out: &mut ProtocolOutput) -> Result<(), ProtocolError> {
        let ids: Vec<_> = self.approvals.keys().cloned().collect();
        for id in ids {
            let reply = self.approve(&id, ApprovalDecision::Cancel)?;
            out.outbound.extend(reply.outbound);
            out.events
                .push(NativeEvent::PermissionRevoked { request_id: id });
        }
        Ok(())
    }
    fn settle(
        &mut self,
        status: TurnStatus,
        detail: Option<String>,
        out: &mut ProtocolOutput,
    ) -> Result<(), ProtocolError> {
        if self.active.is_none() {
            return Err(ProtocolError::InvalidState(
                "terminal frame without an active turn",
            ));
        }
        for (request_id, _) in self.approvals.drain() {
            out.events
                .push(NativeEvent::PermissionRevoked { request_id });
        }
        for (_, wire_id) in self.tool_requests.drain() {
            out.outbound.push(json!({"id":wire_id,"result":{"contentItems":[{"type":"inputText","text":"调用会话的轮次已结束，工具结果不再投递。"}],"success":false}}));
        }
        self.active = None;
        self.compaction.clear_awaiting_summary();
        out.events
            .push(NativeEvent::TurnCompleted { status, detail });
        Ok(())
    }
    fn ready(&mut self, capabilities: Value, out: &mut ProtocolOutput) {
        self.ready = true;
        self.capabilities = capabilities.clone();
        if self.backend == Backend::Claude
            && let Some(catalog) = crate::commands::claude(&capabilities)
        {
            self.commands_changed(catalog, out);
        }
        out.events.push(NativeEvent::Ready {
            backend: self.backend,
            capabilities: Some(capabilities),
        });
    }

    fn command_request(&mut self, cwd: &str) -> Result<Option<Value>, ProtocolError> {
        if !matches!(self.backend, Backend::Codex | Backend::Pi) {
            return Ok(None);
        }
        let id = self.request(Request::Commands)?;
        Ok(Some(if self.backend == Backend::Codex {
            json!({"id":id,"method":"skills/list","params":{"cwds":[cwd],"forceReload":false}})
        } else {
            json!({"id":id,"type":"get_commands"})
        }))
    }

    fn commands_changed(
        &mut self,
        catalog: crate::commands::CommandCatalog,
        out: &mut ProtocolOutput,
    ) {
        if self.commands.as_ref() != Some(&catalog) {
            self.commands = Some(catalog.clone());
            out.events.push(NativeEvent::CommandsChanged { catalog });
        }
    }
    fn session(&mut self, id: &str, out: &mut ProtocolOutput) {
        if !self.session_confirmed || self.session_id.as_deref() != Some(id) {
            self.session_id = Some(id.into());
            self.session_confirmed = true;
            out.events.push(NativeEvent::SessionStarted {
                session_id: id.into(),
            });
        }
        if let Some((session, catalog)) = self.pending_commands.take()
            && session == id
        {
            self.commands_changed(catalog, out);
        }
    }
    fn text(&mut self, text: &str, source: Option<String>, out: &mut ProtocolOutput) {
        if !text.is_empty()
            && let Some(active) = self.active.as_mut()
        {
            self.compaction.clear_awaiting_summary();
            active.has_text = true;
            out.events.push(NativeEvent::TextDelta {
                text: text.into(),
                source_id: source,
            });
        }
    }

    fn reasoning(&mut self, text: &str, source: Option<String>, out: &mut ProtocolOutput) {
        if !text.is_empty()
            && let Some(active) = self.active.as_mut()
        {
            active.has_reasoning = true;
            out.events.push(NativeEvent::ReasoningDelta {
                text: text.into(),
                source_id: source,
            });
        }
    }

    fn tool(&mut self, event: NativeEvent, out: &mut ProtocolOutput) {
        if self.active.is_some()
            && matches!(&event, NativeEvent::ToolUpdate { call_id, .. } if !call_id.is_empty())
        {
            self.track_child_tool(&event, out);
            out.events.push(event);
        }
    }

    /// Emits a `ToolUpdate` even when `self.active` is `None` (post-turn compaction
    /// summaries or late background subagent notifications) as long as a session exists.
    fn tool_session_scoped(&mut self, event: NativeEvent, out: &mut ProtocolOutput) {
        if (self.active.is_some() || self.started || self.session_id.is_some())
            && matches!(&event, NativeEvent::ToolUpdate { call_id, .. } if !call_id.is_empty())
        {
            out.events.push(event);
        }
    }

    fn emit_compaction(
        &mut self,
        emission: Option<oint_subagent::CompactionEmission>,
        out: &mut ProtocolOutput,
    ) {
        if let Some(emission) = emission {
            self.tool_session_scoped(
                NativeEvent::ToolUpdate {
                    call_id: emission.call_id,
                    name: Some("context_compaction".into()),
                    input: None,
                    output: emission.output,
                    status: emission.status,
                    append_output: emission.append_output,
                    meta: emission.meta_json,
                },
                out,
            );
        }
    }

    fn compaction_with_meta(
        &mut self,
        id: &str,
        status: Option<&str>,
        summary: Option<String>,
        append_output: bool,
        meta: oint_subagent::CompactionMeta,
        out: &mut ProtocolOutput,
    ) {
        if self.start_pending {
            return;
        }
        let emission = self
            .compaction
            .emit(id, status, summary, append_output, meta);
        self.emit_compaction(emission, out);
    }
}
fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn inclusive_input(
    input: Option<u64>,
    cache_read: Option<u64>,
    cache_write: Option<u64>,
) -> Option<u64> {
    input?
        .checked_add(cache_read.unwrap_or_default())?
        .checked_add(cache_write.unwrap_or_default())
}
fn remote_error(value: &Value) -> ProtocolError {
    ProtocolError::Remote {
        code: value.get("code").and_then(Value::as_i64),
        message: value
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| string(value, "error"))
            .or_else(|| value.as_str())
            .unwrap_or("native protocol error")
            .into(),
    }
}

fn codex_permission_policy(
    permission_mode: Option<&str>,
    restricted: bool,
    full_access: bool,
) -> (Option<&'static str>, Option<&'static str>) {
    if !restricted {
        return (None, None);
    }
    if full_access || permission_mode == Some("full-access") {
        (Some("never"), Some("danger-full-access"))
    } else if permission_mode == Some("auto-edit") {
        (Some("never"), Some("workspace-write"))
    } else {
        (Some("on-request"), Some("read-only"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codex_start(permission_mode: &str, session_id: Option<&str>) -> Value {
        let mut protocol = Protocol::new(
            Backend::Codex,
            ProtocolOptions {
                native_cli_version: Some("0.178.0".into()),
                restricted: true,
                session_id: session_id.map(str::to_owned),
                permission_mode: Some(permission_mode.into()),
                full_access: permission_mode == "full-access",
                ..ProtocolOptions::default()
            },
        );
        let init = protocol.initialize().unwrap().outbound.remove(0);
        protocol
            .ingest(json!({"id":init["id"],"result":{"userAgent":"codex"}}))
            .unwrap();
        protocol
            .start(std::env::temp_dir().to_str().unwrap())
            .unwrap()
            .outbound
            .remove(0)
    }

    #[test]
    fn codex_start_uses_supported_native_permission_policy_without_legacy_hooks() {
        let start = codex_start("ask-for-approval", None);
        assert_eq!(start["params"]["approvalPolicy"], "on-request");
        assert_eq!(start["params"]["sandbox"], "read-only");
        assert_eq!(start["params"]["experimentalRawEvents"], true);
        assert!(start["params"]["permissions"].is_null());
        assert!(start["params"]["approvalsReviewer"].is_null());

        let start = codex_start("auto-edit", None);
        assert_eq!(start["params"]["approvalPolicy"], "never");
        assert_eq!(start["params"]["sandbox"], "workspace-write");
        assert!(start["params"]["permissions"].is_null());
        assert!(start["params"]["approvalsReviewer"].is_null());
        let start = codex_start("full-access", None);
        assert_eq!(start["params"]["approvalPolicy"], "never");
        assert_eq!(start["params"]["sandbox"], "danger-full-access");
        assert!(start["params"]["permissions"].is_null());
    }

    #[test]
    fn codex_resume_preserves_native_permission_policy() {
        let resume = codex_start("auto-edit", Some("existing-thread"));
        assert_eq!(resume["method"], "thread/resume");
        assert_eq!(resume["params"]["threadId"], "existing-thread");
        assert_eq!(resume["params"]["approvalPolicy"], "never");
        assert_eq!(resume["params"]["sandbox"], "workspace-write");
        assert!(resume["params"].get("experimentalRawEvents").is_none());
    }

    #[test]
    fn codex_configures_wait_for_new_and_existing_threads() {
        let bridge = crate::bridge::Bridge::bind_sleep_mcp().unwrap();
        let config = bridge.config();
        for (session_id, method, disabled) in [
            (None, "thread/start", false),
            (Some("existing-thread"), "thread/resume", false),
            (Some("existing-thread"), "thread/resume", true),
        ] {
            let mut protocol = Protocol::new(
                Backend::Codex,
                ProtocolOptions {
                    bridge: Some(config.clone()),
                    session_id: session_id.map(str::to_owned),
                    disabled_tools: if disabled {
                        vec!["oint_sleep".into()]
                    } else {
                        Vec::new()
                    },
                    ..ProtocolOptions::default()
                },
            );
            protocol.ready = true;
            let cwd = std::env::temp_dir();
            let start = &protocol.start(cwd.to_str().unwrap()).unwrap().outbound[0];
            assert_eq!(start["method"], method);
            let params = &start["params"];
            if let Some(session_id) = session_id {
                assert_eq!(params["threadId"], session_id);
                assert!(params.get("dynamicTools").is_none());
            } else {
                let tools = params["dynamicTools"].as_array().unwrap();
                assert!(tools.iter().any(|tool| tool["name"] == "oint_tools"));
                assert!(!tools.iter().any(|tool| tool["name"] == "oint_sleep"));
            }
            if disabled {
                assert!(params.get("config").is_none());
            } else {
                let server = &params["config"]["mcp_servers.oint_native_sleep"];
                assert_eq!(server["url"], config.endpoint);
                assert_eq!(server["enabled_tools"], json!(["oint_sleep"]));
                assert!(server["tool_timeout_sec"].as_u64().unwrap() > 3600);
                assert_eq!(server["bearer_token_env_var"], "OINT_SLEEP_MCP_TOKEN");
                assert!(!start.to_string().contains(&config.token));
            }
        }
    }

    #[test]
    fn codex_native_permissions_do_not_require_hook_gate_verification() {
        let mut protocol = Protocol::new(
            Backend::Codex,
            ProtocolOptions {
                native_cli_version: Some("0.178.0".into()),
                restricted: true,
                permission_mode: Some("ask-for-approval".into()),
                ..ProtocolOptions::default()
            },
        );
        let init = protocol.initialize().unwrap().outbound.remove(0);
        protocol
            .ingest(json!({"id":init["id"],"result":{}}))
            .unwrap();
        let start = protocol
            .start(std::env::temp_dir().to_str().unwrap())
            .unwrap()
            .outbound
            .remove(0);
        let result = protocol
            .ingest(json!({"id":start["id"],"result":{"thread":{"id":"native-thread"}}}))
            .unwrap();
        assert!(protocol.gate_verified());
        assert!(protocol.started());
        assert_eq!(
            protocol.prompt("task").unwrap().outbound[0]["method"],
            "turn/start"
        );
        assert!(
            result
                .events
                .iter()
                .any(|event| matches!(event, NativeEvent::SessionStarted { .. }))
        );
    }

    #[test]
    fn attachment_wire_formats_match_each_backend() {
        let image = PromptAttachment {
            name: "photo.png".into(),
            media_type: "image/png".into(),
            data: "aGVsbG8=".into(),
            path: "C:/photo.png".into(),
            ..PromptAttachment::default()
        };

        let mut claude = Protocol::new(
            Backend::Claude,
            ProtocolOptions {
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        claude.ready = true;
        claude.started = true;
        let frame = claude
            .prompt_with_attachments("", std::slice::from_ref(&image))
            .unwrap()
            .outbound
            .remove(0);
        assert_eq!(frame["message"]["content"][0]["type"], "image");
        assert_eq!(frame["message"]["content"][0]["source"]["data"], "aGVsbG8=");

        let mut codex = Protocol::new(
            Backend::Codex,
            ProtocolOptions {
                restricted: false,
                session_id: Some("thread".into()),
                ..ProtocolOptions::default()
            },
        );
        codex.ready = true;
        codex.started = true;
        let frame = codex
            .prompt_with_attachments("", std::slice::from_ref(&image))
            .unwrap()
            .outbound
            .remove(0);
        assert_eq!(frame["params"]["input"][0]["type"], "image");
        assert_eq!(
            frame["params"]["input"][0]["url"],
            "data:image/png;base64,aGVsbG8="
        );

        let mut pi = Protocol::new(
            Backend::Pi,
            ProtocolOptions {
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        pi.ready = true;
        pi.started = true;
        let frame = pi
            .prompt_with_attachments("", &[image])
            .unwrap()
            .outbound
            .remove(0);
        assert_eq!(frame["message"], "");
        assert_eq!(frame["images"][0]["mimeType"], "image/png");
    }

    #[test]
    fn acp_capability_negotiation_and_multiple_images_are_respected() {
        let mut protocol = Protocol::new(
            Backend::OpenCode,
            ProtocolOptions {
                restricted: false,
                session_id: Some("session".into()),
                ..ProtocolOptions::default()
            },
        );
        protocol.ready = true;
        protocol.started = true;
        protocol.capabilities = json!({
            "agentCapabilities":{"promptCapabilities":{"image":{}}}
        });
        let images = vec![
            PromptAttachment {
                name: "one.png".into(),
                media_type: "image/png".into(),
                data: "YQ==".into(),
                path: "C:/one.png".into(),
                ..PromptAttachment::default()
            },
            PromptAttachment {
                name: "two.jpeg".into(),
                media_type: "image/jpeg".into(),
                data: "Yg==".into(),
                path: "C:/two.jpeg".into(),
                ..PromptAttachment::default()
            },
        ];
        let frame = protocol
            .prompt_with_attachments("", &images)
            .unwrap()
            .outbound
            .remove(0);
        assert_eq!(frame["params"]["prompt"].as_array().unwrap().len(), 2);
        assert_eq!(frame["params"]["prompt"][1]["mimeType"], "image/jpeg");
    }

    #[test]
    fn omp_uses_acp_and_advertises_token_usage() {
        let mut protocol = Protocol::new(Backend::Omp, ProtocolOptions::default());
        let init = protocol.initialize().unwrap().outbound.remove(0);
        assert_eq!(init["method"], "initialize");
        assert_eq!(
            init["params"]["clientCapabilities"]["session"]["tokenUsage"],
            json!({})
        );
        let ready = protocol
            .ingest(json!({
                "id": init["id"],
                "result": {"agentCapabilities": {}}
            }))
            .unwrap();
        assert!(ready.events.iter().any(|event| matches!(
            event,
            NativeEvent::Ready {
                backend: Backend::Omp,
                ..
            }
        )));
    }

    #[test]
    fn omp_uses_its_native_permission_policy_in_restricted_sessions() {
        let mut protocol = Protocol::new(
            Backend::Omp,
            ProtocolOptions {
                restricted: true,
                ..ProtocolOptions::default()
            },
        );
        let initialize = protocol.initialize().unwrap().outbound.remove(0);
        protocol
            .ingest(json!({
                "id": initialize["id"],
                "result": {"agentCapabilities": {}}
            }))
            .unwrap();
        let start = protocol
            .start(std::env::temp_dir().to_str().unwrap())
            .unwrap()
            .outbound
            .remove(0);
        protocol
            .ingest(json!({
                "id": start["id"],
                "result": {"sessionId": "omp-session"}
            }))
            .unwrap();
        assert_eq!(
            protocol.prompt("task").unwrap().outbound[0]["method"],
            "session/prompt"
        );

        let permission = protocol
            .ingest(json!({
                "jsonrpc": "2.0",
                "id": "omp-permission-1",
                "method": "session/request_permission",
                "params": {
                    "sessionId": "omp-session",
                    "toolCall": {"title": "Run shell command"},
                    "options": [
                        {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
                        {"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}
                    ]
                }
            }))
            .unwrap();
        let [NativeEvent::PermissionRequested { request_id, .. }] = permission.events.as_slice()
        else {
            panic!("OMP native permission request should be surfaced to the user");
        };
        let response = protocol
            .approve(request_id, ApprovalDecision::Allow)
            .unwrap()
            .outbound
            .remove(0);
        assert_eq!(response["id"], "omp-permission-1");
        assert_eq!(response["result"]["outcome"]["optionId"], "allow-once");
    }

    #[test]
    fn ten_mib_image_serializes_within_the_native_frame_limit() {
        let image = PromptAttachment {
            name: "large.png".into(),
            media_type: "image/png".into(),
            data: "A".repeat(14 * 1024 * 1024),
            path: "C:/large.png".into(),
            ..PromptAttachment::default()
        };
        let mut protocol = Protocol::new(
            Backend::Pi,
            ProtocolOptions {
                restricted: false,
                ..ProtocolOptions::default()
            },
        );
        protocol.ready = true;
        protocol.started = true;
        let frame = protocol
            .prompt_with_attachments("", &[image])
            .unwrap()
            .outbound
            .remove(0);
        let serialized = serde_json::to_vec(&frame).unwrap();
        assert!(serialized.len() < 32 * 1024 * 1024);
    }

    #[test]
    fn invalid_attachment_does_not_create_an_active_turn() {
        let mut protocol = Protocol::new(
            Backend::OpenCode,
            ProtocolOptions {
                restricted: false,
                session_id: Some("session".into()),
                ..ProtocolOptions::default()
            },
        );
        protocol.ready = true;
        protocol.started = true;
        let image = PromptAttachment {
            name: "photo.png".into(),
            media_type: "image/png".into(),
            data: "aGVsbG8=".into(),
            path: "C:/photo.png".into(),
            ..PromptAttachment::default()
        };
        assert!(protocol.prompt_with_attachments("", &[image]).is_err());
        assert!(protocol.turn_id().is_none());
        assert!(protocol.prompt("").is_err());
        assert!(protocol.turn_id().is_none());
    }
}
