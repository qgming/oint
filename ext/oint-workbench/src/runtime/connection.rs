use super::*;
use oint_cli::PromptAttachment;
use oint_cli::{
    ApprovalDecision, NativeEvent, Protocol, ProtocolOptions, ProtocolOutput, launcher::Launcher,
};
use oint_cli::{
    bridge::{Bridge, BridgeRequest},
    permissions::PermissionGate,
};
use oint_core::{BackendId, PermissionMode, TurnConfiguration};
use std::path::PathBuf;
use std::sync::mpsc::Sender;

#[path = "connection/bridge.rs"]
mod bridge;
#[path = "connection/context.rs"]
mod context;
#[path = "connection/configuration.rs"]
mod native_configuration;
#[path = "connection/output_speed.rs"]
mod output_speed;
#[path = "connection/pi_startup.rs"]
mod pi_startup;
#[path = "connection/retry.rs"]
pub(super) mod retry;
use output_speed::{OutputRate, OutputSpeed};
use pi_startup::PiStartup;

fn bind_bridge(backend: oint_cli::Backend, access: &toolbox::Access) -> Result<Bridge, String> {
    if backend == oint_cli::Backend::Codex && access.enabled("oint_sleep") {
        Bridge::bind_sleep_mcp()
    } else {
        Bridge::bind()
    }
}

