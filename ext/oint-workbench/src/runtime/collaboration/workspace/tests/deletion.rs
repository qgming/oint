use super::*;
use crate::runtime::{ChangeStamp, collaboration::GroupStore};
use oint_core::{BackendId, Participant, PermissionMode, Workbench};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::watch;

fn make_actor(data: &Path) -> Actor {
    let store = Workbench::open(data).unwrap();
    let groups = GroupStore::load(&store).unwrap();
    let runtime_id = Workbench::collaboration_id();
    let (changes, _) = watch::channel(ChangeStamp {
        runtime_id: runtime_id.clone(),
        sequence: 1,
        workspace_sequence: 1,
        catalog_sequence: 1,
        index_sequence: 1,
        global_sequence: 1,
        preference_sequence: 1,
        session_change_overflow_sequence: 1,
        session_content_overflow_sequence: 1,
        project_board_overflow_sequence: 1,
        session_sequences: vec![],
        session_content_sequences: vec![],
        project_board_sequences: vec![],
    });
    let skills = crate::runtime::skills::SkillLibrary::open(store.data_dir()).unwrap();
    let wake = Arc::new(crate::runtime::ActorWake::default());
    Actor {
        store,
        fixture: None,
        connections: HashMap::new(),
        attachment_starts: HashMap::new(),
        last: HashMap::new(),
        failures: HashMap::new(),
        catalog: None,
        native_defaults: HashMap::new(),
        model_cache: Arc::new(crate::model_catalog::CatalogCache::open(data)),
        error: None,
        changes,
        runtime_id,
        groups,
        skills,
        code_index: crate::runtime::code_index::CodeIndexRuntime::new(
            data.to_path_buf(),
            wake.clone(),
        ),
        wake,
        user_home: crate::runtime::user_home_directory().unwrap(),
        native_tools: Vec::new(),
        process_stops: Default::default(),
        dirty_sequences: HashMap::new(),
        dirty_revision: 0,
        telemetry: HashMap::new(),
    }
}

fn add_group(actor: &mut Actor, project_id: &str, project_path: &Path) -> (String, Agent) {
    let root = actor
        .store
        .create_session_with_configuration(
            project_id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "主会话",
        )
        .unwrap();
    let mut child = agent(&Workbench::collaboration_id(), project_path);
    child.parent = root.id.clone();
    child.status = "idle".into();
    create(actor, &mut child).unwrap();
    let member = Participant {
        id: child.id.clone(),
        title: child.name.clone(),
        backend: BackendId::Codex,
        model: String::new(),
        reasoning_effort: String::new(),
    };
    let group = Group {
        root: root.id.clone(),
        agents: vec![child.clone()],
        ..Group::default()
    };
    actor
        .groups
        .commit(&actor.store, group, Some(&member))
        .unwrap();
    (root.id, child)
}

fn assert_worktrees_exist(children: &[Agent]) {
    for child in children {
        assert!(Path::new(&child.cwd).join("README.md").is_file());
    }
}

#[test]
fn project_deletion_preflights_later_dirty_group_before_removing_any_worktree() {
    let directory = TempDir::new();
    let (repository, data) = repository(&directory);
    let mut actor = make_actor(&data);
    let project = actor.add_project(repository.to_str().unwrap()).unwrap();
    let (_, first) = add_group(&mut actor, &project.id, &repository);
    let (_, second) = add_group(&mut actor, &project.id, &repository);
    let roots = actor.groups.roots();
    let dirty = actor.groups.get(roots.last().unwrap()).unwrap().agents[0].clone();
    let draft = Path::new(&dirty.cwd).join("draft.txt");
    fs::write(&draft, "retain real uncommitted work\n").unwrap();
    let before = actor.store.overview().unwrap();
    let collaborations = actor.store.collaborations().unwrap();

    let error = actor.remove_project(&project.id).unwrap_err();

    assert!(error.contains("未提交更改"), "{error}");
    assert_eq!(actor.store.overview().unwrap(), before);
    assert_eq!(actor.store.collaborations().unwrap(), collaborations);
    assert_eq!(actor.groups.roots().len(), 2);
    assert_worktrees_exist(&[first, second]);
    assert_eq!(
        fs::read_to_string(draft).unwrap(),
        "retain real uncommitted work\n"
    );
}

