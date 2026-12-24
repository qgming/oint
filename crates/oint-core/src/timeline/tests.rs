use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("oint-timeline-test-{}", new_id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup() -> (TempDir, Workbench, Session) {
    let directory = TempDir::new();
    let workbench = Workbench::open(&directory.0).unwrap();
    let session = workbench.create_session("", "fixture", "Timeline").unwrap();
    (directory, workbench, session)
}

#[test]
fn assistant_sources_separate_consecutive_native_items_and_preserve_repeated_text() {
    let (_directory, workbench, session) = setup();
    let turn = workbench
        .start_turn(&session.id, "sources", "Inspect")
        .unwrap();
    workbench
        .append_text_from_source(&turn.id, "Checking ", Some("progress"))
        .unwrap();
    let revision = workbench.overview().unwrap().revision;
    workbench
        .append_text_from_source(&turn.id, "", Some("unused-source"))
        .unwrap();
    assert_eq!(workbench.overview().unwrap().revision, revision);
    workbench
        .append_text_from_source(&turn.id, "files🙂", Some("progress"))
        .unwrap();
    workbench
        .append_text_from_source(&turn.id, "Checking files🙂", Some("answer"))
        .unwrap();
    workbench
        .append_text_from_source(&turn.id, "\nAll passed.", Some("answer"))
        .unwrap();
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();

    let messages = workbench
        .read_messages(&session.id, None, 10)
        .unwrap()
        .items;
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[1].text, "Checking files🙂");
    assert_eq!(messages[2].text, "Checking files🙂\nAll passed.");
    assert_ne!(messages[1].id, messages[2].id);
    assert!(messages[1].sequence < messages[2].sequence);
    for message in &messages[1..] {
        assert_eq!(message.role, "assistant");
        assert_eq!(message.text_bytes, message.text.len() as u64);
        assert_eq!(
            workbench.read_message_text(&message.id, 0, 1024).unwrap(),
            message.text.as_bytes()
        );
    }
}

#[test]
fn missing_sources_retain_legacy_grouping_without_erasing_native_source_boundaries() {
    let (_directory, workbench, session) = setup();
    let turn = workbench
        .start_turn(&session.id, "legacy", "Inspect")
        .unwrap();
    workbench.append_text(&turn.id, "Legacy ").unwrap();
    workbench
        .append_text_from_source(&turn.id, "and ", Some("first"))
        .unwrap();
    workbench.append_text(&turn.id, "unidentified ").unwrap();
    workbench
        .append_text_from_source(&turn.id, "deltas", Some("first"))
        .unwrap();
    workbench
        .append_text_from_source(&turn.id, "Final", Some("second"))
        .unwrap();
    workbench
        .append_text_from_source(&turn.id, " response", Some(""))
        .unwrap();
    workbench.append_reasoning(&turn.id, "Follow up").unwrap();
    workbench
        .append_text_from_source(&turn.id, "After reasoning", Some("second"))
        .unwrap();

    let messages = workbench
        .read_messages(&session.id, None, 10)
        .unwrap()
        .items;
    assert_eq!(messages.len(), 5);
    assert_eq!(messages[1].text, "Legacy and unidentified deltas");
    assert_eq!(messages[2].text, "Final response");
    assert_eq!(messages[3].role, "reasoning");
    assert_eq!(messages[4].text, "After reasoning");
}

#[test]
fn existing_workbenches_initialize_source_storage_and_delete_it_with_history() {
    let (directory, workbench, session) = setup();
    let old_turn = workbench
        .start_turn(&session.id, "old", "Existing")
        .unwrap();
    workbench.append_text(&old_turn.id, "Old response").unwrap();
    workbench
        .finish_turn(&old_turn.id, TurnStatus::Completed)
        .unwrap();
    drop(workbench);
    let connection = Connection::open(directory.0.join(DB_FILE)).unwrap();
    connection
        .execute_batch("DROP TABLE message_sources;")
        .unwrap();
    drop(connection);

    let workbench = Workbench::open(&directory.0).unwrap();
    let turn = workbench
        .start_turn(&session.id, "new", "Continue")
        .unwrap();
    for source in ["progress", "answer"] {
        workbench
            .append_text_from_source(&turn.id, source, Some(source))
            .unwrap();
    }
    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();
    let messages = workbench
        .read_messages(&session.id, None, 10)
        .unwrap()
        .items;
    assert_eq!(messages.len(), 5);
    assert_eq!(messages[1].text, "Old response");
    assert_eq!(messages[3].text, "progress");
    assert_eq!(messages[4].text, "answer");
    workbench.delete_session(&session.id).unwrap();
    let sources: i64 = workbench
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM message_sources", [], |row| row.get(0))
        .unwrap();
    assert_eq!(sources, 0);
}

#[test]
fn post_turn_tool_update_merges_meta_json_and_tracks_dirty_sequences() {
    let (_directory, workbench, session) = setup();
    let turn = workbench
        .start_turn(&session.id, "compaction", "Summarize")
        .unwrap();
    let initial_meta =
        r#"{"kind":"compaction","trigger":"auto","tokensBefore":128000,"hasSummary":false}"#;
    let initial_dirty = workbench
        .apply_timeline_events_tracking(
            &turn.id,
            &[TimelineEvent::Tool(ToolUpdate {
                call_id: "compact-1",
                name: Some("context_compaction"),
                status: Some("running"),
                input: Some("{}"),
                output: None,
                append_output: false,
                meta: Some(initial_meta),
            })],
        )
        .unwrap();
    assert!(
        initial_dirty.is_empty(),
        "new tool insert should not be flagged as pre-existing dirty"
    );

    let update_dirty = workbench
        .apply_timeline_events_tracking(
            &turn.id,
            &[TimelineEvent::Tool(ToolUpdate {
                call_id: "compact-1",
                name: Some("context_compaction"),
                status: Some("running"),
                input: None,
                output: Some("Draft "),
                append_output: true,
                meta: None,
            })],
        )
        .unwrap();
    assert_eq!(update_dirty.len(), 1);
    let tool_seq = update_dirty[0];

    workbench
        .finish_turn(&turn.id, TurnStatus::Completed)
        .unwrap();

    let post_seq = workbench
        .update_tool_post_turn(
            &turn.id,
            ToolUpdate {
                call_id: "compact-1",
                name: Some("context_compaction"),
                status: Some("completed"),
                input: None,
                output: Some("## Retained context\nFinal summary."),
                append_output: false,
                meta: Some(r#"{"tokensAfter":32000,"hasSummary":true}"#),
            },
        )
        .unwrap();
    assert_eq!(post_seq, tool_seq);

    let messages = workbench
        .read_messages(&session.id, None, 10)
        .unwrap()
        .items;
    let tool = messages
        .iter()
        .find(|item| item.tool_call_id == "compact-1")
        .expect("compaction tool row");
    assert_eq!(tool.sequence, tool_seq);
    assert_eq!(tool.tool_status, "completed");
    assert_eq!(tool.text, "## Retained context\nFinal summary.");
    assert!(tool.tool_completed_at.is_some());
    let meta: serde_json::Value = serde_json::from_str(&tool.tool_meta).unwrap();
    assert_eq!(meta["kind"], "compaction");
    assert_eq!(meta["trigger"], "auto");
    assert_eq!(meta["tokensBefore"], 128000);
    assert_eq!(meta["tokensAfter"], 32000);
    assert_eq!(meta["hasSummary"], true);
}