fn working_directory_text(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    text.strip_prefix(r"\\?\")
        .filter(|path| Path::new(path).is_absolute())
        .unwrap_or(&text)
        .to_owned()
}

#[cfg(all(test, windows))]
#[path = "connection/retry_tests.rs"]
mod retry_tests;
#[cfg(all(test, windows))]
#[path = "connection/tests.rs"]
mod tests;

#[derive(Default)]
pub(super) struct Dispatch {
    #[cfg(test)]
    pub approval: bool,
    #[cfg(test)]
    pub slow: bool,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Telemetry {
    pub output_speed: Option<OutputRate>,
    pub cache_rate: Option<f64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_read_tokens: Option<u64>,
    pub cached_write_tokens: Option<u64>,
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
    pub context_estimated: Option<bool>,
}

pub(super) enum Driver {
    Native {
        protocol: Box<Protocol>,
        launcher: Launcher,
    },
    #[cfg(test)]
    Fixture,
}

pub(super) struct Connection {
    pub process: ManagedProcess,
    pub driver: Driver,
    pub configuration: TurnConfiguration,
    pub commands: Option<CommandCatalogView>,
    pub cwd: String,
    pub turn: Option<String>,
    pub last_turn: Option<String>,
    pub collab_tool_calls: HashMap<String, (String, Value)>,
    pub native_plan_inputs: HashMap<String, (String, String)>,
    pub approvals: HashMap<String, super::approval::PendingApproval>,
    pub deadline: Option<Instant>,
    pub pending: Option<String>,
    context_history: Option<oint_core::NativeContextHistory>,
    context_dispatched: bool,
    pub broken: bool,
    pub cancelling: bool,
    pub last_used: Instant,
    output_speed: OutputSpeed,
    pub telemetry: Telemetry,
    pub bridge: Option<Bridge>,
    pub bridge_approvals: HashMap<String, Sender<Result<Value, String>>>,
    pub pending_host_tools: HashMap<String, (String, String, Value)>,
    permission_gate: Option<PermissionGate>,
    pi_startup: Option<PiStartup>,
    pub startup_notice: Option<String>,
    retry: Option<retry::RetryState>,
    native_options: Option<ProtocolOptions>,
    native_dir: PathBuf,
    pub native_defaults: Option<(Option<String>, Option<String>)>,
    pub native_defaults_identity: Option<String>,
    pub persistent: Option<super::persistent::PersistentState>,
    enabled_backends: Vec<String>,
    pub access: toolbox::Access,
    pub needs_instructions: bool,
}

pub(super) fn enabled_collaboration_backends(catalog: Option<&AgentCatalog>) -> Vec<String> {
    catalog
        .map(|catalog| {
            catalog
                .backends
                .iter()
                .filter(|backend| backend.enabled && backend.available)
                .map(|backend| backend.id.clone())
                .collect()
        })
        .unwrap_or_default()
}

impl Connection {
    pub(super) fn permission_decision(
        &self,
        kind: &str,
        title: &str,
        input: &serde_json::Value,
        options: &[oint_cli::protocol::PermissionOption],
    ) -> Option<ApprovalDecision> {
        if self.access.verified_task {
            return Some(
                super::policy::automatic_board_edit(&self.cwd, kind, title, input, options)
                    .unwrap_or(ApprovalDecision::Deny),
            );
        }
        super::policy::automatic(
            self.configuration.permission_mode,
            &self.cwd,
            kind,
            title,
            input,
            options,
        )
    }

    pub fn open(
        actor: &Actor,
        session: &str,
        configuration: &TurnConfiguration,
        entry: Option<Launcher>,
        access: toolbox::Access,
    ) -> Result<Self, String> {
        let task = actor.task_session_cwd(session)?;
        if access.verified_task
            && (task.is_none() || configuration.permission_mode != PermissionMode::AskForApproval)
        {
            return Err("自动验收任务需要受限的会话权限".into());
        }
        let native_defaults_identity = actor
            .catalog
            .as_ref()
            .and_then(|catalog| {
                catalog
                    .backends
                    .iter()
                    .find(|backend| backend.id == configuration.backend.as_str())
            })
            .map(crate::model_catalog::backend_identity);
        let target = actor
            .store
            .get_session(session)
            .map_err(|error| error.to_string())?
            .ok_or("会话不存在")?;
        let home = if target.project_id.is_empty() {
            Some(user_home_directory()?)
        } else {
            None
        };
        let project_path = task
            .or_else(|| actor.groups.session_cwd(session).map(PathBuf::from))
            .or_else(|| {
                if target.project_id.is_empty() {
                    None
                } else {
                    actor.store.project_path(&target.project_id).ok()
                }
            })
            .or(home)
            .ok_or("项目不存在")?;
        let cwd_text = working_directory_text(&project_path);
        let bridge = entry
            .as_ref()
            .map(|launcher| bind_bridge(launcher.backend, &access))
            .transpose()?;
        let mut pi_startup = None;
        let context_history = if entry.is_some() {
            Some(
                actor
                    .store
                    .native_context_history(
                        session,
                        configuration.backend,
                        oint_core::MAX_INPUT_BYTES,
                    )
                    .map_err(|error| error.to_string())?,
            )
        } else {
            None
        };
        let is_persistent = configuration.session_mode == oint_core::SessionMode::Persistent;
        let enabled_backends = enabled_collaboration_backends(actor.catalog.as_ref());
        let native_dir = actor
            .store
            .data_dir()
            .join("native")
            .join(configuration.backend.as_str())
            .join(session);
        let (process, driver, permission_gate, native_options) = match entry {
            Some(launcher) => {
                let context = actor
                    .store
                    .native_context(session, configuration.backend)
                    .map_err(|error| error.to_string())?;
                let native_persistent_effort = is_persistent
                    && configuration.backend == BackendId::Codex
                    && configuration.reasoning_effort.is_empty()
                    && super::persistent::codex_supports_persistent_effort(
                        actor.catalog.as_ref(),
                        &configuration.model,
                    );
                let system_prompt = persistent::uses_system_prompt_flag(configuration.backend)
                    .then(|| access.instructions())
                    .filter(|instructions| !instructions.is_empty());
                let options = ProtocolOptions {
                    session_id: context,
                    model: configuration.model.clone(),
                    reasoning_effort: configuration.reasoning_effort.clone(),
                    // Codex app-server exposes its permission boundary natively
                    // (`approvalPolicy` + `sandbox`); other CLIs use the verified
                    // host bridge gate below.
                    restricted: true,
                    full_access: configuration.permission_mode == PermissionMode::FullAccess,
                    permission_mode: Some(configuration.permission_mode.as_str().into()),
                    bridge: bridge.as_ref().map(Bridge::config),
                    persistent_mode: is_persistent,
                    native_persistent_effort,
                    system_prompt,
                    enabled_backends: enabled_backends.clone(),
                    disabled_tools: access.disabled.clone(),
                    ..ProtocolOptions::default()
                };
                if !session
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
                {
                    return Err("无效的工作台会话 ID".into());
                }
                if launcher.backend == oint_cli::Backend::Pi {
                    pi_startup = Some(PiStartup::new(options.clone(), native_dir.clone()));
                }
                let (process, mut protocol) =
                    launcher.launch(Path::new(&cwd_text), options, &native_dir)?;
                actor.track_process(&process);
                let permission_gate = protocol.take_permission_gate();
                let init = protocol.initialize().map_err(|error| error.to_string())?;
                Self::send(&process, init, false)?;
                let native_options = protocol.options().clone();
                (
                    process,
                    Driver::Native {
                        protocol: Box::new(protocol),
                        launcher,
                    },
                    permission_gate,
                    Some(native_options),
                )
            }
            #[cfg(test)]
            None if configuration.backend == BackendId::Fixture => (
                super::fixture::open(actor, &cwd_text)?,
                Driver::Fixture,
                None,
                None,
            ),
            None => return Err("没有可用的 CLI 启动器".into()),
        };
        Ok(Self {
            process,
            driver,
            configuration: configuration.clone(),
            commands: None,
            cwd: cwd_text,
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
            telemetry: actor.telemetry.get(session).cloned().unwrap_or_default(),
            bridge,
            bridge_approvals: HashMap::new(),
            pending_host_tools: HashMap::new(),
            permission_gate,
            pi_startup,
            startup_notice: None,
            retry: None,
            native_options,
            native_dir,
            native_defaults: None,
            native_defaults_identity,
            persistent: is_persistent.then(super::persistent::PersistentState::new),
            enabled_backends,
            access,
            needs_instructions: true,
        })
    }

    fn send(
        process: &ManagedProcess,
        output: ProtocolOutput,
        control: bool,
    ) -> Result<Vec<NativeEvent>, String> {
        for frame in output.outbound {
            let sent = if control {
                process.send_control(frame)
            } else {
                process.send(frame)
            };
            sent.map_err(|error| format!("发送结果未知，未自动重试。{error}"))?;
        }
        Ok(output.events)
    }

    pub fn matches(
        &self,
        config: &TurnConfiguration,
        entry: Option<&Launcher>,
        enabled_backends: &[String],
        access: &toolbox::Access,
    ) -> bool {
        !self.broken
            && &self.access == access
            && &self.configuration == config
            && match &self.driver {
                Driver::Native { launcher, protocol } => {
                    Some(launcher) == entry
                        && protocol.gateway_is_current()
                        && self.enabled_backends == enabled_backends
                }
                #[cfg(test)]
                Driver::Fixture => entry.is_none(),
            }
    }

    pub fn prompt_ready(&self) -> bool {
        !self.broken
            && match &self.driver {
                Driver::Native { protocol, .. } => {
                    protocol.is_ready() && protocol.started() && protocol.gate_verified()
                }
                #[cfg(test)]
                Driver::Fixture => true,
            }
    }

    pub fn preparation_failed(&self) -> bool {
        self.broken
    }

    pub fn recover_output_limit_context(
        &mut self,
        store: &Workbench,
        session: &str,
        before_turn: Option<&str>,
    ) -> Result<(), String> {
        if self.configuration.backend == BackendId::Codex
            && self
                .context_history
                .as_ref()
                .is_none_or(|history| history.messages.is_empty())
            && let Some(history) = store
                .previous_codex_output_limit_context(session, before_turn)
                .map_err(|error| error.to_string())?
        {
            self.context_history = Some(history);
        }
        Ok(())
    }

    fn compose_prompt<'a>(
        &self,
        text: &'a str,
        progress: Option<&oint_core::SessionProgress>,
        prefix: Option<&str>,
    ) -> std::borrow::Cow<'a, str> {
        let mut sections = Vec::new();
        if self.needs_instructions
            && !persistent::uses_system_prompt_flag(self.configuration.backend)
        {
            sections.push(self.access.instructions());
        }
        if let Some(state) = &self.persistent {
            sections.push(persistent::prompt_prefix(state, progress));
        }
        if let Some(prefix) = prefix {
            sections.push(prefix.to_owned());
        }
        sections.retain(|section| !section.is_empty());
        let mut heading = sections.join("\n\n");
        if heading.is_empty() || heading.len() + 2 + text.len() > oint_core::MAX_INPUT_BYTES {
            return context::prompt(self.context_history.as_ref(), text);
        }
        heading.push_str("\n\n");
        heading.push_str(text);
        std::borrow::Cow::Owned(
            context::prompt(self.context_history.as_ref(), &heading).into_owned(),
        )
    }

    pub fn validate_prompt(
        &self,
        text: &str,
        attachments: &[PromptAttachment],
        progress: Option<&oint_core::SessionProgress>,
        prefix: Option<&str>,
    ) -> Result<(), String> {
        let text = self.compose_prompt(text, progress, prefix);
        match &self.driver {
            Driver::Native { protocol, .. } => protocol
                .validate_prompt(&text, attachments)
                .map_err(|error| error.to_string()),
            #[cfg(test)]
            Driver::Fixture => Ok(()),
        }
    }

    pub fn begin(
        &mut self,
        turn: &str,
        text: &str,
        attachments: &[PromptAttachment],
        progress: Option<&oint_core::SessionProgress>,
        prefix: Option<&str>,
        _options: Dispatch,
    ) -> Result<(), String> {
        self.cancelling = false;
        self.turn = Some(turn.to_owned());
        self.retry = Some(retry::RetryState::new(turn));
        self.reset_output_speed();
        self.last_used = Instant::now();
        if let Some(state) = &mut self.persistent {
            state.begin_turn();
        }
        match &self.driver {
            Driver::Native { .. } => {
                let text = self.compose_prompt(text, progress, prefix);
                self.pending = Some(serde_json::to_string(&serde_json::json!({"text":text,"attachments":attachments})).map_err(|error| error.to_string())?);
                self.deadline = Some(Instant::now() + Duration::from_secs(45));
                self.dispatch_pending()
            }
            #[cfg(test)]
            Driver::Fixture => self.process.send(json!({"type":"prompt", "id":turn, "text":text,"approval":_options.approval,"delay_ms":if _options.slow {5_000} else {100}})).map_err(|error| error.to_string()),
        }
    }

    pub fn dispatch_pending(&mut self) -> Result<(), String> {
        if self.cancelling || self.broken {
            return Ok(());
        }
        match &mut self.driver {
            Driver::Native { protocol, .. } if protocol.started() && protocol.gate_verified() => {
                if let Some(prompt) = self.pending.take() {
                    let value: serde_json::Value =
                        serde_json::from_str(&prompt).map_err(|error| error.to_string())?;
                    let text = value["text"].as_str().ok_or("待发送消息格式无效")?;
                    let attachments: Vec<oint_cli::PromptAttachment> =
                        serde_json::from_value(value["attachments"].clone())
                            .map_err(|error| error.to_string())?;
                    let output = protocol
                        .prompt_with_attachments(text, &attachments)
                        .map_err(|error| error.to_string())?;
                    self.pi_startup = None;
                    Self::send(&self.process, output, false)?;
                    self.context_dispatched = self.context_history.is_some();
                    self.needs_instructions = false;
                    self.context_history = None;
                    if let Some(state) = &mut self.persistent {
                        state.mark_dispatched();
                    }
                    self.deadline = None;
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub fn frame(&mut self, value: Value) -> Result<Vec<NativeEvent>, String> {
        let events = match &mut self.driver {
            Driver::Native { protocol, .. } => {
                if let Some(gate) = &mut self.permission_gate
                    && let Some(output) = gate.ingest(&value)?
                {
                    let events = Self::send(&self.process, output, true)?;
                    if gate.verified() {
                        protocol
                            .confirm_permission_gate(gate)
                            .map_err(|error| error.to_string())?;
                    }
                    return Ok(events);
                }
                let defaults = native_configuration::read(self.configuration.backend, &value);
                let notification = native_configuration::notification(
                    self.configuration.backend,
                    &value,
                    protocol.session_id(),
                );
                let output = protocol.ingest(value).map_err(|error| match &error {
                    oint_cli::ProtocolError::Remote {
                        code: Some(code), ..
                    } => {
                        format!("CLI 远端错误 {code}：{error}")
                    }
                    _ => error.to_string(),
                })?;
                let ready = output.events.iter().any(|event| {
                    matches!(
                        event,
                        NativeEvent::Ready { .. } | NativeEvent::SessionStarted { .. }
                    )
                });
                let events = Self::send(&self.process, output, true)?;
                if (ready || notification)
                    && let Some(defaults) =
                        native_configuration::defaults(&self.configuration, defaults)
                {
                    self.native_defaults = Some(defaults);
                }
                if let Some(gate) = &mut self.permission_gate {
                    for event in &events {
                        if let NativeEvent::SessionStarted { session_id } = event {
                            let output = gate.session_started(session_id)?;
                            Self::send(&self.process, output, true)?;
                        }
                    }
                    if gate.verified() {
                        protocol
                            .confirm_permission_gate(gate)
                            .map_err(|error| error.to_string())?;
                    }
                }
                if events
                    .iter()
                    .any(|event| matches!(event, NativeEvent::Ready { .. }))
                {
                    let start = protocol
                        .start(&self.cwd)
                        .map_err(|error| error.to_string())?;
                    Self::send(&self.process, start, false)?;
                }
                events
            }
            #[cfg(test)]
            Driver::Fixture => super::fixture::frame(self.turn.as_deref(), value)?,
        };
        self.observe_usage_timing(&events, Instant::now());
        Ok(events)
    }

    pub fn cancel(&mut self) -> Result<Vec<NativeEvent>, String> {
        self.cancelling = true;
        let retry_attempt = self
            .retry
            .as_ref()
            .and_then(retry::RetryState::current_attempt)
            .cloned();
        if let Some(retry) = &mut self.retry {
            retry.clear_schedule();
        }
        let mut events: Vec<_> = self
            .bridge_approvals
            .keys()
            .cloned()
            .map(|request_id| NativeEvent::PermissionRevoked { request_id })
            .collect();
        if let Some(attempt) = retry_attempt {
            self.broken = true;
            self.pending = None;
            self.deadline = None;
            self.process.dispose().map_err(|error| error.to_string())?;
            if let Some(retry) = &mut self.retry {
                retry.finish_attempt();
            }
            events.push(NativeEvent::ToolUpdate {
                call_id: attempt.call_id,
                name: Some("connection_retry".into()),
                input: None,
                output: Some("用户取消了连接恢复。".into()),
                status: "stopped".into(),
                append_output: false,
                meta: None,
            });
            events.push(NativeEvent::TurnCompleted {
                status: oint_cli::TurnStatus::Cancelled,
                detail: None,
            });
            return Ok(events);
        }
        self.revoke_bridge_approvals();
        self.deadline = Some(Instant::now() + Duration::from_secs(5));
        match &mut self.driver {
            Driver::Native { protocol, .. } => {
                if self.pending.take().is_some() {
                    self.broken = true;
                    self.process.dispose().map_err(|error| error.to_string())?;
                    events.push(NativeEvent::TurnCompleted {
                        status: oint_cli::TurnStatus::Cancelled,
                        detail: None,
                    });
                    return Ok(events);
                }
                let output = protocol.cancel().map_err(|error| error.to_string())?;
                events.extend(Self::send(&self.process, output, true)?);
                Ok(events)
            }
            #[cfg(test)]
            Driver::Fixture => self
                .process
                .send_control(json!({"type":"cancel","id":self.turn}))
                .map(|_| events)
                .map_err(|error| error.to_string()),
        }
    }

    fn reset_output_speed(&mut self) {
        self.output_speed = OutputSpeed::default();
        self.telemetry.output_speed = None;
    }

    pub(super) fn finish_output_speed(&mut self) {
        let estimate = self.output_speed.finish();
        self.telemetry.output_speed = self.telemetry.output_speed.or(estimate);
    }

    fn observe_usage_timing(&mut self, events: &[NativeEvent], now: Instant) {
        let mut active_turn = self.turn.is_some();
        for event in events {
            match event {
                NativeEvent::ModelResponseStarted if active_turn => {
                    self.output_speed.start_response();
                }
                NativeEvent::TextDelta { text, .. } if active_turn && !text.is_empty() => {
                    self.telemetry.output_speed =
                        self.output_speed
                            .text(text, now, self.telemetry.output_speed);
                }
                NativeEvent::TurnCompleted { .. } => {
                    self.finish_output_speed();
                    active_turn = false;
                }
                NativeEvent::ToolUpdate {
                    name: Some(_),
                    status,
                    ..
                } if active_turn
                    && status == "running"
                    && !matches!(
                        self.configuration.backend,
                        BackendId::Claude | BackendId::Pi
                    ) =>
                {
                    self.output_speed.pause_response();
                }
                NativeEvent::TokenUsage {
                    input_tokens,
                    output_tokens,
                    cached_read_tokens,
                    cached_write_tokens,
                    context_used,
                    context_size,
                    context_estimated,
                    turn_total,
                    ..
                } => {
                    if let Some(tokens) = input_tokens {
                        self.telemetry.input_tokens = Some(*tokens);
                    }
                    if let Some(tokens) = output_tokens {
                        self.telemetry.output_tokens = Some(*tokens);
                        if active_turn {
                            self.telemetry.output_speed = self.output_speed.reported(
                                *tokens,
                                *turn_total,
                                self.telemetry.output_speed,
                            );
                        }
                    }
                    if let Some(tokens) = cached_read_tokens {
                        self.telemetry.cached_read_tokens = Some(*tokens);
                    }
                    if let Some(tokens) = cached_write_tokens {
                        self.telemetry.cached_write_tokens = Some(*tokens);
                    }
                    if let Some(input) = input_tokens
                        && let Some(cached) = cached_read_tokens
                        && *input > 0
                        && *cached <= *input
                    {
                        self.telemetry.cache_rate = Some(*cached as f64 / *input as f64 * 100.0);
                    }
                    if let Some(tokens) = context_used {
                        self.telemetry.context_used = Some(*tokens);
                        self.telemetry.context_estimated = Some(*context_estimated);
                    }
                    if let Some(size) = context_size {
                        self.telemetry.context_size = Some(*size);
                    }
                }
                _ => {}
            }
        }
    }

    pub fn approve(&mut self, request: &str, decision: ApprovalDecision) -> Result<(), String> {
        let decision = if self.cancelling || self.broken || self.turn.is_none() {
            ApprovalDecision::Cancel
        } else {
            decision
        };
        if let Some(reply) = self.bridge_approvals.remove(request) {
            let allow = decision == ApprovalDecision::Allow;
            return reply
                .send(Ok(serde_json::json!({"allow":allow})))
                .map_err(|_| "权限请求已经取消或超时。".into());
        }
        match &mut self.driver {
            Driver::Native { protocol, .. } => {
                let output = protocol
                    .approve(request, decision)
                    .map_err(|error| error.to_string())?;
                Self::send(&self.process, output, true).map(|_| ())
            }
            #[cfg(test)]
            Driver::Fixture => self
                .process
                .send_control(json!({"type":"approval","id":request,"allow":decision == ApprovalDecision::Allow}))
                .map_err(|error| error.to_string()),
        }
    }

    pub fn revoke_bridge_approvals(&mut self) {
        for (_, reply) in self.bridge_approvals.drain() {
            let _ = reply.send(Ok(serde_json::json!({"allow":false})));
        }
    }

    pub fn can_recover_active_turn(&self) -> bool {
        let native_session_known = match &self.driver {
            Driver::Native { protocol, .. } => protocol.session_id().is_some(),
            #[cfg(test)]
            Driver::Fixture => false,
        };
        retry::RecoveryEligibility {
            active_turn: self.turn.is_some(),
            native_session_known,
            cancelling: self.cancelling,
            awaiting_approval: !self.approvals.is_empty() || !self.bridge_approvals.is_empty(),
            pending_host_tool: !self.pending_host_tools.is_empty(),
        }
        .allows_retry()
            && self.pending.is_none()
            && !self.broken
            && self.retry_deadline().is_none()
    }

    pub(super) fn retry_due(&self, now: Instant) -> bool {
        self.retry.as_ref().is_some_and(|state| state.is_due(now))
    }

    pub(super) fn retry_deadline(&self) -> Option<Instant> {
        self.retry
            .as_ref()
            .and_then(retry::RetryState::next_deadline)
    }

    pub(super) fn retrying(&self) -> bool {
        self.retry
            .as_ref()
            .is_some_and(|retry| retry.current_attempt().is_some())
    }

    pub(super) fn current_retry_attempt(&self) -> Option<retry::RetryAttempt> {
        self.retry
            .as_ref()
            .and_then(retry::RetryState::current_attempt)
            .cloned()
    }

    pub(super) fn schedule_retry(&mut self, now: Instant) -> Option<retry::RetryAttempt> {
        self.retry.as_mut()?.schedule_next(now)
    }

    pub(super) fn take_due_retry(&mut self, now: Instant) -> Option<retry::RetryAttempt> {
        self.retry.as_mut()?.take_due(now)
    }

    pub(super) fn finish_retry(&mut self) {
        if let Some(retry) = &mut self.retry {
            retry.finish_attempt();
        }
    }

    pub fn restart_native_and_continue(&mut self) -> Result<(), String> {
        let (launcher, native_session) = match &self.driver {
            Driver::Native { launcher, protocol } => (
                launcher.clone(),
                protocol
                    .session_id()
                    .ok_or("原生会话身份尚未确认")?
                    .to_owned(),
            ),
            #[cfg(test)]
            Driver::Fixture => return Err("只有原生 Agent 会话支持自动恢复".into()),
        };
        // Recovery starts a new response stream. Do not include retry backoff
        // in the resumed response's throughput sample.
        self.reset_output_speed();
        let mut options = self.native_options.clone().ok_or("原生连接缺少启动配置")?;
        options.session_id = Some(native_session);
        let restarted = (|| {
            if let Some(bridge) = &mut self.bridge {
                bridge.close();
                self.bridge = Some(bind_bridge(launcher.backend, &self.access)?);
                options.bridge = self.bridge.as_ref().map(Bridge::config);
            }
            let (process, mut protocol) =
                launcher.launch(Path::new(&self.cwd), options.clone(), &self.native_dir)?;
            let permission_gate = protocol.take_permission_gate();
            let init = protocol.initialize().map_err(|error| error.to_string())?;
            Self::send(&process, init, false)?;
            self.native_options = Some(options.clone());
            self.pi_startup = (launcher.backend == oint_cli::Backend::Pi)
                .then(|| PiStartup::new(options, self.native_dir.clone()));
            self.process = process;
            self.driver = Driver::Native {
                protocol: Box::new(protocol),
                launcher,
            };
            self.permission_gate = permission_gate;
            self.broken = false;
            self.deadline = Some(Instant::now() + Duration::from_secs(45));
            self.pending = Some(retry::resume_prompt_payload());
            self.dispatch_pending()
        })();
        if restarted.is_err() {
            self.broken = true;
            self.deadline = None;
            self.pending = None;
        }
        restarted
    }

    pub fn accepting_requests(&self) -> bool {
        self.turn.is_some()
            && self.pending.is_none()
            && !self.broken
            && !self.cancelling
            && match &self.driver {
                Driver::Native { protocol, .. } => protocol.started() && protocol.gate_verified(),
                #[cfg(test)]
                Driver::Fixture => true,
            }
    }

    fn permission_ready(&mut self, backend: &str, token: &str) -> Result<(), String> {
        let gate = self
            .permission_gate
            .as_mut()
            .ok_or("当前会话未安装统一权限门控。")?;
        if !gate.ready(backend, token) {
            return Err("CLI 权限门控验证失败。".into());
        }
        match &mut self.driver {
            Driver::Native { protocol, .. } => protocol
                .confirm_permission_gate(gate)
                .map_err(|error| error.to_string())?,
            #[cfg(test)]
            Driver::Fixture => return Err("测试连接不接受原生权限门控。".into()),
        }
        self.dispatch_pending()
    }
}

impl Actor {
    pub(in crate::runtime) fn complete_context_handoff(
        &mut self,
        session: &str,
    ) -> Result<(), String> {
        if let Some(connection) = self.connections.get_mut(session)
            && connection.context_dispatched
        {
            self.store
                .complete_native_context_handoff(session, connection.configuration.backend)
                .map_err(|error| error.to_string())?;
            connection.context_dispatched = false;
        }
        Ok(())
    }

    pub(super) fn connection(
        &mut self,
        session: &str,
        config: &TurnConfiguration,
    ) -> Result<&mut Connection, String> {
        let entry = if config.backend == BackendId::Fixture {
            None
        } else {
            let catalog = self.agent_catalog()?;
            let backend = catalog
                .backends
                .iter()
                .find(|item| item.id == config.backend.as_str())
                .ok_or("未知 Agent")?;
            if !backend.enabled || !backend.available {
                return Err(format!(
                    "{} 未启用或路径无效，请检查 Agent CLI 设置。{}",
                    backend.label, backend.error
                ));
            }
            Some(resolve(backend)?)
        };
        let enabled_backends = enabled_collaboration_backends(self.catalog.as_ref());
        let preferences = self
            .store
            .get_preferences()
            .map_err(|error| error.to_string())?;
        let access = self.tool_access(
            session,
            config.session_mode == oint_core::SessionMode::Persistent,
            &preferences,
        )?;
        let mut retained_state = None;
        if self.connections.get(session).is_some_and(|previous| {
            !previous.matches(config, entry.as_ref(), &enabled_backends, &access)
        }) {
            if self.connections[session].turn.is_some() {
                return Err("会话仍在执行中，请等待当前轮次完成后重试。".into());
            }
            if access.persistent {
                retained_state = self.connections[session].persistent.clone();
            }
            if let Some(pending) = self.attachment_starts.remove(session) {
                execution::settle_attachment_start(pending, "会话配置已变化，附件尚未发送");
            }
            let mut previous = self.connections.remove(session).expect("connection exists");
            previous
                .process
                .dispose()
                .map_err(|error| format!("无法回收旧连接。{error}"))?;
        }
        if !self.connections.contains_key(session) {
            if self.connections.len() >= MAX_CONNECTIONS {
                let key = self
                    .connections
                    .iter()
                    .filter(|(id, connection)| {
                        connection.turn.is_none()
                            && connection.deadline.is_none()
                            && !self.attachment_starts.contains_key(*id)
                    })
                    .min_by_key(|(_, connection)| connection.last_used)
                    .map(|(key, _)| key.clone())
                    .ok_or("已有 8 个活跃会话")?;
                let mut idle = self
                    .connections
                    .remove(&key)
                    .expect("idle connection exists");
                let telemetry = idle.telemetry.clone();
                idle.process
                    .dispose()
                    .map_err(|error| format!("无法回收空闲连接。{error}"))?;
                self.telemetry.insert(key, telemetry);
            }
            let mut connection = Connection::open(self, session, config, entry, access)?;
            if let Some(mut state) = retained_state {
                state.needs_refresh = true;
                connection.persistent = Some(state);
            }
            self.connections.insert(session.into(), connection);
        }
        self.connections
            .get_mut(session)
            .ok_or_else(|| "连接不存在".into())
    }
}
