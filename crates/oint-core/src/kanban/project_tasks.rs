use super::*;
use serde::{Deserialize, Serialize};

const DEFAULT_STATUSES: &[(&str, &str, &str, bool)] = &[
    ("backlog", "待规划", "#8b8f97", false),
    ("todo", "待办", "#3578e5", true),
    ("inProgress", "进行中", "#8849d8", true),
    ("review", "待评审", "#d29024", false),
    ("blocked", "阻塞", "#d24a43", false),
    ("completed", "已完成", "#3a9a68", false),
    ("cancelled", "已取消", "#787b83", false),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBoard {
    pub project_id: String,
    pub lanes: Vec<BoardLane>,
    pub tasks: Vec<BoardTask>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardLane {
    pub id: String,
    pub title: String,
    pub color: String,
    pub kind: String,
    pub hidden: bool,
    pub auto_start: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardActivity {
    pub id: String,
    pub kind: String,
    pub message: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardTask {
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
    pub run_status: String,
    pub run_message: String,
    pub verification: String,
    pub worktree_path: String,
    pub target_branch: String,
    pub merged_commit: String,
    #[serde(skip)]
    pub workspace_json: String,
    #[serde(skip)]
    pub status_revision: i64,
    pub activities: Vec<BoardActivity>,
}

#[derive(Debug, Clone)]
pub struct ProjectBoardTaskSpec<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub description: &'a str,
    pub status_id: &'a str,
    pub priority: &'a str,
    pub agent: Option<&'a str>,
    pub deadline: &'a str,
    pub tags: &'a [String],
}

#[derive(Debug, Clone, Default)]
pub struct ProjectBoardTaskPatch<'a> {
    pub title: Option<&'a str>,
    pub description: Option<&'a str>,
    pub status_id: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub agent: Option<&'a str>,
    pub deadline: Option<&'a str>,
    pub tags: Option<&'a [String]>,
}

#[derive(Debug, Clone)]
pub enum ProjectBoardAction<'a> {
    CreateTask(ProjectBoardTaskSpec<'a>),
    CreateVerifiedTask(ProjectBoardTaskSpec<'a>, &'a str),
    UpdateTask {
        id: &'a str,
        patch: ProjectBoardTaskPatch<'a>,
    },
    MoveTask {
        id: &'a str,
        status_id: &'a str,
        before_task_id: Option<&'a str>,
    },
    DeleteTask {
        id: &'a str,
    },
    AddStatus {
        id: &'a str,
        title: &'a str,
        color: &'a str,
        auto_start: bool,
    },
    UpdateStatus {
        id: &'a str,
        title: Option<&'a str>,
        color: Option<&'a str>,
        hidden: Option<bool>,
        auto_start: Option<bool>,
        position: Option<usize>,
    },
    DeleteStatus {
        id: &'a str,
        move_to_status_id: Option<&'a str>,
    },
}

#[derive(Debug, Clone, Copy)]
pub struct BoardTaskWorkspace<'a> {
    pub json: &'a str,
    pub path: &'a str,
    pub target_branch: &'a str,
}

#[derive(Debug, Clone, Copy)]
pub struct BoardTaskRunPatch<'a> {
    pub run_status: &'a str,
    pub run_message: &'a str,
    pub workspace: Option<BoardTaskWorkspace<'a>>,
    pub merged_commit: Option<&'a str>,
    pub move_to_status: Option<&'a str>,
    pub expected_status_revision: Option<i64>,
}

impl Workbench {
    pub fn project_board(&self, project_id: &str) -> Result<ProjectBoard> {
        let mut connection = self.lock_connection()?;
        // Tasks, activities, lanes and bindings must come from the same snapshot.
        let transaction = connection.transaction()?;
        require_project(&transaction, project_id)?;
        let board = load_board(&transaction, project_id)?;
        transaction.commit()?;
        Ok(board)
    }

    /// Loads one task and its session binding without activity history.
    pub fn project_board_task(&self, project_id: &str, task_id: &str) -> Result<BoardTask> {
        validate_id(project_id, "project id")?;
        let connection = self.lock_connection()?;
        load_task(&connection, project_id, task_id)
    }

    /// Like a card from `project_board`, including its last 64 activities.
    pub fn project_board_task_detail(&self, project_id: &str, task_id: &str) -> Result<BoardTask> {
        validate_id(project_id, "project id")?;
        let mut connection = self.lock_connection()?;
        let tx = connection.transaction()?;
        let mut task = load_task(&tx, project_id, task_id)?;
        load_recent_activities(
            &tx,
            project_id,
            std::slice::from_mut(&mut task),
            Some(task_id),
        )?;
        tx.commit()?;
        Ok(task)
    }

