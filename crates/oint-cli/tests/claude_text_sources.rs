use oint_cli::{Backend, NativeEvent, Protocol, ProtocolOptions};
use serde_json::{Value, json};

fn protocol() -> Protocol {
    let mut native = Protocol::new(
        Backend::Claude,
        ProtocolOptions {
            restricted: false,
            ..ProtocolOptions::default()
        },
    );
    let init = native.initialize().unwrap().outbound.remove(0);
    native
        .ingest(json!({
            "type":"control_response",
            "response":{"subtype":"success","request_id":init["request_id"],"response":{}}
        }))
        .unwrap();
    native.start("D:/project").unwrap();
    native.prompt("Continue the task.").unwrap();
    native
}

fn text_events(native: &mut Protocol, frame: Value) -> Vec<(String, Option<String>)> {
    native
        .ingest(frame)
        .unwrap()
        .events
        .into_iter()
        .filter_map(|event| match event {
            NativeEvent::TextDelta { text, source_id } => Some((text, source_id)),
            _ => None,
        })
        .collect()
}

fn start_message(native: &mut Protocol, id: &str) {
    native
        .ingest(json!({
            "type":"stream_event",
            "event":{"type":"message_start","message":{"id":id}}
        }))
        .unwrap();
}

fn text_delta(index: usize, text: &str) -> Value {
    json!({
        "type":"stream_event",
        "event":{"type":"content_block_delta","index":index,"delta":{"type":"text_delta","text":text}}
    })
}

fn snapshot(id: &str) -> Value {
    json!({
        "type":"assistant",
        "message":{"id":id,"content":[
            {"type":"text","text":"第一段。\n\n"},
            {"type":"text","text":"第二段🙂。"}
        ]}
    })
}

#[test]
fn streamed_text_blocks_share_a_message_source_and_skip_the_final_snapshot() {
    let mut native = protocol();
    start_message(&mut native, "answer");
    let first = text_events(&mut native, text_delta(0, "第一段。\n\n"));
    let second = text_events(&mut native, text_delta(1, "第二段🙂。"));
    assert_eq!(first, vec![("第一段。\n\n".into(), Some("answer".into()))]);
    assert_eq!(second, vec![("第二段🙂。".into(), Some("answer".into()))]);
    assert!(text_events(&mut native, snapshot("answer")).is_empty());
}

#[test]
fn snapshot_blocks_share_a_message_source_but_keep_independent_deduplication() {
    let mut native = protocol();
    let events = text_events(&mut native, snapshot("snapshot-answer"));
    assert_eq!(
        events,
        vec![
            ("第一段。\n\n".into(), Some("snapshot-answer".into())),
            ("第二段🙂。".into(), Some("snapshot-answer".into())),
        ]
    );
    assert!(text_events(&mut native, snapshot("snapshot-answer")).is_empty());
}

#[test]
fn consecutive_assistant_messages_have_distinct_sources() {
    let mut native = protocol();
    start_message(&mut native, "progress");
    assert_eq!(
        text_events(&mut native, text_delta(0, "正在检查。")),
        vec![("正在检查。".into(), Some("progress".into()))]
    );
    start_message(&mut native, "final");
    assert_eq!(
        text_events(&mut native, text_delta(0, "最终结果。")),
        vec![("最终结果。".into(), Some("final".into()))]
    );
}
