use crate::meta::{CompactionMeta, ToolMeta, non_empty};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_TRACKED_COMPACTIONS: usize = 128;

/// Output of a `CompactionTracker` state transition ready to be emitted as a
/// `NativeEvent::ToolUpdate`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompactionEmission {
    pub call_id: String,
    pub status: String,
    pub output: Option<String>,
    pub append_output: bool,
    pub meta_json: Option<String>,
}

/// Session-scoped compaction state machine.
///
/// Unlike turn-scoped `Active` fields (which are cleared on `TurnCompleted`),
/// `CompactionTracker` lives on the session `Protocol` so post-turn compaction
/// summaries (Claude `/compact`, Pi `compaction_end`, late Codex raw summary
/// items after `item/completed`) are correlated to the right compaction ID and
/// never silently dropped.
#[derive(Debug, Default)]
pub struct CompactionTracker {
    active_id: Option<String>,
    completed_id: Option<String>,
    /// Tracks a started compaction that has not yet received its terminal boundary
    /// frame (e.g. Claude sending `isCompactSummary` before `compact_boundary`).
    pending_boundary_id: Option<String>,
    /// Set when a compaction transitions to `completed` without having received
    /// any summary text yet (e.g. Codex `item/completed` followed immediately by
    /// `rawResponseItem/completed`). Cleared once a summary arrives or ordinary
    /// assistant output begins so regular replies are never misattributed.
    awaiting_summary_id: Option<String>,
    statuses: HashMap<String, String>,
    streamed_outputs: HashSet<String>,
    metadata: HashMap<String, CompactionMeta>,
}

