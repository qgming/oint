use nsh_core::element::{JsHost, JsIn, JsKind, JsOwned, PropError, TsTypes};
use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use std::io::{self, Write};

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
    pub run_status: String,
    pub run_message: String,
    pub verification: String,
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
                    run_status: task.run_status,
                    run_message: task.run_message,
                    verification: task.verification,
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
#[derive(Debug, PartialEq, Deserialize, Serialize, JsObject)]
#[prop(tag = "action", exact)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum BoardAction {
    #[prop(rename = "get_board")]
    GetBoard {},
    #[prop(rename = "get_task")]
    GetTask { task_id: String },
    #[prop(rename = "list_tasks")]
    ListTasks {
        #[serde(skip_serializing_if = "Option::is_none")]
        query: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        priority: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
    },
    #[prop(rename = "create_task")]
    CreateTask {
        #[serde(skip_serializing_if = "Option::is_none")]
        verification: Option<String>,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        priority: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        deadline: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tags: Option<Vec<String>>,
    },
    #[prop(rename = "update_task")]
    UpdateTask {
        task_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        priority: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        deadline: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tags: Option<Vec<String>>,
    },
    #[prop(rename = "move_task")]
    MoveTask {
        task_id: String,
        status_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        before_task_id: Option<String>,
    },
    #[prop(rename = "delete_task")]
    DeleteTask {
        task_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        confirmed: Option<bool>,
    },
    #[prop(rename = "add_status")]
    AddStatus {
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        auto_start: Option<bool>,
    },
    #[prop(rename = "update_status")]
    UpdateStatus {
        status_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        hidden: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        auto_start: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        position: Option<usize>,
    },
    #[prop(rename = "delete_status")]
    DeleteStatus {
        status_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        move_to_status_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        confirmed: Option<bool>,
    },
    #[prop(rename = "run_task")]
    RunTask { task_id: String },
    #[prop(rename = "run_verified")]
    RunVerified {
        task_id: String,
        verification: String,
    },
    #[prop(rename = "stop_task")]
    StopTask { task_id: String },
    #[prop(rename = "complete_task")]
    CompleteTask { task_id: String },
    #[prop(rename = "report_progress")]
    ReportProgress { task_id: String, message: String },
}

impl BoardAction {
    /// Keep the former JSON request's aggregate byte limit, including escaped
    /// text and field names, without allocating or parsing a JSON string.
    fn validate_size(&self, null_field_bytes: usize) -> Result<(), String> {
        let remaining = oint_core::MAX_INPUT_BYTES.saturating_sub(null_field_bytes);
        serde_json::to_writer(BoardInputLimit(remaining), self)
            .map_err(|_| "看板操作为空或超过长度限制".into())
    }
}

/// The same generated union on the wire. Retain explicit null fields' byte
/// cost (unlike omitted fields), and return decode errors from the async method
/// so its existing project-ID validation order and error prefix stay intact.
pub struct BoardActionInput(Result<(BoardAction, usize), String>);

impl BoardActionInput {
    pub(crate) fn into_action(self) -> Result<BoardAction, String> {
        let (action, null_field_bytes) = self.0?;
        action.validate_size(null_field_bytes)?;
        Ok(action)
    }
}

impl JsValue for BoardActionInput {
    fn ts_type(types: &mut TsTypes) -> String {
        BoardAction::ts_type(types)
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        let decode = || {
            let action = BoardAction::from_js(value)?;
            let mut null_field_bytes = 0;
            for key in value.keys()? {
                let field = value.field(&key)?;
                match field.get().kind() {
                    JsKind::Null => {
                        // Each optional null adds ,"fieldName":null to the JSON
                        // request; the action tag always supplies the first field.
                        null_field_bytes += key.len() + 8;
                    }
                    JsKind::String | JsKind::Array => {
                        // NSH's String decoder replaces lone UTF-16 surrogates.
                        // Its JSON view, like the former serde request, rejects
                        // them. Check text/tags without a JSON string round-trip.
                        field
                            .get()
                            .to_json()
                            .map_err(|_| PropError("文本包含无效 Unicode".into()))?;
                    }
                    _ => {}
                }
            }
            Ok((action, null_field_bytes))
        };
        Ok(Self(decode().map_err(|error: PropError| {
            format!("看板请求格式无效：{error}")
        })))
    }

    fn to_js<'a>(&self, host: &'a dyn JsHost) -> Result<JsOwned<'a>, PropError> {
        let (action, _) = self.0.as_ref().map_err(|error| PropError(error.clone()))?;
        action.to_js(host)
    }
}

struct BoardInputLimit(usize);

impl Write for BoardInputLimit {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(bytes.len())
            .ok_or_else(|| io::Error::other("board input exceeds its byte limit"))?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_core::element::from_json;
    use serde_json::json;

