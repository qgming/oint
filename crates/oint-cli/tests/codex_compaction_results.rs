use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions};
use serde_json::json;

fn protocol() -> Protocol {
    let mut native = Protocol::new(
        Backend::Codex,
        ProtocolOptions {
            native_cli_version: Some("1.0".into()),
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    native.ingest(json!({"id":init["id"],"result":{}})).unwrap();
    let start = native.start("D:/project").unwrap();
    native
        .ingest(json!({"id":start.outbound[0]["id"],"result":{"thread":{"id":"root"}}}))
        .unwrap();
    native.prompt("Continue the task.").unwrap();
    native
}

fn compaction(output: oint_cli::ProtocolOutput) -> Vec<(String, String, Option<String>, bool)> {
    output
        .events
        .into_iter()
        .filter_map(|event| match event {
            NativeEvent::ToolUpdate {
                call_id,
                name,
                status,
                output,
                append_output,
                ..
            } if name.as_deref() == Some("context_compaction") => {
                Some((call_id, status, output, append_output))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn codex_raw_assistant_summary_is_attached_to_the_active_compaction() {
    let mut native = protocol();
    let started = compaction(native.ingest(json!({
        "method":"item/started","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-1"}}
    })).unwrap());
    assert_eq!(
        started[0],
        (
            "context-compaction:compact-1".into(),
            "running".into(),
            None,
            false
        )
    );
    let summary = compaction(native.ingest(json!({
        "method":"rawResponseItem/completed","params":{"threadId":"root","item":{
            "type":"assistant_message","role":"assistant","content":[{"type":"output_text","text":"## Retained context\n\nVerified state."}]
        }}
    })).unwrap());
    assert_eq!(
        summary[0].2.as_deref(),
        Some("## Retained context\n\nVerified state.")
    );
    assert!(!summary[0].3);
    let completed = compaction(native.ingest(json!({
        "method":"item/completed","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-1"}}
    })).unwrap());
    assert_eq!(completed[0].1, "completed");
    assert_eq!(completed[0].2, None);
}

#[test]
fn codex_explicit_completed_summary_is_preserved_and_unrelated_raw_text_is_ignored() {
    let mut native = protocol();
    let ordinary = native.ingest(json!({
        "method":"rawResponseItem/completed","params":{"item":{"type":"assistant_message","role":"assistant","text":"final reply"}}
    })).unwrap();
    assert!(ordinary.events.is_empty());
    let completed = compaction(native.ingest(json!({
        "method":"item/completed","params":{"threadId":"root","item":{
            "type":"contextCompaction","id":"compact-2","summary":"Retained context from Codex."
        }}
    })).unwrap());
    assert_eq!(completed[0].1, "completed");
    assert_eq!(
        completed[0].2.as_deref(),
        Some("Retained context from Codex.")
    );
}

#[test]
fn codex_raw_compaction_type_item_and_post_turn_compaction_preserve_summary_and_meta() {
    let mut native = protocol();
    let _ = native
        .ingest(json!({
            "method":"item/started","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-3"}}
        }))
        .unwrap();
    let summary_output = native
        .ingest(json!({
            "method":"rawResponseItem/completed","params":{"threadId":"root","item":{
                "type":"compaction","summary":"## Compaction\nRetained non-assistant summary."
            }}
        }))
        .unwrap();
    let summary_events = compaction(summary_output);
    assert_eq!(summary_events.len(), 1);
    assert_eq!(
        summary_events[0].2.as_deref(),
        Some("## Compaction\nRetained non-assistant summary.")
    );

    let completed = native
        .ingest(json!({
            "method":"item/completed","params":{"threadId":"root","item":{"type":"contextCompaction","id":"compact-3"}}
        }))
        .unwrap();
    let completed_meta = completed.events.iter().find_map(|event| match event {
        NativeEvent::ToolUpdate {
            name,
            status,
            output,
            meta,
            ..
        } if name.as_deref() == Some("context_compaction") => {
            Some((status.clone(), output.clone(), meta.clone()))
        }
        _ => None,
    });
    let (status, output, meta) = completed_meta.expect("compaction completion");
    assert_eq!(status, "completed");
    assert_eq!(output, None);
    let meta: serde_json::Value = serde_json::from_str(meta.as_deref().unwrap()).unwrap();
    assert_eq!(meta["kind"], "compaction");
    assert_eq!(meta["hasSummary"], true);

    // Finish turn, then receive a post-turn compaction completion
    let _ = native
        .ingest(json!({"method":"turn/completed","params":{"turn":{"status":"completed"}}}))
        .unwrap();
    let post_turn = compaction(
        native
            .ingest(json!({
                "method":"item/completed","params":{"threadId":"root","item":{
                    "type":"contextCompaction","id":"compact-post","summary":"Post-turn summary."
                }}
            }))
            .unwrap(),
    );
    assert_eq!(post_turn.len(), 1);
    assert_eq!(post_turn[0].1, "completed");
    assert_eq!(post_turn[0].2.as_deref(), Some("Post-turn summary."));
}
