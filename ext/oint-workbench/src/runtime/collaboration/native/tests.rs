use super::*;
use crate::runtime::collaboration::state::uid;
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
    assert!(group.native_agents[0].messages.is_empty());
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
    let transcript = store
        .read_native_transcript(&root.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(transcript.items.len(), 3);
    assert_eq!(transcript.items[0].role, "user");
    assert_eq!(transcript.items[0].text, "Review parser");
    assert_eq!(transcript.items[1].text, "Read the wire protocol");
    assert_eq!(transcript.items[2].text, "Actual answer");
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
fn legacy_native_transcripts_import_on_load_and_keep_truncation_warning() {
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
    let legacy_agent = NativeAgent {
        id: "legacy-child".into(),
        owner: root.id.clone(),
        backend: "claude".into(),
        name: "Legacy child".into(),
        status: "completed".into(),
        truncated: true,
        messages: vec![LegacyNativeMessage {
            id: "legacy-message".into(),
            source: "answer".into(),
            role: "assistant".into(),
            created_at: 1234,
            text: "Legacy response body".into(),
            tool_name: String::new(),
            tool_status: String::new(),
            tool_input: String::new(),
            version: 7,
        }],
        ..NativeAgent::default()
    };
    let legacy_group = Group {
        root: root.id.clone(),
        native_agents: vec![legacy_agent],
        ..Group::default()
    };
    let mut legacy_state = serde_json::to_value(&legacy_group).unwrap();
    legacy_state["nativeAgents"][0]["messages"] =
        serde_json::to_value(&legacy_group.native_agents[0].messages).unwrap();
    let legacy_json = serde_json::to_string(&legacy_state).unwrap();
    store
        .save_collaboration(&root.id, &legacy_json, None)
        .unwrap();

    let loaded = GroupStore::load(&store).unwrap();
    let migrated_agent = &loaded.snapshot(&root.id).unwrap().native_agents[0];
    assert!(migrated_agent.messages.is_empty());
    assert!(migrated_agent.truncated);

    let page = store
        .read_native_transcript(&root.id, "claude", "legacy-child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, "legacy-message");
    assert_eq!(page.items[0].role, "assistant");
    assert_eq!(page.items[0].text, "Legacy response body");
    assert_eq!(page.items[0].created_at, 1234);
    assert_eq!(
        store
            .read_native_transcript_text(
                &root.id,
                "claude",
                "legacy-child",
                "legacy-message",
                0,
                1024,
                false,
            )
            .unwrap(),
        b"Legacy response body"
    );

    let persisted = store.collaborations().unwrap().remove(0).1;
    let persisted: serde_json::Value = serde_json::from_str(&persisted).unwrap();
    assert!(persisted["nativeAgents"][0].get("messages").is_none());
    assert_eq!(persisted["nativeAgents"][0]["truncated"], true);

    drop(loaded);
    drop(store);
    let reopened = Workbench::open(&directory.0).unwrap();
    let reloaded = GroupStore::load(&reopened).unwrap();
    assert!(reloaded.snapshot(&root.id).unwrap().native_agents[0].truncated);
    assert_eq!(
        reopened
            .read_native_transcript(&root.id, "claude", "legacy-child", None, 40)
            .unwrap()
            .items
            .len(),
        1
    );
}

#[test]
fn native_tools_retain_inputs_outputs_errors_without_truncating_long_history() {
    let mut agent = NativeAgent::default();
    let update =
        |input: Option<String>, output: Option<String>, status: &str| NativeEvent::ToolUpdate {
            call_id: "read".into(),
            name: Some("Read".into()),
            input,
            output,
            status: status.into(),
            append_output: false,
            meta: None,
        };
    agent.update(&ChildUpdate {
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
    assert!(agent.messages.is_empty());
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let groups = GroupStore::load(&store).unwrap();
    let mut groups = groups;
    groups
        .record_native(
            &store,
            &owner.id,
            "claude",
            "child",
            ChildUpdate {
                events: vec![
                    update(Some(r#"{"path":"main.rs"}"#.into()), None, "running"),
                    update(None, Some("Read failed".into()), "error"),
                    NativeEvent::TurnCompleted {
                        status: oint_cli::TurnStatus::Error,
                        detail: Some("Native failure".into()),
                    },
                ],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].tool_input, r#"{"path":"main.rs"}"#);
    assert_eq!(page.items[0].tool_status, "error");
    assert_eq!(page.items[0].text, "Read failed");
    assert_eq!(page.items[1].role, "error");
    assert_eq!(
        groups.snapshot(&owner.id).unwrap().native_agents[0].status,
        "failed"
    );
}

#[test]
fn native_transcript_persists_more_than_512_messages_and_large_bodies_across_restart() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let large = "字".repeat(70_000);
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "answer",
            "assistant",
            &large,
            true,
            false,
        )
        .unwrap();
    for index in 0..520 {
        store
            .append_native_transcript(
                &owner.id,
                "claude",
                "child",
                &format!("source-{index}"),
                "reasoning",
                "event",
                true,
                false,
            )
            .unwrap();
    }
    let first = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(first.items.len(), 40);
    assert_eq!(first.items[0].sequence, 482);
    assert_eq!(first.items[39].sequence, 521);
    let second = store
        .read_native_transcript(&owner.id, "claude", "child", first.next_before, 40)
        .unwrap();
    assert_eq!(second.items[0].sequence, 442);
    let large_message = store
        .read_native_transcript(&owner.id, "claude", "child", Some(2), 40)
        .unwrap()
        .items
        .remove(0);
    let body = store
        .read_native_transcript_text(
            &owner.id,
            "claude",
            "child",
            &large_message.id,
            0,
            1024 * 1024,
            false,
        )
        .unwrap();
    assert_eq!(body, large.as_bytes());
    drop(store);
    let reopened = Workbench::open(&directory.0).unwrap();
    let first_after_restart = reopened
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(first_after_restart.items[0].sequence, 482);
    assert_eq!(
        reopened
            .read_native_transcript_text(
                &owner.id,
                "claude",
                "child",
                &large_message.id,
                0,
                1024 * 1024,
                false
            )
            .unwrap(),
        large.as_bytes()
    );
}

#[test]
fn native_transcript_deduplicates_reports_without_sources_and_preserves_preview_prefix() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();

    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "stream",
            "assistant",
            "同一段结果",
            false,
            false,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "tool-a:result",
            "assistant",
            "同一段结果",
            false,
            true,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "tool-b:notification",
            "assistant",
            "同一段结果",
            false,
            true,
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 1);

    let prefix = "a".repeat(16 * 1024 - 1);
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "large",
            "reasoning",
            &prefix,
            false,
            false,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "large",
            "reasoning",
            "字",
            true,
            false,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "large",
            "reasoning",
            "x",
            true,
            false,
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    let message = page.items.last().unwrap();
    assert_eq!(message.text, prefix);
    let bytes = store
        .read_native_transcript_text(
            &owner.id,
            "claude",
            "child",
            &message.id,
            0,
            32 * 1024,
            false,
        )
        .unwrap();
    assert_eq!(&bytes[prefix.len()..], "字x".as_bytes());

    store
        .update_native_tool(
            &owner.id,
            "claude",
            "child",
            "clear",
            Some("Read"),
            None,
            Some("old"),
            "running",
            false,
        )
        .unwrap();
    store
        .update_native_tool(
            &owner.id,
            "claude",
            "child",
            "clear",
            None,
            None,
            Some(""),
            "completed",
            false,
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    let tool = page
        .items
        .iter()
        .find(|message| message.source == "clear")
        .unwrap();
    assert!(tool.text.is_empty());
    assert_eq!(tool.text_bytes, 0);
    assert!(tool.content_version >= 2);
}

#[test]
fn native_instructions_and_large_reports_preserve_content_without_duplicate_notifications() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    let instruction = "任务".repeat(20_000);
    for prompt in [
        &instruction,
        &instruction,
        &"后续任务".to_string(),
        &instruction,
    ] {
        groups
            .record_native(
                &store,
                &owner.id,
                "claude",
                "child",
                ChildUpdate {
                    instruction: prompt.into(),
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 3);
    assert!(page.items.iter().all(|message| message.role == "user"));
    assert_eq!(page.items[0].text_bytes, instruction.len() as u64);
    assert_eq!(
        store
            .read_native_transcript_text(
                &owner.id,
                "claude",
                "child",
                &page.items[0].id,
                0,
                1024 * 1024,
                false
            )
            .unwrap(),
        instruction.as_bytes()
    );

    let answer = "完整结果".repeat(20_000);
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "stream",
            "assistant",
            &answer,
            false,
            false,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "tool-a:result",
            "assistant",
            &answer,
            false,
            true,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "tool-b:notification",
            "assistant",
            &answer,
            false,
            true,
        )
        .unwrap();
    let report = "独立结果".repeat(20_000);
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "report-a:result",
            "assistant",
            &report,
            false,
            true,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "report-b:result",
            "assistant",
            &report,
            false,
            true,
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 5);
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "instruction",
            "user",
            "另一个任务",
            false,
            false,
        )
        .unwrap();
    store
        .append_native_transcript(
            &owner.id,
            "claude",
            "child",
            "new-report:result",
            "assistant",
            &answer,
            false,
            true,
        )
        .unwrap();
    let next = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(next.items.len(), 7);
}

#[test]
fn native_unicode_chunk_reader_preserves_complete_bodies_and_tool_inputs() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let content = "字".repeat(70_000);
    store
        .update_native_tool(
            &owner.id,
            "claude",
            "child",
            "unicode",
            Some("Read"),
            Some(&content),
            Some(&content),
            "completed",
            false,
        )
        .unwrap();
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    let message = &page.items[0];
    for input in [false, true] {
        let mut actual = if input {
            message.tool_input.clone()
        } else {
            message.text.clone()
        };
        let mut reads = 0;
        while actual.len() < content.len() {
            let bytes = store
                .read_native_transcript_text(
                    &owner.id,
                    "claude",
                    "child",
                    &message.id,
                    actual.len() as u64,
                    128 * 1024,
                    input,
                )
                .unwrap();
            let chunk = crate::runtime::decode_message_text(bytes).unwrap();
            assert!(!chunk.is_empty());
            actual.push_str(&chunk);
            reads += 1;
        }
        assert_eq!(actual, content);
        assert_eq!(reads, 2);
    }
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

#[test]
fn native_explicit_requests_keep_identical_prompts_and_results_in_separate_turns() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    let second_request = "request".repeat(73) + "!";
    assert_eq!(second_request.len(), 512);
    for request_id in ["first-request", second_request.as_str()] {
        for _ in 0..3 {
            groups
                .record_native(
                    &store,
                    &owner.id,
                    "codex",
                    "child",
                    ChildUpdate {
                        instruction: "重复检查".into(),
                        instruction_source_id: request_id.into(),
                        parent_tool_id: request_id.into(),
                        status: Some("running".into()),
                        ..ChildUpdate::default()
                    },
                )
                .unwrap();
            groups
                .record_native(
                    &store,
                    &owner.id,
                    "codex",
                    "child",
                    ChildUpdate {
                        instruction: "重复检查".into(),
                        parent_tool_id: request_id.into(),
                        events: vec![NativeEvent::TextDelta {
                            text: "验证完成".into(),
                            source_id: Some("shared:result".into()),
                        }],
                        ..ChildUpdate::default()
                    },
                )
                .unwrap();
        }
        groups = GroupStore::load(&store).unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 4);
    assert_eq!(
        page.items
            .iter()
            .map(|message| (message.role.as_str(), message.text.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("user", "重复检查"),
            ("assistant", "验证完成"),
            ("user", "重复检查"),
            ("assistant", "验证完成"),
        ]
    );
    assert_eq!(page.items[0].source, "first-request");
    assert_eq!(page.items[2].source, second_request);
}

#[test]
fn native_cached_instructions_do_not_fabricate_turns_after_output() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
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
            &owner.id,
            "claude",
            "child",
            ChildUpdate {
                instruction: "检查解析器".into(),
                events: vec![text("assistant", "检查结果")],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    for prompt in ["检查解析器", "检查解析器", "检查工具输入"] {
        groups
            .record_native(
                &store,
                &owner.id,
                "claude",
                "child",
                ChildUpdate {
                    instruction: prompt.into(),
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 3);
    assert_eq!(page.items[0].role, "user");
    assert_eq!(page.items[1].role, "assistant");
    assert_eq!(page.items[2].text, "检查工具输入");
}

#[test]
fn native_long_requests_survive_status_replays_without_duplicate_prompts() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    let instruction = "检查完整提示词与工具结果🙂".repeat(8_000);
    for _ in 0..3 {
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    instruction: instruction.clone(),
                    instruction_source_id: "long-request".into(),
                    status: Some("running".into()),
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    events: vec![NativeEvent::TextDelta {
                        text: "完整验证结果".into(),
                        source_id: Some("long-request:result".into()),
                    }],
                    status: Some("completed".into()),
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups = GroupStore::load(&store).unwrap();
    }
    let group = groups.snapshot(&owner.id).unwrap();
    assert!(group.native_agents[0].instruction.len() <= 16_384);
    assert!(instruction.starts_with(&group.native_agents[0].instruction));
    assert_eq!(group.native_agents[0].status, "completed");
    let page = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].role, "user");
    assert_eq!(page.items[0].text_bytes, instruction.len() as u64);
    assert_eq!(page.items[1].text, "完整验证结果");
    assert_eq!(
        store
            .read_native_transcript_text(
                &owner.id,
                "codex",
                "child",
                &page.items[0].id,
                0,
                1024 * 1024,
                false,
            )
            .unwrap(),
        instruction.as_bytes()
    );
}

#[test]
fn native_pending_interaction_snapshots_retain_one_reminder() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    for status in ["waiting", "awaitingApproval", "paused"] {
        for _ in 0..3 {
            groups
                .record_native(
                    &store,
                    &owner.id,
                    "claude",
                    "child",
                    ChildUpdate {
                        instruction: "检查需审批的工具".into(),
                        instruction_source_id: "approval-request".into(),
                        status: Some(status.into()),
                        events: vec![NativeEvent::PermissionRequested {
                            request_id: "tool-permission".into(),
                            kind: "tool".into(),
                            title: "Read".into(),
                            input: serde_json::json!({ "path": "main.rs" }),
                            options: Vec::new(),
                        }],
                        ..ChildUpdate::default()
                    },
                )
                .unwrap();
        }
        assert_eq!(
            groups.snapshot(&owner.id).unwrap().native_agents[0].status,
            status
        );
        groups = GroupStore::load(&store).unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].role, "user");
    assert_eq!(page.items[1].role, "assistant");
    assert_eq!(page.items[1].source, "interaction-required");
    assert_eq!(page.items[1].text, "子智能体正在等待用户交互。");
    assert_eq!(
        groups.snapshot(&owner.id).unwrap().native_agents[0].status,
        "interrupted"
    );
}

