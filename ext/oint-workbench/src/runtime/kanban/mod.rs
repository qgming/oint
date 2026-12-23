use super::*;
use crate::kanban_dto::{
    KanbanBoardView, KanbanDiffSummaryView, KanbanEventView, KanbanModuleView, KanbanStageView,
};
use oint_core::{BackendId, KanbanSessionSpec, PermissionMode};
use std::collections::HashMap;

mod engine;
mod state;
#[cfg(test)]
mod tests;
mod tools;

pub(super) use state::*;

pub(super) struct KanbanStore {
    boards: HashMap<String, KanbanBoard>,
    pub next_tick: Instant,
}

impl KanbanStore {
    pub(super) fn load(workbench: &Workbench) -> Result<Self, String> {
        let mut boards = HashMap::new();
        for (id, project_id, orchestrator_session_id, raw) in workbench
            .kanban_boards()
            .map_err(|error| error.to_string())?
        {
            let mut board: KanbanBoard = serde_json::from_str(&raw)
                .map_err(|error| format!("看板状态损坏（{id}）：{error}"))?;
            board.id = id.clone();
            board.project_id = project_id;
            board.orchestrator_session_id = orchestrator_session_id;
            let was_running = board.status == "running";
            board.restore_after_restart();
            if was_running {
                let encoded = serde_json::to_string(&board).map_err(|error| error.to_string())?;
                workbench
                    .save_kanban_board(&id, &encoded, &[])
                    .map_err(|error| error.to_string())?;
            }
            boards.insert(id, board);
        }
        Ok(Self {
            boards,
            next_tick: Instant::now(),
        })
    }

    pub(super) fn get(&self, board_id: &str) -> Option<&KanbanBoard> {
        self.boards.get(board_id)
    }

    pub(super) fn snapshot(&self, board_id: &str) -> Option<KanbanBoard> {
        self.boards.get(board_id).cloned()
    }

    pub(super) fn board_ids(&self) -> Vec<String> {
        self.boards.keys().cloned().collect()
    }

    pub(super) fn board_for_session(&self, session_id: &str) -> Option<&KanbanBoard> {
        self.boards
            .values()
            .find(|board| board.owns_session(session_id))
    }

    pub(super) fn session_cwd(&self, session_id: &str) -> Option<&str> {
        self.boards
            .values()
            .find_map(|board| board.module_cwd(session_id))
    }

    pub(super) fn owns_session(&self, session_id: &str) -> bool {
        self.board_for_session(session_id).is_some()
    }

    pub(super) fn remove(&mut self, board_id: &str) {
        self.boards.remove(board_id);
    }

    pub(super) fn prune_for_project(&mut self, project_id: &str) {
        self.boards
            .retain(|_, board| board.project_id != project_id);
    }

    pub(super) fn commit(
        &mut self,
        workbench: &Workbench,
        board: KanbanBoard,
        new_modules: &[KanbanSessionSpec],
    ) -> Result<(), String> {
        let state = serde_json::to_string(&board).map_err(|error| error.to_string())?;
        if state.len() > MAX_BOARD_STATE_BYTES {
            return Err("看板状态已达到容量上限".into());
        }
        workbench
            .save_kanban_board(&board.id, &state, new_modules)
            .map_err(|error| error.to_string())?;
        self.boards.insert(board.id.clone(), board);
        Ok(())
    }
}

pub(super) fn parse_backend(value: &str) -> Result<BackendId, String> {
    BackendId::parse(value)
        .ok()
        .filter(|id| *id != BackendId::Fixture)
        .ok_or_else(|| format!("不支持的 Agent CLI：{value}"))
}

