use super::*;
use oint_core::{BackendId, ExecutionMode, PermissionMode, Session, SessionStatus};
use serde_json::json;

fn parent() -> Session {
    Session {
        id: "parent".into(),
        project_id: "project".into(),
        title: "Parent".into(),
        backend: BackendId::Codex,
        model: "current-model".into(),
        reasoning_effort: "high".into(),
        permission_mode: PermissionMode::AskForApproval,
        execution_mode: ExecutionMode::Native,
        status: SessionStatus::Idle,
        created_at: 1,
        updated_at: 1,
        archived: false,
    }
}

fn backend(id: &str) -> BackendView {
    BackendView {
        id: id.into(),
        label: id.into(),
        enabled: true,
        available: true,
        configured_path: String::new(),
        executable_path: String::new(),
        status: "available".into(),
        error: String::new(),
        default_model: "backend-default".into(),
        default_reasoning_effort: "medium".into(),
        models: vec![],
        launch_mode: "direct".into(),
        magpie_executable: String::new(),
        detected_magpie_path: String::new(),
    }
}

#[test]
fn omitted_and_null_configuration_inherit_only_the_matching_backend_and_model() {
    let parent = parent();
    for input in [
        json!({}),
        json!({"model":null,"reasoningEffort":null}),
        json!({"model":"current-model"}),
    ] {
        assert_eq!(
            select(&parent, &backend("codex"), &input).unwrap(),
            ("current-model".into(), "high".into())
        );
    }
    assert_eq!(
        select(&parent, &backend("claude"), &json!({})).unwrap(),
        (String::new(), String::new())
    );
    assert_eq!(
        select(&parent, &backend("codex"), &json!({"model":"different"})).unwrap(),
        ("different".into(), String::new())
    );
}

#[test]
fn explicit_empty_effort_always_keeps_the_cli_default() {
    assert_eq!(
        select(&parent(), &backend("codex"), &json!({"reasoningEffort":""})).unwrap(),
        ("current-model".into(), String::new())
    );
    let mut parent = parent();
    parent.model.clear();
    assert_eq!(
        select(
            &parent,
            &backend("codex"),
            &json!({"model":"","reasoningEffort":""})
        )
        .unwrap(),
        (String::new(), String::new())
    );
}

#[test]
fn explicit_cli_default_model_does_not_reuse_old_models_effort() {
    assert_eq!(
        select(&parent(), &backend("codex"), &json!({"model":""})).unwrap(),
        (String::new(), String::new())
    );
    assert_eq!(
        select(
            &parent(),
            &backend("codex"),
            &json!({"model":"changed","reasoningEffort":"low"})
        )
        .unwrap(),
        ("changed".into(), "low".into())
    );
}

#[test]
fn invalid_or_overlong_configuration_is_rejected_before_creating_workspaces() {
    for input in [
        json!({"model":42}),
        json!({"model":"a".repeat(513)}),
        json!({"reasoningEffort":[]}),
        json!({"reasoningEffort":"a".repeat(129)}),
        json!({"reasoningEffort":"high\0"}),
    ] {
        assert!(select(&parent(), &backend("codex"), &input).is_err());
    }
}