#[test]
fn native_abnormal_status_snapshots_retain_one_error_reminder() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    for status in ["failed", "error", "interrupted"] {
        for _ in 0..3 {
            groups
                .record_native(
                    &store,
                    &owner.id,
                    "claude",
                    "child",
                    ChildUpdate {
                        status: Some(status.into()),
                        ..ChildUpdate::default()
                    },
                )
                .unwrap();
        }
        groups = GroupStore::load(&store).unwrap();
    }
    for _ in 0..3 {
        groups
            .record_native(
                &store,
                &owner.id,
                "claude",
                "child",
                ChildUpdate {
                    status: Some("running".into()),
                    events: vec![NativeEvent::TurnCompleted {
                        status: oint_cli::TurnStatus::Interrupted,
                        detail: None,
                    }],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].role, "error");
    assert_eq!(page.items[0].source, "abnormal-stop");
    assert_eq!(page.items[0].text, "子智能体异常终止，未能正常完成。");
    assert_eq!(
        groups.snapshot(&owner.id).unwrap().native_agents[0].status,
        "interrupted"
    );
}

#[test]
fn native_repeated_abnormal_completion_reports_preserve_detail_once() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Claude,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    for _ in 0..3 {
        groups
            .record_native(
                &store,
                &owner.id,
                "claude",
                "child",
                ChildUpdate {
                    status: Some("running".into()),
                    events: vec![NativeEvent::TurnCompleted {
                        status: oint_cli::TurnStatus::Error,
                        detail: Some("Native failure".into()),
                    }],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups = GroupStore::load(&store).unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "claude", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].role, "error");
    assert_eq!(page.items[0].text, "Native failure");
    assert_eq!(
        groups.snapshot(&owner.id).unwrap().native_agents[0].status,
        "failed"
    );
}