pub(super) fn default_backend_for_actor(actor: &Actor) -> (BackendId, String, PermissionMode) {
    let settings = actor.store.agent_settings().ok();
    let permission_mode = settings
        .as_ref()
        .map(|s| s.default_permission_mode)
        .unwrap_or(PermissionMode::AskForApproval);
    if let Some(catalog) = &actor.catalog {
        if let Some(default_id) = settings.as_ref().map(|s| s.default_backend)
            && let Some(entry) = catalog
                .backends
                .iter()
                .find(|entry| entry.id == default_id.as_str() && entry.enabled && entry.available)
        {
            return (default_id, entry.default_model.clone(), permission_mode);
        }
        if let Some(entry) = catalog
            .backends
            .iter()
            .find(|entry| entry.enabled && entry.available)
            && let Ok(id) = BackendId::parse(&entry.id)
        {
            return (id, entry.default_model.clone(), permission_mode);
        }
    }
    let backend = settings
        .as_ref()
        .map(|s| s.default_backend)
        .unwrap_or(BackendId::Claude);
    (backend, String::new(), permission_mode)
}

pub(super) fn resolve_cli_and_model(
    actor: &Actor,
    cli: Option<&str>,
    model: Option<&str>,
) -> Result<(BackendId, String, PermissionMode), String> {
    let (default_backend, default_model, permission_mode) = default_backend_for_actor(actor);
    let backend = match cli.map(str::trim).filter(|value| !value.is_empty()) {
        Some(raw) => parse_backend(raw)?,
        None => default_backend,
    };
    let resolved_model = match model.map(str::trim).filter(|value| !value.is_empty()) {
        Some(raw) => raw.to_owned(),
        None => {
            if let Some(catalog) = &actor.catalog
                && let Some(entry) = catalog
                    .backends
                    .iter()
                    .find(|entry| entry.id == backend.as_str())
            {
                entry.default_model.clone()
            } else if backend == default_backend {
                default_model
            } else {
                String::new()
            }
        }
    };
    Ok((backend, resolved_model, permission_mode))
}

impl Actor {
    pub(crate) fn kanban_prompt_prefix(&self, session_id: &str) -> Option<String> {
        let board = self.kanban.board_for_session(session_id)?;
        let enabled_clis: Vec<String> = self
            .catalog
            .as_ref()
            .map(|catalog| {
                catalog
                    .backends
                    .iter()
                    .filter(|b| b.enabled && b.available)
                    .map(|b| b.id.clone())
                    .collect()
            })
            .unwrap_or_default();
        let cli_list = if enabled_clis.is_empty() {
            "claude, codex, pi, antigravity, opencode".to_owned()
        } else {
            enabled_clis.join(", ")
        };

        if board.orchestrator_session_id == session_id {
            let mut stage_summary = String::new();
            for (index, stage) in board.stages.iter().enumerate() {
                stage_summary.push_str(&format!(
                    "- 阶段 {}「{}」[{}] ({} 个板块)\n",
                    index + 1,
                    stage.title,
                    stage.status,
                    stage.modules.len()
                ));
                for module in &stage.modules {
                    stage_summary.push_str(&format!(
                        "  - 板块「{}」(id={}, cli={}, status={})\n",
                        module.title, module.id, module.cli, module.status
                    ));
                }
            }
            if stage_summary.is_empty() {
                stage_summary.push_str("（尚未拆分阶段与板块）\n");
            }
            return Some(format!(
                "[Oint 看板主控协议]\n\
                 你是看板「{}」(boardId={}) 的主控会话（Orchestrator）。\n\
                 - 看板当前状态：{}；自动流转：{}；可用 Agent CLI：{}\n\
                 - 你的职责：与用户讨论需求后，调用 `oint_kanban(action=\"set_plan\", stages=[...])` 将任务拆分为有序的阶段（Stage）与可并行执行的板块（Module）。每个板块都会作为独立根会话运行（拥有独立上下文、独立 Git Worktree，并可自行启用蜂群 `oint_swarm`）。\n\
                 - 提交规划后系统会等待用户在右侧栏「看板」面板点击「确认并开始执行」（开始前用户可随时与你对话调整计划）；运行中你可以随时用 `oint_kanban(action=\"read_module\" | \"send_module\" | \"set_handoff\" | \"pause_board\" | \"resume_board\")` 与各板块交互。\n\
                 - 当前看板结构：\n{}",
                board.title,
                board.id,
                board.status,
                if board.auto_flow { "开启" } else { "关闭" },
                cli_list,
                stage_summary
            ));
        }

        // Module session prompt prefix
        let (si, mi) = board.find_module(session_id)?;
        let stage = &board.stages[si];
        let module = &stage.modules[mi];
        let prev_handoff = si
            .checked_sub(1)
            .and_then(|prev| board.stages.get(prev))
            .map(|prev| prev.handoff_brief.trim())
            .filter(|text| !text.is_empty())
            .unwrap_or("（无前置阶段交接简报）");
        Some(format!(
            "[Oint 看板板块执行上下文]\n\
             你正在执行看板「{}」的第 {} 阶段「{}」中的板块「{}」(moduleId={})。\n\
             - 你拥有完全独立的会话上下文与隔离工作区（{}），如有需要可自由调用 `oint_swarm`（蜂群模式）或 `oint_delegate`。\n\
             - 前置阶段交接简报：\n{}\n\
             - 完成或遇到阻塞问题时，请调用 `oint_kanban(action=\"report_progress\", summary=\"...\", escalate=false|true)` 汇报简洁结果（包含改动文件与验证依据）。",
            board.title,
            si + 1,
            stage.title,
            module.title,
            module.id,
            if module.readonly {
                "只读模式"
            } else if module.workspace == "shared" {
                "共享集成分支工作区"
            } else {
                "独立 Git Worktree"
            },
            prev_handoff
        ))
    }