impl CompactionTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the currently active compaction ID, if any.
    pub fn active_id(&self) -> Option<&str> {
        self.active_id.as_deref()
    }

    /// Returns the most recently active or completed compaction ID.
    pub fn latest_id(&self) -> Option<&str> {
        self.active_id.as_deref().or(self.completed_id.as_deref())
    }

    /// Clears the post-completion raw-summary window when regular assistant output starts.
    pub fn clear_awaiting_summary(&mut self) {
        self.awaiting_summary_id = None;
    }

    /// Returns whether `id` has already been started/tracked in this session.
    pub fn has_tracked(&self, id: &str) -> bool {
        self.statuses.contains_key(id)
    }

    /// Returns whether the given compaction ID has already reached a terminal status.
    pub fn is_terminal(&self, id: &str) -> bool {
        self.statuses
            .get(id)
            .is_some_and(|status| matches!(status.as_str(), "completed" | "error" | "cancelled"))
    }

    /// Returns whether streamed summary chunks have already been recorded for `id`.
    pub fn has_streamed_output(&self, id: &str) -> bool {
        self.streamed_outputs.contains(id)
    }

    /// Marks `id` as the currently active compaction if it is not already terminal.
    pub fn begin(&mut self, id: &str) {
        if !self.is_terminal(id) {
            if self.active_id.as_deref() != Some(id) {
                self.completed_id = None;
            }
            self.active_id = Some(id.to_owned());
            self.pending_boundary_id = Some(id.to_owned());
            self.awaiting_summary_id = None;
            self.streamed_outputs.remove(id);
        }
    }

    /// Consumes the active compaction ID or a compaction awaiting its boundary frame.
    pub fn take_boundary_id(&mut self) -> Option<String> {
        let active = self.active_id.take();
        let pending = self.pending_boundary_id.take();
        active.or(pending)
    }

    /// Transitions `id` from active to completed.
    pub fn mark_completed(&mut self, id: &str) {
        if self.active_id.as_deref() == Some(id) {
            self.active_id = None;
        }
        self.completed_id = Some(id.to_owned());
        if !self.streamed_outputs.contains(id) {
            self.awaiting_summary_id = Some(id.to_owned());
        } else {
            self.awaiting_summary_id = None;
        }
    }

    /// Takes the active compaction ID if present, otherwise returns `fallback`.
    pub fn take_active_or(&mut self, fallback: String) -> String {
        self.active_id.take().unwrap_or(fallback)
    }

    /// Records a raw summary item (e.g., Codex `rawResponseItem/completed`).
    ///
    /// Explicit compaction items (`explicit_compaction_item == true`) attach to
    /// `active_id.or(completed_id)`. Generic assistant message items only attach
    /// while a compaction is actively running OR immediately after completion when
    /// no summary was received yet (`awaiting_summary_id`), ensuring ordinary
    /// assistant replies are never hijacked.
    pub fn record_raw_summary(
        &mut self,
        summary: String,
        explicit_compaction_item: bool,
        backend: Option<&str>,
    ) -> Option<CompactionEmission> {
        let id = if explicit_compaction_item {
            self.latest_id()?.to_owned()
        } else {
            self.active_id
                .clone()
                .or_else(|| self.awaiting_summary_id.clone())?
        };
        let append = !self.streamed_outputs.insert(id.clone());
        self.awaiting_summary_id = None;
        self.emit(
            &id,
            None,
            Some(summary),
            append,
            CompactionMeta {
                compaction_id: Some(id.clone()),
                backend: backend.map(str::to_owned),
                ..Default::default()
            },
        )
    }

    /// Handles an ACP `compaction_update` frame.
    ///
    /// Preserves the explicit-clear contract when an in-progress update sends
    /// `"summary": null` or `"summary": []`, while protecting previously streamed
    /// `compaction_summary_chunk` output when a terminal `"status": "completed"`
    /// frame omits the summary by sending `"summary": null`.
    pub fn record_acp_update(
        &mut self,
        id: &str,
        update: &Value,
        backend: Option<&str>,
    ) -> Option<CompactionEmission> {
        let raw_status = if update.get("status") == Some(&Value::Null) {
            Some("running")
        } else {
            update.get("status").and_then(Value::as_str)
        };
        let is_completing = matches!(raw_status, Some("completed" | "complete" | "done"));
        let summary = match update.get("summary") {
            Some(Value::Array(parts)) => {
                let texts: Vec<_> = parts
                    .iter()
                    .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|part| part.get("text").and_then(Value::as_str))
                    .collect();
                Some(texts.join(""))
            }
            Some(Value::String(text)) => Some(text.clone()),
            Some(Value::Null) => {
                // Only preserve streamed chunks when the terminal completion frame sends null;
                // mid-run explicit `"summary": null` clears the summary per ACP spec/tests.
                if is_completing && self.streamed_outputs.contains(id) {
                    None
                } else {
                    self.streamed_outputs.remove(id);
                    Some(String::new())
                }
            }
            _ => None,
        };
        let output = summary.or_else(|| {
            update
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
        let meta = CompactionMeta {
            compaction_id: Some(id.to_owned()),
            trigger: update
                .get("trigger")
                .and_then(Value::as_str)
                .and_then(non_empty),
            tokens_before: update
                .get("tokensBefore")
                .or_else(|| update.get("tokens_before"))
                .and_then(Value::as_u64),
            tokens_after: update
                .get("tokensAfter")
                .or_else(|| update.get("tokens_after"))
                .and_then(Value::as_u64),
            backend: backend.map(str::to_owned),
            has_summary: None,
        };
        let emission = self.emit(id, raw_status, output, false, meta);
        if is_completing {
            self.mark_completed(id);
        }
        emission
    }

    /// Handles an ACP `compaction_summary_chunk` frame.
    pub fn record_acp_chunk(
        &mut self,
        id: &str,
        text: Option<String>,
        backend: Option<&str>,
    ) -> Option<CompactionEmission> {
        if text.as_deref().is_some_and(|t| !t.is_empty()) {
            self.streamed_outputs.insert(id.to_owned());
        }
        self.emit(
            id,
            None,
            text,
            true,
            CompactionMeta {
                compaction_id: Some(id.to_owned()),
                backend: backend.map(str::to_owned),
                ..Default::default()
            },
        )
    }

    /// Core state transition and event builder for any backend compaction update.
    pub fn emit(
        &mut self,
        id: &str,
        status: Option<&str>,
        summary: Option<String>,
        append_output: bool,
        incoming_meta: CompactionMeta,
    ) -> Option<CompactionEmission> {
        if id.is_empty() {
            return None;
        }
        if !self.statuses.contains_key(id) && self.statuses.len() >= MAX_TRACKED_COMPACTIONS {
            return None;
        }
        let previous = self.statuses.get(id).map(String::as_str);
        let normalized = match status {
            Some("in_progress" | "pending" | "running" | "started") => "running",
            Some("failed" | "error") => "error",
            Some("cancelled" | "canceled") => "cancelled",
            Some(other) => other,
            None => previous.unwrap_or("running"),
        };
        let effective_status = previous
            .filter(|prev| matches!(*prev, "completed" | "error" | "cancelled"))
            .unwrap_or(normalized)
            .to_owned();
        let has_non_empty_summary = summary.as_deref().is_some_and(|s| !s.trim().is_empty());
        if has_non_empty_summary {
            self.streamed_outputs.insert(id.to_owned());
            self.awaiting_summary_id = None;
        }
        self.statuses
            .insert(id.to_owned(), effective_status.clone());
        if matches!(
            effective_status.as_str(),
            "completed" | "error" | "cancelled"
        ) {
            self.mark_completed(id);
        } else {
            self.active_id = Some(id.to_owned());
            self.awaiting_summary_id = None;
        }
        let entry = self.metadata.entry(id.to_owned()).or_default();
        entry.compaction_id = Some(id.to_owned());
        if let Some(trigger) = incoming_meta.trigger {
            entry.trigger = Some(trigger);
        }
        if let Some(before) = incoming_meta.tokens_before {
            entry.tokens_before = Some(before);
        }
        if let Some(after) = incoming_meta.tokens_after {
            entry.tokens_after = Some(after);
        }
        if let Some(backend) = incoming_meta.backend {
            entry.backend = Some(backend);
        }
        if has_non_empty_summary || self.streamed_outputs.contains(id) {
            entry.has_summary = Some(true);
        } else if summary.as_deref() == Some("") && !append_output {
            entry.has_summary = Some(false);
        }
        let meta_json = ToolMeta::Compaction(entry.clone()).to_json();
        Some(CompactionEmission {
            call_id: format!("context-compaction:{id}"),
            status: effective_status,
            output: summary,
            append_output,
            meta_json,
        })
    }
}