#[test]
fn project_deletion_removes_all_clean_groups_but_keeps_other_project_worktrees() {
    let directory = TempDir::new();
    let (repository, data) = repository(&directory);
    let mut actor = make_actor(&data);
    let project = actor.add_project(repository.to_str().unwrap()).unwrap();
    let (first_root, first) = add_group(&mut actor, &project.id, &repository);
    let (second_root, second) = add_group(&mut actor, &project.id, &repository);
    let other_path = repository.join("nested");
    let other_project = actor.add_project(other_path.to_str().unwrap()).unwrap();
    let (other_root, other) = add_group(&mut actor, &other_project.id, &other_path);

    assert!(actor.remove_project(&project.id).unwrap());

    let view = actor.store.overview().unwrap();
    assert_eq!(view.projects.len(), 1);
    assert_eq!(view.projects[0].id, other_project.id);
    assert_eq!(view.sessions.len(), 2);
    assert!(
        view.sessions
            .iter()
            .all(|session| session.project_id == other_project.id)
    );
    assert!(actor.groups.get(&first_root).is_none());
    assert!(actor.groups.get(&second_root).is_none());
    assert!(actor.groups.get(&other_root).is_some());
    assert_eq!(actor.store.collaborations().unwrap().len(), 1);
    for child in [first, second] {
        assert!(!Path::new(&child.cwd).exists());
        let branch = &child.workspace.unwrap().branch;
        assert!(
            git(
                &repository,
                &["show-ref", "--verify", &format!("refs/heads/{branch}")]
            )
            .is_err()
        );
    }
    assert!(Path::new(&other.cwd).join("module.rs").is_file());
    assert_eq!(
        fs::read_to_string(repository.join("README.md")).unwrap(),
        "baseline\n"
    );
}

#[test]
fn session_deletion_preserves_dirty_child_and_removes_clean_child_with_membership_dto() {
    let directory = TempDir::new();
    let (repository, data) = repository(&directory);
    let mut actor = make_actor(&data);
    let project = actor.add_project(repository.to_str().unwrap()).unwrap();
    let (root, child) = add_group(&mut actor, &project.id, &repository);
    let view = actor.overview().unwrap();
    let visible_sessions = view
        .sessions
        .iter()
        .filter(|session| session.collaboration_root_id.is_none())
        .collect::<Vec<_>>();
    assert_eq!(visible_sessions.len(), 1);
    assert_eq!(visible_sessions[0].id, root);
    assert_eq!(
        view.sessions
            .iter()
            .find(|session| session.id == child.id)
            .unwrap()
            .collaboration_root_id
            .as_deref(),
        Some(root.as_str())
    );
    assert_eq!(view.collaboration.len(), 1);
    assert_eq!(view.collaboration[0].session_id, child.id);
    assert_eq!(view.collaboration[0].root_id, root);
    let draft = Path::new(&child.cwd).join("draft.txt");
    fs::write(&draft, "retain child draft\n").unwrap();
    let before = actor.store.overview().unwrap();

    assert!(
        actor
            .delete_session(&root)
            .unwrap_err()
            .contains("未提交更改")
    );

    assert_eq!(actor.store.overview().unwrap(), before);
    assert!(actor.groups.get(&root).is_some());
    assert!(draft.is_file());
    fs::remove_file(&draft).unwrap();

    assert!(actor.delete_session(&root).unwrap());

    let view = actor.overview().unwrap();
    assert_eq!(view.projects.len(), 1);
    assert!(view.sessions.is_empty());
    assert!(view.collaboration.is_empty());
    assert!(actor.store.collaborations().unwrap().is_empty());
    assert!(actor.groups.get(&root).is_none());
    assert!(!Path::new(&child.cwd).exists());
    assert!(repository.join("README.md").is_file());
}

#[test]
fn project_deletion_preflights_core_running_and_awaiting_approval_before_cleanup() {
    let directory = TempDir::new();
    let (repository, data) = repository(&directory);
    let mut actor = make_actor(&data);
    let project = actor.add_project(repository.to_str().unwrap()).unwrap();
    let (_, first) = add_group(&mut actor, &project.id, &repository);
    let (_, second) = add_group(&mut actor, &project.id, &repository);
    let regular = actor
        .store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "独立会话",
        )
        .unwrap();
    for session_id in [&second.id, &regular.id] {
        let turn = actor
            .store
            .start_turn(
                session_id,
                &Workbench::collaboration_id(),
                "stored work in progress",
            )
            .unwrap();
        let running = actor.store.overview().unwrap();

        assert!(actor.remove_project(&project.id).is_err());

        assert_eq!(actor.store.overview().unwrap(), running);
        assert_worktrees_exist(&[first.clone(), second.clone()]);
        actor
            .store
            .request_approval(&turn.id, "stored-approval", "stored approval request")
            .unwrap();
        let waiting = actor.store.overview().unwrap();

        assert!(actor.remove_project(&project.id).is_err());

        assert_eq!(actor.store.overview().unwrap(), waiting);
        assert_worktrees_exist(&[first.clone(), second.clone()]);
        actor
            .store
            .finish_turn(&turn.id, oint_core::TurnStatus::Cancelled)
            .unwrap();
    }

    assert!(actor.remove_project(&project.id).unwrap());
    assert!(actor.store.overview().unwrap().projects.is_empty());
    assert!(!Path::new(&first.cwd).exists());
    assert!(!Path::new(&second.cwd).exists());
}
