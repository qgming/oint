use super::*;
use crate::project_board_dto::BoardNoticeView;
use oint_core::{
    BackendId, BoardTask, BoardTaskRunPatch, BoardTaskWorkspace, OwnedSessionBinding,
    OwnedSessionSpec, ProjectBoard, ProjectBoardAction as Action, ProjectBoardTaskPatch,
    ProjectBoardTaskSpec, Session,
};
use oint_git::project_task::{self, TaskMerge, TaskWorkspace};
use serde::{Deserialize, Serialize};

fn find_task<'board>(board: &'board ProjectBoard, id: &str) -> Result<&'board BoardTask, String> {
    board
        .tasks
        .iter()
        .find(|task| task.id == id)
        .ok_or_else(|| "任务不存在".into())
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum MergeResolution {
    Pending,
    Attempted,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceRecord {
    #[serde(flatten)]
    workspace: TaskWorkspace,
    command_id: Option<String>,
    status_revision: Option<i64>,
    merge_resolution: Option<MergeResolution>,
}

fn workspace_record(task: &BoardTask) -> Result<WorkspaceRecord, String> {
    let record: WorkspaceRecord =
        serde_json::from_str(&task.workspace_json).map_err(|_| "任务工作区不存在或记录无效")?;
    let workspace = &record.workspace;
    if workspace.handle.cwd != task.worktree_path || workspace.target_branch != task.target_branch {
        return Err("任务工作区与绑定记录不匹配".into());
    }
    Ok(record)
}

fn workspace(task: &BoardTask) -> Result<TaskWorkspace, String> {
    Ok(workspace_record(task)?.workspace)
}

fn pending_resolution(task: &BoardTask) -> bool {
    workspace_record(task)
        .is_ok_and(|record| record.merge_resolution == Some(MergeResolution::Pending))
}

fn workspace_patch<'a>(workspace: &'a TaskWorkspace, json: &'a str) -> BoardTaskWorkspace<'a> {
    BoardTaskWorkspace {
        json,
        path: &workspace.handle.cwd,
        target_branch: &workspace.target_branch,
    }
}

fn run_patch<'data>(status: &'data str, message: &'data str) -> BoardTaskRunPatch<'data> {
    BoardTaskRunPatch {
        run_status: status,
        run_message: message,
        workspace: None,
        merged_commit: None,
        move_to_status: None,
        expected_status_revision: None,
    }
}

fn notice(status: &str, last: Option<&str>) -> Option<String> {
    let value = match (status, last) {
        ("awaitingApproval", _) => "awaitingApproval",
        ("interrupted", _) => "interrupted",
        ("idle", Some("completed")) => "delivered",
        ("idle", Some("failed")) => "failed",
        _ => return None,
    };
    Some(value.into())
}

impl Actor {
    pub(super) fn owned_session_view(
        &self,
        mut view: SessionView,
        binding: &OwnedSessionBinding,
    ) -> SessionView {
        view.owner_kind = Some(binding.role.into());
        view.owner_id = Some(binding.owner_id.clone());
        view.notice = notice(&view.status, self.last.get(&view.id).map(String::as_str));
        view
    }

    pub(super) fn session_view(&self, session: Session) -> Result<SessionView, String> {
        let mut view = SessionView::from(session);
        if let Some(binding) = self
            .store
            .owned_session_bindings()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|binding| binding.session_id == view.id)
        {
            view = self.owned_session_view(view, &binding);
        }
        let root = self.groups.root_of(&view.id);
        if root != view.id {
            view.collaboration_root_id = Some(root);
        }
        Ok(view)
    }

    pub(super) fn get_session(&self, session: &str) -> Result<Option<SessionView>, String> {
        self.store
            .get_session(session)
            .map_err(|error| error.to_string())?
            .map(|value| self.session_view(value))
            .transpose()
    }

    pub(super) fn board_notices(
        &self,
        sessions: &[SessionView],
    ) -> Result<Vec<BoardNoticeView>, String> {
        let mut notices: Vec<_> = self
            .store
            .project_board_tasks_with_status(&[
                "awaitingApproval",
                "delivered",
                "failed",
                "interrupted",
                "waitingMerge",
                "mergeConflict",
            ])
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|(project_id, task)| BoardNoticeView {
                project_id,
                task_id: task.id,
                session_id: task.session_id,
                notice: task.run_status,
            })
            .collect();
        for session in sessions {
            if session.owner_kind.as_deref() == Some("board")
                && !session.archived
                && let Some(notice) = session.notice.clone()
            {
                notices.push(BoardNoticeView {
                    project_id: session.project_id.clone(),
                    task_id: String::new(),
                    session_id: Some(session.id.clone()),
                    notice,
                });
            }
        }
        Ok(notices)
    }

    fn session_spec(
        &self,
        project: &str,
        title: &str,
        parent: Option<&str>,
        agent: &str,
    ) -> Result<OwnedSessionSpec, String> {
        let parent = parent
            .map(|id| {
                self.store
                    .get_session(id)
                    .map_err(|error| error.to_string())?
                    .ok_or("父会话不存在".to_owned())
            })
            .transpose()?;
        let settings = self
            .store
            .agent_settings()
            .map_err(|error| error.to_string())?;
        let backend = if !agent.is_empty() {
            BackendId::parse(agent).map_err(|error| error.to_string())?
        } else if let Some(current) = &parent {
            current.backend
        } else {
            self.catalog
                .as_ref()
                .and_then(|catalog| select_session_backend(catalog).ok())
                .map_or(settings.default_backend, |(backend, _)| backend)
        };
        let defaults = self.catalog.as_ref().and_then(|catalog| {
            catalog
                .backends
                .iter()
                .find(|item| item.id == backend.as_str())
        });
        let inherited = parent.as_ref().filter(|session| session.backend == backend);
        Ok(OwnedSessionSpec {
            id: Workbench::collaboration_id(),
            project_id: project.into(),
            title: title.into(),
            backend,
            model: inherited
                .map(|session| &session.model)
                .or_else(|| defaults.map(|item| &item.default_model))
                .cloned()
                .unwrap_or_default(),
            reasoning_effort: inherited
                .map(|session| &session.reasoning_effort)
                .or_else(|| defaults.map(|item| &item.default_reasoning_effort))
                .cloned()
                .unwrap_or_default(),
            permission_mode: parent.map_or(settings.default_permission_mode, |session| {
                session.permission_mode
            }),
        })
    }

    pub(super) fn open_side_conversation(&mut self, parent: &str) -> Result<SessionView, String> {
        let current = self.get_session(parent)?.ok_or("主会话不存在")?;
        if current.archived
            || current.owner_kind.is_some()
            || current.collaboration_root_id.is_some()
        {
            return Err("仅可为未归档的普通主会话打开侧边会话".into());
        }
        if let Some(id) = self
            .store
            .side_session_for(parent)
            .map_err(|error| error.to_string())?
        {
            return self
                .get_session(&id)?
                .ok_or_else(|| "侧边会话不存在".into());
        }
        let spec = self.session_spec(&current.project_id, "侧边会话", Some(parent), "")?;
        let session = self
            .store
            .create_side_session(parent, &spec)
            .map_err(|error| error.to_string())?;
        self.changed();
        self.session_view(session)
    }

    pub(super) fn project_board(&self, project: &str) -> Result<ProjectBoard, String> {
        let board = self
            .store
            .project_board(project)
            .map_err(|error| error.to_string())?;
        if !board.lanes.is_empty() {
            return Ok(board);
        }
        let board = self
            .store
            .ensure_project_board(project)
            .map_err(|error| error.to_string())?;
        self.project_board_changed(project);
        Ok(board)
    }

    pub(super) fn open_board_conversation(
        &mut self,
        project: &str,
        task_id: Option<&str>,
    ) -> Result<SessionView, String> {
        let board = self.project_board(project)?;
        let task = task_id.map(|id| find_task(&board, id)).transpose()?;
        let existing = match task {
            Some(task) => task.session_id.as_deref(),
            None => board.session_id.as_deref(),
        };
        if let Some(id) = existing {
            return self.get_session(id)?.ok_or_else(|| "看板会话不存在".into());
        }
        let spec = if let Some(task) = task {
            let spec = self.session_spec(
                project,
                &task.title,
                board.session_id.as_deref(),
                &task.agent,
            )?;
            self.store
                .create_project_board_task_session(project, &task.id, &spec)
                .map_err(|error| error.to_string())?;
            spec
        } else {
            let spec = self.session_spec(project, "看板会话", None, "")?;
            self.store
                .create_project_board_session(&spec)
                .map_err(|error| error.to_string())?;
            spec
        };
        self.changed();
        self.project_board_changed(project);
        self.get_session(&spec.id)?
            .ok_or_else(|| "会话创建失败".into())
    }

    fn task(&self, project: &str, id: &str) -> Result<BoardTask, String> {
        self.store
            .project_board(project)
            .map_err(|error| error.to_string())?
            .tasks
            .into_iter()
            .find(|task| task.id == id)
            .ok_or_else(|| "任务不存在".into())
    }

    pub(super) fn task_workspace(
        &self,
        project: &str,
        id: &str,
    ) -> Result<(PathBuf, PathBuf, TaskWorkspace), String> {
        let task = self.task(project, id)?;
        if matches!(task.run_status.as_str(), "merged" | "merging") {
            return Err("任务正在合并或已合并".into());
        }
        let root = self
            .store
            .project_path(project)
            .map_err(|error| error.to_string())?;
        Ok((root, self.store.data_dir().to_owned(), workspace(&task)?))
    }

    pub(super) fn task_session_cwd(&self, session: &str) -> Result<Option<PathBuf>, String> {
        let Some((project, id)) = self
            .store
            .project_board_task_for_session(session)
            .map_err(|error| error.to_string())?
        else {
            return Ok(None);
        };
        let task = self.task(&project, &id)?;
        if matches!(task.run_status.as_str(), "merged" | "merging") {
            return Err("任务正在合并或已合并".into());
        }
        Ok(Some(PathBuf::from(workspace(&task)?.handle.cwd)))
    }

    fn patch_run(
        &self,
        project: &str,
        id: &str,
        patch: BoardTaskRunPatch<'_>,
    ) -> Result<(), String> {
        self.store
            .update_project_board_task_run(project, id, patch)
            .map_err(|error| error.to_string())?;
        self.project_board_changed(project);
        Ok(())
    }

    fn patch_workspace_run(
        &self,
        project: &str,
        id: &str,
        record: &WorkspaceRecord,
        patch: BoardTaskRunPatch<'_>,
    ) -> Result<(), String> {
        let json = serde_json::to_string(record).map_err(|error| error.to_string())?;
        self.patch_run(
            project,
            id,
            BoardTaskRunPatch {
                workspace: Some(workspace_patch(&record.workspace, &json)),
                ..patch
            },
        )
    }

    fn task_busy(&self, task: &BoardTask) -> bool {
        task.session_id.as_ref().is_some_and(|session| {
            self.attachment_starts.contains_key(session)
                || self
                    .connections
                    .get(session)
                    .is_some_and(|connection| connection.turn.is_some())
        })
    }

    pub(super) fn dispose_owned_session(&mut self, session: &str) -> Result<(), String> {
        self.fail_attachment_start(session, "关联会话已停止");
        self.wake_session_tools(session, "cancelled");
        if let Some(connection) = self.connections.get_mut(session) {
            connection
                .process
                .dispose()
                .map_err(|error| error.to_string())?;
            if let Some(turn) = &connection.turn {
                self.store
                    .finish_turn(turn, TurnStatus::Cancelled)
                    .map_err(|error| error.to_string())?;
            }
        }
        self.connections.remove(session);
        Ok(())
    }

    fn task_stopped(&self, project: &str, task: &BoardTask) -> Result<(), String> {
        let record = workspace_record(task).ok();
        let revision = record.as_ref().and_then(|record| record.status_revision);
        let patch = if record.is_some_and(|record| record.merge_resolution.is_some())
            && task.run_status != "queued"
        {
            merge_conflict(revision, "冲突处理已停止，请检查任务工作区后重试合并")
        } else {
            ended(task, revision, "stopped", "任务已停止")
        };
        self.patch_run(project, &task.id, patch)
    }

    fn stop_task(&mut self, project: &str, task: &BoardTask) -> Result<(), String> {
        let waiting_for_agent = task.run_status == "merging" && pending_resolution(task);
        if !waiting_for_agent
            && !matches!(
                task.run_status.as_str(),
                "queued" | "running" | "awaitingApproval"
            )
        {
            return Err("任务未在运行".into());
        }
        if let Some(session) = &task.session_id {
            self.fail_attachment_start(session, "任务已停止");
            if let Some(turn) = self
                .connections
                .get(session)
                .and_then(|connection| connection.turn.clone())
            {
                self.cancel_collaboration(session)?;
                return self.cancel(session, &turn).map(|_| ());
            }
            self.cancel_collaboration(session)?;
        }
        self.task_stopped(project, task)
    }

    fn cleanup_merged_task(&self, project: &str, id: &str) -> Result<(), String> {
        let task = self.task(project, id)?;
        if task.workspace_json.is_empty() {
            return Ok(());
        }
        match workspace(&task)
            .and_then(|record| project_task::remove(self.store.data_dir(), &record, false))
        {
            Ok(()) => self.patch_run(
                project,
                id,
                BoardTaskRunPatch {
                    workspace: Some(BoardTaskWorkspace {
                        json: "",
                        path: "",
                        target_branch: &task.target_branch,
                    }),
                    ..run_patch("merged", "任务已合并至项目分支，任务工作区已清理")
                },
            ),
            Err(error) => self.patch_run(
                project,
                id,
                run_patch("merged", &format!("任务已合并，工作区清理失败：{error}")),
            ),
        }
    }

    pub(super) fn project_tasks_for_removal(
        &self,
        project: &str,
    ) -> Result<Vec<BoardTask>, String> {
        let board = self
            .store
            .project_board(project)
            .map_err(|error| error.to_string())?;
        if board.tasks.iter().any(|task| task.run_status == "merging") {
            return Err("请等待任务合并结束后再删除项目".into());
        }
        let tasks = board
            .tasks
            .into_iter()
            .filter(|task| !task.workspace_json.is_empty())
            .collect::<Vec<_>>();
        for task in &tasks {
            project_task::check_removable(self.store.data_dir(), &workspace(task)?, false)
                .map_err(|error| format!("任务 #{}「{}」：{error}", task.number, task.title))?;
        }
        Ok(tasks)
    }

    pub(super) fn cleanup_project_task_workspaces(
        &mut self,
        project: &str,
        tasks: &[BoardTask],
    ) -> Result<(), String> {
        for task in tasks {
            if let Some(session) = &task.session_id {
                self.dispose_owned_session(session)?;
            }
            project_task::remove(self.store.data_dir(), &workspace(task)?, false)?;
            self.patch_run(
                project,
                &task.id,
                BoardTaskRunPatch {
                    workspace: Some(BoardTaskWorkspace {
                        json: "",
                        path: "",
                        target_branch: &task.target_branch,
                    }),
                    ..run_patch(&task.run_status, &task.run_message)
                },
            )?;
        }
        Ok(())
    }

    pub(super) fn project_board_action(
        &mut self,
        project: &str,
        action: BoardAction,
    ) -> Result<ProjectBoard, String> {
        let new_id = Workbench::collaboration_id();
        let mut deleted = None;
        let default_agent;
        let update = match &action {
            BoardAction::CreateTask {
                title,
                description,
                status_id,
                priority,
                agent,
                deadline,
                tags,
            } => Some(Action::CreateTask(ProjectBoardTaskSpec {
                id: &new_id,
                title,
                description: description.as_deref().unwrap_or_default(),
                status_id: status_id.as_deref().unwrap_or("backlog"),
                priority: priority.as_deref().unwrap_or("none"),
                agent: if let Some(agent) = agent.as_deref() {
                    Some(agent)
                } else {
                    let board = self.project_board(project)?;
                    default_agent = self
                        .session_spec(project, title, board.session_id.as_deref(), "")?
                        .backend;
                    Some(default_agent.as_str())
                },
                deadline: deadline.as_deref().unwrap_or_default(),
                tags: tags.as_deref().unwrap_or_default(),
            })),
            BoardAction::UpdateTask {
                task_id,
                title,
                description,
                status_id,
                priority,
                agent,
                deadline,
                tags,
            } => Some(Action::UpdateTask {
                id: task_id,
                patch: ProjectBoardTaskPatch {
                    title: title.as_deref(),
                    description: description.as_deref(),
                    status_id: status_id.as_deref(),
                    priority: priority.as_deref(),
                    agent: agent.as_deref(),
                    deadline: deadline.as_deref(),
                    tags: tags.as_deref(),
                },
            }),
            BoardAction::MoveTask {
                task_id,
                status_id,
                before_task_id,
            } => Some(Action::MoveTask {
                id: task_id,
                status_id,
                before_task_id: before_task_id.as_deref(),
            }),
            BoardAction::DeleteTask { confirmed, .. }
            | BoardAction::DeleteStatus { confirmed, .. }
                if *confirmed != Some(true) =>
            {
                return Err("删除前请先确认".into());
            }
            BoardAction::DeleteTask { task_id, .. } => {
                let task = self.task(project, task_id)?;
                let waiting_for_agent = task.run_status == "merging" && pending_resolution(&task);
                if task.run_status == "merging" && !waiting_for_agent {
                    return Err("请等待任务合并结束后再删除".into());
                }
                let worktree = (!task.workspace_json.is_empty())
                    .then(|| workspace(&task))
                    .transpose()?;
                if let Some(worktree) = &worktree {
                    project_task::check_removable(self.store.data_dir(), worktree, true)?;
                }
                if let Some(id) = &task.session_id {
                    self.cancel_collaboration(id)?;
                    self.dispose_owned_session(id)?;
                    self.cleanup_collaboration_workspaces(std::slice::from_ref(id))?;
                }
                if waiting_for_agent
                    || matches!(
                        task.run_status.as_str(),
                        "queued" | "running" | "awaitingApproval"
                    )
                {
                    self.task_stopped(project, &task)?;
                }
                if let Some(worktree) = &worktree {
                    project_task::remove(self.store.data_dir(), worktree, true)?;
                }
                deleted = task.session_id;
                Some(Action::DeleteTask { id: task_id })
            }
            BoardAction::AddStatus {
                title,
                color,
                auto_start,
            } => Some(Action::AddStatus {
                id: &new_id,
                title,
                color: color.as_deref().unwrap_or("#8b8f97"),
                auto_start: auto_start.unwrap_or(false),
            }),
            BoardAction::UpdateStatus {
                status_id,
                title,
                color,
                hidden,
                auto_start,
                position,
            } => Some(Action::UpdateStatus {
                id: status_id,
                title: title.as_deref(),
                color: color.as_deref(),
                hidden: *hidden,
                auto_start: *auto_start,
                position: *position,
            }),
            BoardAction::DeleteStatus {
                status_id,
                move_to_status_id,
                ..
            } => Some(Action::DeleteStatus {
                id: status_id,
                move_to_status_id: move_to_status_id.as_deref(),
            }),
            BoardAction::RunTask { task_id } => {
                let task = self.task(project, task_id)?;
                if task.agent.is_empty() {
                    return Err("请先为任务指定 Agent".into());
                }
                if self.task_busy(&task)
                    || matches!(task.status_id.as_str(), "completed" | "cancelled")
                    || !matches!(
                        task.run_status.as_str(),
                        "idle" | "failed" | "interrupted" | "stopped"
                    )
                {
                    return Err("当前任务不能启动".into());
                }
                self.patch_run(project, task_id, run_patch("queued", "等待启动任务"))?;
                None
            }
            BoardAction::StopTask { task_id } => {
                self.stop_task(project, &self.task(project, task_id)?)?;
                None
            }
            BoardAction::CompleteTask { task_id } => {
                let task = self.task(project, task_id)?;
                if self.task_busy(&task)
                    || matches!(
                        task.run_status.as_str(),
                        "queued" | "running" | "awaitingApproval" | "merging"
                    )
                {
                    return Err("请等待任务运行结束，或停止任务后再完成".into());
                }
                if let Some(session) = &task.session_id {
                    self.dispose_owned_session(session)?;
                }
                if task.workspace_json.is_empty() || task.run_status == "merged" {
                    self.patch_run(
                        project,
                        task_id,
                        BoardTaskRunPatch {
                            move_to_status: Some("completed"),
                            ..run_patch(
                                "merged",
                                if task.merged_commit.is_empty() {
                                    "任务已完成，无需合并"
                                } else {
                                    "任务已合并至项目分支"
                                },
                            )
                        },
                    )?;
                    self.cleanup_merged_task(project, task_id)?;
                } else {
                    let mut record = workspace_record(&task)?;
                    record.status_revision = Some(task.status_revision);
                    if record.merge_resolution == Some(MergeResolution::Pending) {
                        record.merge_resolution = Some(MergeResolution::Attempted);
                    }
                    self.patch_workspace_run(
                        project,
                        task_id,
                        &record,
                        run_patch("merging", "正在合并任务工作区"),
                    )?;
                }
                None
            }
            BoardAction::ReportProgress { task_id, message } => {
                if message.trim().is_empty() {
                    return Err("进展内容不能为空".into());
                }
                self.store
                    .append_project_board_task_activity(project, task_id, "progress", message)
                    .map_err(|error| error.to_string())?;
                self.project_board_changed(project);
                None
            }
            BoardAction::GetBoard {}
            | BoardAction::GetTask { .. }
            | BoardAction::ListTasks { .. } => {
                return Err("请使用看板读取接口".into());
            }
        };
        let Some(update) = update else {
            return self.project_board(project);
        };
        let board = self
            .store
            .project_board_action(project, update)
            .map_err(|error| error.to_string())?;
        if let Some(id) = deleted {
            self.groups.remove(&id);
            self.last.remove(&id);
            self.failures.remove(&id);
            self.telemetry.remove(&id);
        }
        self.project_board_changed(project);
        Ok(board)
    }
}

