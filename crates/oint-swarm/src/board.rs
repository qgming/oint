use oint_subagent::meta::{
    AgentAction, AgentActivityMeta, AgentSource, ToolMeta, bounded_preview, non_empty,
};
use serde_json::Value;

const PREVIEW_LIMIT: usize = 2048;

/// Builds authoritative `meta_json` for a managed `oint_board_post` tool call.
pub fn board_post_meta(call_id: &str, input: &Value, output: &Value) -> Option<String> {
    let post = output.get("post").unwrap_or(output);
    let channel = post
        .get("channel")
        .or_else(|| input.get("channel"))
        .and_then(Value::as_str)
        .and_then(non_empty)
        .unwrap_or_else(|| "general".to_owned());
    let text = post
        .get("text")
        .or_else(|| input.get("text"))
        .or_else(|| input.get("message"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mentions: Vec<String> = post
        .get("mentionNames")
        .or_else(|| post.get("mentions"))
        .or_else(|| input.get("mentions"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let latest_seq = post.get("seq").and_then(Value::as_u64);

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(AgentAction::Sent),
        source: Some(AgentSource::ManagedSwarm),
        call_id: non_empty(call_id),
        channel: Some(channel),
        mentions: (!mentions.is_empty()).then_some(mentions),
        latest_seq,
        message_preview: bounded_preview(text, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

/// Builds authoritative `meta_json` for a managed `oint_board_read` tool call.
pub fn board_read_meta(call_id: &str, input: &Value, output: &Value) -> Option<String> {
    let channel = input
        .get("channel")
        .and_then(Value::as_str)
        .and_then(non_empty)
        .unwrap_or_else(|| "all".to_owned());
    let posts = output.get("posts").and_then(Value::as_array);
    let post_count = posts.map(Vec::len);
    let latest_seq = output.get("latestSeq").and_then(Value::as_u64).or_else(|| {
        posts
            .and_then(|p| p.last())
            .and_then(|p| p.get("seq"))
            .and_then(Value::as_u64)
    });
    let preview = posts
        .map(|list| {
            list.iter()
                .filter_map(|entry| {
                    let seq = entry.get("seq").and_then(Value::as_u64);
                    let author = entry
                        .get("authorName")
                        .or_else(|| entry.get("author"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let body = entry
                        .get("text")
                        .or_else(|| entry.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let mut line = String::new();
                    if let Some(s) = seq {
                        line.push_str(&format!("#{s} "));
                    }
                    if !author.is_empty() {
                        line.push_str(&format!("[{author}] "));
                    }
                    line.push_str(body);
                    let trimmed = line.trim();
                    (!trimmed.is_empty()).then(|| trimmed.to_owned())
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();

    ToolMeta::Agent(AgentActivityMeta {
        action: Some(AgentAction::Received),
        source: Some(AgentSource::ManagedSwarm),
        call_id: non_empty(call_id),
        channel: Some(channel),
        post_count,
        latest_seq,
        result_preview: bounded_preview(&preview, PREVIEW_LIMIT),
        ..Default::default()
    })
    .to_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn board_post_and_read_emit_structured_swarm_meta() {
        let post_meta = board_post_meta(
            "bp-1",
            &json!({"channel": "design", "text": "@alice check schema"}),
            &json!({"post": {"seq": 4, "channel": "design", "text": "@alice check schema", "mentionNames": ["alice"]}}),
        )
        .unwrap();
        assert!(post_meta.contains("\"action\":\"sent\""));
        assert!(post_meta.contains("\"source\":\"managed_swarm\""));
        assert!(post_meta.contains("\"channel\":\"design\""));

        let read_meta = board_read_meta(
            "br-1",
            &json!({"channel": "design"}),
            &json!({"latestSeq": 4, "posts": [{"seq": 4, "authorName": "bob", "text": "LGTM"}]}),
        )
        .unwrap();
        assert!(read_meta.contains("\"action\":\"received\""));
        assert!(read_meta.contains("\"postCount\":1"));
        assert!(read_meta.contains("LGTM"));
    }
}