#[test]
fn native_tool_call_ids_are_scoped_to_the_current_instruction() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    for (request_id, input, output) in [
        ("first-request", "旧输入", "旧输出"),
        ("second-request", "新输入", "新输出"),
    ] {
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    instruction: "执行检查".into(),
                    instruction_source_id: request_id.into(),
                    events: vec![NativeEvent::ToolUpdate {
                        call_id: "same-call".into(),
                        name: Some("Read".into()),
                        input: Some(input.into()),
                        output: Some(output.into()),
                        status: "running".into(),
                        append_output: false,
                        meta: None,
                    }],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    instruction: "执行检查".into(),
                    events: vec![NativeEvent::ToolUpdate {
                        call_id: "same-call".into(),
                        name: None,
                        input: None,
                        output: Some("完成".into()),
                        status: "completed".into(),
                        append_output: true,
                        meta: None,
                    }],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
    }
    let page = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(page.items.len(), 4);
    let old_tool = &page.items[1];
    let new_tool = &page.items[3];
    assert_ne!(old_tool.id, new_tool.id);
    for (tool, input, output) in [
        (old_tool, "旧输入", "旧输出完成"),
        (new_tool, "新输入", "新输出完成"),
    ] {
        assert_eq!(tool.role, "tool");
        assert_eq!(tool.source, "same-call");
        assert_eq!(tool.tool_name, "Read");
        assert_eq!(tool.tool_status, "completed");
        assert_eq!(tool.tool_input, input);
        assert_eq!(tool.text, output);
        assert_eq!(tool.content_version, 2);
    }
}

