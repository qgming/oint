use super::*;
use crate::kanban_dto::KanbanBoardView;
use oint_git::{BoardIntegration, MergeOutcome, WorktreeHandle};
use std::path::PathBuf;

const MAX_BOARD_CONCURRENT_MODULES: usize = 6;

impl Actor {
    pub(crate) fn kanban_start_board(&mut self, board_id: &str) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        if board.stages.is_empty() {
            return Err("看板还没有任何阶段，请先与主会话讨论拆分或手动添加阶段".into());
        }
        if board.stages.iter().all(|s| s.modules.is_empty()) {
            return Err("看板还没有任何可执行板块，请先添加板块".into());
        }

        let project_path = self
            .store
            .project_path(&board.project_id)
            .map_err(|error| error.to_string())?;

        // Initialize board integration worktree if the project is a valid Git repository with a commit.
        if board.git.as_ref().is_none_or(|g| !g.enabled)
            && let Ok(probe) = oint_git::probe(&project_path)
            && probe.is_git_repo
            && !probe.unborn
        {
            let integration = oint_git::ensure_board_integration(
                &project_path,
                self.store.data_dir(),
                &board.id,
            )?;
            let branch_label = integration.integration_branch.clone();
            board.git = Some(KanbanGitState {
                enabled: true,
                git_root: integration.git_root,
                baseline_branch: integration.baseline_branch,
                baseline_commit: integration.baseline_commit,
                integration_dir_id: integration.integration_dir_id,
                integration_branch: integration.integration_branch,
                integration_worktree: integration.integration_worktree,
                integration_cwd: integration.integration_cwd,
            });
            board.push_event(
                "git_ready",
                format!(
                    "已初始化集成工作区（分支 {branch_label}，基于 {}）",
                    probe.branch
                ),
                "",
                "",
            );
        }

        // Activate the first non-completed stage if none is currently active
        if !board.stages.iter().any(|s| s.status == "active") {
            if let Some(first) = board
                .stages
                .iter_mut()
                .find(|s| !matches!(s.status.as_str(), "completed"))
            {
                first.status = "active".into();
                let stage_id = first.id.clone();
                let stage_title = first.title.clone();
                board.push_event(
                    "stage_started",
                    format!("开始执行阶段「{stage_title}」"),
                    stage_id,
                    "",
                );
            } else {
                board.status = "completed".into();
                self.kanban.commit(&self.store, board.clone(), &[])?;
                self.changed();
                return Ok(self.kanban_board_view(&board));
            }
        }

