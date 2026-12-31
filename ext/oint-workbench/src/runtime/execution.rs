use super::*;
use oint_cli::NativeEvent;

const MAX_ATTACHMENT_TEXT_BYTES: usize = oint_core::MAX_MESSAGE_ATTACHMENT_BYTES;
const MAX_TOOL_JSON_BYTES: usize = 32 * 1024 * 1024;
const MAX_TOOL_JSON_WRAPPERS: usize = 6;

struct TurnPrompt {
    text: String,
    progress: Option<oint_core::SessionProgress>,
    prefix: Option<String>,
}

fn parse_swarm_slash_command(text: &str) -> Option<&str> {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("/swarm")
        && (rest.is_empty() || rest.starts_with(char::is_whitespace))
    {
        return Some(rest.trim());
    }
    None
}

fn parse_skill_slash_command(text: &str) -> Option<(&str, &str)> {
    let command = text.trim().strip_prefix('/')?;
    let end = command.find(char::is_whitespace).unwrap_or(command.len());
    let name = &command[..end];
    if name.is_empty()
        || !name.chars().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
        })
    {
        return None;
    }
    Some((name, command[end..].trim()))
}

fn swarm_title_from_task(task: &str) -> Option<String> {
    let first_line = task.lines().next().map(str::trim).unwrap_or("");
    if first_line.is_empty() {
        None
    } else {
        Some(first_line.chars().take(48).collect())
    }
}

pub(super) struct PendingAttachmentStart {
    command: String,
    text: String,
    attachments: Vec<oint_core::MessageAttachment>,
    prompt_attachments: Vec<oint_cli::PromptAttachment>,
    configuration: oint_core::TurnConfiguration,
    replies: Vec<super::Reply<TurnView>>,
}

pub(super) fn settle_attachment_start(pending: PendingAttachmentStart, error: impl Into<String>) {
    let error = error.into();
    for reply in pending.replies {
        let _ = reply.send(Err(error.clone()));
    }
}