    pub(crate) fn kanban_board_view(&self, board: &KanbanBoard) -> KanbanBoardView {
        let overview = self.store.overview().ok();
        let project = overview
            .as_ref()
            .and_then(|ov| ov.projects.iter().find(|p| p.id == board.project_id));
        let project_name = project
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "未知项目".into());
        let project_path = project.map(|p| p.path.clone()).unwrap_or_default();

        let stages = board
            .stages
            .iter()
            .enumerate()
            .map(|(index, stage)| {
                let modules = stage
                    .modules
                    .iter()
                    .map(|module| {
                        let group = self.groups.get(&module.session_id);
                        let swarm_active = group
                            .and_then(|g| g.swarm.as_ref())
                            .is_some_and(|s| s.status == "active");
                        let swarm_member_count = group
                            .map(|g| g.agents.iter().filter(|a| a.member && !a.stopped).count())
                            .unwrap_or(0) as u32;
                        KanbanModuleView {
                            id: module.id.clone(),
                            key: module.key.clone(),
                            stage_id: stage.id.clone(),
                            session_id: module.session_id.clone(),
                            title: module.title.clone(),
                            prompt: module.prompt.clone(),
                            cli: module.cli.clone(),
                            model: module.model.clone(),
                            workspace: module.workspace.clone(),
                            readonly: module.readonly,
                            status: module.status.clone(),
                            blocked_by: module.blocked_by.clone(),
                            worktree_branch: module
                                .worktree
                                .as_ref()
                                .map(|w| w.branch.clone())
                                .unwrap_or_default(),
                            worktree_cwd: module
                                .worktree
                                .as_ref()
                                .map(|w| w.cwd.clone())
                                .unwrap_or_default(),
                            summary: module.summary.clone(),
                            error: module.error.clone(),
                            conflict_files: module.conflict_files.clone(),
                            swarm_active,
                            swarm_member_count,
                            diff: module.diff.as_ref().map(|d| KanbanDiffSummaryView {
                                files_changed: d.files_changed,
                                insertions: d.insertions,
                                deletions: d.deletions,
                            }),
                            updated_at: module.updated_at,
                        }
                    })
                    .collect();
                KanbanStageView {
                    id: stage.id.clone(),
                    index: index as u32,
                    title: stage.title.clone(),
                    summary: stage.summary.clone(),
                    status: stage.status.clone(),
                    check_command: stage.check_command.clone(),
                    pause_gate: stage.pause_gate,
                    handoff_brief: stage.handoff_brief.clone(),
                    snapshot_ref: stage.snapshot_ref.clone(),
                    modules,
                }
            })
            .collect();

