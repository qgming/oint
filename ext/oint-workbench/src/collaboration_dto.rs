use nsh_core::prelude::*;
use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationStateView {
    pub root: String,
    pub agents: Vec<CollaborationAgentView>,
    #[serde(default)]
    pub native_agents: Vec<NativeCollaborationAgentView>,
    pub tasks: Vec<CollaborationDelegationView>,
    pub team: Option<CollaborationTeamView>,
    pub mailbox: Vec<CollaborationLetterView>,
    pub board: Vec<CollaborationCardView>,
    #[serde(default)]
    pub receipts: Vec<CollaborationReceiptView>,
}

impl CollaborationStateView {
    pub(crate) fn from_value(value: Value) -> Result<Self, String> {
        serde_json::from_value(value).map_err(|error| format!("协作状态格式无效：{error}"))
    }
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationAgentView {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub backend: String,
    pub model: String,
    pub member: bool,
    pub stopped: bool,
    pub cwd: String,
    pub workspace: Option<CollaborationWorkspaceView>,
    #[serde(default)]
    pub status: String,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationWorkspaceView {
    pub mode: String,
    pub branch: String,
    pub base_commit: String,
    pub git_root: String,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct NativeCollaborationAgentView {
    pub id: String,
    pub owner: String,
    pub backend: String,
    pub model: String,
    pub parent_id: String,
    pub parent_tool_id: String,
    pub name: String,
    pub instruction: String,
    pub status: String,
    pub started_at: u64,
    pub updated_at: u64,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationDelegationView {
    pub task_id: String,
    pub parent: String,
    pub child_session_id: String,
    pub request_id: String,
    pub task: String,
    pub status: String,
    pub result: String,
    pub turn: String,
    pub created_at: u64,
    pub finished_at: Option<u64>,
    pub notify: bool,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub fresh_context: bool,
    #[serde(default)]
    pub restart: bool,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationTeamView {
    pub id: String,
    pub name: String,
    pub status: String,
    pub minutes: String,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationLetterView {
    pub id: String,
    pub from: String,
    pub to: String,
    pub text: String,
    pub kind: String,
    pub created_at: u64,
    pub delivered: bool,
    pub turn: String,
    pub error: String,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationCardView {
    pub id: String,
    pub subject: String,
    pub description: String,
    pub owner: String,
    pub status: String,
    pub result: String,
    pub blocked_by: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CollaborationReceiptView {
    pub caller: String,
    pub request: String,
    pub fingerprint: String,
    pub result: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn maps_nested_storage_fields_to_the_typed_bridge() {
        let state = CollaborationStateView::from_value(json!({
            "root": "lead",
            "agents": [{
                "id": "child", "parent": "lead", "name": "reviewer", "backend": "codex",
                "model": "model", "member": false, "stopped": false, "cwd": "D:/work",
                "workspace": {"mode": "worktree", "branch": "oint/child", "baseCommit": "base", "gitRoot": "D:/work"},
                "status": "running"
            }],
            "nativeAgents": [{
                "id": "native", "owner": "child", "backend": "claude", "model": "model",
                "parentId": "parent", "parentToolId": "tool", "name": "native reviewer",
                "instruction": "Inspect changes", "status": "completed", "startedAt": 1,
                "updatedAt": 2, "truncated": false
            }],
            "tasks": [{
                "taskId": "task", "parent": "lead", "childSessionId": "child", "requestId": "request",
                "task": "Inspect changes", "status": "running", "result": "", "turn": "turn",
                "createdAt": 1, "finishedAt": null, "notify": true, "prompt": "Inspect changes",
                "fingerprint": "fingerprint", "freshContext": true, "restart": false
            }],
            "team": {"id": "team", "name": "review", "status": "active", "minutes": ""},
            "mailbox": [{
                "id": "letter", "from": "lead", "to": "child", "text": "Please inspect",
                "kind": "text", "createdAt": 3, "delivered": true, "turn": "turn", "error": ""
            }],
            "board": [{
                "id": "card", "subject": "Review", "description": "Inspect changes", "owner": "child",
                "status": "in_progress", "result": "", "blockedBy": ["previous"]
            }],
            "receipts": [{"caller": "lead", "request": "request", "fingerprint": "fingerprint", "result": "{}"}]
        }))
        .unwrap();
        assert_eq!(state.root, "lead");
        assert_eq!(
            state.agents[0].workspace.as_ref().unwrap().base_commit,
            "base"
        );
        assert_eq!(state.native_agents[0].parent_tool_id, "tool");
        assert!(state.tasks[0].fresh_context);
        assert!(state.tasks[0].finished_at.is_none());
        assert_eq!(state.team.unwrap().id, "team");
        assert_eq!(state.mailbox[0].created_at, 3);
        assert_eq!(state.board[0].blocked_by, ["previous"]);
        assert_eq!(state.receipts[0].result, "{}");
    }

    #[test]
    fn preserves_legacy_defaults_and_rejects_malformed_typed_values() {
        let mut state = json!({
            "root": "lead", "agents": [], "tasks": [], "team": null, "mailbox": [], "board": []
        });
        let mapped = CollaborationStateView::from_value(state.clone()).unwrap();
        assert!(mapped.native_agents.is_empty());
        assert!(mapped.receipts.is_empty());
        state["agents"] = json!([{"id": 12}]);
        assert!(CollaborationStateView::from_value(state).is_err());
    }
}