impl Actor {
    pub(super) fn start_attachments(
        &mut self,
        session: String,
        command: String,
        text: String,
        attachments: Vec<oint_core::MessageAttachment>,
        reply: super::Reply<TurnView>,
    ) {
        let result = self
            .store
            .replay_turn(&session, &command, &text, &attachments);
        match result {
            Ok(Some(turn)) => {
                let _ = reply.send(Ok(turn.into()));
                return;
            }
            Err(error) => {
                let _ = reply.send(Err(error.to_string()));
                return;
            }
            Ok(None) => {}
        }
        if let Some(pending) = self.attachment_starts.get_mut(&session) {
            if pending.command == command
                && pending.text == text
                && pending.attachments == attachments
            {
                pending.replies.push(reply);
            } else {
                let _ = reply.send(Err("该会话正在准备另一条附件消息，请稍后重试".into()));
            }
            return;
        }
        if let Err(error) = validate_attachment_input(&command, &text, &attachments) {
            let _ = reply.send(Err(error));
            return;
        }
        let prompt_attachments = match prepare_prompt_attachments(&self.store, &attachments) {
            Ok(attachments) => attachments,
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        let configuration = match session_configuration(&self.store, &session) {
            Ok(configuration) => configuration,
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        let ready = match self.connection(&session, &configuration) {
            Ok(connection) => {
                let ready = connection.prompt_ready();
                if !ready && connection.deadline.is_none() {
                    connection.deadline = Some(Instant::now() + Duration::from_secs(45));
                }
                ready
            }
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        let pending = PendingAttachmentStart {
            command,
            text,
            attachments,
            prompt_attachments,
            configuration,
            replies: vec![reply],
        };
        if ready {
            self.dispatch_attachments(&session, pending);
        } else {
            self.attachment_starts.insert(session, pending);
        }
    }

    pub(super) fn pump_attachment_starts(&mut self) {
        let sessions: Vec<_> = self.attachment_starts.keys().cloned().collect();
        for session in sessions {
            let state: Result<Option<oint_core::TurnConfiguration>, String> =
                match self.connections.get(&session) {
                    Some(connection) if connection.preparation_failed() => {
                        Err("CLI 连接初始化失败，附件尚未发送".into())
                    }
                    Some(connection) if connection.prompt_ready() => {
                        Ok(Some(connection.configuration.clone()))
                    }
                    Some(_) => Ok(None),
                    None => Err("CLI 连接已关闭，附件尚未发送".into()),
                };
            match state {
                Ok(None) => continue,
                Err(error) => {
                    if let Some(pending) = self.attachment_starts.remove(&session) {
                        settle_attachment_start(pending, error);
                    }
                }
                Ok(Some(ready_configuration)) => {
                    if let Some(connection) = self.connections.get_mut(&session) {
                        connection.deadline = None;
                    }
                    let pending = self
                        .attachment_starts
                        .remove(&session)
                        .expect("pending start exists");
                    if ready_configuration != pending.configuration {
                        settle_attachment_start(pending, "会话配置在附件校验期间已变化，请重试");
                        continue;
                    }
                    let current_configuration = match session_configuration(&self.store, &session) {
                        Ok(configuration) => configuration,
                        Err(error) => {
                            settle_attachment_start(pending, error);
                            continue;
                        }
                    };
                    if current_configuration != pending.configuration {
                        settle_attachment_start(pending, "会话配置在附件校验期间已变化，请重试");
                        continue;
                    }
                    self.dispatch_attachments(&session, pending);
                }
            }
        }
    }

    pub(super) fn fail_attachment_start(&mut self, session: &str, error: impl Into<String>) {
        if let Some(pending) = self.attachment_starts.remove(session) {
            settle_attachment_start(pending, error);
        }
    }

    fn dispatch_attachments(&mut self, session: &str, pending: PendingAttachmentStart) {
        let result = self.submit_prepared_attachments(
            session,
            &pending.command,
            &pending.text,
            &pending.attachments,
            &pending.prompt_attachments,
            &pending.configuration,
        );
        for reply in pending.replies {
            let _ = reply.send(result.clone());
        }
    }

    fn turn_prompt(
        &mut self,
        session: &str,
        text: &str,
        before_turn: Option<&str>,
    ) -> Result<TurnPrompt, String> {
        let connection = self.connections.get_mut(session).ok_or("会话连接不存在")?;
        connection.recover_output_limit_context(&self.store, session, before_turn)?;
        let access = connection.access.clone();
        let progress = access
            .automatic()
            .then(|| self.store.load_progress(session))
            .transpose()
            .map_err(|error| error.to_string())?;
        let skills = super::skills::SkillLibrary::open(self.store.data_dir())
            .map_err(|error| format!("无法读取全局技能库：{error}"))?;
        let enabled_skills = skills
            .list_enabled()
            .map_err(|error| format!("无法枚举全局技能：{error}"))?;
        let invoked_skill = parse_skill_slash_command(text).and_then(|(name, task)| {
            enabled_skills
                .iter()
                .find(|skill| skill.name.eq_ignore_ascii_case(name))
                .map(|skill| (skill.name.clone(), task.to_owned()))
        });
        let task = invoked_skill
            .is_none()
            .then(|| parse_swarm_slash_command(text))
            .flatten();
        let mut prompt_text = if let Some(task) = task {
            if !access.enabled("oint_swarm") || self.groups.root_of(session) != session {
                return Err("当前会话不能启动蜂群，请检查工具开关和协调者权限。".into());
            }
            self.activate_swarm_coordinator(session, swarm_title_from_task(task).as_deref())?;
            if task.is_empty() {
                "已通过 /swarm 启用蜂群协调。请确认就绪，等待具体任务。".to_owned()
            } else {
                task.to_owned()
            }
        } else {
            text.to_owned()
        };
        let invoked_skill_prefix = if let Some((name, skill_task)) = &invoked_skill {
            let document = skills
                .read(name)
                .map_err(|error| format!("无法加载技能「{name}」：{error}"))?;
            prompt_text = if skill_task.is_empty() {
                "结合当前会话上下文继续工作。".into()
            } else {
                skill_task.clone()
            };
            Some(format!(
                "[Oint 全局技能：{}]\n\n{}\n\n[配套资源]\n{}\n\n用户已明确选择此技能。请按照技能内容处理用户任务，需要配套文件时使用 oint_tools 的 skills 组读取。",
                document.skill.name,
                document.content,
                if document.skill.files.is_empty() {
                    "无配套文件。".to_owned()
                } else {
                    document.skill.files.join("\n")
                }
            ))
        } else {
            None
        };
        let discovery = (!enabled_skills.is_empty()).then(|| {
            let entries = enabled_skills
                .iter()
                .map(|skill| format!("- {}: {}", skill.name, skill.description))
                .collect::<Vec<_>>()
                .join("\n");
            format!(
                "<oint_skills>以下全局技能可用于当前会话。根据任务选择相关技能，并通过 oint_tools 的 skills 组读取 SKILL.md 与需要的配套文件。用户也可以通过 /技能名 明确指定。\n{entries}</oint_skills>"
            )
        });
        let index = access
            .enabled("oint_code_index")
            .then(|| self.code_index.prompt_prefix(&self.store, session))
            .flatten();
        let kanban = access
            .enabled("oint_kanban")
            .then(|| "[Oint 项目看板] 使用 oint_tools 的 kanban 组管理当前项目。先用 get_board 查看任务和状态列。仅用户可确认交付并合并；删除前必须取得明确确认。".to_string());
        let swarm = self.swarm_prompt_prefix(session, &access);
        let recommendation = if task.is_none() && invoked_skill.is_none() {
            access.recommend(&prompt_text, index.is_some())
        } else {
            None
        };
        let prefix = [
            kanban,
            swarm,
            index,
            discovery,
            invoked_skill_prefix,
            recommendation,
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n\n");
        Ok(TurnPrompt {
            text: prompt_text,
            progress,
            prefix: (!prefix.is_empty()).then_some(prefix),
        })
    }

    fn submit_prepared_attachments(
        &mut self,
        session: &str,
        command: &str,
        text: &str,
        attachments: &[oint_core::MessageAttachment],
        prompt_attachments: &[oint_cli::PromptAttachment],
        configuration: &oint_core::TurnConfiguration,
    ) -> Result<TurnView, String> {
        let preferences = self
            .store
            .get_preferences()
            .map_err(|error| error.to_string())?;
        let access = self.tool_access(
            session,
            configuration.session_mode == oint_core::SessionMode::Persistent,
            &preferences,
        )?;
        if self
            .connections
            .get(session)
            .is_none_or(|connection| connection.access != access)
        {
            return Err("工具配置在附件校验期间已变化，请重试。".into());
        }
        let prompt = self.turn_prompt(session, text, None)?;
        self.connections
            .get(session)
            .ok_or("附件准备连接不存在")?
            .validate_prompt(
                &prompt.text,
                prompt_attachments,
                prompt.progress.as_ref(),
                prompt.prefix.as_deref(),
            )?;
        let turn = self
            .store
            .start_turn_with_attachments(session, command, text, attachments)
            .map_err(|error| error.to_string())?;
        if turn.replayed {
            return Ok(turn.into());
        }
        if turn.configuration != *configuration {
            self.store
                .finish_turn(&turn.id, TurnStatus::Interrupted)
                .map_err(|error| error.to_string())?;
            return Err("会话配置在附件发送前已变化，请重试".into());
        }
        self.session_changed(session);
        self.last.remove(session);
        self.failures.remove(session);
        let sent = self
            .connections
            .get_mut(session)
            .ok_or("附件准备连接不存在")?
            .begin(
                &turn.id,
                &prompt.text,
                prompt_attachments,
                prompt.progress.as_ref(),
                prompt.prefix.as_deref(),
                Default::default(),
            );
        if let Err(error) = sent {
            if let Some(connection) = self.connections.get_mut(session) {
                connection.broken = true;
                let _ = connection.process.dispose();
                connection.turn = None;
            }
            self.store
                .finish_turn(&turn.id, TurnStatus::Interrupted)
                .map_err(|e| e.to_string())?;
            self.failures.insert(session.into(), error.clone());
            self.last.insert(session.into(), "interrupted".into());
            self.session_changed(session);
            return Err(error);
        }
        // The prompt has already been accepted by the native CLI. Persisting
        // the handoff boundary is cleanup and must not turn a successful send
        // into an interrupted turn when SQLite is briefly busy.
        let _ = self.complete_context_handoff(session);
        Ok(turn.into())
    }

    pub(super) fn submit(
        &mut self,
        session: &str,
        command: &str,
        text: &str,
        attachments: &[oint_core::MessageAttachment],
        options: connection::Dispatch,
    ) -> Result<TurnView, String> {
        if !attachments.is_empty() || text.trim().is_empty() || text.len() > MAX_TURN_INPUT {
            return Err("输入和附件不能同时为空，文本不能超过 10 MiB".into());
        }
        if command.is_empty() || command.len() > 256 {
            return Err("commandId 无效".into());
        }
        let turn = self
            .store
            .start_turn_with_attachments(session, command, text, attachments)
            .map_err(|e| e.to_string())?;
        if turn.replayed {
            return Ok(turn.into());
        }
        self.session_changed(session);
        self.last.remove(session);
        let id = turn.id.clone();
        self.failures.remove(session);
        let sent = (|| {
            self.connection(session, &turn.configuration)?;
            let prompt = self.turn_prompt(session, text, Some(&id))?;
            self.connections
                .get_mut(session)
                .ok_or("会话连接不存在")?
                .begin(
                    &id,
                    &prompt.text,
                    &[],
                    prompt.progress.as_ref(),
                    prompt.prefix.as_deref(),
                    options,
                )
        })();
        if let Err(error) = sent {
            if let Some(connection) = self.connections.get_mut(session) {
                connection.broken = true;
                let _ = connection.process.dispose();
                connection.turn = None;
            }
            self.store
                .finish_turn(&id, TurnStatus::Interrupted)
                .map_err(|e| e.to_string())?;
            self.failures.insert(session.into(), error.clone());
            self.last.insert(session.into(), "interrupted".into());
            self.session_changed(session);
            return Err(error);
        }
        let _ = self.complete_context_handoff(session);
        Ok(turn.into())
    }

    pub(super) fn submit_text(
        &mut self,
        session: &str,
        command: &str,
        text: &str,
        options: connection::Dispatch,
    ) -> Result<TurnView, String> {
        self.submit(session, command, text, &[], options)
    }

    pub(super) fn cancel(&mut self, session: &str, turn: &str) -> Result<bool, String> {
        let connection = self.connections.get_mut(session).ok_or("无活动连接")?;
        if connection.turn.as_deref() != Some(turn) {
            return Err("取消请求已过期，不属于当前轮次".into());
        }
        self.wake_session_tools(session, "cancelled");
        if self.groups.root_of(session) != session {
            self.cancel_collaboration(session)?;
        }
        let connection = self.connections.get_mut(session).ok_or("无活动连接")?;
        let result = connection
            .cancel()
            .and_then(|events| self.events(session, events));
        if let Err(error) = result {
            self.fail(session, error.clone());
            return Err(error);
        }
        Ok(true)
    }

    pub(super) fn approve(
        &mut self,
        session: &str,
        approval: &str,
        turn: &str,
        answer: ApprovalAnswer,
    ) -> Result<bool, String> {
        let connection = self.connections.get_mut(session).ok_or("审批连接已失效")?;
        if connection.turn.as_deref() != Some(turn) {
            return Err("审批不属于当前轮次".into());
        }
        let request = connection
            .approvals
            .get(approval)
            .ok_or("审批已失效或已回答")?;
        let (decision, allow) = request.resolve(answer)?;
        let request_id = request.request_id.clone();
        let pending_host = connection.pending_host_tools.get(approval).cloned();
        // A successful persistent one-shot decision is required before external send.
        self.store
            .answer_approval(approval, turn, allow)
            .map_err(|e| e.to_string())?;
        connection.approvals.remove(approval);
        connection.pending_host_tools.remove(approval);
        if let Some((native_request, name, input)) = pending_host {
            if !allow {
                self.complete_native_tool(
                    session,
                    &native_request,
                    super::native_tools::ToolReply::Native,
                    Err("原生工具调用被用户拒绝。".into()),
                );
                self.session_changed(session);
                return Ok(true);
            }
            let still_active = self.connections.get(session).is_some_and(|connection| {
                connection.turn.as_deref() == Some(turn) && connection.accepting_requests()
            });
            if !still_active {
                self.complete_native_tool(
                    session,
                    &native_request,
                    super::native_tools::ToolReply::Native,
                    Err("原生工具审批已过期，调用没有执行。".into()),
                );
                self.session_changed(session);
                return Ok(true);
            }
            self.native_tool_approved(session, native_request, name, input);
            self.session_changed(session);
            return Ok(true);
        }
        let result = connection.approve(&request_id, decision);
        self.session_changed(session);
        if let Err(error) = result {
            self.fail(session, format!("审批发送结果未知: {error}"));
            return Err("审批发送结果未知；不会自动重放".into());
        }
        Ok(true)
    }

    pub(super) fn pump(&mut self) {
        self.pump_bridge();
        let sessions: Vec<_> = self.connections.keys().cloned().collect();
        for session in sessions {
            // The previous process was disposed when the retry was scheduled.
            // Start the replacement first when the backoff expires instead of
            // polling that closed handle and consuming another retry attempt.
            if self
                .connections
                .get(&session)
                .is_some_and(|connection| connection.retry_deadline().is_some())
            {
                if self
                    .connections
                    .get(&session)
                    .is_some_and(|connection| connection.retry_due(Instant::now()))
                {
                    self.pump_retry(&session);
                }
                continue;
            }
            let started = Instant::now();
            let mut buffered = Vec::new();
            let mut failure = None;
            for frame_index in 0..64 {
                if self
                    .connections
                    .get(&session)
                    .is_some_and(|connection| connection.retry_deadline().is_some())
                {
                    break;
                }
                if frame_index > 0 && started.elapsed() >= Duration::from_millis(2) {
                    break;
                }
                let (broken, expired) = match self.connections.get(&session) {
                    Some(connection) => (
                        connection.broken,
                        connection.deadline.is_some_and(|at| Instant::now() >= at),
                    ),
                    None => break,
                };
                if broken {
                    break;
                }
                if expired {
                    let waiting = self.connections[&session].pending.is_some();
                    if self.connections[&session].retrying() {
                        self.retry_failed_connection(&session, "恢复连接初始化超时");
                        break;
                    }
                    failure = Some(
                        if waiting {
                            "CLI 初始化超时"
                        } else if self.attachment_starts.contains_key(&session) {
                            "CLI 初始化或权限门控超时，附件尚未发送"
                        } else {
                            "停止超时，已请求清理进程"
                        }
                        .into(),
                    );
                    break;
                }
                let event = self
                    .connections
                    .get(&session)
                    .expect("session was checked above")
                    .process
                    .recv_timeout(Duration::ZERO);
                match event {
                    Ok(ProcessEvent::Frame(value)) => {
                        if let Err(error) = self.frame(&session, value, &mut buffered) {
                            if !buffered.is_empty()
                                && let Err(store_error) =
                                    self.events(&session, std::mem::take(&mut buffered))
                            {
                                failure = Some(store_error);
                            } else if !self.has_active_native_tools(&session)
                                && connection::retry::is_retryable_failure(&error)
                                && (self.connections[&session].retrying()
                                    || self.connections[&session].can_recover_active_turn())
                            {
                                self.retry_failed_connection(&session, &error);
                            } else {
                                failure = Some(error);
                            }
                            break;
                        }
                    }
                    Ok(ProcessEvent::Exited { .. } | ProcessEvent::StdoutClosed) => {
                        if !buffered.is_empty()
                            && let Err(error) = self.events(&session, std::mem::take(&mut buffered))
                        {
                            failure = Some(error);
                            break;
                        }
                        let diagnostic = self.connections[&session].process.stderr_tail();
                        if self.connections[&session].retrying()
                            && !self.has_active_native_tools(&session)
                        {
                            self.retry_failed_connection(&session, &diagnostic);
                            break;
                        }
                        if self.connections[&session].can_recover_active_turn()
                            && !self.has_active_native_tools(&session)
                        {
                            let detail = if diagnostic.trim().is_empty() {
                                "CLI 连接意外关闭，正在恢复原 Agent 会话。"
                            } else {
                                &diagnostic
                            };
                            self.retry_failed_connection(&session, detail);
                            break;
                        }
                        if let Err(error) = self
                            .connections
                            .get_mut(&session)
                            .expect("session exists")
                            .process
                            .dispose()
                        {
                            failure = Some(format!("CLI 连接关闭，回收进程失败：{error}"));
                            break;
                        }
                        match self
                            .connections
                            .get_mut(&session)
                            .expect("session exists")
                            .retry_pi_startup(&diagnostic)
                        {
                            Ok(true) => {
                                self.track_process(&self.connections[&session].process);
                                break;
                            }
                            Ok(false) => {}
                            Err(error) => {
                                self.track_process(&self.connections[&session].process);
                                failure = Some(format!(
                                    "Pi 扩展恢复失败：{error}\n{}",
                                    startup_diagnostic(&diagnostic)
                                ));
                                break;
                            }
                        }
                        let detail = startup_diagnostic(&diagnostic);
                        failure = Some(format!("CLI 连接关闭。{detail}"));
                        break;
                    }
                    Err(ProcessError::Timeout) => break,
                    Err(error) => {
                        let detail = format!("本地协议错误: {error}");
                        if self.connections[&session].retrying() {
                            self.retry_failed_connection(&session, &detail);
                        } else {
                            failure = Some(detail);
                        }
                        break;
                    }
                }
            }
            if !buffered.is_empty()
                && let Err(error) = self.events(&session, buffered)
            {
                failure = Some(error);
            }
            if let Some(error) = failure {
                self.fail(&session, error);
                self.fail_attachment_start(&session, "CLI 初始化失败，附件尚未发送");
            }
            self.pump_retry(&session);
        }
    }

    pub(in crate::runtime) fn retry_failed_connection(&mut self, session: &str, detail: &str) {
        if let Err(error) = self.recover_connection(session, detail) {
            self.fail(session, error);
        }
    }

    fn recover_connection(&mut self, session: &str, detail: &str) -> Result<(), String> {
        if connection::retry::is_permanent_failure(detail) {
            return Err(detail.to_owned());
        }
        if self.has_active_native_tools(session) {
            return Err(format!(
                "{detail}；存在结果尚未确认的工具调用，未自动重放。"
            ));
        }
        let attempt = self
            .connections
            .get(session)
            .and_then(Connection::current_retry_attempt);
        if let Some(attempt) = attempt {
            self.update_retry_tool(session, &attempt.call_id, "error", detail)?;
        }
        let connection = self.connections.get_mut(session).ok_or("重试连接不存在")?;
        connection.pending = None;
        connection.deadline = None;
        connection
            .process
            .dispose()
            .map_err(|error| format!("{detail}，进程回收失败：{error}"))?;
        connection.broken = true;
        if let Some(bridge) = &mut connection.bridge {
            bridge.close();
        }
        let next = connection.schedule_retry(Instant::now());
        let _ = connection;
        if let Some(next) = next {
            let output = format!(
                "第 {}/{} 次自动重试将在 {} 秒后恢复原 Agent 会话。详情：{}",
                next.number,
                connection::retry::MAX_ATTEMPTS,
                next.delay.as_secs(),
                detail
            );
            self.start_retry_tool(session, &next, &output)?;
            Ok(())
        } else {
            Err(format!(
                "自动恢复失败，已尝试 {} 次。{detail}",
                connection::retry::MAX_ATTEMPTS
            ))
        }
    }

    fn pump_retry(&mut self, session: &str) {
        let now = Instant::now();
        let due = self
            .connections
            .get(session)
            .is_some_and(|connection| connection.retry_due(now));
        if !due {
            return;
        }
        let Some(attempt) = self
            .connections
            .get_mut(session)
            .and_then(|connection| connection.take_due_retry(now))
        else {
            return;
        };
        let output = format!(
            "正在恢复 Agent 会话，第 {}/{} 次尝试。",
            attempt.number,
            connection::retry::MAX_ATTEMPTS
        );
        if let Err(error) = self.update_retry_tool(session, &attempt.call_id, "running", &output) {
            self.fail(session, error);
            return;
        }
        let result = self
            .connections
            .get_mut(session)
            .ok_or_else(|| "重试连接不存在".to_owned())
            .and_then(Connection::restart_native_and_continue);
        if let Err(error) = result {
            self.retry_failed_connection(session, &error);
        } else {
            if let Some(connection) = self.connections.get(session) {
                self.track_process(&connection.process);
            }
        }
    }

    fn update_retry_tool(
        &mut self,
        session: &str,
        call_id: &str,
        status: &str,
        output: &str,
    ) -> Result<(), String> {
        let event = NativeEvent::ToolUpdate {
            call_id: call_id.to_owned(),
            name: Some("connection_retry".into()),
            input: None,
            output: Some(output.to_owned()),
            status: status.to_owned(),
            append_output: false,
            meta: None,
        };
        self.events(session, vec![event])
            .map_err(|error| format!("保存自动重试状态失败：{error}"))
    }

    fn start_retry_tool(
        &mut self,
        session: &str,
        attempt: &connection::retry::RetryAttempt,
        output: &str,
    ) -> Result<(), String> {
        let event = NativeEvent::ToolUpdate {
            call_id: attempt.call_id.clone(),
            name: Some("connection_retry".into()),
            input: Some(serde_json::json!({"attempt":attempt.number,"maxAttempts":connection::retry::MAX_ATTEMPTS,"delaySeconds":attempt.delay.as_secs()}).to_string()),
            output: Some(output.to_owned()),
            status: "pending".into(),
            append_output: false,
            meta: None,
        };
        self.events(session, vec![event])
            .map_err(|error| format!("保存自动重试状态失败：{error}"))
    }
    fn frame(
        &mut self,
        session: &str,
        value: Value,
        buffered: &mut Vec<NativeEvent>,
    ) -> Result<(), String> {
        let (events, telemetry) = {
            let connection = self.connections.get_mut(session).ok_or("会话连接已关闭")?;
            let events = connection.frame(value)?;
            (events, connection.telemetry.clone())
        };
        // Keep the latest provider snapshot outside the process lifetime.
        // Connections are intentionally evicted while sessions remain open,
        // and SessionPage must continue to expose the last trusted values.
        self.telemetry.insert(session.to_owned(), telemetry);
        super::stream::extend(buffered, events);
        // Only flush mid-tick if a structural/interactive event arrived or the
        // batch grew large; otherwise let Actor::pump flush all deltas from this
        // tick inside a single SQLite transaction.
        let needs_flush = buffered.len() >= 64
            || buffered.iter().any(|event| {
                !matches!(
                    event,
                    NativeEvent::TextDelta { .. }
                        | NativeEvent::ReasoningDelta { .. }
                        | NativeEvent::ToolUpdate { .. }
                )
            });
        if needs_flush {
            let retained = usize::from(buffered.last().is_some_and(super::stream::is_stream));
            let flush = buffered.len().saturating_sub(retained);
            if flush > 0 {
                let ready = buffered.drain(..flush).collect();
                self.events(session, ready)?;
            }
        }
        let native_defaults = self.connections.get_mut(session).and_then(|connection| {
            connection
                .native_defaults
                .take()
                .map(|defaults| (connection.native_defaults_identity.clone(), defaults))
        });
        if let Some((Some(identity), (model, effort))) = native_defaults {
            let backend = self.connections[session].configuration.backend.as_str();
            self.remember_native_defaults(backend, &identity, model, effort);
            self.catalog_changed();
        }
        self.connections
            .get_mut(session)
            .ok_or("会话连接已关闭")?
            .dispatch_pending()?;
        // Sending the pending prompt succeeded; boundary cleanup is retried by
        // later frames if the store is temporarily unavailable.
        let _ = self.complete_context_handoff(session);
        Ok(())
    }
}

fn canonical_managed_tool_name(name: &str) -> Option<&'static str> {
    let trimmed = name.trim();
    let tail = trimmed.rsplit([':', '/', '.']).next().unwrap_or(trimmed);
    let tail = tail.rsplit("__").next().unwrap_or(tail).trim();
    match tail.to_ascii_lowercase().as_str() {
        "oint_delegate" => Some("oint_delegate"),
        "oint_swarm" => Some("oint_swarm"),
        "oint_board_post" => Some("oint_board_post"),
        "oint_board_read" => Some("oint_board_read"),
        _ => None,
    }
}

fn parse_tool_json_payload(raw: Option<&str>) -> Value {
    let Some(mut parsed) = raw.and_then(parse_tool_json_container) else {
        return Value::Null;
    };
    for _ in 0..MAX_TOOL_JSON_WRAPPERS {
        let unwrapped = match &parsed {
            Value::String(text) => parse_tool_json_container(text),
            Value::Array(_) => tool_content_json(&parsed),
            Value::Object(fields) => fields
                .get("tool_use_result")
                .and_then(|value| match value {
                    Value::Object(_) | Value::Array(_) => Some(value.clone()),
                    Value::String(text) => parse_tool_json_container(text),
                    _ => None,
                })
                .or_else(|| fields.get("content").and_then(tool_content_json)),
            _ => None,
        };
        let Some(next) = unwrapped else {
            break;
        };
        parsed = next;
    }
    parsed
}

fn parse_tool_json_value(raw: &str) -> Option<Value> {
    if raw.len() > MAX_TOOL_JSON_BYTES {
        return None;
    }
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    serde_json::from_str(text).ok()
}

fn parse_tool_json_container(raw: &str) -> Option<Value> {
    let value = parse_tool_json_value(raw)?;
    match &value {
        Value::Object(_) | Value::Array(_) => Some(value),
        Value::String(inner) => parse_tool_json_value(inner)
            .filter(|nested| {
                matches!(
                    nested,
                    Value::Object(_) | Value::Array(_) | Value::String(_)
                )
            })
            .map(|_| value),
        _ => None,
    }
}

fn tool_content_json(content: &Value) -> Option<Value> {
    content.as_array()?.iter().find_map(|item| {
        item.get("text")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .or_else(|| item.pointer("/content/text").and_then(Value::as_str))
            .or_else(|| item.pointer("/content/content").and_then(Value::as_str))
            .and_then(parse_tool_json_container)
    })
}

fn synthesize_managed_tool_meta(
    calls: &mut HashMap<String, (String, Value)>,
    call_id: &str,
    name: Option<&str>,
    input: Option<&str>,
    output: Option<&str>,
    status: &str,
) -> Option<String> {
    let is_terminal = matches!(
        status,
        "completed" | "error" | "failed" | "cancelled" | "interrupted"
    );
    let direct = name.and_then(canonical_managed_tool_name);
    let gateway = name.is_some_and(|name| {
        name.trim()
            .rsplit([':', '/', '.'])
            .next()
            .unwrap_or_default()
            .rsplit("__")
            .next()
            .is_some_and(|tail| tail.eq_ignore_ascii_case("oint_tools"))
    });
    if direct.is_none() && !gateway && !calls.contains_key(call_id) {
        return None;
    }
    let mut parsed_input = parse_tool_json_payload(input);
    let wrapped = if gateway && parsed_input["op"] == "call" {
        let target = parsed_input["tool"]
            .as_str()
            .and_then(canonical_managed_tool_name)?;
        parsed_input = parsed_input["input"].take();
        Some(target)
    } else {
        if gateway && !parsed_input.is_null() {
            if parsed_input.get("op").is_some() {
                return None;
            }
            parsed_input = Value::Null;
        }
        None
    };
    let canonical = wrapped.or(direct).or_else(|| {
        calls
            .get(call_id)
            .and_then(|(tool, _)| canonical_managed_tool_name(tool))
    })?;
    let effective_input = if !parsed_input.is_null() {
        if !is_terminal {
            if calls.len() >= 64
                && !calls.contains_key(call_id)
                && let Some(evict) = calls.keys().next().cloned()
            {
                calls.remove(&evict);
            }
            calls.insert(
                call_id.to_owned(),
                (canonical.to_owned(), parsed_input.clone()),
            );
        } else {
            calls.remove(call_id);
        }
        parsed_input
    } else if is_terminal {
        calls
            .remove(call_id)
            .map(|(_, saved)| saved)
            .unwrap_or(Value::Null)
    } else {
        calls
            .get(call_id)
            .map(|(_, saved)| saved.clone())
            .unwrap_or(Value::Null)
    };
    let parsed_output = parse_tool_json_payload(output);
    if effective_input.is_null() && parsed_output.is_null() {
        return None;
    }
    match canonical {
        "oint_delegate" => oint_subagent::delegate_meta(call_id, &effective_input, &parsed_output),
        "oint_swarm" => {
            oint_collab::swarm::swarm_tool_meta(call_id, &effective_input, &parsed_output)
        }
        "oint_board_post" => {
            oint_collab::swarm::board_post_meta(call_id, &effective_input, &parsed_output)
        }
        "oint_board_read" => {
            oint_collab::swarm::board_read_meta(call_id, &effective_input, &parsed_output)
        }
        _ => None,
    }
}

impl Actor {
    pub(super) fn events(&mut self, session: &str, events: Vec<NativeEvent>) -> Result<(), String> {
        if !self.has_active_native_tools(session)
            && self.connections.get(session).is_some_and(Connection::can_recover_active_turn)
            && let Some(index) = events.iter().position(|event| matches!(event,
                NativeEvent::TurnCompleted { status: oint_cli::TurnStatus::Error | oint_cli::TurnStatus::Interrupted, detail: Some(detail) }
                    if connection::retry::is_retryable_failure(detail)
            ))
        {
            let mut preceding = events;
            let terminal = preceding.split_off(index);
            // Keep text and completed tools that arrived before the failure.
            // Approval/host-tool events can also change recovery eligibility.
            self.events(session, preceding)?;
            if self.has_active_native_tools(session) || !self.connections.get(session).is_some_and(Connection::can_recover_active_turn) {
                return self.events(session, terminal);
            }
            let NativeEvent::TurnCompleted { detail: Some(detail), .. } = &terminal[0] else {
                unreachable!("retry candidate was matched above")
            };
            // Do not finish the workbench turn or publish a final error while
            // there is another bounded recovery attempt available.
            return self.recover_connection(session, detail);
        }
        let events = super::stream::coalesce(events);
        let (events, host_tools) = super::native_tools::take_host_tools(events);
        let connection = self.connections.get_mut(session).ok_or("连接不存在")?;
        let mut content_changed = false;
        let mut structural_changed = false;
        let mut catalog_changed = false;
        let mut mutated_sequences: Vec<i64> = Vec::new();

        enum OwnedTimelineEvent {
            Text {
                delta: String,
                source_id: Option<String>,
            },
            Reasoning {
                delta: String,
            },
            Error {
                detail: String,
            },
            Tool {
                call_id: String,
                name: Option<String>,
                input: Option<String>,
                output: Option<String>,
                status: String,
                append_output: bool,
                meta: Option<String>,
            },
        }

        let flush_timeline = |store: &Workbench,
                              turn: Option<&str>,
                              last_turn: Option<&str>,
                              batch: &mut Vec<OwnedTimelineEvent>,
                              content_changed: &mut bool,
                              mutated: &mut Vec<i64>|
         -> Result<(), String> {
            if batch.is_empty() {
                return Ok(());
            }
            if let Some(turn) = turn {
                let borrowed: Vec<oint_core::TimelineEvent<'_>> = batch
                    .iter()
                    .map(|item| match item {
                        OwnedTimelineEvent::Text { delta, source_id } => {
                            oint_core::TimelineEvent::Text {
                                delta,
                                source_id: source_id.as_deref(),
                            }
                        }
                        OwnedTimelineEvent::Reasoning { delta } => {
                            oint_core::TimelineEvent::Reasoning { delta }
                        }
                        OwnedTimelineEvent::Error { detail } => {
                            oint_core::TimelineEvent::Error { detail }
                        }
                        OwnedTimelineEvent::Tool {
                            call_id,
                            name,
                            input,
                            output,
                            status,
                            append_output,
                            meta,
                        } => oint_core::TimelineEvent::Tool(oint_core::ToolUpdate {
                            call_id,
                            name: name.as_deref(),
                            input: input.as_deref(),
                            output: output.as_deref(),
                            status: Some(status.as_str()),
                            append_output: *append_output,
                            meta: meta.as_deref(),
                        }),
                    })
                    .collect();
                let updated = store
                    .apply_timeline_events_tracking(turn, &borrowed)
                    .map_err(|error| error.to_string())?;
                mutated.extend(updated);
                batch.clear();
                *content_changed = true;
                return Ok(());
            }
            if batch
                .iter()
                .all(|item| matches!(item, OwnedTimelineEvent::Tool { .. }))
            {
                if let Some(last_turn) = last_turn {
                    for item in batch.drain(..) {
                        if let OwnedTimelineEvent::Tool {
                            call_id,
                            name,
                            input,
                            output,
                            status,
                            append_output,
                            meta,
                        } = item
                        {
                            let seq = store
                                .update_tool_post_turn(
                                    last_turn,
                                    oint_core::ToolUpdate {
                                        call_id: &call_id,
                                        name: name.as_deref(),
                                        input: input.as_deref(),
                                        output: output.as_deref(),
                                        status: Some(status.as_str()),
                                        append_output,
                                        meta: meta.as_deref(),
                                    },
                                )
                                .map_err(|error| error.to_string())?;
                            mutated.push(seq);
                            *content_changed = true;
                        }
                    }
                } else {
                    batch.clear();
                }
                return Ok(());
            }
            Err("CLI 事件缺少对应轮次".into())
        };

        let mut timeline_batch: Vec<OwnedTimelineEvent> = Vec::new();
        if connection.turn.is_some()
            && let Some(notice) = connection.startup_notice.take()
        {
            timeline_batch.push(OwnedTimelineEvent::Error { detail: notice });
        }

        for event in events {
            match event {
                NativeEvent::CommandsChanged { catalog } => {
                    connection.commands = Some(catalog.into());
                    catalog_changed = true;
                    continue;
                }
                NativeEvent::TextDelta { text, source_id } => {
                    timeline_batch.push(OwnedTimelineEvent::Text {
                        delta: text,
                        source_id,
                    });
                    continue;
                }
                NativeEvent::ReasoningDelta { text, .. } => {
                    timeline_batch.push(OwnedTimelineEvent::Reasoning { delta: text });
                    continue;
                }
                NativeEvent::ToolUpdate {
                    call_id,
                    name,
                    input,
                    output,
                    status,
                    append_output,
                    mut meta,
                } => {
                    let plan_tool =
                        super::persistent::is_native_plan_tool(name.as_deref().unwrap_or_default())
                            || connection.native_plan_inputs.contains_key(&call_id);
                    if status == "running" && plan_tool {
                        if let Some(tool_name) = name.as_deref() {
                            let stored = connection
                                .native_plan_inputs
                                .entry(call_id.clone())
                                .or_insert_with(|| (tool_name.to_owned(), String::new()));
                            if let Some(tool_input) = input.as_ref() {
                                stored.1.clone_from(tool_input);
                            }
                        } else if let Some(tool_input) = input.as_ref()
                            && let Some(stored) = connection.native_plan_inputs.get_mut(&call_id)
                        {
                            stored.1.clone_from(tool_input);
                        }
                    } else if status == "completed" && plan_tool {
                        let stored = connection.native_plan_inputs.remove(&call_id);
                        let tool_name = name
                            .as_deref()
                            .or_else(|| stored.as_ref().map(|entry| entry.0.as_str()));
                        let tool_input = input
                            .as_deref()
                            .or_else(|| stored.as_ref().map(|entry| entry.1.as_str()));
                        if let (Some(tool_name), Some(tool_input)) = (tool_name, tool_input) {
                            let automatic_checkpoint = connection.configuration.session_mode
                                == oint_core::SessionMode::Persistent
                                && connection.access.automatic();
                            let synced = super::persistent::sync_native_plan(
                                &self.store,
                                session,
                                tool_name,
                                tool_input,
                                output.as_deref(),
                                automatic_checkpoint,
                            )
                            .map_err(|error| format!("同步原生任务清单失败：{error}"))?;
                            structural_changed |= synced;
                        }
                    } else if status != "running" && plan_tool {
                        connection.native_plan_inputs.remove(&call_id);
                    }
                    if name.as_deref() == Some("context_compaction") && status == "completed" {
                        connection.needs_instructions = true;
                        if let Some(state) = &mut connection.persistent {
                            state.mark_compacted();
                        }
                    }
                    if meta.is_none() {
                        meta = synthesize_managed_tool_meta(
                            &mut connection.collab_tool_calls,
                            &call_id,
                            name.as_deref(),
                            input.as_deref(),
                            output.as_deref(),
                            &status,
                        );
                    }
                    timeline_batch.push(OwnedTimelineEvent::Tool {
                        call_id,
                        name,
                        input,
                        output,
                        status,
                        append_output,
                        meta,
                    });
                    continue;
                }
                // Usage updates can arrive after a turn has settled. Pi uses
                // this path for its session statistics, so they must not be
                // forced through the timeline's active-turn requirement.
                NativeEvent::ModelResponseStarted => continue,
                NativeEvent::TokenUsage { .. } => {
                    structural_changed = true;
                    continue;
                }
                other => {
                    flush_timeline(
                        &self.store,
                        connection.turn.as_deref(),
                        connection.last_turn.as_deref(),
                        &mut timeline_batch,
                        &mut content_changed,
                        &mut mutated_sequences,
                    )?;
                    let turn = connection.turn.as_deref().ok_or("CLI 事件缺少对应轮次");
                    match other {
                        NativeEvent::SessionStarted { session_id } => {
                            self.store
                                .bind_native_context(
                                    session,
                                    connection.configuration.backend,
                                    &session_id,
                                )
                                .map_err(|error| error.to_string())?;
                        }
                        NativeEvent::ChildSessionUpdate { session_id, update } => {
                            self.groups.record_native(
                                &self.store,
                                session,
                                connection.configuration.backend.as_str(),
                                &session_id,
                                update,
                            )?;
                        }
                        NativeEvent::PermissionRequested {
                            request_id,
                            title,
                            input,
                            kind,
                            options,
                        } => {
                            // Unified policies are enforced at the native request boundary.  Never
                            // auto-answer questions: those requests must remain visible to the user.
                            if let Some(decision) = super::policy::automatic(
                                connection.configuration.permission_mode,
                                &connection.cwd,
                                &kind,
                                &title,
                                &input,
                                &options,
                            ) {
                                connection
                                    .approve(&request_id, decision)
                                    .map_err(|error| format!("自动权限决策发送失败：{error}"))?;
                                structural_changed = true;
                                continue;
                            }
                            let summary = super::approval::summary(&kind, &title, &input);
                            let request = super::approval::PendingApproval::new(
                                request_id, &kind, &input, options,
                            );
                            let approval = self
                                .store
                                .request_approval(turn?, &request.request_id, &summary)
                                .map_err(|error| error.to_string())?;
                            connection.approvals.insert(approval.id, request);
                        }
                        NativeEvent::PermissionRevoked { request_id } => {
                            if let Some(id) =
                                connection.approvals.iter().find_map(|(key, value)| {
                                    (value.request_id == request_id).then(|| key.clone())
                                })
                            {
                                self.store
                                    .revoke_approval(&id, turn?)
                                    .map_err(|error| error.to_string())?;
                                connection.approvals.remove(&id);
                            }
                        }
                        NativeEvent::TurnCompleted { status, detail } => {
                            use oint_cli::TurnStatus as NativeStatus;
                            if let Some(attempt) = connection.current_retry_attempt() {
                                let (tool_status, output) = match status {
                                    NativeStatus::Completed => {
                                        ("completed", "原 Agent 会话已恢复，任务已继续完成。")
                                    }
                                    NativeStatus::Cancelled => ("stopped", "用户取消了自动恢复。"),
                                    _ => (
                                        "error",
                                        detail.as_deref().unwrap_or("恢复后的 Agent 执行失败。"),
                                    ),
                                };
                                let updated = self
                                    .store
                                    .apply_timeline_events_tracking(
                                        turn?,
                                        &[oint_core::TimelineEvent::Tool(oint_core::ToolUpdate {
                                            call_id: &attempt.call_id,
                                            name: Some("connection_retry"),
                                            input: None,
                                            output: Some(output),
                                            status: Some(tool_status),
                                            append_output: false,
                                            meta: None,
                                        })],
                                    )
                                    .map_err(|error| format!("保存自动重试状态失败：{error}"))?;
                                mutated_sequences.extend(updated);
                                content_changed = true;
                            }
                            let terminal = match status {
                                NativeStatus::Completed => TurnStatus::Completed,
                                NativeStatus::Cancelled => TurnStatus::Cancelled,
                                NativeStatus::Denied | NativeStatus::Error => TurnStatus::Failed,
                                NativeStatus::Interrupted => TurnStatus::Interrupted,
                            };
                            if let Some(detail) = detail.as_deref()
                                && matches!(terminal, TurnStatus::Failed | TurnStatus::Interrupted)
                            {
                                self.store
                                    .append_error(turn?, detail)
                                    .map_err(|error| error.to_string())?;
                            }
                            self.store
                                .finish_turn(turn?, terminal)
                                .map_err(|error| error.to_string())?;
                            connection.finish_retry();
                            if matches!(terminal, TurnStatus::Failed | TurnStatus::Interrupted) {
                                self.failures.insert(
                                    session.into(),
                                    detail.unwrap_or_else(|| {
                                        "CLI 执行失败，请检查模型与登录状态".into()
                                    }),
                                );
                            }
                            if let Some(finished) = connection.turn.take() {
                                connection.last_turn = Some(finished);
                            }
                            // Cancellation can settle without a provider frame.
                            connection.finish_output_speed();
                            self.telemetry
                                .insert(session.into(), connection.telemetry.clone());
                            connection.deadline = None;
                            connection.pending_host_tools.clear();
                            connection.approvals.clear();
                            connection.collab_tool_calls.clear();
                            connection.native_plan_inputs.clear();
                            connection.revoke_bridge_approvals();
                            self.last.insert(session.into(), terminal.as_str().into());
                        }
                        _ => continue,
                    }
                    structural_changed = true;
                }
            }
        }
        flush_timeline(
            &self.store,
            connection.turn.as_deref(),
            connection.last_turn.as_deref(),
            &mut timeline_batch,
            &mut content_changed,
            &mut mutated_sequences,
        )?;
        self.record_dirty_sequences(session, &mutated_sequences);
        if structural_changed {
            self.session_changed(session);
        } else if content_changed {
            self.session_content_changed(session);
        }
        if catalog_changed {
            self.catalog_changed();
        }
        for (request, name, input) in host_tools {
            self.native_tool(session, request, name, input);
        }
        Ok(())
    }
    pub(super) fn fail(&mut self, session: &str, mut error: String) {
        if let Some(attempt) = self
            .connections
            .get(session)
            .and_then(Connection::current_retry_attempt)
            && let Err(reason) = self.update_retry_tool(session, &attempt.call_id, "error", &error)
        {
            error.push_str(&format!("；{reason}"));
        }
        self.wake_session_tools(session, "interrupted");
        self.fail_attachment_start(session, "CLI 连接失败，附件尚未发送");
        if let Err(reason) = self.groups.interrupt_native(&self.store, session) {
            error.push_str(&format!("；保存原生子智能体状态失败: {reason}"));
        }
        let turn = if let Some(connection) = self.connections.get_mut(session) {
            connection.finish_retry();
            connection.broken = true;
            connection.finish_output_speed();
            self.telemetry
                .insert(session.into(), connection.telemetry.clone());
            connection.deadline = None;
            connection.pending = None;
            connection.revoke_bridge_approvals();
            if let Some(bridge) = &mut connection.bridge {
                bridge.close();
            }
            if let Err(reason) = connection.process.dispose() {
                error.push_str(&format!("。进程回收失败 {reason}"));
            }
            connection.approvals.clear();
            connection.pending_host_tools.clear();
            connection.collab_tool_calls.clear();
            connection.native_plan_inputs.clear();
            let taken = connection.turn.take();
            if let Some(ref finished) = taken {
                connection.last_turn = Some(finished.clone());
            }
            taken
        } else {
            None
        };
        if let Some(ref turn) = turn {
            if let Err(reason) = self.store.append_error(turn, &error) {
                error.push_str(&format!("；持久化错误详情失败: {reason}"));
            }
            if let Err(e) = self.store.finish_turn(turn, TurnStatus::Interrupted) {
                self.failures
                    .insert(session.into(), format!("{error}；持久化中断失败: {e}"));
                self.session_changed(session);
                return;
            }
            self.last.insert(session.into(), "interrupted".into());
        }
        if turn.is_some() {
            self.failures.insert(session.into(), error);
        }
        self.session_changed(session);
    }
    pub(super) fn shutdown(&mut self) -> Result<(), String> {
        self.code_index.cancel_all();
        self.wake_all_tools("shutdown");
        for (_, pending) in self.attachment_starts.drain() {
            settle_attachment_start(pending, "工作台已关闭，附件尚未发送");
        }
        let mut errors = Vec::new();
        let sessions: Vec<_> = self.connections.keys().cloned().collect();
        for session in &sessions {
            if let Some(attempt) = self
                .connections
                .get(session)
                .and_then(Connection::current_retry_attempt)
                && let Err(error) = self.update_retry_tool(
                    session,
                    &attempt.call_id,
                    "stopped",
                    "工作台已关闭，自动恢复已停止。",
                )
            {
                errors.push(error);
            }
            if let Some(connection) = self.connections.get_mut(session) {
                connection.finish_retry();
            }
            self.fail_attachment_start(session, "工作台已关闭，附件尚未发送");
            let turn = self
                .connections
                .get_mut(session)
                .and_then(|connection| connection.turn.take());
            if let Some(turn) = turn
                && let Err(error) = self.store.finish_turn(&turn, TurnStatus::Interrupted)
            {
                errors.push(error.to_string());
            }
        }
        if let Err(error) = self.groups.restore_and_persist(&self.store) {
            errors.push(error);
        }
        for session in sessions {
            if let Some(connection) = self.connections.get_mut(&session) {
                connection.approvals.clear();
                connection.revoke_bridge_approvals();
                if let Some(bridge) = &mut connection.bridge {
                    bridge.close();
                }

                if let Err(error) = connection.process.dispose() {
                    errors.push(format!("{session}: {error}"));
                }
            }
        }
        if errors.is_empty() {
            self.connections.clear();
            Ok(())
        } else {
            self.error = Some(errors.join("\n"));
            self.changed();
            Err(errors.join("\n"))
        }
    }
}

pub(super) fn startup_diagnostic(diagnostic: &str) -> String {
    diagnostic
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(12)
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .filter(|character| !character.is_control() || *character == '\n')
        .take(2048)
        .collect()
}

fn validate_attachment_input(
    command: &str,
    text: &str,
    attachments: &[oint_core::MessageAttachment],
) -> Result<(), String> {
    if (text.trim().is_empty() && attachments.is_empty()) || text.len() > MAX_TURN_INPUT {
        return Err("输入和附件不能同时为空，文本不能超过 10 MiB".into());
    }
    if command.is_empty() || command.len() > 256 {
        return Err("commandId 无效".into());
    }
    Ok(())
}

fn session_configuration(
    store: &oint_core::Workbench,
    session: &str,
) -> Result<oint_core::TurnConfiguration, String> {
    let session = store
        .get_session(session)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "会话不存在".to_owned())?;
    Ok(oint_core::TurnConfiguration {
        backend: session.backend,
        model: session.model,
        permission_mode: session.permission_mode,
        execution_mode: session.execution_mode,
        reasoning_effort: session.reasoning_effort,
        session_mode: session.session_mode,
    })
}

fn prepare_prompt_attachments(
    store: &oint_core::Workbench,
    attachments: &[oint_core::MessageAttachment],
) -> Result<Vec<oint_cli::PromptAttachment>, String> {
    let mut prompt_attachments = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        let path = store
            .materialize_attachment(attachment)
            .map_err(|error| error.to_string())?;
        let bytes = store
            .read_attachment(attachment)
            .map_err(|error| error.to_string())?;
        let text_content = if attachment.media_type.starts_with("text/")
            || matches!(
                attachment.media_type.as_str(),
                "application/json" | "application/xml" | "application/x-ndjson"
            ) {
            if bytes.len() > MAX_ATTACHMENT_TEXT_BYTES {
                return Err(format!(
                    "{} 超过 10 MiB，无法作为文本附件发送",
                    attachment.name
                ));
            }
            Some(
                String::from_utf8(bytes.clone())
                    .map_err(|_| format!("{} 不是有效 UTF-8 文本", attachment.name))?,
            )
        } else {
            None
        };
        prompt_attachments.push(oint_cli::PromptAttachment {
            name: attachment.name.clone(),
            media_type: attachment.media_type.clone(),
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
            path: path.to_string_lossy().into_owned(),
            text_content,
        });
    }
    Ok(prompt_attachments)
}

#[cfg(test)]
#[path = "execution_tests.rs"]
mod tests;