impl Actor {
    pub(super) fn recover_project_board_runs(&self) -> Result<(), String> {
        let pending = self
            .store
            .project_board_tasks_with_status(&["running", "awaitingApproval", "merging"])
            .map_err(|error| error.to_string())?;
        for (project, task) in pending {
            let record = workspace_record(&task).ok();
            let revision = record.as_ref().and_then(|record| record.status_revision);
            let resolution = record.as_ref().and_then(|record| record.merge_resolution);
            let patch = if resolution == Some(MergeResolution::Pending)
                || resolution == Some(MergeResolution::Attempted) && task.run_status != "merging"
            {
                merge_conflict(revision, "冲突处理已中断，请检查任务工作区后重试合并")
            } else if task.run_status == "merging" {
                run_patch("waitingMerge", "上次合并被中断，请检查项目分支后重试")
            } else {
                let command = record
                    .as_ref()
                    .and_then(|record| record.command_id.as_deref());
                let turn = task
                    .session_id
                    .as_deref()
                    .map(|id| self.store.latest_turn_for_session(id))
                    .transpose()
                    .map_err(|error| error.to_string())?
                    .flatten()
                    .filter(|turn| Some(turn.command_id.as_str()) == command);
                match turn.map(|turn| turn.status) {
                    Some(TurnStatus::Completed) => delivered(revision),
                    Some(TurnStatus::Cancelled) => ended(&task, revision, "stopped", "任务已停止"),
                    Some(TurnStatus::Failed) => {
                        ended(&task, revision, "failed", "上次执行失败，请检查任务会话")
                    }
                    _ => ended(
                        &task,
                        revision,
                        "interrupted",
                        "工作台重启，任务已中断，请检查工作区后重试",
                    ),
                }
            };
            self.patch_run(&project, &task.id, patch)?;
        }
        Ok(())
    }

