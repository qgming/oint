use super::*;
use serde_json::json;
use std::sync::Arc;
use std::thread;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("oint-core-test-{}", new_id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup() -> (TempDir, Workbench, Project, Session) {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench.add_project("C:/repo", "repo").unwrap();
    let session = workbench
        .create_session(&project.id, "fixture", "Test")
        .unwrap();
    (directory, workbench, project, session)
}

#[test]
fn project_path_queries_track_metadata_and_removal_without_mutating_state() {
    let (_directory, workbench, project, _session) = setup();
    let revision = workbench.overview().unwrap().revision;
    assert_eq!(
        workbench.project_path(&project.id).unwrap(),
        PathBuf::from(&project.path)
    );
    assert_eq!(
        workbench.first_project_path().unwrap(),
        Some(PathBuf::from(&project.path))
    );
    assert_eq!(workbench.overview().unwrap().revision, revision);
    workbench
        .update_project(&project.id, "Renamed", "code")
        .unwrap();
    assert_eq!(
        workbench.project_path(&project.id).unwrap(),
        PathBuf::from(&project.path)
    );
    assert!(matches!(
        workbench.project_path(""),
        Err(Error::InvalidInput(_))
    ));
    workbench.remove_project(&project.id).unwrap();
    assert!(matches!(
        workbench.project_path(&project.id),
        Err(Error::NotFound(_))
    ));
    assert_eq!(workbench.first_project_path().unwrap(), None);
}

#[test]
fn standalone_sessions_persist_without_project_association() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let session = workbench
        .create_session("", "fixture", "Home session")
        .unwrap();
    assert!(session.project_id.is_empty());
    assert_eq!(
        workbench.overview().unwrap().sessions,
        vec![session.clone()]
    );
    let stored_project_id: Option<String> = workbench
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT project_id FROM sessions WHERE id = ?1",
            [&session.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored_project_id, None);
    assert!(workbench.overview().unwrap().projects.is_empty());
}

#[test]
fn removing_project_does_not_remove_standalone_sessions() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench.add_project("C:/repo", "repo").unwrap();
    let project_session = workbench
        .create_session(&project.id, "fixture", "Project session")
        .unwrap();
    let standalone = workbench
        .create_session("", "fixture", "Home session")
        .unwrap();
    workbench.remove_project(&project.id).unwrap();
    assert_eq!(
        workbench.overview().unwrap().sessions,
        vec![standalone.clone()]
    );
    assert!(matches!(
        workbench.delete_session(&project_session.id),
        Err(Error::NotFound(_))
    ));
}

#[test]
fn agent_settings_and_backend_configuration_are_typed_and_persistent() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let initial = workbench.agent_settings().unwrap();
    assert_eq!(initial.default_backend, BackendId::Claude);
    assert_eq!(
        initial.default_permission_mode,
        PermissionMode::AskForApproval
    );
    assert_eq!(initial.backends.len(), 7);
    assert!(
        initial
            .backends
            .iter()
            .any(|backend| backend.id == BackendId::Omp)
    );

    let configured_path = directory.0.join("tools").join("codex.cmd");
    let configured_path = configured_path.to_str().unwrap();
    let updated = workbench
        .configure_backend("codex", false, configured_path, "configured-model")
        .unwrap();
    let codex = updated
        .backends
        .iter()
        .find(|backend| backend.id == BackendId::Codex)
        .unwrap();
    assert!(!codex.enabled);
    assert_eq!(codex.configured_path, configured_path);
    assert_eq!(codex.default_model, "configured-model");
    let updated = workbench.set_defaults("codex", "full-access").unwrap();
    assert_eq!(updated.default_backend, BackendId::Codex);
    assert_eq!(updated.default_permission_mode, PermissionMode::FullAccess);
    drop(workbench);

    let reopened = Workbench::open(&directory.0).unwrap();
    let settings = reopened.agent_settings().unwrap();
    assert_eq!(settings.default_backend, BackendId::Codex);
    assert_eq!(settings.default_permission_mode, PermissionMode::FullAccess);
    let codex = settings
        .backends
        .iter()
        .find(|backend| backend.id == BackendId::Codex)
        .unwrap();
    assert!(!codex.enabled);
    assert_eq!(codex.configured_path, configured_path);
    assert_eq!(codex.default_model, "configured-model");
}

#[test]
fn current_permission_mode_round_trips() {
    assert!(PermissionMode::parse("cli-default").is_err());
    assert!(PermissionMode::from_db("cli-default").is_err());
    assert!(serde_json::from_str::<PermissionMode>("\"cli-default\"").is_err());
    assert_eq!(
        serde_json::to_string(&PermissionMode::AskForApproval).unwrap(),
        "\"ask-for-approval\""
    );
    assert_eq!(
        PermissionMode::from_db("ask-for-approval").unwrap(),
        PermissionMode::AskForApproval
    );
}