    #[test]
    fn typed_actions_match_the_existing_tool_contract() {
        for input in [
            json!({"action":"get_board"}),
            json!({"action":"get_task", "taskId":"task"}),
            json!({"action":"list_tasks", "query":"查找", "statusId":"backlog", "priority":"high", "agent":"pi"}),
            json!({"action":"create_task", "title":"标题", "description":"正文\n\"quoted\"", "statusId":"backlog", "priority":"high", "agent":"", "deadline":"2027-01-01", "tags":["a", "中文"]}),
            json!({"action":"update_task", "taskId":"task", "title":"New", "description":"", "statusId":"todo", "priority":"none", "agent":"pi", "deadline":"", "tags":[]}),
            json!({"action":"move_task", "taskId":"task", "statusId":"todo", "beforeTaskId":"other"}),
            json!({"action":"delete_task", "taskId":"task", "confirmed":false}),
            json!({"action":"add_status", "title":"Custom", "color":"#123456", "autoStart":true}),
            json!({"action":"update_status", "statusId":"custom", "title":"", "color":"#123456", "hidden":false, "autoStart":false, "position":0}),
            json!({"action":"delete_status", "statusId":"custom", "moveToStatusId":"backlog", "confirmed":true}),
            json!({"action":"run_task", "taskId":"task"}),
            json!({"action":"stop_task", "taskId":"task"}),
            json!({"action":"complete_task", "taskId":"task"}),
            json!({"action":"report_progress", "taskId":"task", "message":"Progress"}),
        ] {
            let typed = from_json::<BoardAction>(&input).unwrap();
            let legacy: BoardAction = serde_json::from_value(input.clone()).unwrap();
            assert_eq!(typed, legacy, "{input}");
            assert_eq!(serde_json::to_value(&typed).unwrap(), input);
            typed.validate_size(0).unwrap();
        }
    }

    #[test]
    fn optional_null_and_missing_fields_keep_patch_and_default_semantics() {
        for (missing, null) in [
            (
                json!({"action":"create_task", "title":"Default agent"}),
                json!({"action":"create_task", "title":"Default agent", "agent":null, "description":null, "tags":null}),
            ),
            (
                json!({"action":"update_task", "taskId":"task"}),
                json!({"action":"update_task", "taskId":"task", "title":null, "description":null, "agent":null, "tags":null}),
            ),
            (
                json!({"action":"update_status", "statusId":"custom"}),
                json!({"action":"update_status", "statusId":"custom", "hidden":null, "autoStart":null, "position":null}),
            ),
        ] {
            let typed = from_json::<BoardAction>(&null).unwrap();
            assert_eq!(typed, from_json::<BoardAction>(&missing).unwrap());
            assert_eq!(typed, serde_json::from_value(null).unwrap());
            assert_eq!(serde_json::to_value(&typed).unwrap(), missing);
        }
    }

    #[test]
    fn typed_actions_reject_unknown_fields_and_invalid_input_instead_of_coercing() {
        for input in [
            json!(null),
            json!([]),
            json!("{\"action\":\"get_board\"}"),
            json!({}),
            json!({"action":"createTask", "title":"Wrong tag"}),
            json!({"action":"unknown"}),
            json!({"action":"get_board", "projectId":"other"}),
            json!({"action":"create_task", "title":"Scoped", "sessionId":"other"}),
            json!({"action":"create_task", "title":"Fields", "taskId":"other"}),
            json!({"action":"stop_task", "taskId":"task", "confirmed":true}),
            json!({"action":"create_task"}),
            json!({"action":"create_task", "title":null}),
            json!({"action":"create_task", "title":42}),
            json!({"action":"update_task", "taskId":true}),
            json!({"action":"create_task", "title":"Tags", "tags":["ok", 42]}),
            json!({"action":"move_task", "taskId":"task"}),
            json!({"action":"delete_task", "taskId":"task", "confirmed":"true"}),
            json!({"action":"update_status", "statusId":"custom", "hidden":0}),
            json!({"action":"update_status", "statusId":"custom", "position":-1}),
            json!({"action":"update_status", "statusId":"custom", "position":1.5}),
            json!({"action":"update_status", "statusId":"custom", "position":1e30}),
        ] {
            assert!(from_json::<BoardAction>(&input).is_err(), "typed: {input}");
            assert!(
                serde_json::from_value::<BoardAction>(input.clone()).is_err(),
                "legacy: {input}"
            );
        }
    }

    #[test]
    fn aggregate_limit_counts_field_names_utf8_and_json_escaping() {
        let mut input =
            json!({"action":"create_task", "title":"大小\n\"\\\u{0000}", "description":""});
        let overhead = serde_json::to_vec(&input).unwrap().len();
        input["description"] = json!("x".repeat(oint_core::MAX_INPUT_BYTES - overhead));
        let typed = from_json::<BoardAction>(&input).unwrap();
        assert_eq!(
            serde_json::to_vec(&typed).unwrap().len(),
            oint_core::MAX_INPUT_BYTES
        );
        typed.validate_size(0).unwrap();

        let mut text = input["description"].as_str().unwrap().to_owned();
        text.push('x');
        input["description"] = json!(text);
        assert_eq!(
            from_json::<BoardAction>(&input)
                .unwrap()
                .validate_size(0)
                .unwrap_err(),
            "看板操作为空或超过长度限制"
        );
    }

    #[test]
    fn bridge_input_keeps_null_field_bytes_and_existing_format_error_prefix() {
        let mut input = json!({"action":"create_task", "title":"Null budget", "description":"", "agent":null, "tags":null});
        let overhead = serde_json::to_vec(&input).unwrap().len();
        input["description"] = json!("x".repeat(oint_core::MAX_INPUT_BYTES - overhead));
        from_json::<BoardActionInput>(&input)
            .unwrap()
            .into_action()
            .unwrap();
        let mut text = input["description"].as_str().unwrap().to_owned();
        text.push('x');
        input["description"] = json!(text);
        assert_eq!(
            from_json::<BoardActionInput>(&input)
                .unwrap()
                .into_action()
                .unwrap_err(),
            "看板操作为空或超过长度限制"
        );
        assert!(
            from_json::<BoardActionInput>(&json!({"action":"create_task", "title":42}))
                .unwrap()
                .into_action()
                .unwrap_err()
                .starts_with("看板请求格式无效：")
        );
    }
}