    fn assigned_task_session(&mut self, project: &str, task: &BoardTask) -> Result<String, String> {
        let session = self.open_board_conversation(project, Some(&task.id))?;
        if !task.agent.is_empty() && session.backend != task.agent {
            let config = self.session_spec(project, &task.title, Some(&session.id), &task.agent)?;
            self.store
                .configure_session_with_effort(
                    &session.id,
                    &task.agent,
                    &config.model,
                    &session.permission_mode,
                    &config.reasoning_effort,
                )
                .map_err(|error| error.to_string())?;
            self.project_board_changed(project);
        }
        Ok(session.id)
    }

    fn run_task(
        &mut self,
        project: &str,
        task: &BoardTask,
        command: &str,
    ) -> Result<String, String> {
        let session = self.assigned_task_session(project, task)?;
        let prompt = format!(
            "[Oint 任务 #{}] {}\n\n{}\n\n在当前任务工作区内执行并验证。用户明确指定的其他目录可按会话权限访问，目录外的改动需要单独说明。完成后说明改动和验证结果，等待用户评审。不要合并至项目分支。",
            task.number, task.title, task.description,
        );
        self.submit_text(&session, command, &prompt, Default::default())?;
        Ok(session)
    }
}

fn delivered(revision: Option<i64>) -> BoardTaskRunPatch<'static> {
    BoardTaskRunPatch {
        move_to_status: revision.map(|_| "review"),
        expected_status_revision: revision,
        ..run_patch("delivered", "任务已交付，等待评审")
    }
}