#[test]
fn configuration_rejects_unknown_values_relative_paths_and_oversized_input() {
    let (_directory, workbench, _project, session) = setup();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.configure_backend("unknown", true, "", ""),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.configure_backend("claude", true, "relative/cli", ""),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.configure_backend("claude", true, &"x".repeat(4097), ""),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.configure_backend("claude", true, "", &"m".repeat(513)),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.set_defaults("unknown", "auto-edit"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.set_defaults("fixture", "plan"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.configure_session(&session.id, "unknown", "", "auto-edit"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.configure_session(&session.id, "claude", "", "invalid"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.configure_session(&session.id, "claude", &"m".repeat(513), "auto-edit"),
        Err(Error::LimitExceeded(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
}

#[test]
fn turn_configuration_is_snapshotted_and_archived_sessions_are_read_only() {
    let (_directory, workbench, project, session) = setup();
    let configured = workbench
        .configure_session(&session.id, "codex", "model-a", "ask-for-approval")
        .unwrap();
    assert_eq!(configured.backend, BackendId::Codex);
    assert_eq!(configured.execution_mode, ExecutionMode::Native);
    let turn = workbench
        .start_turn(&session.id, "snapshot-one", "hello")
        .unwrap();
    assert_eq!(turn.configuration.backend, BackendId::Codex);
    assert_eq!(turn.configuration.model, "model-a");
    assert_eq!(
        turn.configuration.permission_mode,
        PermissionMode::AskForApproval
    );
    assert_eq!(turn.configuration.execution_mode, ExecutionMode::Native);

    workbench
        .configure_session(&session.id, "pi", "model-b", "full-access")
        .unwrap();
    let replay = workbench
        .start_turn(&session.id, "snapshot-one", "hello")
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.configuration.backend, BackendId::Codex);
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    let next = workbench
        .start_turn(&session.id, "snapshot-two", "again")
        .unwrap();
    assert_eq!(next.configuration.backend, BackendId::Pi);
    assert_eq!(next.configuration.model, "model-b");
    workbench
        .finish_turn(&next.id, TurnStatus::Completed)
        .unwrap();

    workbench.set_session_archived(&session.id, true).unwrap();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.configure_session(&session.id, "fixture", "", "auto-edit"),
        Err(Error::InvalidState(_))
    ));
    assert!(matches!(
        workbench.rename_session(&session.id, "Archived rename"),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    assert_eq!(before.projects[0].id, project.id);
}

#[test]
fn creates_persists_and_serializes_camel_case_dtos() {
    let (_directory, workbench, _project, session) = setup();
    let turn = workbench.start_turn(&session.id, "cmd-1", "hello").unwrap();
    workbench.append_text(&turn.id, "世界").unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    let overview = workbench.overview().unwrap();
    assert_eq!(overview.sessions[0].status, SessionStatus::Idle);
    let page = workbench.read_messages(&session.id, None, 10).unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[1].text, "世界");
    assert_eq!(page.items[1].text_bytes, 6);
    assert!(!page.items[1].text_truncated);
    assert_eq!(
        serde_json::to_value(&page.items[1]).unwrap()["textBytes"],
        json!(6)
    );
}

#[test]
fn lifecycle_metadata_and_preferences_persist_on_reopen() {
    let (directory, workbench, project, session) = setup();
    assert_eq!(project.icon, "folder");
    assert!(session.created_at > 0);
    assert_eq!(session.created_at, session.updated_at);
    assert!(!session.archived);

    let before = workbench.overview().unwrap().revision;
    let updated_project = workbench
        .update_project(&project.id, "Workbench", "code")
        .unwrap();
    assert_eq!(updated_project.id, project.id);
    assert_eq!(updated_project.path, project.path);
    assert_eq!(updated_project.name, "Workbench");
    assert_eq!(updated_project.icon, "code");
    let renamed = workbench.rename_session(&session.id, "Renamed").unwrap();
    assert_eq!(renamed.created_at, session.created_at);
    assert!(renamed.updated_at >= session.updated_at);
    let archived = workbench.set_session_archived(&session.id, true).unwrap();
    assert_eq!(archived.title, "Renamed");
    assert_eq!(archived.created_at, session.created_at);
    assert!(archived.updated_at >= renamed.updated_at);
    assert!(archived.archived);
    workbench
        .set_preference("selectedSession", &session.id)
        .unwrap();
    workbench.set_preference("appearance", "dark").unwrap();
    workbench.set_preference("selectedSession", "").unwrap();
    let saved = workbench.overview().unwrap();
    assert_eq!(saved.revision, before + 6);
    assert_eq!(saved.projects, vec![updated_project]);
    assert_eq!(saved.sessions, vec![archived.clone()]);

    // Repeating metadata/preferences is a no-op, not another activity update.
    workbench
        .update_project(&project.id, "Workbench", "code")
        .unwrap();
    assert!(matches!(
        workbench.rename_session(&session.id, "Renamed"),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(
        workbench.set_session_archived(&session.id, true).unwrap(),
        archived
    );
    workbench.set_preference("appearance", "dark").unwrap();
    assert_eq!(workbench.overview().unwrap(), saved);
    let preferences = workbench.get_preferences().unwrap();
    assert_eq!(
        preferences,
        vec![
            ("appearance".into(), "dark".into()),
            ("selectedSession".into(), "".into())
        ]
    );
    drop(workbench);

    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(reopened.overview().unwrap(), saved);
    assert_eq!(reopened.get_preferences().unwrap(), preferences);
    let restored = reopened.set_session_archived(&session.id, false).unwrap();
    assert!(!restored.archived);
    assert_eq!(restored.created_at, session.created_at);
    assert!(restored.updated_at >= archived.updated_at);
    reopened
        .start_turn(&session.id, "restored", "hello again")
        .unwrap();
}

#[test]
fn project_image_avatars_persist_and_can_return_to_initials() {
    let (directory, workbench, project, _session) = setup();
    let builtin = workbench
        .update_project(&project.id, "Avatar project", "oint")
        .unwrap();
    assert_eq!(builtin.icon, "oint");
    assert_eq!(builtin.path, project.path);
    let bytes = b"project avatar image bytes";
    let hash = workbench.put_blob(bytes).unwrap();
    let icon = format!("image:{hash}");
    let saved = workbench
        .update_project(&project.id, "Avatar project", &icon)
        .unwrap();
    let overview = workbench.overview().unwrap();
    assert_eq!(overview.projects, vec![saved]);
    workbench
        .update_project(&project.id, "Avatar project", &icon)
        .unwrap();
    assert_eq!(workbench.overview().unwrap(), overview);
    drop(workbench);

    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(reopened.overview().unwrap(), overview);
    assert_eq!(
        reopened.read_blob(&hash, 0, bytes.len()).unwrap(),
        bytes.to_vec()
    );
    let restored = reopened
        .update_project(&project.id, "Avatar project", "folder")
        .unwrap();
    assert_eq!(restored.path, project.path);
    assert_eq!(reopened.overview().unwrap().projects, vec![restored]);
    let icon_count: i64 = reopened
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM project_icons", [], |row| row.get(0))
        .unwrap();
    assert_eq!(icon_count, 0);
}

#[test]
fn project_image_avatars_reject_missing_empty_and_oversized_blobs() {
    let (_directory, workbench, project, _session) = setup();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.update_project(
            &project.id,
            "Avatar project",
            &format!("image:{}", "0".repeat(64))
        ),
        Err(Error::BlobMissing(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    let max_size_image = vec![0; project_icons::MAX_IMAGE_BYTES];
    let max_size_hash = workbench.put_blob(&max_size_image).unwrap();
    let max_size_icon = format!("image:{max_size_hash}");
    let saved = workbench
        .update_project(&project.id, "Avatar project", &max_size_icon)
        .unwrap();
    assert_eq!(saved.icon, max_size_icon);
    for bytes in [Vec::new(), vec![0; project_icons::MAX_IMAGE_BYTES + 1]] {
        let hash = workbench.put_blob(&bytes).unwrap();
        let before = workbench.overview().unwrap();
        assert!(matches!(
            workbench.update_project(&project.id, "Avatar project", &format!("image:{hash}")),
            Err(Error::LimitExceeded(_))
        ));
        assert_eq!(workbench.overview().unwrap(), before);
    }
}

#[test]
fn active_sessions_can_be_renamed_but_not_archived() {
    let (_directory, workbench, _project, session) = setup();
    let turn = workbench
        .start_turn(&session.id, "archive-guard", "input")
        .unwrap();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.set_session_archived(&session.id, true),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    let renamed = workbench
        .rename_session(&session.id, "While running")
        .unwrap();
    assert_eq!(renamed.status, SessionStatus::Running);
    assert_eq!(renamed.created_at, session.created_at);
    let approval = workbench
        .request_approval(&turn.id, "archive-approval", "approve")
        .unwrap();
    assert!(matches!(
        workbench.set_session_archived(&session.id, true),
        Err(Error::InvalidState(_))
    ));
    let renamed = workbench
        .rename_session(&session.id, "While approving")
        .unwrap();
    assert_eq!(renamed.status, SessionStatus::AwaitingApproval);
    workbench
        .answer_approval(&approval.id, &turn.id, true)
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    workbench.set_session_archived(&session.id, true).unwrap();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.start_turn(&session.id, "archived-new", "input"),
        Err(Error::InvalidState(_))
    ));
    assert!(matches!(
        workbench.start_turn(&session.id, "archive-guard", "input"),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    assert_eq!(
        workbench
            .read_messages(&session.id, None, 10)
            .unwrap()
            .items
            .len(),
        1
    );
    workbench.set_session_archived(&session.id, false).unwrap();
    let replay = workbench
        .start_turn(&session.id, "archive-guard", "input")
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.id, turn.id);
    assert_eq!(replay.status, TurnStatus::Completed);
}

#[test]
fn delete_session_removes_only_inactive_session_history_and_children() {
    let (_directory, workbench, _project, session) = setup();
    let turn = workbench
        .start_turn(&session.id, "delete-session", "local fixture input")
        .unwrap();
    workbench.append_text(&turn.id, "fixture response").unwrap();
    let approval = workbench
        .request_approval(&turn.id, "delete-approval", "fixture approval")
        .unwrap();

    let awaiting = workbench.overview().unwrap();
    assert!(matches!(
        workbench.delete_session(&session.id),
        Err(Error::InvalidState(message)) if message.contains("active session")
    ));
    assert_eq!(workbench.overview().unwrap(), awaiting);

    workbench
        .answer_approval(&approval.id, &turn.id, true)
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    let before_delete = workbench.overview().unwrap();
    assert!(matches!(
        workbench.delete_session("missing-session"),
        Err(Error::NotFound(_))
    ));
    workbench.delete_session(&session.id).unwrap();

    let connection = workbench.lock_connection().unwrap();
    for (table, column) in [
        ("sessions", "id"),
        ("turns", "session_id"),
        ("messages", "session_id"),
        ("message_chunks", "message_id"),
        ("approvals", "session_id"),
    ] {
        let query = if table == "message_chunks" {
            "SELECT COUNT(*) FROM message_chunks WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?1)".to_owned()
        } else {
            format!("SELECT COUNT(*) FROM {table} WHERE {column} = ?1")
        };
        let count: i64 = connection
            .query_row(&query, [&session.id], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0, "{table} rows should be removed");
    }
    drop(connection);
    let after_delete = workbench.overview().unwrap();
    assert!(after_delete.sessions.is_empty());
    assert_eq!(after_delete.projects, before_delete.projects);
    assert_eq!(after_delete.revision, before_delete.revision + 1);
}

#[test]
fn remove_project_is_atomic_around_active_sessions_and_keeps_project_directory() {
    let directory = TempDir::new();
    let home = directory.0.join("home");
    let project_path = directory.0.join("external-project");
    fs::create_dir(&project_path).unwrap();
    let workbench = Workbench::open(home).unwrap();
    let project = workbench
        .add_project(project_path.to_str().unwrap(), "external-project")
        .unwrap();
    let session = workbench
        .create_session(&project.id, "fixture", "Test")
        .unwrap();
    let marker = project_path.join("preserve-this-file");
    fs::write(&marker, b"project files are outside the workbench").unwrap();
    let other = workbench
        .create_session(&project.id, "fixture", "Other")
        .unwrap();
    let old_turn = workbench
        .start_turn(
            &session.id,
            "project-delete-history",
            "preserve no database history",
        )
        .unwrap();
    workbench.append_text(&old_turn.id, "old response").unwrap();
    workbench
        .finish_turn(&old_turn.id, TurnStatus::Completed)
        .unwrap();
    let active_turn = workbench
        .start_turn(&other.id, "project-delete-active", "still active")
        .unwrap();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.remove_project(&project.id),
        Err(Error::InvalidState(message)) if message.contains("active session")
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    assert_eq!(
        workbench
            .read_messages(&session.id, None, 10)
            .unwrap()
            .items
            .len(),
        2,
        "a rejected project deletion must not partially delete idle sessions"
    );
    workbench
        .finish_turn(&active_turn.id, TurnStatus::Completed)
        .unwrap();
    let before_delete = workbench.overview().unwrap();
    assert!(matches!(
        workbench.remove_project("missing-project"),
        Err(Error::NotFound(_))
    ));
    workbench.remove_project(&project.id).unwrap();
    assert!(
        marker.is_file(),
        "project directory and files must be untouched"
    );

    let connection = workbench.lock_connection().unwrap();
    for table in [
        "projects",
        "sessions",
        "turns",
        "messages",
        "message_chunks",
        "approvals",
    ] {
        let count: i64 = connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table} rows should be removed");
    }
    drop(connection);
    let after_delete = workbench.overview().unwrap();
    assert!(after_delete.projects.is_empty());
    assert!(after_delete.sessions.is_empty());
    assert_eq!(after_delete.revision, before_delete.revision + 1);
    drop(directory);
}

#[test]
fn session_activity_timestamps_follow_mutations_not_replays() {
    let (_directory, workbench, _project, session) = setup();
    fn make_stale(workbench: &Workbench, id: &str) {
        workbench
            .lock_connection()
            .unwrap()
            .execute("UPDATE sessions SET updated_at = 1 WHERE id = ?1", [id])
            .unwrap();
    }
    fn check_updated(workbench: &Workbench, session: &Session) {
        let current = workbench.overview().unwrap().sessions.remove(0);
        assert!(current.updated_at > 1);
        assert_eq!(current.created_at, session.created_at);
    }
    make_stale(&workbench, &session.id);
    workbench.rename_session(&session.id, "New title").unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    workbench.set_session_archived(&session.id, true).unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    workbench.set_session_archived(&session.id, false).unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    let turn = workbench
        .start_turn(&session.id, "timestamp-turn", "input")
        .unwrap();
    check_updated(&workbench, &session);
    let before_replay = workbench.overview().unwrap();
    assert!(
        workbench
            .start_turn(&session.id, "timestamp-turn", "input")
            .unwrap()
            .replayed
    );
    workbench.append_text(&turn.id, "").unwrap();
    assert_eq!(workbench.overview().unwrap(), before_replay);
    make_stale(&workbench, &session.id);
    workbench.append_text(&turn.id, "first").unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    workbench.append_text(&turn.id, "second").unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    let approval = workbench
        .request_approval(&turn.id, "timestamp-approval", "approve")
        .unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    workbench
        .answer_approval(&approval.id, &turn.id, true)
        .unwrap();
    check_updated(&workbench, &session);
    make_stale(&workbench, &session.id);
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    check_updated(&workbench, &session);
    let before_repeat = workbench.overview().unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    assert_eq!(workbench.overview().unwrap(), before_repeat);
}

#[test]
fn metadata_and_preferences_reject_invalid_or_unbounded_input() {
    let (_directory, workbench, project, session) = setup();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.update_project(&project.id, " ", "code"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.update_project(&project.id, &"x".repeat(513), "code"),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.update_project(&project.id, "Name", "unknown"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.update_project("missing", "Name", "folder"),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workbench.rename_session(&session.id, " \n"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.rename_session(&session.id, &"x".repeat(1025)),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.rename_session("missing", "Name"),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workbench.set_session_archived("missing", true),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workbench.set_preference("", "value"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.set_preference(&"x".repeat(65), "value"),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.set_preference("key", &"x".repeat(MAX_PREFERENCE_VALUE_BYTES + 1)),
        Err(Error::LimitExceeded(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    for index in 0..MAX_PREFERENCES {
        workbench
            .set_preference(&format!("key-{index}"), "value")
            .unwrap();
    }
    assert!(matches!(
        workbench.set_preference("extra", "value"),
        Err(Error::LimitExceeded(_))
    ));
    workbench.set_preference("key-0", "changed").unwrap();
    assert_eq!(workbench.get_preferences().unwrap().len(), MAX_PREFERENCES);
}

#[test]
fn future_schema_is_rejected_without_changing_database() {
    let directory = TempDir::new();
    let database = directory.0.join(DB_FILE);
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO meta(key, value) VALUES ('schema_version', '999');
         CREATE TABLE existing_data(value TEXT NOT NULL);
         INSERT INTO existing_data(value) VALUES ('keep this data');",
        )
        .unwrap();
    drop(connection);
    let original = fs::read(&database).unwrap();
    assert!(
        matches!(Workbench::open(&directory.0), Err(Error::SchemaMismatch { expected: SCHEMA_VERSION, found }) if found == "999")
    );
    assert_eq!(fs::read(&database).unwrap(), original);
    let connection = Connection::open(&database).unwrap();
    assert_eq!(
        connection
            .query_row("SELECT value FROM existing_data", [], |row| row
                .get::<_, String>(0))
            .unwrap(),
        "keep this data"
    );
}

#[test]
fn schema_v6_migration_adds_task_verification_and_rejects_future_schema() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench
        .add_project(directory.0.join("repo").to_str().unwrap(), "repo")
        .unwrap();
    workbench.ensure_project_board(&project.id).unwrap();
    let board = workbench
        .project_board_action(
            &project.id,
            ProjectBoardAction::CreateTask(ProjectBoardTaskSpec {
                id: "legacy-task",
                title: "Existing v6 task",
                description: "must survive migration",
                status_id: "backlog",
                priority: "medium",
                agent: Some("claude"),
                deadline: "",
                tags: &[],
            }),
        )
        .unwrap();
    assert_eq!(board.tasks.len(), 1);
    drop(workbench);

    let database = directory.0.join(DB_FILE);
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "ALTER TABLE project_board_tasks DROP COLUMN verification;
             UPDATE meta SET value = '6' WHERE key = 'schema_version';",
        )
        .unwrap();
    assert!(!schema::table_has_column(&connection, "project_board_tasks", "verification").unwrap());
    drop(connection);

    let workbench = Workbench::open(&directory.0).unwrap();
    {
        let connection = workbench.lock_connection().unwrap();
        let version: String = connection
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, "7");
        assert_eq!(version, SCHEMA_VERSION.to_string());
        assert!(
            schema::table_has_column(&connection, "project_board_tasks", "verification").unwrap()
        );

        let mut statement = connection
            .prepare("PRAGMA table_info(project_board_tasks)")
            .unwrap();
        let verification_columns = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap()
            .into_iter()
            .filter(|(name, _, _, _)| name == "verification")
            .collect::<Vec<_>>();
        assert_eq!(
            verification_columns,
            vec![(
                "verification".to_string(),
                "TEXT".to_string(),
                1,
                Some("''".to_string())
            )]
        );

        let (verification, title): (String, String) = connection
            .query_row(
                "SELECT verification, title FROM project_board_tasks WHERE project_id = ?1 AND id = 'legacy-task'",
                [&project.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(verification, "");
        assert_eq!(title, "Existing v6 task");
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0
        );
    }
    drop(workbench);

    let reopened = Workbench::open(&directory.0).unwrap();
    assert!(
        schema::table_has_column(
            &reopened.lock_connection().unwrap(),
            "project_board_tasks",
            "verification"
        )
        .unwrap()
    );
    drop(reopened);

    let future_directory = TempDir::new();
    let future_database = future_directory.0.join(DB_FILE);
    let connection = Connection::open(&future_database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta(key, value) VALUES ('schema_version', '999');
             CREATE TABLE existing_data(value TEXT NOT NULL);
             INSERT INTO existing_data(value) VALUES ('keep this data');",
        )
        .unwrap();
    drop(connection);
    let original = fs::read(&future_database).unwrap();
    assert!(
        matches!(Workbench::open(&future_directory.0), Err(Error::SchemaMismatch { expected: SCHEMA_VERSION, found }) if found == "999")
    );
    assert_eq!(fs::read(&future_database).unwrap(), original);
}

#[test]
fn schema_v1_migration_preserves_session_rows_indexes_and_foreign_keys() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench.add_project("C:/repo", "repo").unwrap();
    let session = workbench
        .create_session(&project.id, "fixture", "Migrated session")
        .unwrap();
    let turn = workbench
        .start_turn(&session.id, "migration-turn", "preserved input")
        .unwrap();
    workbench.append_text(&turn.id, "preserved output").unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    workbench
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE sessions SET native_context = 'native-ref', reasoning_effort = 'high', archived = 1 WHERE id = ?1",
            [&session.id],
        )
        .unwrap();
    let migrated_session = workbench.overview().unwrap().sessions.remove(0);
    drop(workbench);

    let database = directory.0.join(DB_FILE);
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = OFF;
             BEGIN IMMEDIATE;
             CREATE TABLE sessions_v1 (
                 id TEXT PRIMARY KEY NOT NULL,
                 project_id TEXT NOT NULL REFERENCES projects(id),
                 title TEXT NOT NULL,
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 model TEXT NOT NULL,
                 reasoning_effort TEXT NOT NULL DEFAULT '',
                 permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                 execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                 native_context TEXT,
                 status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'awaitingApproval', 'interrupted')),
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL,
                 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1))
             );
             INSERT INTO sessions_v1 SELECT id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, native_context, status, created_at, updated_at, archived FROM sessions;
             DROP INDEX sessions_project_idx;
             DROP TABLE sessions;
             ALTER TABLE sessions_v1 RENAME TO sessions;
             CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);
             UPDATE meta SET value = '1' WHERE key = 'schema_version';
             COMMIT;",
        )
        .unwrap();
    drop(connection);

    let workbench = Workbench::open(&directory.0).unwrap();
    let overview = workbench.overview().unwrap();
    assert_eq!(overview.projects, vec![project]);
    assert_eq!(overview.sessions, vec![migrated_session]);
    let connection = workbench.lock_connection().unwrap();
    let native_context: Option<String> = connection
        .query_row(
            "SELECT native_context FROM sessions WHERE id = ?1",
            [&session.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(native_context.as_deref(), Some("native-ref"));
    assert_eq!(
        connection
            .query_row(
                "SELECT COUNT(*) FROM turns WHERE session_id = ?1",
                [&session.id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
    assert_eq!(
        connection
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE session_id = ?1",
                [&session.id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        2
    );
    let violations: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
    let index_columns = {
        let mut statement = connection
            .prepare("PRAGMA index_info(sessions_project_idx)")
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(2))
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(index_columns, vec!["project_id", "created_at", "id"]);
    drop(connection);

    let standalone = workbench
        .create_session("", "fixture", "After migration")
        .unwrap();
    assert!(standalone.project_id.is_empty());
    assert_eq!(workbench.overview().unwrap().sessions.len(), 2);
}

#[test]
fn schema_v3_migration_adds_omp_without_losing_sessions_or_turns() {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench
        .add_project(
            directory.0.join("project").to_str().unwrap(),
            "omp-migration",
        )
        .unwrap();
    let session = workbench
        .create_session(&project.id, "claude", "Existing session")
        .unwrap();
    let turn = workbench
        .start_turn(&session.id, "omp-migration-turn", "preserved")
        .unwrap();
    workbench.append_text(&turn.id, "response").unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    drop(workbench);

    let connection = Connection::open(directory.0.join(DB_FILE)).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = OFF;
             BEGIN IMMEDIATE;
             CREATE TABLE sessions_v3 (
                 id TEXT PRIMARY KEY NOT NULL,
                 project_id TEXT REFERENCES projects(id),
                 title TEXT NOT NULL,
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 model TEXT NOT NULL,
                 reasoning_effort TEXT NOT NULL DEFAULT '',
                 permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                 execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                 session_mode TEXT NOT NULL DEFAULT 'default' CHECK(session_mode IN ('default', 'persistent')),
                 native_context TEXT,
                 status TEXT NOT NULL CHECK(status IN ('idle', 'running', 'awaitingApproval', 'interrupted')),
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL,
                 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1))
             );
             INSERT INTO sessions_v3 SELECT id, project_id, title, backend, model, reasoning_effort, permission_mode, execution_mode, session_mode, native_context, status, created_at, updated_at, archived FROM sessions;
             DROP TABLE sessions;
             ALTER TABLE sessions_v3 RENAME TO sessions;
             CREATE INDEX sessions_project_idx ON sessions(project_id, created_at, id);

             CREATE TABLE turns_v3 (
                 id TEXT PRIMARY KEY NOT NULL,
                 session_id TEXT NOT NULL REFERENCES sessions(id),
                 command_id TEXT NOT NULL,
                 input TEXT NOT NULL,
                 input_hash TEXT NOT NULL,
                 backend TEXT NOT NULL CHECK(backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 model TEXT NOT NULL,
                 reasoning_effort TEXT NOT NULL DEFAULT '',
                 permission_mode TEXT NOT NULL CHECK(permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access')),
                 execution_mode TEXT NOT NULL CHECK(execution_mode = CASE WHEN backend = 'fixture' THEN 'fixture' ELSE 'native' END),
                 session_mode TEXT NOT NULL DEFAULT 'default' CHECK(session_mode IN ('default', 'persistent')),
                 status TEXT NOT NULL CHECK(status IN ('running', 'awaitingApproval', 'completed', 'failed', 'cancelled', 'interrupted')),
                 assistant_message_id TEXT,
                 started_at INTEGER NOT NULL,
                 finished_at INTEGER,
                 UNIQUE(command_id)
             );
             INSERT INTO turns_v3 SELECT id, session_id, command_id, input, input_hash, backend, model, reasoning_effort, permission_mode, execution_mode, session_mode, status, assistant_message_id, started_at, finished_at FROM turns;
             DROP INDEX turns_one_active_idx;
             DROP INDEX turns_session_state_idx;
             DROP TABLE turns;
             ALTER TABLE turns_v3 RENAME TO turns;
             CREATE UNIQUE INDEX turns_one_active_idx ON turns(session_id) WHERE status IN ('running', 'awaitingApproval');
             CREATE INDEX turns_session_state_idx ON turns(session_id, status, started_at);

             CREATE TABLE backend_settings_v3 (
                 id TEXT PRIMARY KEY NOT NULL CHECK(id IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 ordinal INTEGER NOT NULL UNIQUE,
                 enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
                 configured_path TEXT NOT NULL,
                 default_model TEXT NOT NULL,
                 launch_mode TEXT NOT NULL DEFAULT 'direct' CHECK(launch_mode IN ('direct', 'magpie')),
                 magpie_executable TEXT NOT NULL DEFAULT ''
             );
             INSERT INTO backend_settings_v3 SELECT id, ordinal, enabled, configured_path, default_model, launch_mode, magpie_executable FROM backend_settings WHERE id != 'omp';
             DROP TABLE backend_settings;
             ALTER TABLE backend_settings_v3 RENAME TO backend_settings;
             CREATE TABLE agent_defaults_v3 (
                 id INTEGER PRIMARY KEY CHECK(id = 1),
                 default_backend TEXT NOT NULL CHECK(default_backend IN ('claude', 'codex', 'pi', 'antigravity', 'opencode', 'fixture')),
                 default_permission_mode TEXT NOT NULL CHECK(default_permission_mode IN ('ask-for-approval', 'auto-edit', 'full-access'))
             );
             INSERT INTO agent_defaults_v3 SELECT id, default_backend, default_permission_mode FROM agent_defaults;
             DROP TABLE agent_defaults;
             ALTER TABLE agent_defaults_v3 RENAME TO agent_defaults;
             UPDATE meta SET value='3' WHERE key='schema_version';
             COMMIT;",
        )
        .unwrap();
    drop(connection);

    let workbench = Workbench::open(&directory.0).unwrap();
    assert_eq!(workbench.overview().unwrap().sessions[0].id, session.id);
    let settings = workbench.configure_backend("omp", true, "", "").unwrap();
    assert!(
        settings
            .backends
            .iter()
            .any(|backend| backend.id == BackendId::Omp)
    );
    let selected = workbench.set_defaults("omp", "ask-for-approval").unwrap();
    assert_eq!(selected.default_backend, BackendId::Omp);
    let connection = workbench.lock_connection().unwrap();
    let turn_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM turns WHERE session_id=?1",
            [&session.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(turn_count, 1);
    let versions = connection
        .query_row(
            "SELECT value FROM meta WHERE key='schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap();
    assert_eq!(versions, SCHEMA_VERSION.to_string());
    let violations: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn keyset_pagination_is_bounded_and_ordered() {
    let (_directory, workbench, _project, session) = setup();
    for index in 0..105 {
        let command = format!("cmd-{index}");
        let turn = workbench
            .start_turn(&session.id, &command, &format!("input-{index}"))
            .unwrap();
        workbench
            .finish_turn(&turn.id, TurnStatus::Completed)
            .unwrap();
    }
    let first = workbench.read_messages(&session.id, None, 100).unwrap();
    assert_eq!(first.items.len(), 100);
    assert_eq!(first.items.first().unwrap().sequence, 6);
    assert_eq!(first.next_before, Some(6));
    let second = workbench
        .read_messages(&session.id, first.next_before, 100)
        .unwrap();
    assert_eq!(second.items.len(), 5);
    assert!(second.items.last().unwrap().sequence < first.items.first().unwrap().sequence);
    assert_eq!(second.next_before, None);
    assert!(matches!(
        workbench.read_messages(&session.id, None, 101),
        Err(Error::LimitExceeded(_))
    ));
}

#[test]
fn command_idempotency_and_fingerprint_conflicts() {
    let (_directory, workbench, _project, session) = setup();
    let first = workbench.start_turn(&session.id, "same", "input").unwrap();
    let replay = workbench.start_turn(&session.id, "same", "input").unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.id, first.id);
    assert!(matches!(
        workbench.start_turn(&session.id, "same", "other"),
        Err(Error::Conflict(_))
    ));
    assert!(matches!(
        workbench.start_turn(&session.id, "another", "input"),
        Err(Error::Conflict(_))
    ));
    workbench
        .finish_turn(&first.id, TurnStatus::Completed)
        .unwrap();
    let replay_after_finish = workbench.start_turn(&session.id, "same", "input").unwrap();
    assert!(replay_after_finish.replayed);
}

#[test]
fn replay_turn_is_read_only_for_new_matching_and_conflicting_commands() {
    let (_directory, workbench, project, session) = setup();
    let other = workbench
        .create_session(&project.id, "fixture", "Other")
        .unwrap();
    let attachment = workbench
        .store_attachment("notes.md", "text/markdown", b"notes")
        .unwrap();
    let before = workbench.overview().unwrap();
    assert!(
        workbench
            .replay_turn(&session.id, "new", "", std::slice::from_ref(&attachment))
            .unwrap()
            .is_none()
    );
    assert_eq!(workbench.overview().unwrap(), before);
    assert!(
        workbench
            .read_messages(&session.id, None, 10)
            .unwrap()
            .items
            .is_empty()
    );

    let turn = workbench
        .start_turn_with_attachments(
            &session.id,
            "replay",
            "read",
            std::slice::from_ref(&attachment),
        )
        .unwrap();
    let before = workbench.overview().unwrap();
    let messages = workbench.read_messages(&session.id, None, 10).unwrap();
    let connection = workbench.lock_connection().unwrap();
    let total_changes = connection.total_changes();
    drop(connection);
    let replay = workbench
        .replay_turn(
            &session.id,
            "replay",
            "read",
            std::slice::from_ref(&attachment),
        )
        .unwrap()
        .unwrap();
    assert_eq!(replay.id, turn.id);
    assert!(replay.replayed);
    assert_eq!(replay.configuration, turn.configuration);
    assert!(
        workbench
            .replay_turn(
                &session.id,
                "another",
                "read",
                std::slice::from_ref(&attachment)
            )
            .unwrap()
            .is_none()
    );
    assert!(matches!(
        workbench.replay_turn(
            &session.id,
            "replay",
            "changed",
            std::slice::from_ref(&attachment)
        ),
        Err(Error::Conflict(_))
    ));
    let renamed = MessageAttachment {
        name: "renamed.md".into(),
        ..attachment.clone()
    };
    assert!(matches!(
        workbench.replay_turn(&session.id, "replay", "read", &[renamed]),
        Err(Error::Conflict(_))
    ));
    assert!(matches!(
        workbench.replay_turn(
            &other.id,
            "replay",
            "read",
            std::slice::from_ref(&attachment)
        ),
        Err(Error::Conflict(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    assert_eq!(
        workbench.read_messages(&session.id, None, 10).unwrap(),
        messages
    );
    assert_eq!(
        workbench.lock_connection().unwrap().total_changes(),
        total_changes
    );
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    assert_eq!(
        workbench
            .replay_turn(
                &session.id,
                "replay",
                "read",
                std::slice::from_ref(&attachment)
            )
            .unwrap()
            .unwrap()
            .status,
        TurnStatus::Completed
    );
}

#[test]
fn active_turn_input_returns_full_input_and_attachments_only_while_running() {
    let (_directory, workbench, _project, session) = setup();
    let input = format!("{} tail", "long input ".repeat(9000));
    let attachment = workbench
        .store_attachment("notes.md", "text/markdown", b"retry attachment")
        .unwrap();
    let turn = workbench
        .start_turn_with_attachments(
            &session.id,
            "retry-input",
            &input,
            std::slice::from_ref(&attachment),
        )
        .unwrap();

    assert_eq!(
        workbench.active_turn_input(&session.id, &turn.id).unwrap(),
        (input, vec![attachment])
    );
    assert!(matches!(
        workbench.active_turn_input("missing", &turn.id),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workbench.active_turn_input(&session.id, "missing"),
        Err(Error::NotFound(_))
    ));

    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    assert!(matches!(
        workbench.active_turn_input(&session.id, &turn.id),
        Err(Error::InvalidState(_))
    ));
}

#[test]
fn replay_turn_validates_session_and_attachment_metadata_without_mutating() {
    let (_directory, workbench, _project, session) = setup();
    let attachment = workbench
        .store_attachment("notes.md", "text/markdown", b"notes")
        .unwrap();
    let before = workbench.overview().unwrap();
    assert!(matches!(
        workbench.replay_turn("missing", "new", "input", &[]),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workbench.replay_turn(&session.id, "new", "", &[]),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.replay_turn(
            &session.id,
            "new",
            "",
            &[MessageAttachment {
                name: "../notes.md".into(),
                ..attachment.clone()
            }]
        ),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.replay_turn(
            &session.id,
            "new",
            "",
            &[MessageAttachment {
                hash: "0".repeat(64),
                id: "0".repeat(64),
                ..attachment
            }]
        ),
        Err(Error::BlobMissing(_))
    ));
    assert_eq!(workbench.overview().unwrap(), before);
    workbench.set_session_archived(&session.id, true).unwrap();
    let archived = workbench.overview().unwrap();
    assert!(matches!(
        workbench.replay_turn(&session.id, "new", "input", &[]),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), archived);
}

#[test]
fn first_prompt_names_only_default_sessions_and_manual_titles_survive() {
    let (_directory, workbench, project, _) = setup();
    let session = workbench
        .create_session(&project.id, "fixture", DEFAULT_SESSION_TITLE)
        .unwrap();
    let turn = workbench
        .start_turn(
            &session.id,
            "first-prompt",
            "  Implement session search\nwith tests",
        )
        .unwrap();
    assert_eq!(
        workbench
            .overview()
            .unwrap()
            .sessions
            .iter()
            .find(|item| item.id == session.id)
            .unwrap()
            .title,
        "Implement session search"
    );
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();

    let manual = workbench
        .create_session(&project.id, "fixture", "Untouched default")
        .unwrap();
    workbench
        .rename_session(&manual.id, "My session name")
        .unwrap();
    workbench
        .start_turn(&manual.id, "manual-prompt", "another prompt")
        .unwrap();
    let saved = workbench.overview().unwrap();
    assert_eq!(
        saved
            .sessions
            .iter()
            .find(|item| item.id == manual.id)
            .unwrap()
            .title,
        "My session name"
    );
}

#[test]
fn approval_is_bound_to_turn_and_is_one_time() {
    let (_directory, workbench, _project, session) = setup();
    let turn = workbench.start_turn(&session.id, "cmd", "input").unwrap();
    let approval = workbench
        .request_approval(&turn.id, "native-1", "run command")
        .unwrap();
    assert_eq!(workbench.pending_approvals(&session.id).unwrap().len(), 1);
    let repeat = workbench
        .request_approval(&turn.id, "native-1", "run command")
        .unwrap();
    assert_eq!(repeat.id, approval.id);
    workbench
        .answer_approval(&approval.id, &turn.id, true)
        .unwrap();
    assert!(workbench.pending_approvals(&session.id).unwrap().is_empty());
    assert!(matches!(
        workbench.answer_approval(&approval.id, &turn.id, true),
        Err(Error::Conflict(_))
    ));
    assert!(matches!(
        workbench.answer_approval(&approval.id, "wrong-turn", true),
        Err(Error::Conflict(_))
    ));
}

#[test]
fn recovery_interupts_without_resending() {
    let directory = TempDir::new();
    {
        let workbench = Workbench::open(&directory.0).unwrap();
        let project = workbench.add_project("C:/repo", "repo").unwrap();
        let session = workbench
            .create_session(&project.id, "fixture", "Test")
            .unwrap();
        let turn = workbench.start_turn(&session.id, "cmd", "input").unwrap();
        workbench
            .request_approval(&turn.id, "native", "approve")
            .unwrap();
    }
    let workbench = Workbench::open(&directory.0).unwrap();
    let session = workbench
        .overview()
        .unwrap()
        .sessions
        .into_iter()
        .next()
        .unwrap();
    assert_eq!(session.status, SessionStatus::Interrupted);
    let replay = workbench.start_turn(&session.id, "cmd", "input").unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.status, TurnStatus::Interrupted);
    assert!(workbench.pending_approvals(&session.id).unwrap().is_empty());
}

#[test]
fn attachments_are_durable_ordered_and_idempotent_with_turns() {
    let (directory, workbench, project, _original_session) = setup();
    let session = workbench
        .create_session(&project.id, "fixture", DEFAULT_SESSION_TITLE)
        .unwrap();
    let photo = workbench
        .store_attachment("photo.png", "image/png", b"pixels")
        .unwrap();
    let document = workbench
        .store_attachment("notes.md", "text/markdown", b"# notes")
        .unwrap();
    let turn = workbench
        .start_turn_with_attachments(
            &session.id,
            "attachment-turn",
            "",
            &[photo.clone(), document.clone()],
        )
        .unwrap();
    let page = workbench.read_messages(&session.id, None, 10).unwrap();
    assert_eq!(page.items[0].text, "");
    assert_eq!(
        page.items[0].attachments,
        vec![photo.clone(), document.clone()]
    );
    assert_eq!(
        workbench
            .overview()
            .unwrap()
            .sessions
            .iter()
            .find(|item| item.id == session.id)
            .unwrap()
            .title,
        "附件：photo.png"
    );
    assert_eq!(workbench.read_attachment(&photo).unwrap(), b"pixels");
    let materialized = workbench.materialize_attachment(&photo).unwrap();
    assert!(materialized.ends_with("photo.png"));
    assert_eq!(fs::read(&materialized).unwrap(), b"pixels");
    assert!(workbench.materialize_attachment(&photo).is_ok());
    assert!(
        workbench
            .start_turn_with_attachments(
                &session.id,
                "attachment-turn",
                "",
                &[photo.clone(), document.clone()]
            )
            .unwrap()
            .replayed
    );
    assert!(matches!(
        workbench.start_turn_with_attachments(
            &session.id,
            "attachment-turn",
            "",
            &[document.clone(), photo.clone()]
        ),
        Err(Error::Conflict(_))
    ));
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    drop(workbench);
    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(
        reopened.read_messages(&session.id, None, 10).unwrap().items[0].attachments,
        vec![photo.clone(), document]
    );
    assert_eq!(reopened.read_attachment(&photo).unwrap(), b"pixels");
}

#[test]
fn attachment_pages_delete_with_their_messages_and_detect_stale_cache() {
    let (_directory, workbench, project, session) = setup();
    let first = workbench
        .store_attachment("first.md", "text/markdown", b"first")
        .unwrap();
    let second = workbench
        .store_attachment("second.png", "image/png", b"second")
        .unwrap();
    let input = "x".repeat(MAX_PREVIEW_BYTES + 10);
    let first_turn = workbench
        .start_turn_with_attachments(
            &session.id,
            "first-attachment",
            &input,
            std::slice::from_ref(&first),
        )
        .unwrap();
    workbench
        .finish_turn(&first_turn.id, TurnStatus::Completed)
        .unwrap();
    let second_turn = workbench
        .start_turn_with_attachments(
            &session.id,
            "second-attachment",
            "",
            std::slice::from_ref(&second),
        )
        .unwrap();
    workbench
        .finish_turn(&second_turn.id, TurnStatus::Completed)
        .unwrap();
    let latest = workbench.read_messages(&session.id, None, 1).unwrap();
    assert_eq!(latest.items[0].attachments, vec![second]);
    let older = workbench
        .read_messages(&session.id, latest.next_before, 1)
        .unwrap();
    assert_eq!(older.items[0].attachments, vec![first.clone()]);
    assert!(older.items[0].text_truncated);
    assert_eq!(
        workbench
            .read_message_text(&older.items[0].id, MAX_PREVIEW_BYTES as u64, 10)
            .unwrap(),
        b"xxxxxxxxxx"
    );
    let cache = workbench.materialize_attachment(&first).unwrap();
    fs::write(cache, b"other").unwrap();
    assert!(matches!(
        workbench.materialize_attachment(&first),
        Err(Error::Integrity(_))
    ));
    assert_eq!(workbench.read_attachment(&first).unwrap(), b"first");
    workbench.delete_session(&session.id).unwrap();
    assert_eq!(
        workbench
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM message_attachments", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let child = workbench
        .create_session(&project.id, "fixture", "child")
        .unwrap();
    let turn = workbench
        .start_turn_with_attachments(
            &child.id,
            "remove-attachment-project",
            "",
            std::slice::from_ref(&first),
        )
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    workbench.remove_project(&project.id).unwrap();
    assert_eq!(
        workbench
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM message_attachments", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(workbench.read_attachment(&first).unwrap(), b"first");
}

#[test]
fn attachments_reject_invalid_names_blobs_and_limits() {
    let (_directory, workbench, _project, session) = setup();
    for name in ["../secret.txt", r"C:\secret.txt", "CON.txt", "bad?name"] {
        assert!(matches!(
            workbench.store_attachment(name, "text/plain", b"x"),
            Err(Error::InvalidInput(_))
        ));
    }
    assert!(matches!(
        workbench.store_attachment("bad.txt", "text/plain; charset=utf-8", b"x"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        workbench.store_attachment("empty.txt", "text/plain", b""),
        Err(Error::LimitExceeded(_))
    ));
    assert!(matches!(
        workbench.store_attachment(
            "large.bin",
            "application/octet-stream",
            &vec![0; MAX_ATTACHMENT_BYTES + 1]
        ),
        Err(Error::LimitExceeded(_))
    ));
    let attachment = workbench
        .store_attachment("photo.png", "image/png", b"pixels")
        .unwrap();
    assert!(matches!(
        workbench.start_turn_with_attachments(
            &session.id,
            "bad-hash",
            "",
            &[MessageAttachment {
                hash: "0".repeat(64),
                id: "0".repeat(64),
                ..attachment.clone()
            }]
        ),
        Err(Error::BlobMissing(_))
    ));
    assert!(matches!(
        workbench.start_turn_with_attachments(
            &session.id,
            "bad-size",
            "",
            &[MessageAttachment {
                size: 7,
                ..attachment.clone()
            }]
        ),
        Err(Error::Integrity(_))
    ));
    let too_many = vec![attachment.clone(); MAX_MESSAGE_ATTACHMENTS + 1];
    assert!(matches!(
        workbench.start_turn_with_attachments(&session.id, "many", "", &too_many),
        Err(Error::LimitExceeded(_))
    ));
    let files = ["a.png", "b.png", "c.png"]
        .iter()
        .map(|name| {
            workbench
                .store_attachment(name, "image/png", &vec![1; MAX_ATTACHMENT_BYTES])
                .unwrap()
        })
        .collect::<Vec<_>>();
    assert!(matches!(
        workbench.start_turn_with_attachments(&session.id, "too-large", "", &files),
        Err(Error::LimitExceeded(_))
    ));
}

#[test]
fn blob_is_content_addressed_and_range_bounded() {
    let (_directory, workbench, _project, _session) = setup();
    let payload = vec![b'x'; MAX_READ_BYTES + 10];
    let hash = workbench.put_blob(&payload).unwrap();
    assert_eq!(workbench.put_blob(&payload).unwrap(), hash);
    assert_eq!(workbench.read_blob(&hash, 3, 7).unwrap(), vec![b'x'; 7]);
    assert!(matches!(
        workbench.read_blob(&hash, 0, MAX_READ_BYTES + 1),
        Err(Error::LimitExceeded(_))
    ));
    assert_eq!(
        workbench
            .read_blob(&hash, payload.len() as u64 + 1, 5)
            .unwrap(),
        Vec::<u8>::new()
    );
}

#[test]
fn concurrent_shared_instance_serializes_writes() {
    let (_directory, workbench, project, session) = setup();
    let workbench = Arc::new(workbench);
    let mut handles = Vec::new();
    for index in 0..8 {
        let workbench = Arc::clone(&workbench);
        let session_id = session.id.clone();
        handles.push(thread::spawn(move || {
            // Turns are intentionally serialized at the domain boundary. Each
            // worker retries after the previous worker settles its turn.
            loop {
                let command = format!("parallel-{index}");
                match workbench.start_turn(&session_id, &command, &command) {
                    Ok(turn) => {
                        workbench.append_text(&turn.id, &command).unwrap();
                        workbench
                            .finish_turn(&turn.id, TurnStatus::Completed)
                            .unwrap();
                        break;
                    }
                    Err(Error::Conflict(_)) => thread::yield_now(),
                    Err(error) => panic!("unexpected error: {error}"),
                }
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    let overview = workbench.overview().unwrap();
    assert_eq!(overview.projects[0].id, project.id);
    assert_eq!(
        workbench
            .read_messages(&session.id, None, 100)
            .unwrap()
            .items
            .len(),
        16
    );
}

#[test]
fn directory_is_exclusive_without_false_recovery() {
    let (directory, workbench, _project, session) = setup();
    let turn = workbench.start_turn(&session.id, "live", "input").unwrap();
    assert!(matches!(Workbench::open(&directory.0), Err(Error::Busy(_))));
    assert_eq!(
        workbench.overview().unwrap().sessions[0].status,
        SessionStatus::Running
    );
    assert_eq!(
        workbench
            .start_turn(&session.id, "live", "input")
            .unwrap()
            .id,
        turn.id
    );
    drop(workbench);
    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(
        reopened
            .start_turn(&session.id, "live", "input")
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
}

#[test]
fn large_text_is_chunked_and_ranges_are_bounded() {
    let (directory, workbench, _project, session) = setup();
    let input = format!("{}\0{}", "中".repeat(30_000), "input".repeat(20_000));
    let turn = workbench.start_turn(&session.id, "large", &input).unwrap();
    let delta = format!("{}{}", "文".repeat(30_000), "x".repeat(90_000));
    let mut output = String::new();
    for _ in 0..24 {
        workbench.append_text(&turn.id, &delta).unwrap();
        output.push_str(&delta);
    }
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    let messages = workbench.read_messages(&session.id, None, 2).unwrap().items;
    assert_eq!(messages.len(), 2);
    for (message, expected) in messages.iter().zip([input.as_bytes(), output.as_bytes()]) {
        assert!(message.text.len() <= MAX_PREVIEW_BYTES);
        assert!(message.text_truncated);
        assert_eq!(message.text_bytes, expected.len() as u64);
        let mut actual = Vec::new();
        while actual.len() < expected.len() {
            let bytes = workbench
                .read_message_text(&message.id, actual.len() as u64, 77_777)
                .unwrap();
            assert!(!bytes.is_empty());
            actual.extend(bytes);
        }
        assert_eq!(actual, expected);
        assert!(matches!(
            workbench.read_message_text(&message.id, 0, MAX_READ_BYTES + 1),
            Err(Error::LimitExceeded(_))
        ));
        assert!(
            workbench
                .read_message_text(&message.id, u64::MAX / 2, 1)
                .unwrap()
                .is_empty()
        );
    }
    let connection = workbench.lock_connection().unwrap();
    let max_preview: i64 = connection
        .query_row(
            "SELECT MAX(length(CAST(text AS BLOB))) FROM messages",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let chunks: i64 = connection
        .query_row("SELECT COUNT(*) FROM message_chunks", [], |row| row.get(0))
        .unwrap();
    assert!(max_preview <= MAX_PREVIEW_BYTES as i64);
    assert!(chunks > 60);
    drop(connection);
    drop(workbench);
    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(
        reopened
            .read_message_text(&messages[1].id, output.len() as u64 - 17, 100)
            .unwrap(),
        output.as_bytes()[output.len() - 17..]
    );
}

#[test]
fn approval_answers_cannot_cross_turns_or_resume_with_pending_requests() {
    let (_directory, workbench, project, session) = setup();
    let other = workbench
        .create_session(&project.id, "fixture", "Other")
        .unwrap();
    let turn = workbench
        .start_turn(&session.id, "approval-turn", "input")
        .unwrap();
    assert!(matches!(
        workbench.start_turn(&other.id, "approval-turn", "input"),
        Err(Error::Conflict(_))
    ));
    let other_turn = workbench
        .start_turn(&other.id, "other-turn", "input")
        .unwrap();
    let first = workbench
        .request_approval(&turn.id, "first", "one")
        .unwrap();
    let second = workbench
        .request_approval(&turn.id, "second", "two")
        .unwrap();
    assert!(matches!(
        workbench.answer_approval(&first.id, &other_turn.id, true),
        Err(Error::Conflict(_))
    ));
    workbench
        .answer_approval(&first.id, &turn.id, false)
        .unwrap();
    assert_eq!(
        workbench
            .start_turn(&session.id, "approval-turn", "input")
            .unwrap()
            .status,
        TurnStatus::AwaitingApproval
    );
    workbench.append_text(&turn.id, "waiting output").unwrap();
    workbench
        .answer_approval(&second.id, &turn.id, true)
        .unwrap();
    assert_eq!(
        workbench
            .start_turn(&session.id, "approval-turn", "input")
            .unwrap()
            .status,
        TurnStatus::Running
    );
    let late = workbench
        .request_approval(&turn.id, "late", "late request")
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Cancelled)
        .unwrap();
    assert!(matches!(
        workbench.answer_approval(&late.id, &turn.id, true),
        Err(Error::Conflict(_))
    ));
}

#[test]
fn concurrent_duplicate_command_and_approval_are_consumed_once() {
    let (_directory, workbench, _project, session) = setup();
    let workbench = Arc::new(workbench);
    let mut workers = Vec::new();
    for _ in 0..12 {
        let core = workbench.clone();
        let id = session.id.clone();
        workers.push(thread::spawn(move || {
            core.start_turn(&id, "one-command", "input").unwrap()
        }));
    }
    let turns = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(turns.iter().filter(|turn| !turn.replayed).count(), 1);
    assert!(turns.iter().all(|turn| turn.id == turns[0].id));
    let approval = workbench
        .request_approval(&turns[0].id, "one-approval", "approve")
        .unwrap();
    let mut workers = Vec::new();
    for _ in 0..12 {
        let core = workbench.clone();
        let approval = approval.clone();
        workers.push(thread::spawn(move || {
            core.answer_approval(&approval.id, &approval.turn_id, true)
        }));
    }
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(
        results
            .into_iter()
            .filter(Result::is_err)
            .all(|result| matches!(result, Err(Error::Conflict(_))))
    );
}

#[test]
fn incompatible_schema_is_explicit() {
    let directory = TempDir::new();
    let database = directory.0.join(DB_FILE);
    let connection = Connection::open(database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO meta(key, value) VALUES ('schema_version', '999');",
        )
        .unwrap();
    drop(connection);
    assert!(matches!(
        Workbench::open(&directory.0),
        Err(Error::SchemaMismatch {
            expected: SCHEMA_VERSION,
            ..
        })
    ));
}