        board.status = "running".into();
        board.pause_reason.clear();
        board.push_event("board_started", "已确认计划，看板开始自动流转执行", "", "");
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.kanban.next_tick = Instant::now();
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_pause_board(
        &mut self,
        board_id: &str,
        reason: &str,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        board.status = "paused".into();
        board.pause_reason = if reason.trim().is_empty() {
            "用户手动暂停流转".into()
        } else {
            reason.trim().into()
        };
        board.push_event("board_paused", board.pause_reason.clone(), "", "");
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_resume_board(
        &mut self,
        board_id: &str,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        if board.stages.is_empty() {
            return Err("看板还没有阶段，无法恢复执行".into());
        }
        // If there is a stage awaiting a manual gate, approve it on resume
        let mut advanced_stage: Option<(usize, String)> = None;
        for (index, stage) in board.stages.iter_mut().enumerate() {
            if stage.status == "awaiting_gate" {
                stage.status = "completed".into();
                advanced_stage = Some((index, stage.title.clone()));
                break;
            }
        }
        if let Some((completed_idx, title)) = advanced_stage {
            if let Some(next) = board.stages.get_mut(completed_idx + 1) {
                next.status = "active".into();
                let next_id = next.id.clone();
                let next_title = next.title.clone();
                board.push_event(
                    "stage_started",
                    format!("阶段「{title}」已放行，自动进入阶段「{next_title}」"),
                    next_id,
                    "",
                );
            } else {
                board.status = "completed".into();
                board.pause_reason.clear();
                board.push_event("board_completed", "所有阶段已执行完毕", "", "");
                self.kanban.commit(&self.store, board.clone(), &[])?;
                self.changed();
                return Ok(self.kanban_board_view(&board));
            }
        } else if !board.stages.iter().any(|s| s.status == "active")
            && let Some(next) = board.stages.iter_mut().find(|s| s.status != "completed")
        {
            next.status = "active".into();
        }
        board.status = "running".into();
        board.pause_reason.clear();
        board.push_event("board_resumed", "恢复看板自动流转", "", "");
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.kanban.next_tick = Instant::now();
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_retry_module(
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
        let session_id = board.stages[si].modules[mi].session_id.clone();
        if self
            .connections
            .get(&session_id)
            .is_some_and(|c| c.turn.is_some())
        {
            return Err("该板块仍在运行中".into());
        }
        if let Some(git) = &board.git
            && git.enabled
            && !git.integration_worktree.is_empty()
        {
            let _ = oint_git::abort_integration_merge(&PathBuf::from(&git.integration_worktree));
        }
        let stage_id = board.stages[si].id.clone();
        let module_title = board.stages[si].modules[mi].title.clone();
        let mod_id = board.stages[si].modules[mi].id.clone();
        {
            let module = &mut board.stages[si].modules[mi];
            module.status = "queued".into();
            module.dispatched = false;
            module.active_turn_id = None;
            module.error.clear();
            module.conflict_files.clear();
            module.updated_at = now_ms();
        }
        if matches!(
            board.stages[si].status.as_str(),
            "merge_conflict" | "failed" | "awaiting_gate"
        ) {
            board.stages[si].status = "active".into();
        }
        board.status = "running".into();
        board.pause_reason.clear();
        board.push_event(
            "module_retried",
            format!("重试板块「{module_title}」"),
            stage_id,
            mod_id,
        );
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.kanban.next_tick = Instant::now();
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_approve_stage_gate(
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
        if board.stages[index].status != "awaiting_gate" {
            return Err("当前阶段未处于等待放行状态".into());
        }
        let finished_title = board.stages[index].title.clone();
        board.stages[index].status = "completed".into();
        if let Some(next) = board.stages.get_mut(index + 1) {
            next.status = "active".into();
            let next_id = next.id.clone();
            let next_title = next.title.clone();
            board.status = "running".into();
            board.pause_reason.clear();
            board.push_event(
                "stage_started",
                format!("已确认放行阶段「{finished_title}」，进入阶段「{next_title}」"),
                next_id,
                "",
            );
        } else {
            board.status = "completed".into();
            board.pause_reason.clear();
            board.push_event("board_completed", "所有阶段已执行完毕", "", "");
        }
        self.kanban.commit(&self.store, board.clone(), &[])?;
        self.kanban.next_tick = Instant::now();
        self.changed();
        Ok(self.kanban_board_view(&board))
    }

    pub(crate) fn kanban_merge_to_baseline(
        &mut self,
        board_id: &str,
        squash: bool,
    ) -> Result<KanbanBoardView, String> {
        let mut board = self
            .kanban
            .snapshot(board_id)
            .ok_or_else(|| "看板不存在".to_owned())?;
        let git = board
            .git
            .clone()
            .filter(|g| g.enabled && !g.integration_worktree.is_empty())
            .ok_or_else(|| "当前看板未启用 Git 集成工作区".to_owned())?;
        let project_path = self
            .store
            .project_path(&board.project_id)
            .map_err(|error| error.to_string())?;
        let message = format!("kanban({}): {}", board.short_id(), board.title);
        match oint_git::merge_board_into_baseline(
            &project_path,
            &git.integration_branch,
            squash,
            &message,
        )? {
            MergeOutcome::Merged { commit, summary } => {
                // Dispose connections that might still hold handles on integration worktree before cleanup
                let mut sessions = vec![board.orchestrator_session_id.clone()];
                for stage in &board.stages {
                    for module in &stage.modules {
                        sessions.push(module.session_id.clone());
                    }
                }
                for sid in &sessions {
                    if let Some(mut conn) = self.connections.remove(sid) {
                        let _ = conn.process.dispose();
                    }
                }
                let _ = self.cleanup_board_worktrees(&board, true);
                if let Some(git_state) = &mut board.git {
                    git_state.integration_worktree.clear();
                    git_state.integration_cwd.clear();
                }
                board.status = "merged".into();
                board.pause_reason.clear();
                board.push_event(
                    "board_merged",
                    format!(
                        "已合并至主分支 {}（{}，{} 文件 +{} -{}）",
                        git.baseline_branch,
                        &commit[..commit.len().min(8)],
                        summary.files_changed,
                        summary.added,
                        summary.removed
                    ),
                    "",
                    "",
                );
                self.kanban.commit(&self.store, board.clone(), &[])?;
                self.changed();
                Ok(self.kanban_board_view(&board))
            }
            MergeOutcome::NoChanges => {
                board.status = "merged".into();
                board.push_event("board_merged", "集成分支与基线无差异，已标记完成", "", "");
                self.kanban.commit(&self.store, board.clone(), &[])?;
                self.changed();
                Ok(self.kanban_board_view(&board))
            }
            MergeOutcome::Conflict { files, details } => {
                let detail = if files.is_empty() {
                    details
                } else {
                    format!("{details}：{}", files.join(", "))
                };
                board.push_event("merge_conflict", detail.clone(), "", "");
                self.kanban.commit(&self.store, board, &[])?;
                self.changed();
                Err(detail)
            }
        }
    }

    pub(crate) fn cleanup_board_worktrees(
        &self,
        board: &KanbanBoard,
        delete_branch: bool,
    ) -> Result<(), String> {
        let data_dir = self.store.data_dir();
        for stage in &board.stages {
            for module in &stage.modules {
                if let Some(wt) = &module.worktree {
                    let handle = WorktreeHandle {
                        worktree_path: wt.worktree_path.clone(),
                        branch: wt.branch.clone(),
                        base_commit: wt.base_commit.clone(),
                        cwd: wt.cwd.clone(),
                        git_root: wt.git_root.clone(),
                    };
                    let _ = oint_git::cleanup_module_worktree(
                        data_dir,
                        &board.id,
                        &module.id,
                        &handle,
                        delete_branch,
                    );
                }
            }
        }
        if let Some(git) = &board.git
            && git.enabled
            && !git.integration_worktree.is_empty()
        {
            let integration = BoardIntegration {
                git_root: git.git_root.clone(),
                baseline_branch: git.baseline_branch.clone(),
                baseline_commit: git.baseline_commit.clone(),
                integration_branch: git.integration_branch.clone(),
                integration_worktree: git.integration_worktree.clone(),
                integration_cwd: git.integration_cwd.clone(),
                integration_dir_id: git.integration_dir_id.clone(),
            };
            let _ = oint_git::cleanup_board_integration(data_dir, &integration, delete_branch);
        }
        Ok(())
    }

    pub(crate) fn pump_kanban(&mut self) {
        let active_ids = self.kanban.active_board_ids();
        if active_ids.is_empty() {
            return;
        }
        if Instant::now() < self.kanban.next_tick {
            return;
        }
        self.kanban.next_tick = Instant::now() + Duration::from_millis(120);
        for board_id in active_ids {
            if let Err(error) = self.pump_single_board(&board_id) {
                self.error = Some(format!("看板调度异常：{error}"));
                self.changed();
            }
        }
    }

    fn pump_single_board(&mut self, board_id: &str) -> Result<(), String> {
        let Some(mut board) = self.kanban.snapshot(board_id) else {
            return Ok(());
        };
        let mut dirty = false;

        // 1. Reconcile running/dispatched module session states across all active stages
        for si in 0..board.stages.len() {
            if board.stages[si].status != "active" {
                continue;
            }
            for mi in 0..board.stages[si].modules.len() {
                let module = &board.stages[si].modules[mi];
                if !module.dispatched
                    || matches!(
                        module.status.as_str(),
                        "completed" | "merged" | "failed" | "merge_conflict"
                    )
                {
                    continue;
                }
                let sid = module.session_id.clone();
                let active_conn = self.connections.get(&sid);
                let live_turn = active_conn.and_then(|c| c.turn.clone());
                let has_approvals = active_conn.is_some_and(|c| !c.approvals.is_empty());

                if live_turn.is_some() {
                    let next_status = if has_approvals {
                        "awaiting_approval"
                    } else {
                        "running"
                    };
                    if board.stages[si].modules[mi].status != next_status {
                        board.stages[si].modules[mi].status = next_status.into();
                        board.stages[si].modules[mi].updated_at = now_ms();
                        dirty = true;
                    }
                    continue;
                }

                // Turn is no longer active on connection; check last outcome
                let outcome = self.last.get(&sid).cloned();
                let failed_msg = self.failures.get(&sid).cloned();
                let turn_id = board.stages[si].modules[mi].active_turn_id.clone();

                match outcome.as_deref() {
                    Some("failed") | Some("interrupted") | Some("cancelled") => {
                        let reason = failed_msg.unwrap_or_else(|| "板块执行失败或被中断".into());
                        let stage_id = board.stages[si].id.clone();
                        let mod_id = board.stages[si].modules[mi].id.clone();
                        let mod_title = board.stages[si].modules[mi].title.clone();
                        let m = &mut board.stages[si].modules[mi];
                        m.status = "failed".into();
                        m.error = reason.clone();
                        m.active_turn_id = None;
                        m.updated_at = now_ms();
                        board.push_event(
                            "module_failed",
                            format!("板块「{mod_title}」执行失败：{reason}"),
                            stage_id,
                            mod_id,
                        );
                        board.queue_orchestrator_note(format!(
                            "[看板回执] 板块「{mod_title}」执行失败：{reason}。请检查原因并通过 oint_tools 调用 oint_kanban（input.action=send_module 或 read_module） 处理或提示用户重试。"
                        ));
                        dirty = true;
                    }
                    Some("completed") | None => {
                        // Fetch concise assistant output if module didn't already call report_progress
                        let output_excerpt = turn_id
                            .as_deref()
                            .and_then(|tid| self.store.turn_output(tid).ok())
                            .map(|text| summarize_text(&text, 2_400))
                            .unwrap_or_default();
                        let diff_summary = board.stages[si].modules[mi]
                            .worktree
                            .as_ref()
                            .and_then(|wt| {
                                oint_git::worktree_diff_summary(
                                    &PathBuf::from(&wt.worktree_path),
                                    &wt.base_commit,
                                )
                                .ok()
                            })
                            .map(|d| ModuleDiffSummary {
                                files_changed: d.files_changed,
                                insertions: d.added,
                                deletions: d.removed,
                            });
                        let stage_id = board.stages[si].id.clone();
                        let mod_id = board.stages[si].modules[mi].id.clone();
                        let mod_title = board.stages[si].modules[mi].title.clone();
                        {
                            let m = &mut board.stages[si].modules[mi];
                            m.status = "completed".into();
                            m.active_turn_id = None;
                            if m.summary.trim().is_empty() && !output_excerpt.is_empty() {
                                m.summary = output_excerpt;
                            }
                            if diff_summary.is_some() {
                                m.diff = diff_summary;
                            }
                            m.updated_at = now_ms();
                        }
                        board.push_event(
                            "module_completed",
                            format!("板块「{mod_title}」已完成"),
                            stage_id,
                            mod_id,
                        );
                        dirty = true;
                    }
                    _ => {}
                }
            }
        }

        // 2. If board is running, dispatch queued ready modules in the active stage
        if board.status == "running"
            && let Some(active_si) = board.stages.iter().position(|s| s.status == "active")
        {
            let active_total = self
                .connections
                .values()
                .filter(|c| c.turn.is_some())
                .count();
            let cap = MAX_CONNECTIONS
                .saturating_sub(1)
                .clamp(1, MAX_BOARD_CONCURRENT_MODULES);
            let mut slots = cap.saturating_sub(active_total);

            if slots > 0 {
                let stage_modules_snapshot = board.stages[active_si].modules.clone();
                for mi in 0..stage_modules_snapshot.len() {
                    if slots == 0 {
                        break;
                    }
                    let module = &board.stages[active_si].modules[mi];
                    if module.dispatched || module.status != "queued" {
                        continue;
                    }
                    // Check intra-stage DAG dependencies (blocked_by)
                    let deps_satisfied = module.blocked_by.iter().all(|dep| {
                        board.stages[active_si]
                            .modules
                            .iter()
                            .find(|m| m.id == *dep || (!m.key.is_empty() && m.key == *dep))
                            .is_none_or(|m| matches!(m.status.as_str(), "completed" | "merged"))
                    });
                    if !deps_satisfied {
                        continue;
                    }

                    // Ensure module worktree exists if Git integration is enabled and module wants isolated worktree
                    if !module.readonly
                        && module.workspace != "shared"
                        && module.worktree.is_none()
                        && let Some(git) = &board.git
                        && git.enabled
                        && !git.integration_branch.is_empty()
                    {
                        let project_path = self
                            .store
                            .project_path(&board.project_id)
                            .map_err(|error| error.to_string())?;
                        match oint_git::create_module_worktree(
                            &project_path,
                            self.store.data_dir(),
                            &board.id,
                            &module.id,
                            &git.integration_branch,
                        ) {
                            Ok(wt) => {
                                board.stages[active_si].modules[mi].worktree =
                                    Some(ModuleWorktree {
                                        worktree_path: wt.worktree_path,
                                        branch: wt.branch,
                                        base_commit: wt.base_commit,
                                        cwd: wt.cwd,
                                        git_root: wt.git_root,
                                    });
                                dirty = true;
                            }
                            Err(error) => {
                                let stage_id = board.stages[active_si].id.clone();
                                let mod_id = board.stages[active_si].modules[mi].id.clone();
                                let mod_title = board.stages[active_si].modules[mi].title.clone();
                                let m = &mut board.stages[active_si].modules[mi];
                                m.status = "failed".into();
                                m.error = format!("创建独立 Worktree 失败：{error}");
                                m.updated_at = now_ms();
                                board.push_event(
                                    "worktree_failed",
                                    format!("板块「{mod_title}」创建 Worktree 失败：{error}"),
                                    stage_id,
                                    mod_id,
                                );
                                dirty = true;
                                continue;
                            }
                        }
                    }

                    // Persist before spawning connection so `session_cwd` resolves the new module worktree!
                    if dirty {
                        self.kanban.commit(&self.store, board.clone(), &[])?;
                    }

                    let mod_id_for_cmd = board.stages[active_si].modules[mi].id.clone();
                    let sid = board.stages[active_si].modules[mi].session_id.clone();
                    let prompt = board.stages[active_si].modules[mi].prompt.clone();
                    let next_count = board.stages[active_si].modules[mi].dispatch_count + 1;
                    let command_id = format!(
                        "kanban-{}-{}-{}",
                        board.short_id(),
                        mod_id_for_cmd,
                        next_count
                    );
                    match self.submit_text(&sid, &command_id, &prompt, Default::default()) {
                        Ok(turn) => {
                            let stage_id = board.stages[active_si].id.clone();
                            let mod_id = board.stages[active_si].modules[mi].id.clone();
                            let mod_title = board.stages[active_si].modules[mi].title.clone();
                            let cli_name = board.stages[active_si].modules[mi].cli.clone();
                            let m = &mut board.stages[active_si].modules[mi];
                            m.dispatched = true;
                            m.dispatch_count = next_count;
                            m.active_turn_id = Some(turn.id);
                            m.status = "running".into();
                            m.error.clear();
                            m.updated_at = now_ms();
                            board.push_event(
                                "module_started",
                                format!("启动板块「{mod_title}」({cli_name})"),
                                stage_id,
                                mod_id,
                            );
                            slots = slots.saturating_sub(1);
                            dirty = true;
                        }
                        Err(error) => {
                            let stage_id = board.stages[active_si].id.clone();
                            let mod_id = board.stages[active_si].modules[mi].id.clone();
                            let mod_title = board.stages[active_si].modules[mi].title.clone();
                            let m = &mut board.stages[active_si].modules[mi];
                            m.status = "failed".into();
                            m.error = format!("派发板块会话失败：{error}");
                            m.updated_at = now_ms();
                            board.push_event(
                                "module_failed",
                                format!("派发板块「{mod_title}」失败：{error}"),
                                stage_id,
                                mod_id,
                            );
                            dirty = true;
                        }
                    }
                }
            }

            // 3. Check if every module in the active stage has reached completed/merged
            let all_done = !board.stages[active_si].modules.is_empty()
                && board.stages[active_si]
                    .modules
                    .iter()
                    .all(|m| matches!(m.status.as_str(), "completed" | "merged"));
            let any_failed = board.stages[active_si]
                .modules
                .iter()
                .any(|m| matches!(m.status.as_str(), "failed" | "merge_conflict"));

            if any_failed
                && !board.stages[active_si]
                    .modules
                    .iter()
                    .any(|m| matches!(m.status.as_str(), "running" | "awaiting_approval"))
            {
                board.status = "paused".into();
                board.pause_reason = format!(
                    "阶段「{}」存在失败或冲突的板块，已暂停自动流转",
                    board.stages[active_si].title
                );
                board.push_event("board_paused", board.pause_reason.clone(), "", "");
                dirty = true;
            } else if all_done {
                self.complete_active_stage(&mut board, active_si)?;
                dirty = true;
            }
        }

        if dirty {
            self.kanban.commit(&self.store, board.clone(), &[])?;
            self.changed();
        }

        // 4. Deliver queued Orchestrator notes if Orchestrator is idle
        if !board.pending_notes.is_empty()
            && !self
                .connections
                .get(&board.orchestrator_session_id)
                .is_some_and(|c| c.turn.is_some())
        {
            let active_total = self
                .connections
                .values()
                .filter(|c| c.turn.is_some())
                .count();
            if active_total < MAX_CONNECTIONS {
                let notes = std::mem::take(&mut board.pending_notes);
                let combined = notes
                    .iter()
                    .map(|n| n.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n\n");
                let cmd_id = format!("kanban-note-{}", notes[0].id);
                let orch_id = board.orchestrator_session_id.clone();
                self.kanban.commit(&self.store, board, &[])?;
                if let Err(error) =
                    self.submit_text(&orch_id, &cmd_id, &combined, Default::default())
                {
                    self.error = Some(format!("向看板主控发送回执失败：{error}"));
                }
                self.changed();
            }
        }

        Ok(())
    }

    fn complete_active_stage(
        &mut self,
        board: &mut KanbanBoard,
        stage_index: usize,
    ) -> Result<(), String> {
        let stage_id = board.stages[stage_index].id.clone();
        let stage_title = board.stages[stage_index].title.clone();

        // Step A: If Git integration is active, commit & squash-merge each module worktree into board integration branch
        if let Some(git) = board
            .git
            .clone()
            .filter(|g| g.enabled && !g.integration_worktree.is_empty())
        {
            let integration_wt_path = PathBuf::from(&git.integration_worktree);
            let mut conflict_occurred = false;
            for mi in 0..board.stages[stage_index].modules.len() {
                let module = &board.stages[stage_index].modules[mi];
                if module.status == "merged" || module.readonly {
                    continue;
                }
                let Some(wt) = module.worktree.clone() else {
                    continue;
                };
                let handle = WorktreeHandle {
                    worktree_path: wt.worktree_path.clone(),
                    branch: wt.branch.clone(),
                    base_commit: wt.base_commit.clone(),
                    cwd: wt.cwd.clone(),
                    git_root: wt.git_root.clone(),
                };
                let wip_msg = format!("wip(kanban/{}): {}", board.short_id(), module.title);
                if let Err(error) =
                    oint_git::commit_worktree_changes(&PathBuf::from(&wt.worktree_path), &wip_msg)
                {
                    let mod_id = module.id.clone();
                    let mod_title = module.title.clone();
                    let m = &mut board.stages[stage_index].modules[mi];
                    m.status = "failed".into();
                    m.error = format!("自动提交工作区改动失败：{error}");
                    board.push_event(
                        "merge_failed",
                        format!("板块「{mod_title}」提交改动失败：{error}"),
                        stage_id.clone(),
                        mod_id,
                    );
                    conflict_occurred = true;
                    break;
                }
                let squash_msg = format!(
                    "kanban({}, stage {}): {}",
                    board.short_id(),
                    stage_index + 1,
                    module.title
                );
                match oint_git::squash_merge_into_integration(
                    &integration_wt_path,
                    &wt.branch,
                    &squash_msg,
                )? {
                    MergeOutcome::Merged { summary, .. } => {
                        let sid = module.session_id.clone();
                        let mod_id = module.id.clone();
                        let mod_title = module.title.clone();
                        if let Some(mut conn) = self.connections.remove(&sid) {
                            let _ = conn.process.dispose();
                        }
                        let _ = oint_git::cleanup_module_worktree(
                            self.store.data_dir(),
                            &board.id,
                            &mod_id,
                            &handle,
                            true,
                        );
                        let m = &mut board.stages[stage_index].modules[mi];
                        m.status = "merged".into();
                        m.worktree = None;
                        m.diff = Some(ModuleDiffSummary {
                            files_changed: summary.files_changed,
                            insertions: summary.added,
                            deletions: summary.removed,
                        });
                        board.push_event(
                            "module_merged",
                            format!(
                                "已将板块「{mod_title}」合并至集成分支（{} 文件 +{} -{}）",
                                summary.files_changed, summary.added, summary.removed
                            ),
                            stage_id.clone(),
                            mod_id,
                        );
                    }
                    MergeOutcome::NoChanges => {
                        let sid = module.session_id.clone();
                        let mod_id = module.id.clone();
                        if let Some(mut conn) = self.connections.remove(&sid) {
                            let _ = conn.process.dispose();
                        }
                        let _ = oint_git::cleanup_module_worktree(
                            self.store.data_dir(),
                            &board.id,
                            &mod_id,
                            &handle,
                            true,
                        );
                        let m = &mut board.stages[stage_index].modules[mi];
                        m.status = "merged".into();
                        m.worktree = None;
                    }
                    MergeOutcome::Conflict { files, details } => {
                        let _ = oint_git::abort_integration_merge(&integration_wt_path);
                        let mod_id = module.id.clone();
                        let mod_title = module.title.clone();
                        let m = &mut board.stages[stage_index].modules[mi];
                        m.status = "merge_conflict".into();
                        m.conflict_files = files.clone();
                        m.error = details;
                        board.stages[stage_index].status = "merge_conflict".into();
                        board.status = "paused".into();
                        board.pause_reason = format!(
                            "阶段「{stage_title}」合并板块「{mod_title}」时出现 Git 冲突：{}",
                            files.join(", ")
                        );
                        board.push_event(
                            "merge_conflict",
                            board.pause_reason.clone(),
                            stage_id.clone(),
                            mod_id,
                        );
                        board.queue_orchestrator_note(format!(
                            "[看板合并冲突] 阶段「{stage_title}」合并板块「{mod_title}」时发生冲突，涉及文件：{}。已自动中止合并并暂停流转，请指导相关板块修复或由用户手动处理后重试。",
                            files.join(", ")
                        ));
                        conflict_occurred = true;
                        break;
                    }
                }
            }
            if conflict_occurred {
                return Ok(());
            }
            if let Ok(head_commit) =
                oint_git::command::git(&integration_wt_path, &["rev-parse", "--verify", "HEAD"])
                && let Ok(snapshot_ref) = oint_git::record_stage_snapshot(
                    &PathBuf::from(&git.git_root),
                    &board.id,
                    (stage_index + 1) as u32,
                    head_commit.trim(),
                )
            {
                board.stages[stage_index].snapshot_ref = snapshot_ref;
            }
        }

        // Step B: Synthesize Stage Handoff Brief if Orchestrator hasn't written a custom one
        if board.stages[stage_index].handoff_brief.trim().is_empty() {
            let mut lines = vec![format!(
                "阶段 {}「{}」已完成：",
                stage_index + 1,
                stage_title
            )];
            for m in &board.stages[stage_index].modules {
                let diff_note = m
                    .diff
                    .as_ref()
                    .map(|d| {
                        format!(
                            "（{} 文件 +{} -{}）",
                            d.files_changed, d.insertions, d.deletions
                        )
                    })
                    .unwrap_or_default();
                let brief = if m.summary.trim().is_empty() {
                    "已完成".to_owned()
                } else {
                    summarize_text(&m.summary, 2_400)
                };
                lines.push(format!("- [{}] {}：{}", m.cli, m.title, brief) + &diff_note);
            }
            board.stages[stage_index].handoff_brief = summarize_text(&lines.join("\n"), 28_000);
        }

        // Step C: Pause at gate if stage.pause_gate OR !board.auto_flow
        let next_exists = stage_index + 1 < board.stages.len();
        if (board.stages[stage_index].pause_gate || !board.auto_flow) && next_exists {
            board.stages[stage_index].status = "awaiting_gate".into();
            board.status = "paused".into();
            board.pause_reason = format!("阶段「{stage_title}」已完成，等待确认放行进入下一阶段");
            board.push_event(
                "stage_awaiting_gate",
                board.pause_reason.clone(),
                stage_id,
                "",
            );
            board.queue_orchestrator_note(format!(
                "[看板阶段门禁] 阶段「{stage_title}」已合并完成，等待复核放行。交接简报：\n{}\n复核后可用 oint_tools {{\"op\":\"call\",\"tool\":\"oint_kanban\",\"input\":{{\"action\":\"set_handoff\",\"stageId\":\"{}\",\"handoffBrief\":\"...\",\"resume\":true}}}} 放行下一阶段，或等待用户确认。",
                board.stages[stage_index].handoff_brief,
                board.stages[stage_index].id
            ));
            return Ok(());
        }

        // Step D: Auto-flow -> mark stage completed & activate next stage (or complete board!)
        board.stages[stage_index].status = "completed".into();
        let handoff = board.stages[stage_index].handoff_brief.clone();
        if next_exists {
            board.stages[stage_index + 1].status = "active".into();
            let next_id = board.stages[stage_index + 1].id.clone();
            let next_title = board.stages[stage_index + 1].title.clone();
            board.push_event(
                "stage_advanced",
                format!("阶段「{stage_title}」完成，自动流转至阶段「{next_title}」"),
                next_id,
                "",
            );
            board.queue_orchestrator_note(format!(
                "[看板自动流转] 阶段「{stage_title}」已全部完成并合并，已自动启动下一阶段「{next_title}」。阶段交接简报：\n{handoff}"
            ));
        } else {
            board.status = "completed".into();
            board.pause_reason.clear();
            board.push_event(
                "board_completed",
                "所有阶段均已完成，可在看板顶部检查最终 Diff 并合并回主分支",
                stage_id,
                "",
            );
            board.queue_orchestrator_note(format!(
                "[看板全部完成] 看板「{}」的所有阶段已执行完毕！最后阶段交接简报：\n{}\n请为用户输出一份简洁的最终交付总结，并提醒用户可以在看板顶部查看最终 Diff 并一键合并回基线分支。",
                board.title, handoff
            ));
        }
        Ok(())
    }
}

pub(super) fn summarize_text(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_owned();
    }
    let prefix: String = trimmed.chars().take(max_chars).collect();
    format!("{prefix}…")
}