#[test]
fn native_missing_initial_instruction_does_not_reorder_a_real_followup() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    let tool = |output: &str| NativeEvent::ToolUpdate {
        call_id: "read".into(),
        name: Some("Read".into()),
        input: Some(r#"{"path":"main.rs"}"#.into()),
        output: Some(output.into()),
        status: "completed".into(),
        append_output: false,
        meta: None,
    };
    groups
        .record_native(
            &store,
            &owner.id,
            "codex",
            "child",
            ChildUpdate {
                status: Some("completed".into()),
                events: vec![tool("早期工具结果"), text("assistant", "早期真实输出")],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let early = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(early.items.len(), 2);
    for _ in 0..3 {
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    instruction: "这是后续真实用户输入".into(),
                    instruction_source_id: "followup-request".into(),
                    status: Some("completed".into()),
                    events: vec![tool("后续工具结果")],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups = GroupStore::load(&store).unwrap();
    }
    let followup = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(followup.items.len(), 4);
    assert_eq!(followup.items[0].id, early.items[0].id);
    assert_eq!(followup.items[0].sequence, early.items[0].sequence);
    assert_eq!(followup.items[0].text, "早期工具结果");
    assert_eq!(followup.items[1].id, early.items[1].id);
    assert_eq!(followup.items[1].text, "早期真实输出");
    assert_eq!(followup.items[2].role, "user");
    assert_eq!(followup.items[2].text, "这是后续真实用户输入");
    assert!(followup.items[2].sequence > early.items[1].sequence);
    assert_eq!(followup.items[3].role, "tool");
    assert_ne!(followup.items[3].id, early.items[0].id);
    assert_eq!(followup.items[3].text, "后续工具结果");
}

#[test]
fn native_late_initial_instruction_preserves_running_tools_and_early_reports() {
    let directory = Directory::new();
    let store = Workbench::open(&directory.0).unwrap();
    let project = store
        .add_project(directory.0.to_str().unwrap(), "Project")
        .unwrap();
    let owner = store
        .create_session_with_configuration(
            &project.id,
            BackendId::Codex,
            "",
            PermissionMode::AskForApproval,
            "Parent",
        )
        .unwrap();
    let mut groups = GroupStore::load(&store).unwrap();
    let input = r#"{"path":"main.rs"}"#;
    let tool = |output: &str, status: &str, append_output| NativeEvent::ToolUpdate {
        call_id: "read".into(),
        name: Some("Read".into()),
        input: Some(input.into()),
        output: Some(output.into()),
        status: status.into(),
        append_output,
        meta: None,
    };
    groups
        .record_native(
            &store,
            &owner.id,
            "codex",
            "child",
            ChildUpdate {
                events: vec![tool("开始", "running", false), text("assistant", "已检查")],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let early = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(early.items.len(), 2);
    let instruction = "完整初始提示词🙂".repeat(8_000);
    groups
        .record_native(
            &store,
            &owner.id,
            "codex",
            "child",
            ChildUpdate {
                instruction: instruction.clone(),
                instruction_source_id: "initial-request".into(),
                initial_instruction: true,
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let latest = store
        .read_native_transcript(&owner.id, "codex", "child", None, 1)
        .unwrap();
    assert_eq!(latest.items[0].id, early.items[1].id);
    assert_eq!(latest.next_before, Some(early.items[1].sequence));
    let initial = store
        .read_native_transcript(&owner.id, "codex", "child", latest.next_before, 40)
        .unwrap();
    assert_eq!(initial.items.len(), 2);
    assert_eq!(initial.items[0].role, "user");
    assert!(initial.items[0].sequence < early.items[0].sequence);
    assert!(initial.items[0].created_at <= early.items[0].created_at);
    assert_eq!(initial.items[1].id, early.items[0].id);
    assert_eq!(initial.items[1].sequence, early.items[0].sequence);
    assert_eq!(
        store
            .read_native_transcript_text(
                &owner.id,
                "codex",
                "child",
                &initial.items[0].id,
                0,
                1024 * 1024,
                false,
            )
            .unwrap(),
        instruction.as_bytes()
    );
    groups
        .record_native(
            &store,
            &owner.id,
            "codex",
            "child",
            ChildUpdate {
                events: vec![tool("完成", "running", true)],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    for _ in 0..3 {
        groups
            .record_native(
                &store,
                &owner.id,
                "codex",
                "child",
                ChildUpdate {
                    instruction: instruction.clone(),
                    instruction_source_id: "initial-request".into(),
                    initial_instruction: true,
                    status: Some("completed".into()),
                    events: vec![
                        tool("开始完成", "completed", false),
                        NativeEvent::TextDelta {
                            text: "已检查".into(),
                            source_id: Some("read:result".into()),
                        },
                    ],
                    ..ChildUpdate::default()
                },
            )
            .unwrap();
        groups = GroupStore::load(&store).unwrap();
    }
    let completed = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(completed.items.len(), 3);
    assert_eq!(completed.items[0].id, initial.items[0].id);
    assert_eq!(completed.items[1].id, early.items[0].id);
    assert_eq!(completed.items[1].sequence, early.items[0].sequence);
    assert_eq!(completed.items[1].text, "开始完成");
    assert_eq!(completed.items[1].tool_input, input);
    assert_eq!(completed.items[1].tool_status, "completed");
    assert_eq!(completed.items[2].id, early.items[1].id);
    assert_eq!(completed.items[2].text, "已检查");
    assert_eq!(
        groups.snapshot(&owner.id).unwrap().native_agents[0].status,
        "completed"
    );
    groups
        .record_native(
            &store,
            &owner.id,
            "codex",
            "child",
            ChildUpdate {
                instruction: "再次读取相同文件".into(),
                instruction_source_id: "followup-request".into(),
                status: Some("running".into()),
                events: vec![tool("后续结果", "completed", false)],
                ..ChildUpdate::default()
            },
        )
        .unwrap();
    let followup = store
        .read_native_transcript(&owner.id, "codex", "child", None, 40)
        .unwrap();
    assert_eq!(followup.items.len(), 5);
    assert_eq!(followup.items[1].id, early.items[0].id);
    assert_eq!(followup.items[1].text, "开始完成");
    assert_eq!(followup.items[3].role, "user");
    assert_eq!(followup.items[3].text, "再次读取相同文件");
    assert_eq!(followup.items[4].role, "tool");
    assert_eq!(followup.items[4].source, "read");
    assert_ne!(followup.items[4].id, early.items[0].id);
    assert_eq!(followup.items[4].text, "后续结果");
}