fn ended<'a>(
    task: &BoardTask,
    revision: Option<i64>,
    status: &'a str,
    message: &'a str,
) -> BoardTaskRunPatch<'a> {
    BoardTaskRunPatch {
        move_to_status: (revision.is_some() && task.status_id == "inProgress").then_some("todo"),
        expected_status_revision: revision,
        ..run_patch(status, message)
    }
}

fn merge_conflict(revision: Option<i64>, message: &str) -> BoardTaskRunPatch<'_> {
    BoardTaskRunPatch {
        move_to_status: revision.map(|_| "blocked"),
        expected_status_revision: revision,
        ..run_patch("mergeConflict", message)
    }
}

struct RunningTask {
    project: String,
    id: String,
    command_id: String,
    revision: Option<i64>,
    approval: bool,
    resolving_merge: bool,
}

enum JobResult {
    Ready {
        workspace: TaskWorkspace,
        created: bool,
    },
    Integrated(TaskMerge),
}

fn prepare(root: &Path, data: &Path, task: &BoardTask) -> Result<JobResult, String> {
    if task.run_status == "merging" {
        let workspace = workspace(task)?;
        return project_task::integrate(root, data, &workspace, &task.title, true)
            .map(JobResult::Integrated);
    }
    let created = task.workspace_json.is_empty();
    let workspace = if !created {
        let existing = workspace(task)?;
        project_task::verified_cwd(root, data, &existing)?;
        existing
    } else if task.target_branch.is_empty() {
        project_task::create(root, data, &task.id)?
    } else {
        project_task::create_on_branch(root, data, &task.id, &task.target_branch)?
    };
    Ok(JobResult::Ready { workspace, created })
}