/// Extracts Codex compaction summary text from a raw response item.
/// Accepts `assistant_message`, `assistantMessage`, `message`, `output_text`,
/// and `compaction` / `context_compaction` / `summary` items.
pub fn codex_raw_compaction_summary(item: &Value) -> Option<String> {
    let kind = item.get("type").and_then(Value::as_str).unwrap_or_default();
    let role = item.get("role").and_then(Value::as_str).unwrap_or_default();
    let allowed_kind = matches!(
        kind,
        "assistant_message"
            | "assistantMessage"
            | "message"
            | "output_text"
            | "compaction"
            | "context_compaction"
            | "contextCompaction"
            | "summary"
    );
    if !allowed_kind {
        return None;
    }
    if !role.is_empty() && !matches!(role, "assistant" | "system" | "developer") {
        return None;
    }
    codex_compaction_summary(item)
}

/// Extracts summary text from a Codex compaction item or raw item payload.
pub fn codex_compaction_summary(item: &Value) -> Option<String> {
    for key in [
        "summary",
        "compactSummary",
        "compact_summary",
        "output_text",
        "outputText",
        "output",
        "text",
        "content",
    ] {
        if let Some(value) = item.get(key) {
            if let Some(text) = value.as_str().filter(|text| !text.is_empty()) {
                return Some(text.to_owned());
            }
            if let Some(text) = extract_text_blocks(value) {
                return Some(text);
            }
        }
    }
    None
}

fn extract_text_blocks(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Array(values) => {
            let texts: Vec<_> = values.iter().filter_map(extract_text_blocks).collect();
            (!texts.is_empty()).then(|| texts.join("\n"))
        }
        Value::Object(fields) => {
            if let Some(text) = fields
                .get("text")
                .or_else(|| fields.get("summary"))
                .or_else(|| fields.get("output_text"))
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
            {
                return Some(text.to_owned());
            }
            fields.get("content").and_then(extract_text_blocks)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn codex_raw_summary_falls_back_to_completed_id() {
        let mut tracker = CompactionTracker::new();
        tracker.begin("cmp-1");
        let started = tracker
            .emit(
                "cmp-1",
                Some("running"),
                None,
                false,
                CompactionMeta::default(),
            )
            .unwrap();
        assert_eq!(started.status, "running");

        let completed = tracker
            .emit(
                "cmp-1",
                Some("completed"),
                None,
                false,
                CompactionMeta::default(),
            )
            .unwrap();
        assert_eq!(completed.status, "completed");
        assert!(tracker.active_id().is_none());
        assert_eq!(tracker.latest_id(), Some("cmp-1"));

        let backfilled = tracker
            .record_raw_summary("Summarized context".into(), false, Some("codex"))
            .unwrap();
        assert_eq!(backfilled.call_id, "context-compaction:cmp-1");
        assert_eq!(backfilled.status, "completed");
        assert_eq!(backfilled.output.as_deref(), Some("Summarized context"));
        assert!(!backfilled.append_output);
        assert!(
            backfilled
                .meta_json
                .as_deref()
                .unwrap()
                .contains("\"hasSummary\":true")
        );

        // Subsequent ordinary assistant message must NOT be hijacked into cmp-1.
        assert!(
            tracker
                .record_raw_summary("Ordinary assistant reply".into(), false, Some("codex"))
                .is_none()
        );
    }

    #[test]
    fn acp_preserves_streamed_chunks_on_completed_null_but_clears_mid_run() {
        let mut tracker = CompactionTracker::new();
        let chunk = tracker
            .record_acp_chunk("acp-1", Some("Part 1".into()), Some("opencode"))
            .unwrap();
        assert_eq!(chunk.output.as_deref(), Some("Part 1"));
        assert!(chunk.append_output);

        // Terminal completed with summary: null must NOT wipe streamed output.
        let done = tracker
            .record_acp_update(
                "acp-1",
                &json!({"compactionId": "acp-1", "status": "completed", "summary": null}),
                Some("opencode"),
            )
            .unwrap();
        assert_eq!(done.status, "completed");
        assert_eq!(done.output, None);

        // Mid-run update without status=completed sending summary: null still clears.
        let mut tracker2 = CompactionTracker::new();
        tracker2.record_acp_chunk("acp-2", Some("Draft".into()), Some("opencode"));
        let cleared = tracker2
            .record_acp_update(
                "acp-2",
                &json!({"compactionId": "acp-2", "summary": null}),
                Some("opencode"),
            )
            .unwrap();
        assert_eq!(cleared.output.as_deref(), Some(""));
    }

    #[test]
    fn codex_raw_summary_accepts_compaction_item_type() {
        let item = json!({"type": "compaction", "summary": "Short recap"});
        assert_eq!(
            codex_raw_compaction_summary(&item).as_deref(),
            Some("Short recap")
        );
    }
}
