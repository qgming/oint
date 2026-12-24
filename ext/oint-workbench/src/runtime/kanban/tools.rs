use super::*;
use oint_core::KanbanSessionSpec;
use serde_json::{Value, json};

impl Actor {
    pub(crate) fn handle_kanban_tool(
        &mut self,
        caller_session: &str,
        input: Value,
    ) -> Result<String, String> {
        let action = input["action"]
            .as_str()
            .ok_or_else(|| "oint_kanban 缺少 action 参数".to_owned())?;
        let requested_board = input["boardId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let board_id = if let Some(id) = requested_board {
            id.to_owned()
        } else if let Some(board) = self.kanban.board_for_session(caller_session) {
            board.id.clone()
        } else if action == "create_board" || action == "set_plan" {
            let title = optional_str(&input, "title", 240);
            let description = optional_str(&input, "description", 16384);
            let created = self.create_kanban_board(caller_session, &title, &description, true)?;
            if action == "create_board" {
                let response = json!({
                    "ok": true,
                    "boardId": created.id,
                    "title": created.title,
                    "status": created.status,
                    "gitReady": !created.baseline_branch.is_empty(),
                    "message": "已为当前会话创建看板，接下来可调用 oint_kanban(action=\"set_plan\", stages=[...]) 提交阶段与板块规划。"
                });
                return serde_json::to_string(&response).map_err(|error| error.to_string());
            }
            created.id
        } else if action == "get_board" {
            let response = json!({
                "hasBoard": false,
                "message": "当前会话尚未创建看板；可直接调用 oint_kanban(action=\"create_board\") 或 oint_kanban(action=\"set_plan\", title=..., stages=[...]) 为当前会话创建并规划看板。"
            });
            return serde_json::to_string(&response).map_err(|error| error.to_string());
        } else {
            return Err(
                "当前会话尚未创建看板；请先调用 oint_kanban(action=\"create_board\" | \"set_plan\") 为当前会话创建看板".into(),
            );
        };

        let board = self
            .kanban
            .snapshot(&board_id)
            .ok_or_else(|| format!("找不到看板 {board_id}"))?;
        let is_orchestrator = board.orchestrator_session_id == caller_session;
        let caller_module = board.find_module(caller_session);
        if !is_orchestrator && caller_module.is_none() {
            return Err("当前会话无权操作该看板".into());
        }

        let response = match action {
            "create_board" => {
                ensure_orchestrator(is_orchestrator, action)?;
                json!({
                    "ok": true,
                    "alreadyExists": true,
                    "boardId": board.id,
                    "title": board.title,
                    "status": board.status,
                })
            }
            "get_board" => self.tool_get_board(&board)?,
            "report_progress" => {
                let (si, mi) = caller_module
                    .ok_or_else(|| "report_progress 只能由看板板块会话调用".to_owned())?;
                self.tool_report_progress(board, si, mi, &input)?
            }
            "set_plan" => {
                ensure_orchestrator(is_orchestrator, action)?;
                self.tool_set_plan(board, &input)?
            }
            "add_stage" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let title = required_str(&input, "title", 240)?;
                let summary = optional_str(&input, "summary", 8192);
                let check_command = optional_str(&input, "checkCommand", 1024);
                let pause_gate = input["pauseGate"].as_bool().unwrap_or(false);
                let view =
                    self.kanban_add_stage(&board_id, &title, &summary, &check_command, pause_gate)?;
                json!({"ok": true, "boardId": view.id, "stageCount": view.stages.len()})
            }
            "add_module" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let stage_id = required_str(&input, "stageId", 128)?;
                let title = required_str(&input, "title", 240)?;
                let prompt = required_str(&input, "prompt", 65536)?;
                let cli = input["cli"].as_str();
                let model = input["model"].as_str();
                let workspace = input["workspace"].as_str();
                let readonly = input["readonly"].as_bool().unwrap_or(false);
                let blocked_by = string_array(&input["blockedBy"]);
                let view = self.kanban_add_module(
                    &board_id, &stage_id, &title, &prompt, cli, model, workspace, readonly,
                    blocked_by,
                )?;
                json!({"ok": true, "boardId": view.id, "stageId": stage_id})
            }
            "update_module" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let module_id = required_str(&input, "moduleId", 128)?;
                let view = self.kanban_update_module(
                    &board_id,
                    &module_id,
                    input["title"].as_str(),
                    input["prompt"].as_str(),
                    input["cli"].as_str(),
                    input["model"].as_str(),
                    input["workspace"].as_str(),
                    input["readonly"].as_bool(),
                )?;
                json!({"ok": true, "boardId": view.id, "moduleId": module_id})
            }
            "remove_module" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let module_id = required_str(&input, "moduleId", 128)?;
                let view = self.kanban_delete_module(&board_id, &module_id)?;
                json!({"ok": true, "boardId": view.id, "removedModuleId": module_id})
            }
            "send_module" => {
                ensure_orchestrator(is_orchestrator, action)?;
                self.tool_send_module(board, &input)?
            }
            "read_module" => {
                ensure_orchestrator(is_orchestrator, action)?;
                self.tool_read_module(&board, &input)?
            }
            "set_handoff" => {
                ensure_orchestrator(is_orchestrator, action)?;
                self.tool_set_handoff(board, &input)?
            }
            "pause_board" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let reason = optional_str(&input, "summary", 1024);
                let view = self.kanban_pause_board(&board_id, &reason)?;
                json!({"ok": true, "status": view.status, "pauseReason": view.pause_reason})
            }
            "resume_board" => {
                ensure_orchestrator(is_orchestrator, action)?;
                let view = self.kanban_resume_board(&board_id)?;
                json!({"ok": true, "status": view.status})
            }
            other => return Err(format!("未知的 oint_kanban action：{other}")),
        };

        serde_json::to_string(&response).map_err(|error| error.to_string())
    }

    fn tool_get_board(&self, board: &KanbanBoard) -> Result<Value, String> {
        let stages: Vec<Value> = board
            .stages
            .iter()
            .enumerate()
            .map(|(index, stage)| {
                let modules: Vec<Value> = stage
                    .modules
                    .iter()
                    .map(|m| {
                        let swarm_members = self
                            .groups
                            .get(&m.session_id)
                            .map(|g| g.agents.iter().filter(|a| a.member && !a.stopped).count())
                            .unwrap_or(0);
                        json!({
                            "id": m.id,
                            "key": m.key,
                            "sessionId": m.session_id,
                            "title": m.title,
                            "cli": m.cli,
                            "model": m.model,
                            "workspace": m.workspace,
                            "readonly": m.readonly,
                            "status": m.status,
                            "blockedBy": m.blocked_by,
                            "summary": m.summary,
                            "error": m.error,
                            "conflictFiles": m.conflict_files,
                            "swarmMembers": swarm_members,
                            "diff": m.diff,
                        })
                    })
                    .collect();
                json!({
                    "id": stage.id,
                    "index": index,
                    "title": stage.title,
                    "summary": stage.summary,
                    "status": stage.status,
                    "pauseGate": stage.pause_gate,
                    "handoffBrief": stage.handoff_brief,
                    "snapshotRef": stage.snapshot_ref,
                    "modules": modules,
                })
            })
            .collect();
        Ok(json!({
            "boardId": board.id,
            "title": board.title,
            "description": board.description,
            "status": board.status,
            "autoFlow": board.auto_flow,
            "pauseReason": board.pause_reason,
            "gitEnabled": board.git.as_ref().is_some_and(|g| g.enabled),
            "baselineBranch": board.git.as_ref().map(|g| g.baseline_branch.as_str()).unwrap_or(""),
            "integrationBranch": board.git.as_ref().map(|g| g.integration_branch.as_str()).unwrap_or(""),
            "stages": stages,
        }))
    }

    fn tool_set_plan(&mut self, mut board: KanbanBoard, input: &Value) -> Result<Value, String> {
        if !matches!(
            board.status.as_str(),
            "planning" | "awaiting_confirmation" | "paused"
        ) {
            return Err("只能在规划中、待确认或已暂停状态调用 set_plan 重构阶段计划".into());
        }
        // Only allow full replace if no existing module is currently running
        for stage in &board.stages {
            for module in &stage.modules {
                if self
                    .connections
                    .get(&module.session_id)
                    .is_some_and(|c| c.turn.is_some())
                {
                    return Err("仍有板块正在运行，请先等待完成或暂停后再调用 set_plan".into());
                }
            }
        }
        let stages_val = input["stages"]
            .as_array()
            .ok_or_else(|| "set_plan 必须提供 stages 数组".to_owned())?;
        if stages_val.is_empty() || stages_val.len() > 20 {
            return Err("stages 数量必须在 1 到 20 之间".into());
        }
        if let Some(title) = input["title"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            board.title = title.chars().take(240).collect();
        }
        if let Some(desc) = input["description"].as_str() {
            board.description = desc.trim().into();
        }

        // Delete any previously created unstarted module sessions before replacing stages
        let old_module_sessions: Vec<String> = board
            .stages
            .iter()
            .flat_map(|s| s.modules.iter().map(|m| m.session_id.clone()))
            .collect();
        board.stages.clear();
        for sid in old_module_sessions {
            if let Some(mut conn) = self.connections.remove(&sid) {
                let _ = conn.process.dispose();
            }
            let encoded = serde_json::to_string(&board).map_err(|e| e.to_string())?;
            let _ = self
                .store
                .delete_kanban_module_session(&board.id, &sid, &encoded);
        }

        let mut new_specs: Vec<KanbanSessionSpec> = Vec::new();
        let mut new_stages: Vec<KanbanStage> = Vec::new();
        let now = now_ms();

        for stage_val in stages_val {
            let stage_title = required_str(stage_val, "title", 240)?;
            let stage_summary = optional_str(stage_val, "summary", 8192);
            let check_command = optional_str(stage_val, "checkCommand", 1024);
            let pause_gate = stage_val["pauseGate"].as_bool().unwrap_or(false);
            let modules_val = stage_val["modules"]
                .as_array()
                .ok_or_else(|| format!("阶段「{stage_title}」缺少 modules 数组"))?;
            if modules_val.is_empty() || modules_val.len() > 24 {
                return Err(format!("阶段「{stage_title}」的板块数必须在 1 到 24 之间"));
            }
            let mut modules = Vec::new();
            for mod_val in modules_val {
                let title = required_str(mod_val, "title", 240)?;
                let prompt = required_str(mod_val, "prompt", 65536)?;
                let key = optional_str(mod_val, "key", 64);
                let (backend, model, permission_mode) = resolve_cli_and_model(
                    self,
                    mod_val["cli"].as_str(),
                    mod_val["model"].as_str(),
                )?;
                let workspace = match mod_val["workspace"].as_str().unwrap_or("worktree") {
                    "shared" => "shared".to_owned(),
                    _ => "worktree".to_owned(),
                };
                let readonly = mod_val["readonly"].as_bool().unwrap_or(false);
                let blocked_by = string_array(&mod_val["blockedBy"]);
                let module_id = Workbench::kanban_id();
                let session_id = Workbench::kanban_id();
                modules.push(KanbanModule {
                    id: module_id,
                    key,
                    session_id: session_id.clone(),
                    title: title.clone(),
                    prompt,
                    cli: backend.as_str().into(),
                    model: model.clone(),
                    workspace,
                    readonly,
                    status: "queued".into(),
                    blocked_by,
                    worktree: None,
                    dispatched: false,
                    dispatch_count: 0,
                    active_turn_id: None,
                    summary: String::new(),
                    error: String::new(),
                    conflict_files: Vec::new(),
                    diff: None,
                    updated_at: now,
                });
                new_specs.push(KanbanSessionSpec {
                    id: session_id,
                    project_id: board.project_id.clone(),
                    title,
                    backend,
                    model,
                    reasoning_effort: String::new(),
                    permission_mode,
                });
            }
            new_stages.push(KanbanStage {
                id: Workbench::kanban_id(),
                title: stage_title,
                summary: stage_summary,
                status: "pending".into(),
                check_command,
                pause_gate,
                handoff_brief: String::new(),
                snapshot_ref: String::new(),
                modules,
            });
        }

        let stage_count = new_stages.len();
        let module_count = new_specs.len();
        board.stages = new_stages;
        board.status = "awaiting_confirmation".into();
        board.pause_reason.clear();
        board.push_event(
            "plan_ready",
            format!("主会话已生成 {stage_count} 个阶段、{module_count} 个板块的执行规划，等待用户确认启动"),
            "",
            "",
        );
        self.kanban.commit(&self.store, board.clone(), &new_specs)?;
        self.changed();

        Ok(json!({
            "ok": true,
            "boardId": board.id,
            "status": board.status,
            "stageCount": stage_count,
            "moduleCount": module_count,
            "note": "规划已写入看板并展示在中间泳道区。可等待用户在看板顶部点击「确认并开始执行」；如处于自主/持续模式或允许自动启动，可直接调用 oint_kanban(action=\"resume_board\") 立即确认并开始执行。"
        }))
    }

    fn tool_send_module(&mut self, mut board: KanbanBoard, input: &Value) -> Result<Value, String> {
        let module_id = required_str(input, "moduleId", 128)?;
        let message = required_str(input, "message", 65536)?;
        let (si, mi) = board
            .find_module(&module_id)
            .ok_or_else(|| format!("找不到板块 {module_id}"))?;
        let sid = board.stages[si].modules[mi].session_id.clone();
        if self.connections.get(&sid).is_some_and(|c| c.turn.is_some()) {
            return Err("该板块当前正在执行轮次，请等待其完成后再发送消息".into());
        }
        let next_count = board.stages[si].modules[mi].dispatch_count + 1;
        let cmd_id = format!(
            "kanban-msg-{}-{}",
            board.stages[si].modules[mi].id, next_count
        );
        let turn = self.submit_text(&sid, &cmd_id, &message, Default::default())?;
        let stage_id = board.stages[si].id.clone();
        let mod_id = board.stages[si].modules[mi].id.clone();
        let mod_title = board.stages[si].modules[mi].title.clone();
        {
            let m = &mut board.stages[si].modules[mi];
            m.dispatched = true;
            m.dispatch_count = next_count;
            m.active_turn_id = Some(turn.id.clone());
            m.status = "running".into();
            m.error.clear();
            m.updated_at = now_ms();
        }
        board.push_event(
            "module_messaged",
            format!("主控向板块「{mod_title}」发送了跟进指令"),
            stage_id,
            mod_id,
        );
        self.kanban.commit(&self.store, board, &[])?;
        self.changed();
        Ok(json!({
            "ok": true,
            "moduleId": module_id,
            "sessionId": sid,
            "turnId": turn.id,
        }))
    }

    fn tool_read_module(&self, board: &KanbanBoard, input: &Value) -> Result<Value, String> {
        let module_id = required_str(input, "moduleId", 128)?;
        let (si, mi) = board
            .find_module(&module_id)
            .ok_or_else(|| format!("找不到板块 {module_id}"))?;
        let module = &board.stages[si].modules[mi];
        let mut remaining_budget: usize = 12_000;
        let mut recent_messages: Vec<Value> = Vec::new();
        if let Ok(page) = self.store.read_messages(&module.session_id, None, 16) {
            for msg in page.items.into_iter().rev() {
                if remaining_budget == 0 {
                    break;
                }
                let is_tool = msg.role == "tool";
                let per_msg_limit = if is_tool { 240 } else { 2_000 }.min(remaining_budget);
                let raw_chars = msg.text.trim().chars().count();
                let preview = super::engine::summarize_text(&msg.text, per_msg_limit);
                let truncated = raw_chars > per_msg_limit;
                remaining_budget = remaining_budget.saturating_sub(preview.chars().count());
                let mut entry = json!({
                    "role": msg.role,
                    "preview": preview,
                });
                if is_tool && !msg.tool_name.is_empty() {
                    entry["toolName"] = json!(msg.tool_name);
                }
                if is_tool && !msg.tool_status.is_empty() {
                    entry["toolStatus"] = json!(msg.tool_status);
                }
                if truncated {
                    entry["truncated"] = json!(true);
                }
                recent_messages.push(entry);
            }
            recent_messages.reverse();
        }
        Ok(json!({
            "moduleId": module.id,
            "sessionId": module.session_id,
            "title": module.title,
            "cli": module.cli,
            "status": module.status,
            "summary": module.summary,
            "error": module.error,
            "conflictFiles": module.conflict_files,
            "diff": module.diff,
            "recentMessages": recent_messages,
        }))
    }

    fn tool_set_handoff(&mut self, mut board: KanbanBoard, input: &Value) -> Result<Value, String> {
        let stage_id = required_str(input, "stageId", 128)?;
        let brief = required_str(input, "handoffBrief", 32768)?;
        let resume = input["resume"].as_bool().unwrap_or(false);
        let index = board
            .find_stage(&stage_id)
            .ok_or_else(|| format!("找不到阶段 {stage_id}"))?;
        board.stages[index].handoff_brief = brief;
        board.push_event(
            "handoff_updated",
            format!("更新阶段「{}」的交接简报", board.stages[index].title),
            stage_id.clone(),
            "",
        );
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        if resume && board.stages[index].status == "awaiting_gate" {
            let view = self.kanban_approve_stage_gate(&board.id, &stage_id)?;
            return Ok(json!({"ok": true, "resumed": true, "boardStatus": view.status}));
        }
        Ok(json!({"ok": true, "resumed": false, "boardStatus": board.status}))
    }

    fn tool_report_progress(
        &mut self,
        mut board: KanbanBoard,
        si: usize,
        mi: usize,
        input: &Value,
    ) -> Result<Value, String> {
        let summary = required_str(input, "summary", 16384)?;
        let escalate = input["escalate"].as_bool().unwrap_or(false);
        let stage_id = board.stages[si].id.clone();
        let mod_id = board.stages[si].modules[mi].id.clone();
        let mod_title = board.stages[si].modules[mi].title.clone();
        board.stages[si].modules[mi].summary = summary.clone();
        board.stages[si].modules[mi].updated_at = now_ms();

        if escalate {
            board.status = "paused".into();
            board.pause_reason = format!("板块「{mod_title}」上报阻塞问题：{summary}");
            board.push_event(
                "module_escalated",
                board.pause_reason.clone(),
                stage_id,
                mod_id,
            );
            board.queue_orchestrator_note(format!(
                "[板块升级求助] 板块「{mod_title}」遇到阻塞问题并暂停了自动流转：\n{summary}\n请判断后回复该板块（`oint_kanban(action=\"send_module\")`）或向用户确认。"
            ));
        } else {
            board.push_event(
                "module_progress",
                format!("板块「{mod_title}」汇报进度"),
                stage_id,
                mod_id,
            );
        }
        self.kanban.commit(&self.store, board, &[])?;
        self.changed();
        Ok(json!({"ok": true, "escalated": escalate}))
    }
}

fn ensure_orchestrator(is_orchestrator: bool, action: &str) -> Result<(), String> {
    if !is_orchestrator {
        return Err(format!("动作 {action} 只能由看板主控会话调用"));
    }
    Ok(())
}

fn required_str(value: &Value, field: &str, max: usize) -> Result<String, String> {
    let text = value[field]
        .as_str()
        .ok_or_else(|| format!("{field} 必须是字符串"))?
        .trim();
    if text.is_empty() || text.len() > max || text.contains('\0') {
        return Err(format!("{field} 不能为空且不能超过 {max} 字节"));
    }
    Ok(text.to_owned())
}

fn optional_str(value: &Value, field: &str, max: usize) -> String {
    value[field]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.contains('\0'))
        .map(|s| s.chars().take(max).collect())
        .unwrap_or_default()
}

fn string_array(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::trim))
                .filter(|item| !item.is_empty() && item.len() <= 128)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
