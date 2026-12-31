use nsh_core::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, JsObject)]
pub struct ProjectBoardView {
    pub project_id: String,
    pub lanes: Vec<BoardLaneView>,
    pub tasks: Vec<BoardTaskView>,
    pub session_id: Option<String>,
}

#[derive(Clone, Debug, JsObject)]
pub struct BoardLaneView {
    pub id: String,
    pub title: String,
    pub color: String,
    pub kind: String,
    pub hidden: bool,
    pub auto_start: bool,
}

#[derive(Clone, Debug, JsObject)]
pub struct BoardTaskView {
    pub id: String,
    pub number: u32,
    pub status_id: String,
    pub title: String,
    pub description: String,
    pub priority: String,
    pub agent: String,
    pub deadline: String,
    pub tags: Vec<String>,
    pub session_id: Option<String>,
    pub verification: String,
    pub run_status: String,
    pub run_message: String,
    pub worktree_path: String,
    pub target_branch: String,
    pub merged_commit: String,
    pub activities: Vec<BoardActivityView>,
}

#[derive(Clone, Debug, JsObject)]
pub struct BoardActivityView {
    pub id: String,
    pub kind: String,
    pub message: String,
    pub at: i64,
}

#[derive(Clone, Debug, JsObject)]
pub struct BoardNoticeView {
    pub project_id: String,
    pub task_id: String,
    pub session_id: Option<String>,
    pub notice: String,
}

impl From<oint_core::ProjectBoard> for ProjectBoardView {
    fn from(board: oint_core::ProjectBoard) -> Self {
        Self {
            project_id: board.project_id,
            session_id: board.session_id,
            lanes: board
                .lanes
                .into_iter()
                .map(|lane| BoardLaneView {
                    id: lane.id,
                    title: lane.title,
                    color: lane.color,
                    kind: lane.kind,
                    hidden: lane.hidden,
                    auto_start: lane.auto_start,
                })
                .collect(),
            tasks: board
                .tasks
                .into_iter()
                .map(|task| BoardTaskView {
                    id: task.id,
                    number: task.number,
                    status_id: task.status_id,
                    title: task.title,
                    description: task.description,
                    priority: task.priority,
                    agent: task.agent,
                    deadline: task.deadline,
                    tags: task.tags,
                    session_id: task.session_id,
                    verification: task.verification,
                    run_status: task.run_status,
                    run_message: task.run_message,
                    worktree_path: task.worktree_path,
                    target_branch: task.target_branch,
                    merged_commit: task.merged_commit,
                    activities: task
                        .activities
                        .into_iter()
                        .map(|activity| BoardActivityView {
                            id: activity.id,
                            kind: activity.kind,
                            message: activity.message,
                            at: activity.at,
                        })
                        .collect(),
                })
                .collect(),
        }
    }
}

// Actions have separate shapes so a caller cannot accidentally send fields for
// another operation or smuggle a project/session ID into a tool-scoped write.
#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum BoardAction {
    GetBoard {},
    GetTask {
        task_id: String,
    },
    ListTasks {
        query: Option<String>,
        status_id: Option<String>,
        priority: Option<String>,
        agent: Option<String>,
    },
    CreateTask {
        verification: Option<String>,
        title: String,
        description: Option<String>,
        status_id: Option<String>,
        priority: Option<String>,
        agent: Option<String>,
        deadline: Option<String>,
        tags: Option<Vec<String>>,
    },
    UpdateTask {
        task_id: String,
        title: Option<String>,
        description: Option<String>,
        status_id: Option<String>,
        priority: Option<String>,
        agent: Option<String>,
        deadline: Option<String>,
        tags: Option<Vec<String>>,
    },
    MoveTask {
        task_id: String,
        status_id: String,
        before_task_id: Option<String>,
    },
    DeleteTask {
        task_id: String,
        confirmed: Option<bool>,
    },
    AddStatus {
        title: String,
        color: Option<String>,
        auto_start: Option<bool>,
    },
    UpdateStatus {
        status_id: String,
        title: Option<String>,
        color: Option<String>,
        hidden: Option<bool>,
        auto_start: Option<bool>,
        position: Option<usize>,
    },
    DeleteStatus {
        status_id: String,
        move_to_status_id: Option<String>,
        confirmed: Option<bool>,
    },
    RunTask {
        task_id: String,
    },
    RunVerified {
        task_id: String,
        verification: String,
    },
    StopTask {
        task_id: String,
    },
    CompleteTask {
        task_id: String,
    },
    ReportProgress {
        task_id: String,
        message: String,
    },
}
