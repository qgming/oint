use super::*;
use crate::runtime::collaboration::{state::Group, tests::support::setup};
use serde_json::json;

#[test]
fn omitted_and_null_configuration_use_the_cli_defaults() {
    for input in [json!({}), json!({"model":null,"reasoningEffort":null})] {
        assert_eq!(select(&input).unwrap(), (String::new(), String::new()));
    }
}

#[test]
fn explicit_models_do_not_inherit_the_parent_reasoning_effort() {
    assert_eq!(
        select(&json!({"model":"current-model"})).unwrap(),
        ("current-model".into(), String::new())
    );
    assert_eq!(
        select(&json!({"model":"group/freegpt","reasoningEffort":""})).unwrap(),
        ("group/freegpt".into(), String::new())
    );
}

#[test]
fn explicit_empty_model_and_effort_keep_the_cli_defaults() {
    for input in [
        json!({"model":""}),
        json!({"reasoningEffort":""}),
        json!({"model":"","reasoningEffort":""}),
    ] {
        assert_eq!(select(&input).unwrap(), (String::new(), String::new()));
    }
    assert_eq!(
        select(&json!({"model":"changed","reasoningEffort":"low"})).unwrap(),
        ("changed".into(), "low".into())
    );
    assert_eq!(
        select(&json!({"reasoningEffort":"high"})).unwrap(),
        (String::new(), "high".into())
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
        assert!(select(&input).is_err());
    }
}

#[test]
fn every_cli_ignores_parent_models_and_cached_defaults_when_model_is_omitted() {
    let mut case = setup();
    for entry in &mut case.actor.catalog.as_mut().unwrap().backends {
        entry.default_model = "group/freegpt".into();
        entry.default_reasoning_effort = "cached-effort".into();
    }
    let group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    for backend in ["claude", "codex", "pi", "antigravity", "opencode"] {
        let (agent, participant) = super::super::prepare_agent(
            &mut case.actor,
            &group,
            &case.root,
            &json!({"backend":backend}),
            "backend",
            false,
            None,
        )
        .unwrap();
        assert_eq!(agent.backend, backend);
        assert!(agent.model.is_empty());
        assert!(participant.model.is_empty());
        assert!(participant.reasoning_effort.is_empty());
    }
}

#[test]
fn child_permissions_follow_the_root_without_inheriting_its_model_or_effort() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    for permission in ["ask-for-approval", "auto-edit", "full-access"] {
        case.actor
            .store
            .configure_session_with_effort(&case.root, "codex", "lead-model", permission, "high")
            .unwrap();
        let (agent, participant) = super::super::prepare_agent(
            &mut case.actor,
            &group,
            &case.root,
            &json!({"backend":"opencode"}),
            "backend",
            false,
            None,
        )
        .unwrap();
        let id = agent.id.clone();
        group.agents.push(agent);
        case.actor
            .store
            .save_collaboration(
                &case.root,
                &serde_json::to_string(&group).unwrap(),
                Some(&participant),
            )
            .unwrap();
        let overview = case.actor.store.overview().unwrap();
        let child = overview
            .sessions
            .iter()
            .find(|session| session.id == id)
            .unwrap();
        assert_eq!(child.permission_mode.as_str(), permission);
        assert!(child.model.is_empty());
        assert!(child.reasoning_effort.is_empty());
        assert!(
            overview
                .sessions
                .iter()
                .filter(|session| group.find(&session.id).is_some())
                .all(|session| session.permission_mode.as_str() == permission)
        );
    }
}