struct BoardJob {
    project: String,
    id: String,
    revision: i64,
    merging: bool,
    message: Option<Command>,
    worker: thread::JoinHandle<Result<JobResult, String>>,
}

fn reject(message: Option<Command>, error: &str) {
    if let Some(Command::Start { reply, .. }) = message {
        let _ = reply.send(Err(error.into()));
    }
}

#[derive(Default)]
pub(super) struct BoardJobs {
    pending: Option<BoardJob>,
    running: HashMap<String, RunningTask>,
    scanned: Option<(u32, u32, usize, usize)>,
}

impl BoardJobs {
    pub(super) fn busy(&self) -> bool {
        self.pending.is_some() || !self.running.is_empty()
    }

    pub(super) fn handle(&mut self, actor: &mut Actor, command: Command) {
        if let Command::Start {
            session,
            command: id,
            text,
            attachments,
            ..
        } = &command
        {
            let task = actor.store.project_board_task_for_session(session);
            match task {
                Ok(Some((project, task_id))) => {
                    let result = (|| {
                        if actor
                            .store
                            .replay_turn(session, id, text, attachments)
                            .map_err(|error| error.to_string())?
                            .is_some()
                        {
                            return Ok(None);
                        }
                        let task = actor.task(&project, &task_id)?;
                        if matches!(task.status_id.as_str(), "completed" | "cancelled") {
                            return Err("请先重新打开任务，再发送新消息".to_string());
                        }
                        if actor.task_busy(&task)
                            || matches!(
                                task.run_status.as_str(),
                                "queued" | "running" | "awaitingApproval" | "merged" | "merging"
                            )
                        {
                            return Err("任务正在执行或已经合并，无法发送新消息".to_string());
                        }
                        if self.pending.is_some() {
                            return Err("正在准备任务工作区，请稍后重试".to_string());
                        }
                        if task.workspace_json.is_empty() {
                            actor.patch_run(
                                &project,
                                &task_id,
                                run_patch("running", "准备任务工作区"),
                            )?;
                        } else {
                            let mut record = workspace_record(&task)?;
                            record.command_id = Some(id.clone());
                            record.status_revision = Some(task.status_revision);
                            record.merge_resolution = None;
                            actor.patch_workspace_run(
                                &project,
                                &task_id,
                                &record,
                                run_patch("running", "准备任务工作区"),
                            )?;
                        }
                        Ok(Some(task))
                    })();
                    match result {
                        Ok(Some(task)) => self.start(actor, project, task, Some(command)),
                        Ok(None) => actor.handle(command),
                        Err(error) => reject(Some(command), &error),
                    }
                    return;
                }
                Err(error) => return reject(Some(command), &error.to_string()),
                Ok(None) => {}
            }
        }
        if let Command::RemoveProject { project, .. } = &command
            && self
                .pending
                .as_ref()
                .is_some_and(|job| job.project == *project)
        {
            if let Command::RemoveProject { reply, .. } = command {
                let _ = reply.send(Err("项目仍在处理任务工作区".into()));
            }
            return;
        }
        actor.handle(command);
    }

    fn start(
        &mut self,
        actor: &mut Actor,
        project: String,
        task: BoardTask,
        message: Option<Command>,
    ) {
        let data = actor.store.data_dir().to_path_buf();
        let wake = actor.wake.clone();
        let id = task.id.clone();
        let revision = task.status_revision;
        let merging = task.run_status == "merging";
        let worker = actor
            .store
            .project_path(&project)
            .map_err(|error| error.to_string())
            .and_then(|root| {
                thread::Builder::new()
                    .name("oint-project-task".into())
                    .spawn(move || {
                        let result = prepare(&root, &data, &task);
                        wake.wake();
                        result
                    })
                    .map_err(|error| error.to_string())
            });
        match worker {
            Ok(worker) => {
                self.pending = Some(BoardJob {
                    project,
                    id,
                    revision,
                    merging,
                    message,
                    worker,
                })
            }
            Err(error) => {
                reject(message, &error);
                if let Err(error) = actor.patch_run(
                    &project,
                    &id,
                    run_patch(if merging { "waitingMerge" } else { "failed" }, &error),
                ) {
                    actor.error = Some(error);
                    actor.changed();
                }
            }
        }
    }

