use super::*;
use crate::{PermissionMode, Session, TurnStatus};
use std::{fs, path::PathBuf};

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("oint-native-context-{}", crate::new_id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup(backend: BackendId) -> (TempDir, Workbench, Session) {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let project = workbench
        .add_project(directory.0.join("project").to_str().unwrap(), "project")
        .unwrap();
    let session = workbench
        .create_session_with_configuration(
            &project.id,
            backend,
            "model",
            PermissionMode::AskForApproval,
            "history",
        )
        .unwrap();
    (directory, workbench, session)
}

#[test]
fn native_context_reset_keeps_history_and_allows_a_new_native_identity() {
    let (directory, workbench, session) = setup(BackendId::Claude);
    let turn = workbench
        .start_turn(&session.id, "history", "stored input")
        .unwrap();
    workbench.append_text(&turn.id, "stored output").unwrap();
    workbench
        .append_reasoning(&turn.id, "stored reasoning")
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    workbench
        .bind_native_context(&session.id, BackendId::Claude, "native-before")
        .unwrap();
    let history = workbench.read_messages(&session.id, None, 10).unwrap();
    let revision = workbench.overview().unwrap().revision;

    workbench.reset_native_context(&session.id).unwrap();

    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Claude)
            .unwrap(),
        None
    );
    assert_eq!(
        workbench.read_messages(&session.id, None, 10).unwrap(),
        history
    );
    assert_eq!(workbench.overview().unwrap().revision, revision + 1);
    workbench
        .bind_native_context(&session.id, BackendId::Claude, "native-after")
        .unwrap();
    drop(workbench);

    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(
        reopened
            .native_context(&session.id, BackendId::Claude)
            .unwrap()
            .as_deref(),
        Some("native-after")
    );
    assert_eq!(
        reopened.read_messages(&session.id, None, 10).unwrap(),
        history
    );
}

#[test]
fn native_context_reset_refuses_running_and_pending_approval_turns() {
    let (_directory, workbench, session) = setup(BackendId::Codex);
    workbench
        .bind_native_context(&session.id, BackendId::Codex, "native-active")
        .unwrap();
    let turn = workbench
        .start_turn(&session.id, "active", "stored input")
        .unwrap();
    let running = workbench.overview().unwrap();
    assert!(matches!(
        workbench.reset_native_context(&session.id),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), running);
    workbench
        .request_approval(&turn.id, "approval", "stored approval")
        .unwrap();
    let waiting = workbench.overview().unwrap();
    assert!(matches!(
        workbench.reset_native_context(&session.id),
        Err(Error::InvalidState(_))
    ));
    assert_eq!(workbench.overview().unwrap(), waiting);
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Codex)
            .unwrap()
            .as_deref(),
        Some("native-active")
    );
}

#[test]
fn native_context_reset_refuses_archived_or_missing_sessions() {
    let (_directory, workbench, session) = setup(BackendId::Pi);
    workbench
        .bind_native_context(&session.id, BackendId::Pi, "native-archived")
        .unwrap();
    workbench.set_session_archived(&session.id, true).unwrap();
    let archived = workbench.overview().unwrap();
    assert!(matches!(
        workbench.reset_native_context(&session.id),
        Err(Error::InvalidState(_))
    ));
    assert!(matches!(
        workbench.reset_native_context("missing"),
        Err(Error::NotFound(_))
    ));
    assert_eq!(workbench.overview().unwrap(), archived);
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Pi)
            .unwrap()
            .as_deref(),
        Some("native-archived")
    );
}
