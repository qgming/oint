use super::*;
use crate::runtime::collaboration::{
    state::{BoardPost, Card, Swarm, uid},
    tests::support::setup,
};
use oint_core::Participant;
use serde_json::json;
use std::path::Path;

fn member(group: &mut Group, actor: &Actor) -> Agent {
    let id = uid();
    let agent = Agent {
        id: id.clone(),
        parent: group.root.clone(),
        name: "engineer".into(),
        backend: "codex".into(),
        model: String::new(),
        member: true,
        stopped: true,
        cwd: actor.store.overview().unwrap().projects[0].path.clone(),
        workspace: None,
        status: "stopped".into(),
        role: "worker".into(),
        group: "fix".into(),
        last_read_seq: 0,
        last_woken_seq: 0,
        last_activity_at: 0,
        failed_notified: false,
        stalled_notified: false,
    };
    let participant = Participant {
        id,
        title: agent.name.clone(),
        backend: oint_core::BackendId::Codex,
        model: String::new(),
        reasoning_effort: String::new(),
    };
    group.agents.push(agent.clone());
    group.swarm = Some(Swarm {
        id: uid(),
        name: "swarm".into(),
        status: "active".into(),
        ..Swarm::default()
    });
    actor
        .store
        .save_collaboration(
            &group.root,
            &serde_json::to_string(group).unwrap(),
            Some(&participant),
        )
        .unwrap();
    agent
}

#[test]
fn respawn_inherits_worktree_role_group_and_cli_defaults_with_fresh_worktree() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    let mut old = member(&mut group, &case.actor);
    let workspace = json!({"workspace":"worktree","cli":"codex"});
    initialize_workspace(&case.actor, &workspace, &mut old).unwrap();
    group.agents[0] = old.clone();
    case.actor
        .store
        .save_collaboration(&group.root, &serde_json::to_string(&group).unwrap(), None)
        .unwrap();
    case.actor
        .store
        .configure_session_with_effort(&old.id, "codex", "manual-model", "ask-for-approval", "low")
        .unwrap();
    let old_cwd = Path::new(&old.cwd).to_path_buf();
    assert!(old_cwd.join("README.md").is_file());

    let prepared = prepare(&mut case.actor, &group, &json!({"name":"engineer"})).unwrap();

    assert_ne!(prepared.agent.id, old.id);
    assert_eq!(prepared.agent.workspace.as_ref().unwrap().mode, "worktree");
    assert_eq!(prepared.agent.role, "worker");
    assert_eq!(prepared.agent.group, "fix");
    assert_eq!(prepared.agent.model, "");
    assert!(Path::new(&prepared.agent.cwd).join("README.md").is_file());
    assert_ne!(prepared.agent.cwd, old.cwd);
    assert!(old_cwd.join("README.md").is_file());
    assert!(
        !case
            .actor
            .store
            .overview()
            .unwrap()
            .sessions
            .iter()
            .any(|session| session.id == prepared.agent.id)
    );
    assert_eq!(prepared.participant.model, "");
    assert_eq!(prepared.participant.reasoning_effort, "");
}

#[test]
fn respawn_ignores_model_overrides_and_uses_cli_default_model() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    member(&mut group, &case.actor);
    let actual = prepare(
        &mut case.actor,
        &group,
        &json!({"name":"engineer","model":"changed-model","reasoningEffort":"high"}),
    )
    .unwrap();
    assert_eq!(actual.participant.model, "");
    assert_eq!(actual.participant.reasoning_effort, "");
    assert!(actual.agent.workspace.is_none());
    let actual = prepare(
        &mut case.actor,
        &group,
        &json!({"name":"engineer","cli":"claude","role":"verifier"}),
    )
    .unwrap();
    assert_eq!(actual.participant.backend, oint_core::BackendId::Claude);
    assert_eq!(actual.agent.role, "verifier");
    assert_eq!(actual.participant.model, "");
    assert_eq!(actual.participant.reasoning_effort, "");
}

#[test]
fn respawn_keeps_the_members_cli_but_uses_its_defaults_instead_of_old_models() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    let old = member(&mut group, &case.actor);
    case.actor
        .store
        .configure_session_with_effort(
            &old.id,
            "opencode",
            "group/freegpt",
            "ask-for-approval",
            "high",
        )
        .unwrap();
    for input in [
        json!({"name":"engineer"}),
        json!({"name":"engineer","cli":null}),
    ] {
        let actual = prepare(&mut case.actor, &group, &input).unwrap();
        assert_eq!(actual.agent.backend, "opencode");
        assert_eq!(actual.participant.backend, oint_core::BackendId::OpenCode);
        assert!(actual.agent.model.is_empty());
        assert!(actual.participant.model.is_empty());
        assert!(actual.participant.reasoning_effort.is_empty());
    }
}

#[test]
fn failed_brief_or_role_validation_creates_no_replacement_worktree() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    let mut old = member(&mut group, &case.actor);
    let workspace = json!({"workspace":"worktree"});
    initialize_workspace(&case.actor, &workspace, &mut old).unwrap();
    group.agents[0] = old.clone();
    let before = case.actor.store.overview().unwrap().sessions.len();
    assert!(
        prepare(
            &mut case.actor,
            &group,
            &json!({"name":"engineer","brief":"p".repeat(48 * 1024 + 1)})
        )
        .is_err()
    );
    assert!(
        prepare(
            &mut case.actor,
            &group,
            &json!({"name":"engineer","role":"invalid"})
        )
        .is_err()
    );
    group.board.push(Card {
        id: uid(),
        owner: old.id.clone(),
        subject: "review".into(),
        description: "d".repeat(MAX_INPUT),
        status: "pending".into(),
        result: String::new(),
        blocked_by: vec![],
    });
    assert!(prepare(&mut case.actor, &group, &json!({"name":"engineer"})).is_err());
    assert_eq!(case.actor.store.overview().unwrap().sessions.len(), before);
    let root = Path::new(&case.actor.store.data_dir()).join("worktrees");
    let worktrees = std::fs::read_dir(root).unwrap().count();
    assert_eq!(worktrees, 1);
}

#[test]
fn capacity_is_validated_before_reserving_or_creating_any_workspace() {
    let mut case = setup();
    let mut group = Group {
        root: case.root.clone(),
        ..Group::default()
    };
    let _old = member(&mut group, &case.actor);
    group.posts.resize_with(4_000, || BoardPost {
        seq: 1,
        id: uid(),
        author: group.root.clone(),
        author_name: "coordinator".into(),
        channel: "general".into(),
        kind: "post".into(),
        text: String::new(),
        mentions: vec![],
        mention_names: vec![],
        fyi: vec![],
        created_at: 1,
    });
    assert!(
        prepare(&mut case.actor, &group, &json!({"name":"engineer"}))
            .err()
            .unwrap()
            .contains("容量")
    );
    assert_eq!(case.actor.store.overview().unwrap().sessions.len(), 2);
}