    fn sync_turns(&mut self, actor: &Actor) -> Result<(), String> {
        let mut finished = Vec::new();
        for (session, run) in &mut self.running {
            if actor.attachment_starts.contains_key(session) {
                continue;
            }
            let connection = actor.connections.get(session);
            let active = connection.is_some_and(|connection| connection.turn.is_some());
            let approval = connection.is_some_and(|connection| !connection.approvals.is_empty());
            if active && run.approval == approval {
                continue;
            }
            if !active {
                finished.push(session.clone());
            }
            if actor
                .store
                .project_board_task_for_session(session)
                .map_err(|error| error.to_string())?
                .is_none()
            {
                continue;
            }
            let task = actor.task(&run.project, &run.id)?;
            if !run.resolving_merge
                && !matches!(task.run_status.as_str(), "running" | "awaitingApproval")
            {
                continue;
            }
            let patch = if active {
                run.approval = approval;
                if approval {
                    run_patch("awaitingApproval", "任务需要审批")
                } else {
                    run_patch("running", "任务正在执行")
                }
            } else {
                let failure = actor.failures.get(session).map(String::as_str);
                let turn = actor
                    .store
                    .latest_turn_for_session(session)
                    .map_err(|error| error.to_string())?
                    .filter(|turn| turn.command_id == run.command_id);
                if run.resolving_merge
                    && turn
                        .as_ref()
                        .is_some_and(|turn| turn.status == TurnStatus::Completed)
                {
                    let mut record = workspace_record(&task)?;
                    record.merge_resolution = Some(MergeResolution::Attempted);
                    actor.patch_workspace_run(
                        &run.project,
                        &run.id,
                        &record,
                        run_patch("merging", "冲突处理完成，正在重试合并"),
                    )?;
                    continue;
                }
                if run.resolving_merge {
                    merge_conflict(
                        run.revision,
                        failure.unwrap_or("冲突处理未完成，请检查任务工作区后重试合并"),
                    )
                } else {
                    match turn.map(|turn| turn.status) {
                        Some(TurnStatus::Completed) => delivered(run.revision),
                        Some(TurnStatus::Cancelled) => {
                            ended(&task, run.revision, "stopped", "任务已停止")
                        }
                        Some(TurnStatus::Interrupted) => ended(
                            &task,
                            run.revision,
                            "interrupted",
                            failure.unwrap_or("任务已中断"),
                        ),
                        Some(TurnStatus::Failed) => ended(
                            &task,
                            run.revision,
                            "failed",
                            failure.unwrap_or("任务执行失败，请检查任务会话"),
                        ),
                        _ => ended(
                            &task,
                            run.revision,
                            "failed",
                            failure.unwrap_or("任务执行失败，请检查任务会话"),
                        ),
                    }
                }
            };
            actor.patch_run(&run.project, &run.id, patch)?;
        }
        for session in finished {
            self.running.remove(&session);
        }
        Ok(())
    }

    pub(super) fn pump(&mut self, actor: &mut Actor) -> Result<(), String> {
        self.sync_turns(actor)?;
        if let Some(job) = &self.pending {
            if !job.worker.is_finished() {
                return Ok(());
            }
            self.settle(actor, false)?;
        }
        let active = actor
            .connections
            .values()
            .filter(|connection| connection.turn.is_some())
            .count();
        let board_stamp = {
            let stamp = actor.changes.borrow();
            (
                stamp.project_board_overflow_sequence,
                stamp
                    .project_board_sequences
                    .last()
                    .map(|entry| entry.sequence)
                    .unwrap_or_default(),
            )
        };
        let sequence = (
            board_stamp.0,
            board_stamp.1,
            active,
            actor.attachment_starts.len(),
        );
        if self.scanned == Some(sequence) {
            return Ok(());
        }
        let tasks = actor
            .store
            .project_board_tasks_with_status(&["merging", "queued"])
            .map_err(|error| error.to_string())?;
        let saturated = active >= MAX_CONNECTIONS;
        if let Some((project, task)) = tasks.into_iter().find(|(_, task)| {
            task.run_status == "merging" || (!saturated && !actor.task_busy(task))
        }) {
            if task.run_status == "merging" && pending_resolution(&task) {
                self.start_merge_resolution(actor, project, task)?;
            } else {
                self.start(actor, project, task, None);
            }
        } else {
            self.scanned = Some(sequence);
        }
        Ok(())
    }

    pub(super) fn finish(&mut self, actor: &mut Actor) -> Result<(), String> {
        self.settle(actor, true)
    }

    fn start_merge_resolution(
        &mut self,
        actor: &mut Actor,
        project: String,
        task: BoardTask,
    ) -> Result<(), String> {
        let mut record = workspace_record(&task)?;
        let command_id = Workbench::collaboration_id();
        record.status_revision = Some(task.status_revision);
        record.command_id = Some(command_id.clone());
        record.merge_resolution = Some(MergeResolution::Attempted);
        actor.patch_workspace_run(
            &project,
            &task.id,
            &record,
            run_patch("running", "Agent 正在处理合并冲突"),
        )?;
        let prompt = format!(
            "[Oint task #{}] {}. Resolve the Git merge conflicts in the current task worktree, stage the resolution, and verify it. Do not modify the project working directory.",
            task.number, task.title
        );
        let start = actor
            .assigned_task_session(&project, &task)
            .and_then(|session| {
                actor.submit_text(&session, &command_id, &prompt, Default::default())?;
                Ok(session)
            });
        let session = match start {
            Ok(session) => session,
            Err(error) => {
                return actor.patch_run(
                    &project,
                    &task.id,
                    merge_conflict(
                        record.status_revision,
                        &format!("无法启动冲突处理：{error}"),
                    ),
                );
            }
        };
        self.running.insert(
            session,
            RunningTask {
                project,
                id: task.id,
                command_id,
                revision: record.status_revision,
                approval: false,
                resolving_merge: true,
            },
        );
        Ok(())
    }

