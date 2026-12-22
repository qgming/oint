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

fn stored_turn(
    workbench: &Workbench,
    session: &str,
    command: &str,
    input: &str,
    output: &str,
    status: TurnStatus,
) {
    let turn = workbench.start_turn(session, command, input).unwrap();
    workbench.append_text(&turn.id, output).unwrap();
    workbench.finish_turn(&turn.id, status).unwrap();
}

#[test]
fn native_context_handoff_survives_backend_round_trips_and_model_switches() {
    let (directory, workbench, session) = setup(BackendId::Claude);
    stored_turn(
        &workbench,
        &session.id,
        "claude-turn",
        "original user request",
        "original assistant answer",
        TurnStatus::Completed,
    );
    workbench
        .bind_native_context(&session.id, BackendId::Claude, "claude-native")
        .unwrap();
    workbench
        .complete_native_context_handoff(&session.id, BackendId::Claude)
        .unwrap();
    workbench
        .configure_session(&session.id, "claude", "another-model", "ask-for-approval")
        .unwrap();
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Claude)
            .unwrap(),
        None
    );
    assert_eq!(
        workbench
            .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        vec!["original user request", "original assistant answer"]
    );

    workbench
        .configure_session(&session.id, "codex", "codex-model", "ask-for-approval")
        .unwrap();
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Codex)
            .unwrap(),
        None
    );
    let original = workbench
        .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
        .unwrap();
    assert_eq!(
        original
            .messages
            .iter()
            .map(|message| (message.role.as_str(), message.text.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("user", "original user request"),
            ("assistant", "original assistant answer")
        ]
    );
    workbench
        .bind_native_context(&session.id, BackendId::Codex, "codex-native")
        .unwrap();
    drop(workbench);

    let workbench = Workbench::open(&directory.0).unwrap();
    // A connection can close after the native identity was created but before
    // it received its first prompt. Its pending transfer must survive reopen.
    assert_eq!(
        workbench
            .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
            .unwrap(),
        original
    );
    workbench
        .complete_native_context_handoff(&session.id, BackendId::Codex)
        .unwrap();
    workbench
        .configure_session(&session.id, "codex", "new-codex-model", "ask-for-approval")
        .unwrap();
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Codex)
            .unwrap(),
        None
    );
    assert_eq!(
        workbench
            .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        vec!["original user request", "original assistant answer"]
    );
    stored_turn(
        &workbench,
        &session.id,
        "codex-turn",
        "follow up",
        "codex answer",
        TurnStatus::Completed,
    );
    workbench
        .configure_session(&session.id, "claude", "return-model", "ask-for-approval")
        .unwrap();
    assert_eq!(
        workbench
            .native_context(&session.id, BackendId::Claude)
            .unwrap(),
        None
    );
    let returned = workbench
        .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
        .unwrap();
    assert_eq!(
        returned
            .messages
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        vec![
            "original user request",
            "original assistant answer",
            "follow up",
            "codex answer"
        ]
    );
}

#[test]
fn native_context_history_reads_full_terminal_messages_and_excludes_the_active_turn() {
    let (_directory, workbench, session) = setup(BackendId::Pi);
    for (index, status) in [
        TurnStatus::Completed,
        TurnStatus::Failed,
        TurnStatus::Cancelled,
        TurnStatus::Interrupted,
    ]
    .into_iter()
    .enumerate()
    {
        stored_turn(
            &workbench,
            &session.id,
            &format!("terminal-{index}"),
            &format!("request {index}"),
            &format!("answer {index}"),
            status,
        );
    }
    let long_input = format!("{}INPUT END", "输入".repeat(40_000));
    let long_output = format!("{}OUTPUT END", "回答".repeat(40_000));
    let turn = workbench
        .start_turn(&session.id, "long-body", &long_input)
        .unwrap();
    workbench
        .append_reasoning(&turn.id, "private reasoning")
        .unwrap();
    workbench.append_text(&turn.id, &long_output).unwrap();
    workbench.append_error(&turn.id, "diagnostic").unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Interrupted)
        .unwrap();
    let active = workbench
        .start_turn(&session.id, "active", "current input")
        .unwrap();
    workbench
        .append_text(&active.id, "current partial output")
        .unwrap();
    let history = workbench
        .native_context_history(&session.id, BackendId::Pi, MAX_INPUT_BYTES)
        .unwrap();
    assert_eq!(history.messages.len(), 10);
    for (index, pair) in history.messages[..8].chunks(2).enumerate() {
        assert_eq!(pair[0].role, "user");
        assert_eq!(pair[0].text, format!("request {index}"));
        assert_eq!(pair[1].role, "assistant");
        assert_eq!(pair[1].text, format!("answer {index}"));
    }
    assert_eq!(history.messages[8].text, long_input);
    assert_eq!(history.messages[9].text, long_output);
    assert!(!history.truncated);
}