    pub fn project_board_session_id(&self, project_id: &str) -> Result<Option<String>> {
        validate_id(project_id, "project id")?;
        let connection = self.lock_connection()?;
        board_session(&connection, project_id)
    }

    pub fn ensure_project_board(&self, project_id: &str) -> Result<ProjectBoard> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if initialize_board(&transaction, project_id)? {
            bump_revision(&transaction)?;
        }
        let board = load_board(&transaction, project_id)?;
        transaction.commit()?;
        Ok(board)
    }

    pub fn create_project_board_session(&self, spec: &OwnedSessionSpec) -> Result<ProjectBoard> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        initialize_board(&transaction, &spec.project_id)?;
        if board_session(&transaction, &spec.project_id)?.is_some() {
            return Err(Error::Conflict(
                "project board already has a session".into(),
            ));
        }
        insert_root_session(&transaction, spec, now_millis())?;
        transaction.execute(
            "INSERT INTO project_board_sessions(project_id, session_id) VALUES (?1, ?2)",
            params![spec.project_id, spec.id],
        )?;
        bump_revision(&transaction)?;
        let board = load_board(&transaction, &spec.project_id)?;
        transaction.commit()?;
        Ok(board)
    }

    pub fn create_project_board_task_session(
        &self,
        project_id: &str,
        task_id: &str,
        spec: &OwnedSessionSpec,
    ) -> Result<()> {
        validate_id(project_id, "project id")?;
        if project_id != spec.project_id {
            return Err(Error::InvalidInput(
                "task session belongs to another project".into(),
            ));
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = load_task(&transaction, project_id, task_id)?;
        if task.session_id.is_some() {
            return Err(Error::Conflict(format!(
                "task {task_id} already has a session"
            )));
        }
        insert_root_session(&transaction, spec, now_millis())?;
        transaction.execute(
            "INSERT INTO project_board_task_sessions(project_id, task_id, session_id)
             VALUES (?1, ?2, ?3)",
            params![project_id, task_id, spec.id],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn project_board_action(
        &self,
        project_id: &str,
        action: ProjectBoardAction<'_>,
    ) -> Result<ProjectBoard> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        initialize_board(&transaction, project_id)?;
        match action {
            ProjectBoardAction::CreateTask(task) => {
                create_task(&transaction, project_id, task, None)?;
            }
            ProjectBoardAction::CreateVerifiedTask(task, check) => {
                create_task(&transaction, project_id, task, Some(check))?;
            }
            ProjectBoardAction::UpdateTask { id, patch } => {
                update_task(&transaction, project_id, id, patch)?;
            }
            ProjectBoardAction::MoveTask {
                id,
                status_id,
                before_task_id,
            } => {
                let task = load_task(&transaction, project_id, id)?;
                let lane = load_lane(&transaction, project_id, status_id)?;
                move_task(&transaction, project_id, &task, &lane, before_task_id)?;
            }
            ProjectBoardAction::DeleteTask { id } => delete_task(&transaction, project_id, id)?,
            ProjectBoardAction::AddStatus {
                id,
                title,
                color,
                auto_start,
            } => {
                add_status(&transaction, project_id, id, title, color, auto_start)?;
            }
            ProjectBoardAction::UpdateStatus {
                id,
                title,
                color,
                hidden,
                auto_start,
                position,
            } => {
                let mut lane = load_lane(&transaction, project_id, id)?;
                if let Some(title) = title {
                    lane.title = title.into();
                }
                if let Some(color) = color {
                    lane.color = color.into();
                }
                lane.hidden = hidden.unwrap_or(lane.hidden);
                lane.auto_start = auto_start.unwrap_or(lane.auto_start);
                update_status(&transaction, project_id, &lane, position)?;
            }
            ProjectBoardAction::DeleteStatus {
                id,
                move_to_status_id,
            } => {
                delete_status(&transaction, project_id, id, move_to_status_id)?;
            }
        }
        bump_revision(&transaction)?;
        let board = load_board(&transaction, project_id)?;
        transaction.commit()?;
        Ok(board)
    }

    pub fn configure_project_board_task_verification(
        &self,
        project_id: &str,
        task_id: &str,
        check: &str,
    ) -> Result<()> {
        validate_id(project_id, "project id")?;
        validate_verification(check)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = load_task(&transaction, project_id, task_id)?;
        if task.agent.is_empty()
            || matches!(task.status_id.as_str(), "completed" | "cancelled")
            || !matches!(
                task.run_status.as_str(),
                "idle" | "failed" | "interrupted" | "stopped" | "queued"
            )
        {
            return Err(Error::InvalidState("当前任务不可设置验证".into()));
        }
        if task.verification != check {
            // Once queued, a verified task may already have been read by the scheduler.
            allow_manual_change(&task)?;
            transaction.execute(
                "UPDATE project_board_tasks SET verification = ?3, updated_at = ?4
                 WHERE project_id = ?1 AND id = ?2",
                params![project_id, task_id, check, now_millis()],
            )?;
            bump_revision(&transaction)?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Scheduler/reminder reads omit activity history.
    pub fn project_board_tasks_with_status(
        &self,
        statuses: &[&str],
    ) -> Result<Vec<(String, BoardTask)>> {
        if statuses.is_empty() {
            return Ok(Vec::new());
        }
        for status in statuses {
            validate_run_status(status)?;
        }
        let filter = serde_json::to_string(statuses)
            .map_err(|error| Error::InvalidInput(error.to_string()))?;
        let connection = self.lock_connection()?;
        load_tasks(
            &connection,
            "task.run_status IN (SELECT value FROM json_each(?1))",
            &filter,
        )
    }

    pub fn append_project_board_task_activity(
        &self,
        project_id: &str,
        task_id: &str,
        kind: &str,
        message: &str,
    ) -> Result<()> {
        validate_id(project_id, "project id")?;
        validate_id(task_id, "task id")?;
        validate_id(kind, "activity kind")?;
        validate_text_bytes(message, "activity message", MAX_INPUT_BYTES)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !exists(
            &transaction,
            "SELECT 1 FROM project_board_tasks WHERE project_id = ?1 AND id = ?2",
            params![project_id, task_id],
        )? {
            return Err(Error::NotFound(format!("task {task_id}")));
        }
        insert_activity(&transaction, project_id, task_id, kind, message)?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn update_project_board_task_run(
        &self,
        project_id: &str,
        task_id: &str,
        patch: BoardTaskRunPatch<'_>,
    ) -> Result<()> {
        validate_id(project_id, "project id")?;
        validate_run_status(patch.run_status)?;
        validate_text_bytes(patch.run_message, "run message", MAX_INPUT_BYTES)?;
        if let Some(workspace) = patch.workspace {
            validate_text_bytes(workspace.json, "workspace json", MAX_INPUT_BYTES)?;
            validate_configuration_text(workspace.path, "worktree path", 32 * 1024)?;
            validate_configuration_text(workspace.target_branch, "target branch", 1024)?;
            if !workspace.json.is_empty() {
                serde_json::from_str::<serde::de::IgnoredAny>(workspace.json)
                    .map_err(|error| Error::InvalidInput(format!("invalid workspace: {error}")))?;
            }
        }
        if let Some(commit) = patch.merged_commit {
            validate_configuration_text(commit, "merged commit", 256)?;
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = load_task(&transaction, project_id, task_id)?;
        if let Some(status_id) = patch.move_to_status
            && status_id != task.status_id
            && patch
                .expected_status_revision
                .is_none_or(|expected| expected == task.status_revision)
        {
            let lane = load_lane(&transaction, project_id, status_id)?;
            if lane.kind == "completed" && !matches!(patch.run_status, "merged" | "published") {
                return Err(Error::InvalidState("合并或发布成功后才能完成任务".into()));
            }
            place_task(&transaction, project_id, &task, &lane, None)?;
        }
        transaction.execute(
            "UPDATE project_board_tasks SET run_status = ?3, run_message = ?4,
                workspace_json = COALESCE(?5, workspace_json),
                worktree_path = COALESCE(?6, worktree_path),
                target_branch = COALESCE(?7, target_branch),
                merged_commit = COALESCE(?8, merged_commit), updated_at = ?9
             WHERE project_id = ?1 AND id = ?2",
            params![
                project_id,
                task_id,
                patch.run_status,
                patch.run_message,
                patch.workspace.map(|workspace| workspace.json),
                patch.workspace.map(|workspace| workspace.path),
                patch.workspace.map(|workspace| workspace.target_branch),
                patch.merged_commit,
                now_millis(),
            ],
        )?;
        insert_activity(
            &transaction,
            project_id,
            task_id,
            patch.run_status,
            patch.run_message,
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(())
    }
}

fn require_project(connection: &Connection, project_id: &str) -> Result<()> {
    validate_id(project_id, "project id")?;
    if !exists(
        &connection,
        "SELECT 1 FROM projects WHERE id = ?1",
        [project_id],
    )? {
        return Err(Error::NotFound(format!("project {project_id}")));
    }
    Ok(())
}

fn initialize_board(transaction: &Transaction<'_>, project_id: &str) -> Result<bool> {
    require_project(transaction, project_id)?;
    let inserted = transaction.execute(
        "INSERT INTO project_boards(project_id) VALUES (?1) ON CONFLICT(project_id) DO NOTHING",
        [project_id],
    )?;
    if inserted == 0 {
        return Ok(false);
    }
    let mut insert = transaction.prepare_cached(
        "INSERT INTO project_board_lanes(project_id, id, title, color, kind, ordinal, auto_start)
         VALUES (?1, ?2, ?3, ?4, ?2, ?5, ?6)",
    )?;
    for (ordinal, (id, title, color, auto_start)) in (0_i64..).zip(DEFAULT_STATUSES) {
        insert.execute(params![project_id, id, title, color, ordinal, auto_start])?;
    }
    Ok(true)
}

fn board_session(connection: &Connection, project_id: &str) -> Result<Option<String>> {
    Ok(connection
        .prepare_cached("SELECT session_id FROM project_board_sessions WHERE project_id = ?1")?
        .query_row([project_id], |row| row.get(0))
        .optional()?)
}

fn load_board(connection: &Connection, project_id: &str) -> Result<ProjectBoard> {
    let mut tasks: Vec<_> = load_tasks(connection, "task.project_id = ?1", project_id)?
        .into_iter()
        .map(|(_, task)| task)
        .collect();
    if !tasks.is_empty() {
        load_recent_activities(connection, project_id, &mut tasks, None)?;
    }
    Ok(ProjectBoard {
        project_id: project_id.to_owned(),
        lanes: load_lanes(connection, project_id)?,
        tasks,
        session_id: board_session(connection, project_id)?,
    })
}

fn lane_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BoardLane> {
    Ok(BoardLane {
        id: row.get(0)?,
        title: row.get(1)?,
        color: row.get(2)?,
        kind: row.get(3)?,
        hidden: row.get(4)?,
        auto_start: row.get(5)?,
    })
}

fn load_lanes(connection: &Connection, project_id: &str) -> Result<Vec<BoardLane>> {
    let mut statement = connection.prepare_cached(
        "SELECT id, title, color, kind, hidden, auto_start FROM project_board_lanes
         WHERE project_id = ?1 ORDER BY ordinal, id",
    )?;
    Ok(statement
        .query_map([project_id], lane_from_row)?
        .collect::<rusqlite::Result<_>>()?)
}

fn load_lane(connection: &Connection, project_id: &str, id: &str) -> Result<BoardLane> {
    validate_id(id, "status id")?;
    connection
        .prepare_cached(
            "SELECT id, title, color, kind, hidden, auto_start FROM project_board_lanes
             WHERE project_id = ?1 AND id = ?2",
        )?
        .query_row(params![project_id, id], lane_from_row)
        .optional()?
        .ok_or_else(|| Error::NotFound(format!("board status {id}")))
}

const TASK_SELECT: &str = "SELECT task.project_id, task.id, task.number, task.status_id,
    task.title, task.description, task.priority, task.agent, task.deadline, task.tags_json,
    binding.session_id, task.run_status, task.run_message, task.worktree_path,
    task.target_branch, task.merged_commit, task.workspace_json, task.status_revision,
    task.verification
    FROM project_board_tasks task
    LEFT JOIN project_board_task_sessions binding
        ON binding.project_id = task.project_id AND binding.task_id = task.id";

fn task_from_row(row: &rusqlite::Row<'_>) -> Result<BoardTask> {
    let tags_json: String = row.get(9)?;
    let tags = serde_json::from_str(&tags_json)
        .map_err(|error| Error::Integrity(format!("invalid task tags: {error}")))?;
    Ok(BoardTask {
        id: row.get(1)?,
        number: row.get(2)?,
        status_id: row.get(3)?,
        title: row.get(4)?,
        description: row.get(5)?,
        priority: row.get(6)?,
        agent: row.get(7)?,
        deadline: row.get(8)?,
        tags,
        session_id: row.get(10)?,
        run_status: row.get(11)?,
        run_message: row.get(12)?,
        worktree_path: row.get(13)?,
        target_branch: row.get(14)?,
        merged_commit: row.get(15)?,
        workspace_json: row.get(16)?,
        status_revision: row.get(17)?,
        verification: row.get(18)?,
        activities: Vec::new(),
    })
}

fn load_task(connection: &Connection, project_id: &str, task_id: &str) -> Result<BoardTask> {
    validate_id(task_id, "task id")?;
    let mut statement = connection.prepare_cached(&format!(
        "{TASK_SELECT} WHERE task.project_id = ?1 AND task.id = ?2"
    ))?;
    let mut rows = statement.query(params![project_id, task_id])?;
    let row = rows
        .next()?
        .ok_or_else(|| Error::NotFound(format!("task {task_id}")))?;
    task_from_row(row)
}

fn load_tasks(
    connection: &Connection,
    predicate: &str,
    value: &str,
) -> Result<Vec<(String, BoardTask)>> {
    let mut statement = connection.prepare_cached(&format!(
        "{TASK_SELECT}
         JOIN project_board_lanes lane ON lane.project_id = task.project_id AND lane.id = task.status_id
         WHERE {predicate} ORDER BY task.project_id, lane.ordinal, task.ordinal, task.id"
    ))?;
    let mut rows = statement.query([value])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        tasks.push((row.get(0)?, task_from_row(row)?));
    }
    Ok(tasks)
}

fn load_recent_activities(
    connection: &Connection,
    project_id: &str,
    tasks: &mut [BoardTask],
    task_id: Option<&str>,
) -> Result<()> {
    let mut by_number: std::collections::HashMap<_, _> = tasks
        .iter_mut()
        .map(|task| (task.number, &mut task.activities))
        .collect();
    // Keep tasks as the outer loop. The (project_id, task_id) index supplies the
    // last 64 rowids without scanning or ranking each task's entire history.
    let filter = if task_id.is_some() {
        "AND task.id = ?2"
    } else {
        ""
    };
    let mut statement = connection.prepare_cached(&format!(
        "SELECT task.number, a.id, a.kind, a.message, a.at
         FROM project_board_tasks task CROSS JOIN project_board_activities a
         WHERE task.project_id = ?1 {filter} AND a.rowid IN (
             SELECT rowid FROM project_board_activities
             WHERE project_id = ?1 AND task_id = task.id ORDER BY rowid DESC LIMIT 64
         ) ORDER BY task.id, a.rowid",
    ))?;
    let mut rows = statement.query(rusqlite::params_from_iter(
        std::iter::once(project_id).chain(task_id),
    ))?;
    while let Some(row) = rows.next()? {
        let number: u32 = row.get(0)?;
        let activities = by_number
            .get_mut(&number)
            .ok_or_else(|| Error::Integrity(format!("activity for unknown task #{number}")))?;
        activities.push(BoardActivity {
            id: row.get(1)?,
            kind: row.get(2)?,
            message: row.get(3)?,
            at: row.get(4)?,
        });
    }
    Ok(())
}

fn insert_activity(
    transaction: &Transaction<'_>,
    project_id: &str,
    task_id: &str,
    kind: &str,
    message: &str,
) -> Result<()> {
    transaction
        .prepare_cached(
            "INSERT INTO project_board_activities(id, project_id, task_id, kind, message, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?
        .execute(params![
            new_id(),
            project_id,
            task_id,
            kind,
            message,
            now_millis()
        ])?;
    Ok(())
}

fn validate_run_status(status: &str) -> Result<()> {
    match status {
        "idle" | "queued" | "running" | "awaitingApproval" | "delivered" | "failed" | "stopped"
        | "interrupted" | "merging" | "waitingMerge" | "mergeConflict" | "merged" | "verifying"
        | "published" => Ok(()),
        _ => Err(Error::InvalidInput(format!(
            "unknown task run status: {status}"
        ))),
    }
}

fn active_run(status: &str) -> bool {
    matches!(
        status,
        "running" | "awaitingApproval" | "merging" | "verifying"
    )
}

fn validate_verification(check: &str) -> Result<()> {
    if !matches!(check, "cargo" | "nsh") {
        return Err(Error::InvalidInput("验证方式必须为 cargo 或 nsh".into()));
    }
    Ok(())
}

fn allow_manual_change(task: &BoardTask) -> Result<()> {
    if !task.verification.is_empty()
        && matches!(
            task.run_status.as_str(),
            "queued" | "running" | "verifying" | "published"
        )
    {
        return Err(Error::InvalidState("该验证任务不可编辑或移至其他列".into()));
    }
    Ok(())
}

fn validate_deadline(value: &str) -> Result<()> {
    if value.is_empty() {
        return Ok(());
    }
    let invalid = || Error::InvalidInput("截止日期必须是有效的 YYYY-MM-DD 日期".into());
    if value.len() != 10
        || !value.bytes().enumerate().all(|(index, byte)| match index {
            4 | 7 => byte == b'-',
            _ => byte.is_ascii_digit(),
        })
    {
        return Err(invalid());
    }
    let year = value[..4].parse::<u32>().map_err(|_| invalid())?;
    let month = value[5..7].parse::<u32>().map_err(|_| invalid())?;
    let day = value[8..].parse::<u32>().map_err(|_| invalid())?;
    let leap_year =
        year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days_in_month = match month {
        2 if leap_year => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return Err(invalid()),
    };
    if year == 0 || !(1..=days_in_month).contains(&day) {
        return Err(invalid());
    }
    Ok(())
}

fn validate_task(task: &ProjectBoardTaskSpec<'_>) -> Result<()> {
    validate_id(task.id, "task id")?;
    validate_display_name(task.title, "task title", 1024)?;
    validate_text_bytes(task.description, "task description", MAX_INPUT_BYTES)?;
    if !matches!(task.priority, "none" | "low" | "medium" | "high" | "urgent") {
        return Err(Error::InvalidInput("任务优先级无效".into()));
    }
    if let Some(agent) = task.agent.filter(|agent| !agent.is_empty()) {
        BackendId::parse(agent)?;
    }
    validate_deadline(task.deadline)?;
    if task.tags.len() > 64 {
        return Err(Error::LimitExceeded("每个任务最多 64 个标签".into()));
    }
    let mut tags = std::collections::HashSet::new();
    for tag in task.tags {
        validate_display_name(tag, "task tag", 256)?;
        validate_configuration_text(tag, "task tag", 256)?;
        if !tags.insert(tag.trim()) {
            return Err(Error::InvalidInput("任务标签不能重复".into()));
        }
    }
    Ok(())
}

fn allow_manual_entry(lane: &BoardLane) -> Result<()> {
    if lane.kind == "completed" {
        return Err(Error::InvalidState("请通过合并操作完成任务".into()));
    }
    Ok(())
}

fn next_ordinal(transaction: &Transaction<'_>, project_id: &str, status_id: &str) -> Result<i64> {
    Ok(transaction
        .prepare_cached(
            "SELECT COALESCE(MAX(ordinal), -1) + 1 FROM project_board_tasks
         WHERE project_id = ?1 AND status_id = ?2",
        )?
        .query_row(params![project_id, status_id], |row| row.get(0))?)
}

fn create_task(
    transaction: &Transaction<'_>,
    project_id: &str,
    task: ProjectBoardTaskSpec<'_>,
    verification: Option<&str>,
) -> Result<()> {
    validate_task(&task)?;
    let lane = load_lane(transaction, project_id, task.status_id)?;
    allow_manual_entry(&lane)?;
    let agent = task.agent.unwrap_or_default();
    if let Some(check) = verification {
        validate_verification(check)?;
        if agent.is_empty() {
            return Err(Error::InvalidInput("验证任务必须指定 Agent".into()));
        }
        if lane.kind == "cancelled" {
            return Err(Error::InvalidState("不可在已取消列创建验证任务".into()));
        }
    }
    if exists(
        transaction,
        "SELECT 1 FROM project_board_tasks WHERE project_id = ?1 AND id = ?2",
        params![project_id, task.id],
    )? {
        return Err(Error::Conflict(format!("task {} already exists", task.id)));
    }
    let number: i64 = transaction.query_row(
        "UPDATE project_boards SET next_task_number = next_task_number + 1
         WHERE project_id = ?1 RETURNING next_task_number - 1",
        [project_id],
        |row| row.get(0),
    )?;
    if number > i64::from(u32::MAX) {
        return Err(Error::LimitExceeded(
            "project task numbers exhausted".into(),
        ));
    }
    let ordinal = next_ordinal(transaction, project_id, task.status_id)?;
    let run_status = if verification.is_some() || (lane.auto_start && !agent.is_empty()) {
        "queued"
    } else {
        "idle"
    };
    let tags =
        serde_json::to_string(task.tags).map_err(|error| Error::InvalidInput(error.to_string()))?;
    let timestamp = now_millis();
    transaction.execute(
        "INSERT INTO project_board_tasks(
            project_id, id, number, status_id, ordinal, title, description, priority, agent,
            deadline, tags_json, run_status, verification, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
        params![
            project_id,
            task.id,
            number,
            task.status_id,
            ordinal,
            task.title,
            task.description,
            task.priority,
            agent,
            task.deadline,
            tags,
            run_status,
            verification.unwrap_or_default(),
            timestamp,
        ],
    )?;
    insert_activity(transaction, project_id, task.id, "created", "创建任务")
}

fn update_task(
    transaction: &Transaction<'_>,
    project_id: &str,
    id: &str,
    patch: ProjectBoardTaskPatch<'_>,
) -> Result<()> {
    let current = load_task(transaction, project_id, id)?;
    allow_manual_change(&current)?;
    let agent = patch.agent.unwrap_or(&current.agent);
    let task = ProjectBoardTaskSpec {
        id,
        title: patch.title.unwrap_or(&current.title),
        description: patch.description.unwrap_or(&current.description),
        status_id: patch.status_id.unwrap_or(&current.status_id),
        priority: patch.priority.unwrap_or(&current.priority),
        agent: Some(agent),
        deadline: patch.deadline.unwrap_or(&current.deadline),
        tags: patch.tags.unwrap_or(&current.tags),
    };
    validate_task(&task)?;
    let lane = load_lane(transaction, project_id, task.status_id)?;
    if current.status_id != lane.id {
        allow_manual_entry(&lane)?;
        place_task(transaction, project_id, &current, &lane, None)?;
    }
    let tags =
        serde_json::to_string(task.tags).map_err(|error| Error::InvalidInput(error.to_string()))?;
    transaction.execute(
        "UPDATE project_board_tasks SET title = ?3, description = ?4, priority = ?5,
            agent = ?6, deadline = ?7, tags_json = ?8, updated_at = ?9
         WHERE project_id = ?1 AND id = ?2",
        params![
            project_id,
            id,
            task.title,
            task.description,
            task.priority,
            agent,
            task.deadline,
            tags,
            now_millis(),
        ],
    )?;
    for (changed, kind, message) in [
        (task.title != current.title, "title", "更新任务标题"),
        (
            task.description != current.description,
            "description",
            "更新任务说明",
        ),
        (
            task.priority != current.priority,
            "priority",
            "更新任务优先级",
        ),
        (agent != current.agent, "agent", "更新任务负责人"),
        (
            task.deadline != current.deadline,
            "deadline",
            "更新截止日期",
        ),
        (task.tags != current.tags, "tags", "更新任务标签"),
    ] {
        if changed {
            insert_activity(transaction, project_id, id, kind, message)?;
        }
    }
    update_queue(
        transaction,
        project_id,
        &current,
        &lane,
        agent,
        patch.status_id.is_some(),
    )
}

fn update_queue(
    transaction: &Transaction<'_>,
    project_id: &str,
    task: &BoardTask,
    lane: &BoardLane,
    agent: &str,
    status_requested: bool,
) -> Result<()> {
    // Moving cards (including a bulk move when deleting a lane) must never
    // restart a host test. Only explicit starts and the repair loop can do so.
    if !task.verification.is_empty() {
        return Ok(());
    }
    let reopening = status_requested
        && task.run_status == "merged"
        && !matches!(lane.kind.as_str(), "completed" | "cancelled");
    if !reopening
        && (active_run(&task.run_status) || (task.status_id == lane.id && task.agent == agent))
    {
        return Ok(());
    }
    if reopening && !task.workspace_json.is_empty() {
        return Err(Error::InvalidState(
            "请先清理已合并的任务工作区，再重新打开任务".into(),
        ));
    }
    let status = if lane.auto_start && !agent.is_empty() {
        "queued"
    } else if reopening || task.run_status == "queued" {
        "idle"
    } else {
        return Ok(());
    };
    transaction
        .prepare_cached(
            "UPDATE project_board_tasks SET run_status = ?3, run_message = '',
                merged_commit = CASE WHEN ?4 THEN '' ELSE merged_commit END
         WHERE project_id = ?1 AND id = ?2",
        )?
        .execute(params![project_id, task.id, status, reopening])?;
    Ok(())
}

fn move_task(
    transaction: &Transaction<'_>,
    project_id: &str,
    task: &BoardTask,
    lane: &BoardLane,
    before: Option<&str>,
) -> Result<()> {
    if task.status_id != lane.id {
        allow_manual_change(task)?;
        allow_manual_entry(lane)?;
    }
    place_task(transaction, project_id, task, lane, before)?;
    update_queue(
        transaction,
        project_id,
        task,
        lane,
        &task.agent,
        task.status_id != lane.id,
    )
}

fn place_task(
    transaction: &Transaction<'_>,
    project_id: &str,
    task: &BoardTask,
    lane: &BoardLane,
    before: Option<&str>,
) -> Result<()> {
    let mut ordered_ids = {
        let mut statement = transaction.prepare_cached(
            "SELECT id FROM project_board_tasks
             WHERE project_id = ?1 AND status_id = ?2 ORDER BY ordinal, id",
        )?;
        statement
            .query_map(params![project_id, lane.id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    ordered_ids.retain(|id| id != &task.id);
    let insert_at = if let Some(before) = before {
        validate_id(before, "before task id")?;
        if before == task.id {
            return Err(Error::InvalidInput("task cannot precede itself".into()));
        }
        ordered_ids
            .iter()
            .position(|id| id == before)
            .ok_or_else(|| Error::NotFound(format!("task {before} in status {}", lane.id)))?
    } else {
        ordered_ids.len()
    };
    ordered_ids.insert(insert_at, task.id.clone());
    transaction.execute(
        "UPDATE project_board_tasks SET ordinal = -ordinal - 1
         WHERE project_id = ?1 AND status_id = ?2",
        params![project_id, lane.id],
    )?;
    let changed = task.status_id != lane.id;
    let mut reorder = transaction.prepare_cached(
        "UPDATE project_board_tasks SET status_id = ?3, ordinal = ?4,
            status_revision = status_revision + ?5, updated_at = ?6
         WHERE project_id = ?1 AND id = ?2",
    )?;
    for (ordinal, id) in (0_i64..).zip(&ordered_ids) {
        reorder.execute(params![
            project_id,
            id,
            lane.id,
            ordinal,
            changed && id == &task.id,
            now_millis()
        ])?;
    }
    if changed {
        insert_activity(
            transaction,
            project_id,
            &task.id,
            "status",
            &format!("移动到{}", lane.title),
        )?;
    }
    Ok(())
}

fn delete_task(transaction: &Transaction<'_>, project_id: &str, id: &str) -> Result<()> {
    let task = load_task(transaction, project_id, id)?;
    if active_run(&task.run_status) {
        return Err(Error::InvalidState("请先停止正在执行的任务".into()));
    }
    if let Some(session) = task.session_id {
        delete_owned_session_tree(transaction, &session)?;
    }
    transaction.execute(
        "DELETE FROM project_board_tasks WHERE project_id = ?1 AND id = ?2",
        params![project_id, id],
    )?;
    Ok(())
}

fn validate_status(title: &str, color: &str) -> Result<()> {
    validate_display_name(title, "status title", 256)?;
    if color.len() != 7
        || !color.starts_with('#')
        || !color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(Error::InvalidInput("status color must be #RRGGBB".into()));
    }
    Ok(())
}

fn add_status(
    transaction: &Transaction<'_>,
    project_id: &str,
    id: &str,
    title: &str,
    color: &str,
    auto_start: bool,
) -> Result<()> {
    validate_id(id, "status id")?;
    validate_status(title, color)?;
    if DEFAULT_STATUSES
        .iter()
        .any(|(builtin, ..)| builtin.eq_ignore_ascii_case(id))
    {
        return Err(Error::InvalidInput("内置状态标识不可复用".into()));
    }
    if exists(
        transaction,
        "SELECT 1 FROM project_board_lanes WHERE project_id = ?1 AND id = ?2",
        params![project_id, id],
    )? {
        return Err(Error::Conflict(format!("board status {id} already exists")));
    }
    transaction.execute(
        "INSERT INTO project_board_lanes(project_id, id, title, color, kind, ordinal, auto_start)
         SELECT ?1, ?2, ?3, ?4, 'custom', COALESCE(MAX(ordinal), -1) + 1, ?5
         FROM project_board_lanes WHERE project_id = ?1",
        params![project_id, id, title, color, auto_start],
    )?;
    Ok(())
}

fn update_status(
    transaction: &Transaction<'_>,
    project_id: &str,
    lane: &BoardLane,
    position: Option<usize>,
) -> Result<()> {
    validate_status(&lane.title, &lane.color)?;
    if matches!(lane.kind.as_str(), "completed" | "cancelled") && lane.auto_start {
        return Err(Error::InvalidState("完成和取消状态不会启动 Agent".into()));
    }
    transaction.execute(
        "UPDATE project_board_lanes SET title = ?3, color = ?4, hidden = ?5, auto_start = ?6
         WHERE project_id = ?1 AND id = ?2",
        params![
            project_id,
            lane.id,
            lane.title,
            lane.color,
            lane.hidden,
            lane.auto_start
        ],
    )?;
    if let Some(position) = position {
        let mut lanes = load_lanes(transaction, project_id)?;
        lanes.retain(|item| item.id != lane.id);
        lanes.insert(position.min(lanes.len()), lane.clone());
        transaction.execute(
            "UPDATE project_board_lanes SET ordinal = -ordinal - 1 WHERE project_id = ?1",
            [project_id],
        )?;
        let mut reorder = transaction.prepare_cached(
            "UPDATE project_board_lanes SET ordinal = ?3 WHERE project_id = ?1 AND id = ?2",
        )?;
        for (ordinal, item) in (0_i64..).zip(lanes) {
            reorder.execute(params![project_id, item.id, ordinal])?;
        }
    }
    Ok(())
}

fn delete_status(
    transaction: &Transaction<'_>,
    project_id: &str,
    id: &str,
    target: Option<&str>,
) -> Result<()> {
    let lane = load_lane(transaction, project_id, id)?;
    if lane.kind != "custom" {
        return Err(Error::InvalidState("内置状态只能隐藏，不能删除".into()));
    }
    if target == Some(id) {
        return Err(Error::InvalidInput("请选择另一状态列".into()));
    }
    let destination = target
        .map(|target| load_lane(transaction, project_id, target))
        .transpose()?;
    let task_ids = transaction
        .prepare(
            "SELECT id FROM project_board_tasks WHERE project_id = ?1 AND status_id = ?2
         ORDER BY ordinal, id",
        )?
        .query_map(params![project_id, id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for task_id in task_ids {
        let destination = destination
            .as_ref()
            .ok_or_else(|| Error::InvalidInput("请先选择任务迁移的目标状态".into()))?;
        let task = load_task(transaction, project_id, &task_id)?;
        move_task(transaction, project_id, &task, destination, None)?;
    }
    transaction.execute(
        "DELETE FROM project_board_lanes WHERE project_id = ?1 AND id = ?2",
        params![project_id, id],
    )?;
    Ok(())
}