    fn settle(&mut self, actor: &mut Actor, shutdown: bool) -> Result<(), String> {
        let Some(job) = self.pending.take() else {
            return Ok(());
        };
        let BoardJob {
            project,
            id,
            revision,
            merging,
            message,
            worker,
        } = job;
        let result = worker
            .join()
            .unwrap_or_else(|_| Err("任务工作区线程异常终止".into()));
        let task = actor.task(&project, &id);
        let expected = if merging {
            "merging"
        } else if message.is_some() {
            "running"
        } else {
            "queued"
        };
        if !task.as_ref().is_ok_and(|task| task.run_status == expected) {
            reject(message, "任务已停止或移除");
            if let Ok(JobResult::Ready {
                workspace,
                created: true,
            }) = result
            {
                project_task::remove(actor.store.data_dir(), &workspace, false)?;
            }
            return Ok(());
        }
        let task = task?;
        match result {
            Err(error) => {
                reject(message, &error);
                actor.patch_run(
                    &project,
                    &id,
                    run_patch(if merging { "waitingMerge" } else { "failed" }, &error),
                )
            }
            Ok(JobResult::Integrated(merge)) => match merge {
                TaskMerge::Completed { commit } => actor
                    .patch_run(
                        &project,
                        &id,
                        BoardTaskRunPatch {
                            merged_commit: Some(&commit),
                            move_to_status: Some("completed"),
                            expected_status_revision: Some(revision),
                            ..run_patch("merged", "任务已合并至项目分支")
                        },
                    )
                    .and_then(|_| actor.cleanup_merged_task(&project, &id)),
                TaskMerge::Waiting { reason } => {
                    actor.patch_run(&project, &id, run_patch("waitingMerge", &reason))
                }
                TaskMerge::Conflict { files, reason } => {
                    let detail = format!("{reason}：{}", files.join("、"));
                    let mut record = workspace_record(&task)?;
                    if record.merge_resolution == Some(MergeResolution::Attempted) {
                        actor.patch_run(
                            &project,
                            &id,
                            merge_conflict(record.status_revision, &detail),
                        )
                    } else {
                        record.merge_resolution = Some(MergeResolution::Pending);
                        actor.patch_workspace_run(
                            &project,
                            &id,
                            &record,
                            run_patch("merging", &format!("{detail}，准备由 Agent 处理一次")),
                        )
                    }
                }
            },
            Ok(JobResult::Ready { workspace, .. }) => {
                let command_id = match &message {
                    Some(Command::Start { command, .. }) => command.clone(),
                    _ => Workbench::collaboration_id(),
                };
                let status = if shutdown && message.is_none() {
                    "queued"
                } else if shutdown {
                    "interrupted"
                } else {
                    "running"
                };
                let move_to_status = (!shutdown
                    && task.status_revision == revision
                    && task.status_id != "inProgress")
                    .then_some("inProgress");
                let run_revision = revision + i64::from(move_to_status.is_some());
                let record = WorkspaceRecord {
                    workspace,
                    command_id: Some(command_id.clone()),
                    status_revision: Some(run_revision),
                    merge_resolution: None,
                };
                actor.patch_workspace_run(
                    &project,
                    &id,
                    &record,
                    BoardTaskRunPatch {
                        merged_commit: Some(""),
                        move_to_status,
                        expected_status_revision: Some(revision),
                        ..run_patch(
                            status,
                            if shutdown {
                                "工作台已关闭"
                            } else {
                                "任务正在执行"
                            },
                        )
                    },
                )?;
                if shutdown {
                    reject(message, "工作台已关闭");
                    return Ok(());
                }
                let task = actor.task(&project, &id)?;
                let session = if let Some(command) = message {
                    let session = task.session_id.clone().ok_or("任务会话不存在")?;
                    actor.last.remove(&session);
                    actor.handle(command);
                    session
                } else {
                    match actor.run_task(&project, &task, &command_id) {
                        Ok(session) => session,
                        Err(error) => {
                            return actor.patch_run(
                                &project,
                                &id,
                                ended(&task, Some(run_revision), "failed", &error),
                            );
                        }
                    }
                };
                self.running.insert(
                    session,
                    RunningTask {
                        project,
                        id,
                        command_id,
                        revision: Some(run_revision),
                        approval: false,
                        resolving_merge: false,
                    },
                );
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Directory(PathBuf);

    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> (Directory, Actor, String) {
        let directory = Directory(std::env::temp_dir().join(format!(
            "oint-project-board-{}",
            Workbench::collaboration_id()
        )));
        let path = directory.0.join("project");
        fs::create_dir_all(&path).unwrap();
        let store = Workbench::open(directory.0.join("data")).unwrap();
        let project = store
            .add_project(path.to_str().unwrap(), "Project")
            .unwrap();
        let fixture = std::env::var_os("OINT_FIXTURE")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../../target/debug")
                    .join(format!("oint-fixture{}", std::env::consts::EXE_SUFFIX))
            });
        let actor = super::super::runtime_tests::make_actor(store, fixture);
        (directory, actor, project.id)
    }

    fn create(actor: &mut Actor, project: &str, status: &str) -> BoardTask {
        let action = serde_json::from_value(json!({"action":"create_task", "title":"Change product", "agent":"fixture", "statusId":status})).unwrap();
        actor
            .project_board_action(project, action)
            .unwrap()
            .tasks
            .pop()
            .unwrap()
    }

    #[test]
    fn explicit_unassignment_does_not_queue_a_task_in_an_automatic_lane() {
        let (_directory, mut actor, project) = setup();
        let action = serde_json::from_value(json!({
            "action":"create_task", "title":"Unassigned", "agent":"", "statusId":"todo"
        }))
        .unwrap();
        let board = actor.project_board_action(&project, action).unwrap();
        assert_eq!(board.tasks[0].agent, "");
        assert_eq!(board.tasks[0].run_status, "idle");
        let action = serde_json::from_value(json!({
            "action":"create_task", "title":"Default", "statusId":"todo"
        }))
        .unwrap();
        let board = actor.project_board_action(&project, action).unwrap();
        let task = board
            .tasks
            .iter()
            .find(|task| task.title == "Default")
            .unwrap();
        assert!(!task.agent.is_empty());
        assert_eq!(task.run_status, "queued");
    }

    #[test]
    fn hidden_sessions_are_reused_and_only_the_board_can_manage_tasks() {
        let (_directory, mut actor, project) = setup();
        let main = actor
            .store
            .create_session(&project, "fixture", "main")
            .unwrap();
        actor
            .store
            .configure_session_with_effort(&main.id, "fixture", "my-model", "full-access", "high")
            .unwrap();
        let side = actor.open_side_conversation(&main.id).unwrap();
        assert_eq!(side.owner_id.as_deref(), Some(main.id.as_str()));
        assert_eq!(side.model, "my-model");
        assert_eq!(side.reasoning_effort, "high");
        assert_eq!(actor.open_side_conversation(&main.id).unwrap().id, side.id);
        assert!(actor.open_side_conversation(&side.id).is_err());
        let board = actor.open_board_conversation(&project, None).unwrap();
        assert_eq!(board.owner_kind.as_deref(), Some("board"));
        assert_eq!(
            actor.open_board_conversation(&project, None).unwrap().id,
            board.id
        );
        let task = create(&mut actor, &project, "backlog");
        let child = actor
            .open_board_conversation(&project, Some(&task.id))
            .unwrap();
        assert_eq!(child.owner_kind.as_deref(), Some("task"));
        assert_eq!(child.owner_id.as_deref(), Some(task.id.as_str()));
        assert!(actor.open_side_conversation(&board.id).is_err());
        assert!(actor.open_side_conversation(&child.id).is_err());
        for session in [&side, &board, &child] {
            assert_eq!(
                actor.get_session(&session.id).unwrap().unwrap().owner_id,
                session.owner_id
            );
            assert_eq!(
                actor.page(&session.id, None).unwrap().session_id,
                session.id
            );
            assert_eq!(
                actor
                    .tool_access(&session.id, false, &[])
                    .unwrap()
                    .enabled("oint_kanban"),
                session.id == board.id
            );
        }
        let overview = actor.overview().unwrap();
        assert_eq!(overview.sessions.len(), 1);
        assert_eq!(overview.sessions[0].id, main.id);
        assert_eq!(overview.owned_sessions.len(), 3);
        assert!(
            overview
                .owned_sessions
                .iter()
                .all(|session| session.owner_kind.is_some())
        );
        actor.delete_session(&main.id).unwrap();
        assert!(actor.get_session(&side.id).unwrap().is_none());
    }

    #[test]
    fn queued_stop_and_startup_recovery_do_not_replay_interrupted_work() {
        let (_directory, mut actor, project) = setup();
        let task = create(&mut actor, &project, "todo");
        assert_eq!(task.run_status, "queued");
        let mut jobs = BoardJobs::default();
        actor
            .project_board_action(
                &project,
                BoardAction::StopTask {
                    task_id: task.id.clone(),
                },
            )
            .unwrap();
        jobs.pump(&mut actor).unwrap();
        assert!(!jobs.busy());
        assert_eq!(
            actor.task(&project, &task.id).unwrap().run_status,
            "stopped"
        );
        actor
            .patch_run(&project, &task.id, run_patch("running", "starting"))
            .unwrap();
        actor.recover_project_board_runs().unwrap();
        assert_eq!(
            actor.task(&project, &task.id).unwrap().run_status,
            "interrupted"
        );
        assert_eq!(
            actor.overview().unwrap().board_notices[0].notice,
            "interrupted"
        );
        actor
            .patch_run(&project, &task.id, run_patch("merging", "merging"))
            .unwrap();
        actor.recover_project_board_runs().unwrap();
        assert_eq!(
            actor.task(&project, &task.id).unwrap().run_status,
            "waitingMerge"
        );
    }

    fn pump(actor: &mut Actor, jobs: &mut BoardJobs) {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            actor.pump();
            jobs.pump(actor).unwrap();
            if !jobs.busy() {
                break;
            }
            assert!(Instant::now() < deadline, "task timed out");
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn background_delivery_waits_for_user_merge_and_clean_target() {
        let (directory, mut actor, project) = setup();
        let path = directory.0.join("project");
        oint_git::repo::init_repository(&path, true).unwrap();
        let task = create(&mut actor, &project, "todo");
        assert!(task.session_id.is_none());
        let mut jobs = BoardJobs::default();
        pump(&mut actor, &mut jobs);
        let task = actor.task(&project, &task.id).unwrap();
        assert_eq!(task.run_status, "delivered", "{}", task.run_message);
        assert_eq!(task.status_id, "review");
        let session = task.session_id.as_ref().unwrap();
        let (project_root, data, workspace) = actor.task_workspace(&project, &task.id).unwrap();
        let root = project_task::verified_cwd(&project_root, &data, &workspace).unwrap();
        assert_eq!(
            root.canonicalize().unwrap(),
            Path::new(&actor.connections[session].cwd)
                .canonicalize()
                .unwrap()
        );
        assert!(!actor.page(session, None).unwrap().items.is_empty());
        fs::write(root.join("product.txt"), "changed").unwrap();
        assert!(!path.join("product.txt").exists());
        assert!(
            actor
                .remove_project(&project)
                .unwrap_err()
                .contains("未提交")
        );
        assert_eq!(
            fs::read_to_string(root.join("product.txt")).unwrap(),
            "changed"
        );
        fs::write(path.join("draft"), "local edit").unwrap();
        let complete = || BoardAction::CompleteTask {
            task_id: task.id.clone(),
        };
        actor.project_board_action(&project, complete()).unwrap();
        pump(&mut actor, &mut jobs);
        let waiting = actor.task(&project, &task.id).unwrap();
        assert_eq!(
            waiting.run_status, "waitingMerge",
            "{}",
            waiting.run_message
        );
        assert_eq!(waiting.status_id, "review");
        assert!(!path.join("product.txt").exists());
        assert!(
            actor
                .remove_project(&project)
                .unwrap_err()
                .contains("未合并")
        );
        assert!(root.is_dir());
        fs::remove_file(path.join("draft")).unwrap();
        actor.project_board_action(&project, complete()).unwrap();
        pump(&mut actor, &mut jobs);
        let merged = actor.task(&project, &task.id).unwrap();
        assert_eq!(merged.run_status, "merged", "{}", merged.run_message);
        assert_eq!(merged.status_id, "completed");
        assert!(!merged.merged_commit.is_empty());
        assert_eq!(
            fs::read_to_string(path.join("product.txt")).unwrap(),
            "changed"
        );
        assert!(!root.exists());
        let reopen = serde_json::from_value(json!({
            "action":"update_task", "taskId":task.id, "statusId":"backlog"
        }))
        .unwrap();
        actor.project_board_action(&project, reopen).unwrap();
        let reopened = actor.task(&project, &task.id).unwrap();
        assert_eq!(reopened.run_status, "idle");
        assert!(reopened.merged_commit.is_empty());
        assert_eq!(reopened.target_branch, merged.target_branch);
        actor
            .project_board_action(
                &project,
                BoardAction::RunTask {
                    task_id: task.id.clone(),
                },
            )
            .unwrap();
        pump(&mut actor, &mut jobs);
        let second = actor.task(&project, &task.id).unwrap();
        assert_eq!(second.run_status, "delivered", "{}", second.run_message);
        assert_eq!(second.session_id, task.session_id);
        assert_ne!(second.worktree_path, task.worktree_path);
        assert_eq!(
            workspace_record(&second)
                .unwrap()
                .workspace
                .handle
                .base_commit,
            merged.merged_commit
        );
        assert!(actor.remove_project(&project).unwrap());
        assert!(!Path::new(&second.worktree_path).exists());
    }
}