#[test]
fn native_context_history_preserves_recent_utf8_tails_within_the_budget() {
    let (_directory, workbench, session) = setup(BackendId::Pi);
    let output = format!("{}TAIL", "历史正文".repeat(20_000));
    stored_turn(
        &workbench,
        &session.id,
        "bounded",
        "old request",
        &output,
        TurnStatus::Completed,
    );
    let history = workbench
        .native_context_history(&session.id, BackendId::Pi, 302)
        .unwrap();
    assert!(history.truncated);
    assert_eq!(history.messages.len(), 1);
    assert!(history.messages[0].truncated);
    assert!(history.messages[0].text.ends_with("TAIL"));
    assert!(output.ends_with(&history.messages[0].text));
    assert!(history.messages[0].text.len() <= 302 - CONTEXT_MESSAGE_OVERHEAD);
    assert!(matches!(
        workbench.native_context_history(&session.id, BackendId::Pi, MAX_INPUT_BYTES + 1),
        Err(Error::LimitExceeded(_))
    ));
}

#[test]
fn native_context_reset_boundary_survives_agent_switches_and_reopen() {
    let (directory, workbench, session) = setup(BackendId::Claude);
    stored_turn(
        &workbench,
        &session.id,
        "old",
        "old input",
        "old answer",
        TurnStatus::Completed,
    );
    workbench.reset_native_context(&session.id).unwrap();
    workbench
        .configure_session(&session.id, "codex", "model", "ask-for-approval")
        .unwrap();
    assert!(
        workbench
            .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .is_empty()
    );
    drop(workbench);
    let workbench = Workbench::open(&directory.0).unwrap();
    stored_turn(
        &workbench,
        &session.id,
        "new",
        "new input",
        "new answer",
        TurnStatus::Completed,
    );
    workbench
        .bind_native_context(&session.id, BackendId::Codex, "new-context")
        .unwrap();
    workbench
        .complete_native_context_handoff(&session.id, BackendId::Codex)
        .unwrap();
    workbench
        .configure_session(&session.id, "claude", "model", "ask-for-approval")
        .unwrap();
    let history = workbench
        .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
        .unwrap();
    assert_eq!(
        history
            .messages
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        vec!["new input", "new answer"]
    );
    workbench.reset_native_context(&session.id).unwrap();
    assert!(
        workbench
            .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .is_empty()
    );
    workbench.delete_session(&session.id).unwrap();
}

#[test]
fn native_context_handoff_is_not_repeated_when_the_identity_arrives_after_dispatch() {
    let (_directory, workbench, session) = setup(BackendId::Claude);
    stored_turn(
        &workbench,
        &session.id,
        "earlier",
        "earlier user",
        "earlier assistant",
        TurnStatus::Completed,
    );
    assert_eq!(
        workbench
            .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .len(),
        2
    );
    workbench
        .complete_native_context_handoff(&session.id, BackendId::Claude)
        .unwrap();
    workbench
        .bind_native_context(&session.id, BackendId::Claude, "late-native-identity")
        .unwrap();
    assert!(
        workbench
            .native_context_history(&session.id, BackendId::Claude, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .is_empty()
    );
}

#[test]
fn native_context_history_upgrades_existing_databases_without_erasing_messages() {
    let (directory, workbench, session) = setup(BackendId::Codex);
    stored_turn(
        &workbench,
        &session.id,
        "existing",
        "stored user",
        "stored assistant",
        TurnStatus::Completed,
    );
    workbench
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TABLE native_context_boundaries;")
        .unwrap();
    drop(workbench);
    let reopened = Workbench::open(&directory.0).unwrap();
    assert_eq!(
        reopened
            .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        vec!["stored user", "stored assistant"]
    );
    reopened.reset_native_context(&session.id).unwrap();
    assert!(
        reopened
            .native_context_history(&session.id, BackendId::Codex, MAX_INPUT_BYTES)
            .unwrap()
            .messages
            .is_empty()
    );
}
