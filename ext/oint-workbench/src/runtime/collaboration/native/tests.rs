use super::*;
use oint_core::{BackendId, PermissionMode};

struct Directory(std::path::PathBuf);

impl Directory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("oint-native-{}", uid()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text(role: &str, value: &str) -> NativeEvent {
    if role == "reasoning" {
        NativeEvent::ReasoningDelta {
            text: value.into(),
            source_id: Some("thinking".into()),
        }
    } else {
        NativeEvent::TextDelta {
            text: value.into(),
            source_id: Some("answer".into()),
        }
    }
}

#[test]
fn native_transcripts_are_durable_independent_and_restore_without_false_completion() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let root = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    groups
        .record_native(
            &store,
            &root.id,
            "claude",
            "child",
            ChildUpdate {
                title: "Inspect actual events".into(),
                instruction: "Review parser".into(),
                events: vec![
                    text("reasoning", "Read the wire protocol"),
                    text("assistant", "Actual answer"),
                ],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let group = groups.snapshot(&root.id).unwrap();
    assert!(group.agents.is_empty());
    assert!(group.tasks.is_empty());
    assert_eq!(group.native_agents[0].messages.len(), 2);
    assert!(
        store
            .read_messages(&root.id, None, 40)
            .unwrap()
            .items
            .is_empty()
    );
    let restored = GroupStore::load(&store)
        .unwrap()
        .snapshot(&root.id)
        .unwrap();
    assert_eq!(restored.native_agents[0].status, "interrupted");
    assert_eq!(
        restored.native_agents[0].messages[0].text,
        "Read the wire protocol"
    );
    assert_eq!(restored.native_agents[0].messages[1].text, "Actual answer");
    groups
        .record_native(
            &store,
            &root.id,
            "claude",
            "child",
            ChildUpdate {
                status: Some("completed".into()),
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let completed = GroupStore::load(&store)
        .unwrap()
        .snapshot(&root.id)
        .unwrap();
    assert_eq!(completed.native_agents[0].status, "completed");
}

#[test]
fn native_tools_retain_inputs_outputs_errors_and_explicit_bounded_history() {
    let mut agent = NativeAgent::default();
    let update =
        |input: Option<String>, output: Option<String>, status: &str| NativeEvent::ToolUpdate {
            call_id: "read".into(),
            name: Some("Read".into()),
            input,
            output,
            status: status.into(),
            append_output: false,
        };
    agent.update(ChildUpdate {
        events: vec![
            update(Some(r#"{"path":"main.rs"}"#.into()), None, "running"),
            update(None, Some("Read failed".into()), "error"),
            NativeEvent::TurnCompleted {
                status: oint_cli::TurnStatus::Error,
                detail: Some("Native failure".into()),
            },
        ],
        ..ChildUpdate::default()
    });
    assert_eq!(agent.messages.len(), 2);
    assert_eq!(agent.messages[0].tool_input, r#"{"path":"main.rs"}"#);
    assert_eq!(agent.messages[0].tool_status, "error");
    assert_eq!(agent.messages[0].text, "Read failed");
    assert_eq!(agent.messages[1].role, "error");
    agent.append("assistant", "字".repeat(MAX_FIELD_BYTES), None);
    assert!(agent.truncated);
    assert!(agent.messages.last().unwrap().text.len() <= MAX_FIELD_BYTES);
    assert!(!agent.messages.last().unwrap().text.is_empty());
}

#[test]
fn native_owner_and_backend_isolate_identical_cli_ids_and_error_interrupts_only_owner() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let root = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    groups
        .record_native(&store, &root.id, "codex", "same", ChildUpdate::default())
        .unwrap();
    groups
        .record_native(&store, &root.id, "claude", "same", ChildUpdate::default())
        .unwrap();
    assert_eq!(groups.snapshot(&root.id).unwrap().native_agents.len(), 2);
    groups.interrupt_native(&store, &root.id).unwrap();
    assert!(
        groups
            .snapshot(&root.id)
            .unwrap()
            .native_agents
            .iter()
            .all(|agent| agent.status == "interrupted")
    );
}