        let events = board
            .events
            .iter()
            .rev()
            .take(40)
            .cloned()
            .map(|event| KanbanEventView {
                id: event.id,
                kind: event.kind,
                message: event.message,
                stage_id: event.stage_id,
                module_id: event.module_id,
                created_at: event.created_at,
            })
            .collect();

        let git = board.git.as_ref();
        KanbanBoardView {
            id: board.id.clone(),
            project_id: board.project_id.clone(),
            project_name,
            project_path,
            orchestrator_session_id: board.orchestrator_session_id.clone(),
            title: board.title.clone(),
            description: board.description.clone(),
            status: board.status.clone(),
            auto_flow: board.auto_flow,
            pause_reason: board.pause_reason.clone(),
            git_enabled: git.is_some_and(|g| g.enabled),
            baseline_branch: git.map(|g| g.baseline_branch.clone()).unwrap_or_default(),
            baseline_commit: git.map(|g| g.baseline_commit.clone()).unwrap_or_default(),
            integration_branch: git
                .map(|g| g.integration_branch.clone())
                .unwrap_or_default(),
            integration_cwd: git.map(|g| g.integration_cwd.clone()).unwrap_or_default(),
            stages,
            events,
            created_at: board.created_at,
            updated_at: board.updated_at,
        }
    }

    pub(crate) fn list_kanban_boards(
        &self,
        project_id: Option<&str>,
    ) -> Result<Vec<KanbanBoardView>, String> {
        let mut boards: Vec<&KanbanBoard> = self
            .kanban
            .boards
            .values()
            .filter(|board| project_id.is_none_or(|pid| pid.is_empty() || board.project_id == pid))
            .collect();
        boards.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| b.created_at.cmp(&a.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(boards
            .into_iter()
            .map(|board| self.kanban_board_view(board))
            .collect())
    }

    pub(crate) fn get_kanban_board(&self, board_id: &str) -> Result<KanbanBoardView, String> {
        let board = self
            .kanban
            .get(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        Ok(self.kanban_board_view(board))
    }

    pub(crate) fn create_kanban_board(
        &mut self,
        session_id: &str,
        title: &str,
        description: &str,
        auto_flow: bool,
    ) -> Result<KanbanBoardView, String> {
        let session_id = session_id.trim();
        if session_id.is_empty() {
            return Err("缺少会话 ID，无法创建看板".into());
        }
        if self.kanban.board_for_session(session_id).is_some() {
            return Err("当前会话已存在看板".into());
        }
        let overview = self.store.overview().map_err(|error| error.to_string())?;
        let session = overview
            .sessions
            .iter()
            .find(|item| item.id == session_id)
            .ok_or_else(|| "找不到目标会话".to_owned())?;
        if session.project_id.trim().is_empty() {
            return Err("当前会话未关联项目目录，请先在项目下新建会话后再创建看板".into());
        }
        let project_id = session.project_id.clone();
        let resolved_title = if title.trim().is_empty() {
            let fallback = session.title.trim();
            if fallback.is_empty() {
                "项目看板"
            } else {
                fallback
            }
        } else {
            title.trim()
        };
        if resolved_title.len() > 240 {
            return Err("看板标题不能超过 240 字节".into());
        }
        let project_path = self
            .store
            .project_path(&project_id)
            .map_err(|error| error.to_string())?;
        let board_id = Workbench::kanban_id();
        let now = now_ms();

        // Probe git immediately so the board metadata reflects baseline info if already a repo
        let git_state = match oint_git::probe(&project_path) {
            Ok(probe) if probe.is_git_repo && !probe.unborn => Some(KanbanGitState {
                enabled: false, // Integration worktree is created lazily when execution starts
                git_root: probe.git_root,
                baseline_branch: probe.branch,
                baseline_commit: probe.head_commit,
                integration_dir_id: String::new(),
                integration_branch: String::new(),
                integration_worktree: String::new(),
                integration_cwd: String::new(),
            }),
            _ => None,
        };

        let mut board = KanbanBoard {
            id: board_id.clone(),
            project_id: project_id.clone(),
            orchestrator_session_id: session_id.into(),
            title: resolved_title.into(),
            description: description.trim().into(),
            status: "planning".into(),
            auto_flow,
            pause_reason: String::new(),
            git: git_state,
            stages: Vec::new(),
            events: Vec::new(),
            pending_notes: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        board.push_event(
            "board_created",
            format!("为当前会话创建看板「{resolved_title}」"),
            "",
            "",
        );

        let encoded = serde_json::to_string(&board).map_err(|error| error.to_string())?;
        self.store
            .attach_kanban_board(&board_id, &project_id, session_id, &encoded)
            .map_err(|error| error.to_string())?;
        self.kanban.boards.insert(board_id, board.clone());
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn update_kanban_board(
        &mut self,
        board_id: &str,
        title: Option<&str>,
        description: Option<&str>,
        auto_flow: Option<bool>,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        if let Some(title) = title {
            let trimmed = title.trim();
            if trimmed.is_empty() || trimmed.len() > 240 {
                return Err("看板标题不能为空且不能超过 240 字节".into());
            }
            board.title = trimmed.into();
        }
        if let Some(description) = description {
            board.description = description.trim().into();
        }
        if let Some(auto_flow) = auto_flow {
            board.auto_flow = auto_flow;
        }
        board.updated_at = now_ms();
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn delete_kanban_board(&mut self, board_id: &str) -> Result<bool, String> {
        let board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        // Ensure no module session belonging to this board is currently running a turn.
        // The orchestrator session itself is the user's normal session and is preserved.
        let mut module_session_ids = Vec::new();
        for stage in &board.stages {
            for module in &stage.modules {
                module_session_ids.push(module.session_id.clone());
            }
        }
        for sid in &module_session_ids {
            if self
                .connections
                .get(sid)
                .is_some_and(|conn| conn.turn.is_some())
            {
                return Err("看板中仍有正在执行的板块会话，请先暂停或停止后再删除".into());
            }
        }
        // Clean up any leftover module & board git worktrees
        self.cleanup_board_worktrees(&board, true)?;
        // Dispose idle connections belonging to deleted module sessions
        for sid in &module_session_ids {
            if let Some(mut conn) = self.connections.remove(sid) {
                let _ = conn.process.dispose();
            }
            self.groups.remove(sid);
        }
        let deleted = self
            .store
            .delete_kanban_board(board_id)
            .map_err(|error| error.to_string())?;
        for sid in deleted {
            self.connections.remove(&sid);
            self.groups.remove(&sid);
        }
        self.kanban.remove(board_id);
        self.changed();
        Ok(true)
    }

    pub(crate) fn kanban_add_stage(
        &mut self,
        board_id: &str,
        title: &str,
        summary: &str,
        check_command: &str,
        pause_gate: bool,
    ) -> Result<KanbanBoardView, String> {
        let title = title.trim();
        if title.is_empty() || title.len() > 240 {
            return Err("阶段名称不能为空且不能超过 240 字节".into());
        }
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        if board.stages.len() >= 20 {
            return Err("单个看板最多包含 20 个阶段".into());
        }
        let stage_id = Workbench::kanban_id();
        board.stages.push(KanbanStage {
            id: stage_id.clone(),
            title: title.into(),
            summary: summary.trim().into(),
            status: "pending".into(),
            check_command: check_command.trim().into(),
            pause_gate,
            handoff_brief: String::new(),
            snapshot_ref: String::new(),
            modules: Vec::new(),
        });
        board.push_event("stage_added", format!("新增阶段「{title}」"), stage_id, "");
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_update_stage(
        &mut self,
        board_id: &str,
        stage_id: &str,
        title: Option<&str>,
        summary: Option<&str>,
        check_command: Option<&str>,
        pause_gate: Option<bool>,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let index = board
            .find_stage(stage_id)
            .ok_or_else(|| "阶段不存在".to_owned())?;
        let stage = &mut board.stages[index];
        if let Some(title) = title {
            let trimmed = title.trim();
            if trimmed.is_empty() || trimmed.len() > 240 {
                return Err("阶段名称不能为空".into());
            }
            stage.title = trimmed.into();
        }
        if let Some(summary) = summary {
            stage.summary = summary.trim().into();
        }
        if let Some(check_command) = check_command {
            stage.check_command = check_command.trim().into();
        }
        if let Some(pause_gate) = pause_gate {
            stage.pause_gate = pause_gate;
        }
        board.updated_at = now_ms();
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_delete_stage(
        &mut self,
        board_id: &str,
        stage_id: &str,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let index = board
            .find_stage(stage_id)
            .ok_or_else(|| "阶段不存在".to_owned())?;
        if !board.stages[index].modules.is_empty() {
            return Err("请先删除或移出该阶段中的板块后再删除阶段".into());
        }
        let title = board.stages[index].title.clone();
        board.stages.remove(index);
        board.push_event("stage_deleted", format!("删除阶段「{title}」"), "", "");
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn kanban_add_module(
        &mut self,
        board_id: &str,
        stage_id: &str,
        title: &str,
        prompt: &str,
        cli: Option<&str>,
        model: Option<&str>,
        workspace: Option<&str>,
        readonly: bool,
        blocked_by: Vec<String>,
    ) -> Result<KanbanBoardView, String> {
        let title = title.trim();
        let prompt = prompt.trim();
        if title.is_empty() || title.len() > 240 {
            return Err("板块名称不能为空且不能超过 240 字节".into());
        }
        if prompt.is_empty() || prompt.len() > 65536 {
            return Err("板块任务说明不能为空".into());
        }
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let stage_index = board
            .find_stage(stage_id)
            .ok_or_else(|| "阶段不存在".to_owned())?;
        if board.stages[stage_index].modules.len() >= 24 {
            return Err("单个阶段最多包含 24 个板块".into());
        }
        let (backend, resolved_model, permission_mode) = resolve_cli_and_model(self, cli, model)?;
        let ws = match workspace.unwrap_or("worktree") {
            "shared" => "shared".to_owned(),
            _ => "worktree".to_owned(),
        };
        let module_id = Workbench::kanban_id();
        let session_id = Workbench::kanban_id();
        let now = now_ms();
        let module = KanbanModule {
            id: module_id.clone(),
            key: String::new(),
            session_id: session_id.clone(),
            title: title.into(),
            prompt: prompt.into(),
            cli: backend.as_str().into(),
            model: resolved_model.clone(),
            workspace: ws,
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
        };
        let spec = KanbanSessionSpec {
            id: session_id,
            project_id: board.project_id.clone(),
            title: title.into(),
            backend,
            model: resolved_model,
            reasoning_effort: String::new(),
            permission_mode,
        };
        board.stages[stage_index].modules.push(module);
        if board.status == "planning" {
            board.status = "awaiting_confirmation".into();
        }
        board.push_event(
            "module_added",
            format!("新增板块「{title}」({})", backend.as_str()),
            stage_id,
            module_id,
        );
        self.kanban.commit(&self.store, board.clone(), &[spec])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn kanban_update_module(
        &mut self,
        board_id: &str,
        module_id: &str,
        title: Option<&str>,
        prompt: Option<&str>,
        cli: Option<&str>,
        model: Option<&str>,
        workspace: Option<&str>,
        readonly: Option<bool>,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let (si, mi) = board
            .find_module(module_id)
            .ok_or_else(|| "板块不存在".to_owned())?;
        let session_id = board.stages[si].modules[mi].session_id.clone();
        if self
            .connections
            .get(&session_id)
            .is_some_and(|c| c.turn.is_some())
        {
            return Err("板块正在运行，无法修改配置".into());
        }
        let next_cli = match cli.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => Some(parse_backend(raw)?),
            None => None,
        };
        let module = &mut board.stages[si].modules[mi];
        if let Some(title) = title {
            let trimmed = title.trim();
            if trimmed.is_empty() || trimmed.len() > 240 {
                return Err("板块名称不能为空".into());
            }
            module.title = trimmed.into();
            let _ = self.store.rename_session(&session_id, trimmed);
        }
        if let Some(prompt) = prompt {
            let trimmed = prompt.trim();
            if trimmed.is_empty() {
                return Err("板块任务说明不能为空".into());
            }
            module.prompt = trimmed.into();
        }
        let permission_mode = default_backend_for_actor(self).2;
        if let Some(backend) = next_cli {
            module.cli = backend.as_str().into();
            let resolved_model = model
                .map(str::trim)
                .map(str::to_owned)
                .unwrap_or_else(|| module.model.clone());
            module.model = resolved_model.clone();
            let _ = self.store.configure_session(
                &session_id,
                backend.as_str(),
                &resolved_model,
                permission_mode.as_str(),
            );
        } else if let Some(model) = model {
            let trimmed = model.trim();
            module.model = trimmed.into();
            if let Ok(backend) = parse_backend(&module.cli) {
                let _ = self.store.configure_session(
                    &session_id,
                    backend.as_str(),
                    trimmed,
                    permission_mode.as_str(),
                );
            }
        }
        if let Some(ws) = workspace {
            module.workspace = if ws == "shared" {
                "shared".into()
            } else {
                "worktree".into()
            };
        }
        if let Some(readonly) = readonly {
            module.readonly = readonly;
        }
        module.updated_at = now_ms();
        board.updated_at = now_ms();
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_delete_module(
        &mut self,
        board_id: &str,
        module_id: &str,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let (si, mi) = board
            .find_module(module_id)
            .ok_or_else(|| "板块不存在".to_owned())?;
        let module = board.stages[si].modules[mi].clone();
        if self
            .connections
            .get(&module.session_id)
            .is_some_and(|c| c.turn.is_some())
        {
            return Err("板块正在运行，请先停止后再删除".into());
        }
        if let Some(wt) = &module.worktree {
            let handle = oint_git::WorktreeHandle {
                worktree_path: wt.worktree_path.clone(),
                branch: wt.branch.clone(),
                base_commit: wt.base_commit.clone(),
                cwd: wt.cwd.clone(),
                git_root: wt.git_root.clone(),
            };
            let _ = oint_git::cleanup_module_worktree(
                self.store.data_dir(),
                &board.id,
                &module.id,
                &handle,
                true,
            );
        }
        if let Some(mut conn) = self.connections.remove(&module.session_id) {
            let _ = conn.process.dispose();
        }
        self.groups.remove(&module.session_id);
        let stage_id = board.stages[si].id.clone();
        board.stages[si].modules.remove(mi);
        board.push_event(
            "module_deleted",
            format!("移除板块「{}」", module.title),
            stage_id,
            module.id,
        );
        let encoded = serde_json::to_string(&board).map_err(|error| error.to_string())?;
        self.store
            .delete_kanban_module_session(board_id, &module.session_id, &encoded)
            .map_err(|error| error.to_string())?;
        self.kanban.boards.insert(board.id.clone(), board.clone());
        self.changed();
        Ok(self.kanban_board_view(&board))
    }
}
