use crate::dto::AgentCatalog;
use oint_core::{
    BackendId, MAX_INPUT_BYTES, PersistentCheckpoint, SessionTodoItem, SessionTodoList, Workbench,
};
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub(super) const DEFAULT_BUDGET_SECONDS: u64 = 24 * 60 * 60;
pub(super) const MIN_SLEEP_SECONDS: f64 = 1.0;
pub(super) const MAX_SLEEP_SECONDS: f64 = 3600.0;

#[derive(Debug, Clone)]
pub(super) struct PersistentState {
    pub session_started_at: Instant,
    pub session_started_unix_secs: i64,
    pub turn_started_at: Option<Instant>,
    pub budget_seconds: u64,
    pub needs_refresh: bool,
    pub compaction_count: u32,
}

impl PersistentState {
    pub fn new() -> Self {
        Self {
            session_started_at: Instant::now(),
            session_started_unix_secs: now_unix_secs(),
            turn_started_at: None,
            budget_seconds: DEFAULT_BUDGET_SECONDS,
            needs_refresh: true,
            compaction_count: 0,
        }
    }

    pub fn begin_turn(&mut self) {
        self.turn_started_at = Some(Instant::now());
    }

    pub fn mark_dispatched(&mut self) {
        self.needs_refresh = false;
    }

    pub fn mark_compacted(&mut self) {
        self.compaction_count = self.compaction_count.saturating_add(1);
        self.needs_refresh = true;
    }

    pub fn snapshot(&self) -> ClockSnapshot {
        let now_ms = now_unix_millis();
        let now_secs = now_ms / 1000;
        let session_elapsed = self.session_started_at.elapsed().as_secs();
        let turn_elapsed = self
            .turn_started_at
            .map(|started| started.elapsed().as_secs())
            .unwrap_or(0);
        let budget_remaining = self.budget_seconds.saturating_sub(session_elapsed);
        let deadline_secs = self
            .session_started_unix_secs
            .saturating_add(self.budget_seconds as i64);
        ClockSnapshot {
            current_time_utc: format_utc_iso(now_secs),
            epoch_ms: now_ms,
            session_elapsed_seconds: session_elapsed,
            turn_elapsed_seconds: turn_elapsed,
            budget_seconds: self.budget_seconds,
            budget_remaining_seconds: budget_remaining,
            budget_deadline_utc: format_utc_iso(deadline_secs),
            compaction_count: self.compaction_count,
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct ClockSnapshot {
    pub current_time_utc: String,
    pub epoch_ms: i64,
    pub session_elapsed_seconds: u64,
    pub turn_elapsed_seconds: u64,
    pub budget_seconds: u64,
    pub budget_remaining_seconds: u64,
    pub budget_deadline_utc: String,
    pub compaction_count: u32,
}

pub(super) fn uses_system_prompt_flag(backend: BackendId) -> bool {
    matches!(backend, BackendId::Claude | BackendId::Pi)
}

pub(super) fn codex_supports_persistent_effort(
    catalog: Option<&AgentCatalog>,
    model: &str,
) -> bool {
    let Some(codex) =
        catalog.and_then(|catalog| catalog.backends.iter().find(|item| item.id == "codex"))
    else {
        return false;
    };
    let target = if model.is_empty() {
        codex.default_model.as_str()
    } else {
        model
    };
    codex
        .models
        .iter()
        .find(|entry| entry.id == target || entry.aliases.iter().any(|alias| alias == target))
        .is_some_and(|entry| {
            entry
                .reasoning_efforts
                .iter()
                .any(|effort| effort == "persistent")
        })
}

pub(super) fn system_instructions(backend: BackendId) -> String {
    let runtime_note = match backend {
        BackendId::Claude => {
            "Runtime optimization (Claude Code): Persistent instructions are attached to the system prompt, and Oint automatically re-injects clock and checkpoint context after context compaction."
        }
        BackendId::Codex => {
            "Runtime optimization (Codex): Dynamic Oint persistent tools (`oint_clock`, `oint_sleep`, `oint_checkpoint`) are active alongside Codex persistent reasoning when supported, with automatic checkpoint re-injection after compaction."
        }
        BackendId::Pi => {
            "Runtime optimization (Pi): Persistent instructions are attached to the system prompt, native extension tools (`oint_clock`, `oint_sleep`, `oint_checkpoint`) are registered, and checkpoints are re-injected after compaction."
        }
        BackendId::OpenCode => {
            "Runtime optimization (OpenCode): Oint MCP persistent tools (`oint_clock`, `oint_sleep`, `oint_checkpoint`) are connected, and persistent state is re-injected automatically after context compaction."
        }
        BackendId::Antigravity => {
            "Runtime optimization (Antigravity): Oint MCP persistent tools (`oint_clock`, `oint_sleep`, `oint_checkpoint`) are connected, and persistent state is re-injected automatically after context compaction."
        }
        BackendId::Fixture => {
            "Runtime optimization (Fixture): Oint persistent runtime tools are active."
        }
    };
    format!(
        "<persistent_mode>\n\
You are operating in Oint Persistent Mode for long-horizon autonomous execution.\n\
\n\
Core rules:\n\
1. Complete the task end-to-end autonomously: investigate, implement, run verification (tests, typechecks, builds, or output inspection), and fix issues before concluding. Do not stop at partial progress when remaining work can be completed within the active permission mode.\n\
2. Time & budget awareness: Use `oint_clock` to check current UTC time, elapsed duration, and remaining persistent budget whenever making time-sensitive decisions, pacing polling, or deciding when to wrap up.\n\
3. Preemptible waiting: When waiting for external processes, CI runs, builds, deployments, or scheduled intervals, call `oint_sleep` instead of busy-looping or blocking in shell sleep commands. `oint_sleep` wakes immediately if the user cancels or sends a new message.\n\
4. Context & compaction resilience: Call `oint_checkpoint` (`action: \"save\"`) at major milestones, before long waits, and before risky edits so your goal, completed items, next steps, and critical notes survive context compaction and reconnects. After compaction, review the injected `<persistent_context>` or call `oint_checkpoint` (`action: \"read\"`) and continue without repeating completed work.\n\
5. Safety & stopping: Respect the active permission policy. Ask the user only for genuine ambiguity, missing secrets/credentials, or high-impact external actions that require confirmation. When the goal is verified complete or truly blocked, save a final checkpoint if helpful and provide a concise verified summary.\n\
\n\
{runtime_note}\n\
</persistent_mode>"
    )
}

pub(super) fn decorate_prompt(
    backend: BackendId,
    state: &PersistentState,
    checkpoint: Option<&PersistentCheckpoint>,
    base_prompt: &str,
) -> String {
    let snapshot = state.snapshot();
    let mut prefix = String::new();
    if state.needs_refresh {
        if !uses_system_prompt_flag(backend) {
            prefix.push_str(&system_instructions(backend));
            prefix.push_str("\n\n");
        }
        prefix.push_str(&format!(
            "<persistent_context>\n\
current_time_utc: {}\n\
session_elapsed_seconds: {}\n\
budget_remaining_seconds: {}\n\
budget_deadline_utc: {}\n\
compactions_observed: {}\n",
            snapshot.current_time_utc,
            snapshot.session_elapsed_seconds,
            snapshot.budget_remaining_seconds,
            snapshot.budget_deadline_utc,
            snapshot.compaction_count,
        ));
        if let Some(cp) = checkpoint {
            prefix.push_str(&format!(
                "checkpoint_revision: {}\n\
checkpoint_status: {}\n\
checkpoint_updated_utc: {}\n",
                cp.revision,
                cp.status,
                format_utc_iso(cp.updated_at / 1000),
            ));
            if !cp.goal.is_empty() {
                prefix.push_str(&format!("checkpoint_goal: {}\n", cp.goal));
            }
            if !cp.completed.is_empty() {
                prefix.push_str("checkpoint_completed:\n");
                for item in &cp.completed {
                    prefix.push_str(&format!("- {item}\n"));
                }
            }
            if !cp.next_steps.is_empty() {
                prefix.push_str("checkpoint_next_steps:\n");
                for item in &cp.next_steps {
                    prefix.push_str(&format!("- {item}\n"));
                }
            }
            if !cp.notes.is_empty() {
                prefix.push_str(&format!("checkpoint_notes: {}\n", cp.notes));
            }
        } else {
            prefix.push_str("checkpoint: none\n");
        }
        prefix.push_str("</persistent_context>\n\n");
    } else {
        let rev = checkpoint
            .map(|cp| format!("rev {} ({})", cp.revision, cp.status))
            .unwrap_or_else(|| "none".to_owned());
        prefix.push_str(&format!(
            "<persistent_clock current_time_utc=\"{}\" session_elapsed_seconds=\"{}\" budget_remaining_seconds=\"{}\" budget_deadline_utc=\"{}\" checkpoint=\"{}\" />\n\n",
            snapshot.current_time_utc,
            snapshot.session_elapsed_seconds,
            snapshot.budget_remaining_seconds,
            snapshot.budget_deadline_utc,
            rev,
        ));
    }
    if prefix.len() + base_prompt.len() > MAX_INPUT_BYTES {
        return base_prompt.to_owned();
    }
    prefix.push_str(base_prompt);
    prefix
}

pub(super) fn handle_clock(
    state: Option<&PersistentState>,
    checkpoint: Option<&PersistentCheckpoint>,
) -> Result<String, String> {
    let fallback;
    let state = match state {
        Some(state) => state,
        None => {
            fallback = PersistentState::new();
            &fallback
        }
    };
    let snapshot = state.snapshot();
    let payload = json!({
        "status": "ok",
        "currentTimeUtc": snapshot.current_time_utc,
        "epochMs": snapshot.epoch_ms,
        "sessionElapsedSeconds": snapshot.session_elapsed_seconds,
        "turnElapsedSeconds": snapshot.turn_elapsed_seconds,
        "budgetSeconds": snapshot.budget_seconds,
        "budgetRemainingSeconds": snapshot.budget_remaining_seconds,
        "budgetDeadlineUtc": snapshot.budget_deadline_utc,
        "compactionsObserved": snapshot.compaction_count,
        "checkpoint": checkpoint.map(|cp| json!({
            "revision": cp.revision,
            "status": cp.status,
            "goal": cp.goal,
            "completedCount": cp.completed.len(),
            "nextStepsCount": cp.next_steps.len(),
            "updatedAtUtc": format_utc_iso(cp.updated_at / 1000),
        })),
    });
    serde_json::to_string(&payload).map_err(|error| error.to_string())
}

pub(super) fn handle_checkpoint(
    store: &Workbench,
    session: &str,
    input: &Value,
) -> Result<String, String> {
    let action = input["action"].as_str().unwrap_or_else(|| {
        if input.get("goal").is_some()
            || input.get("status").is_some()
            || input.get("completed").is_some()
            || input.get("nextSteps").is_some()
            || input.get("notes").is_some()
        {
            "save"
        } else {
            "read"
        }
    });
    match action {
        "read" => {
            let checkpoint = store
                .load_checkpoint(session)
                .map_err(|error| error.to_string())?;
            let payload = match checkpoint {
                Some(cp) => json!({
                    "status": "ok",
                    "action": "read",
                    "exists": true,
                    "checkpoint": checkpoint_json(&cp),
                }),
                None => json!({
                    "status": "ok",
                    "action": "read",
                    "exists": false,
                    "checkpoint": Value::Null,
                }),
            };
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        }
        "clear" => {
            let cleared = store
                .clear_checkpoint(session)
                .map_err(|error| error.to_string())?;
            serde_json::to_string(&json!({
                "status": "ok",
                "action": "clear",
                "cleared": cleared,
            }))
            .map_err(|error| error.to_string())
        }
        "save" => {
            let existing = store
                .load_checkpoint(session)
                .map_err(|error| error.to_string())?;
            let goal = match input.get("goal") {
                Some(Value::String(value)) => value.clone(),
                Some(_) => return Err("checkpoint goal 必须是字符串".into()),
                None => existing
                    .as_ref()
                    .map(|cp| cp.goal.clone())
                    .unwrap_or_default(),
            };
            let status = match input.get("status") {
                Some(Value::String(value)) => value.clone(),
                Some(_) => return Err("checkpoint status 必须是字符串".into()),
                None => existing
                    .as_ref()
                    .map(|cp| cp.status.clone())
                    .unwrap_or_else(|| "in_progress".to_owned()),
            };
            let completed = match input.get("completed") {
                Some(value) => parse_string_list(value, "completed")?,
                None => existing
                    .as_ref()
                    .map(|cp| cp.completed.clone())
                    .unwrap_or_default(),
            };
            let next_steps = match input.get("nextSteps") {
                Some(value) => parse_string_list(value, "nextSteps")?,
                None => existing
                    .as_ref()
                    .map(|cp| cp.next_steps.clone())
                    .unwrap_or_default(),
            };
            let notes = match input.get("notes") {
                Some(Value::String(value)) => value.clone(),
                Some(_) => return Err("checkpoint notes 必须是字符串".into()),
                None => existing
                    .as_ref()
                    .map(|cp| cp.notes.clone())
                    .unwrap_or_default(),
            };
            let saved = store
                .save_checkpoint(session, &goal, &status, &completed, &next_steps, &notes)
                .map_err(|error| error.to_string())?;
            serde_json::to_string(&json!({
                "status": "ok",
                "action": "save",
                "checkpoint": checkpoint_json(&saved),
            }))
            .map_err(|error| error.to_string())
        }
        other => Err(format!("不支持的 checkpoint action: {other}")),
    }
}

pub(super) fn handle_todo(
    store: &Workbench,
    session: &str,
    input: &Value,
) -> Result<String, String> {
    let default_action = if input.get("items").is_some() {
        "write"
    } else {
        "read"
    };
    let action = input["action"].as_str().unwrap_or(default_action);
    match action {
        "read" => {
            let list = store
                .load_todos(session)
                .map_err(|error| error.to_string())?;
            let payload = match list {
                Some(todo_list) => todo_list_json("read", &todo_list),
                None => json!({
                    "status": "ok",
                    "action": "read",
                    "items": [],
                    "revision": 0,
                    "updatedAtUtc": Value::Null,
                }),
            };
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        }
        "clear" => {
            store
                .clear_todos(session)
                .map_err(|error| error.to_string())?;
            serde_json::to_string(&json!({
                "status": "ok",
                "action": "clear",
                "items": [],
                "revision": 0,
                "updatedAtUtc": Value::Null,
            }))
            .map_err(|error| error.to_string())
        }
        "write" => {
            let raw_items = input
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| "oint_todo write 需要提供 items 数组".to_owned())?;
            let mut items = Vec::with_capacity(raw_items.len());
            for (index, item) in raw_items.iter().enumerate() {
                let object = item
                    .as_object()
                    .ok_or_else(|| "oint_todo items 的每一项都必须是对象".to_owned())?;
                let content = object
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| format!("oint_todo 第 {} 项缺少非空的 content", index + 1))?
                    .to_owned();
                let id = object
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("todo-{}", index + 1));
                let raw_status = object
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("pending")
                    .trim();
                let status = match raw_status {
                    "pending" | "todo" | "open" => "pending",
                    "in_progress" | "in-progress" | "active" => "in_progress",
                    "completed" | "done" => "completed",
                    other => {
                        return Err(format!(
                            "oint_todo 状态无效：{other}（可选 pending / in_progress / completed）"
                        ));
                    }
                }
                .to_owned();
                items.push(SessionTodoItem {
                    id,
                    content,
                    status,
                });
            }
            let saved = store
                .save_todos(session, &items)
                .map_err(|error| error.to_string())?;
            serde_json::to_string(&todo_list_json("write", &saved))
                .map_err(|error| error.to_string())
        }
        other => Err(format!("不支持的 oint_todo action: {other}")),
    }
}

fn todo_list_json(action: &str, list: &SessionTodoList) -> Value {
    json!({
        "status": "ok",
        "action": action,
        "sessionId": list.session_id,
        "items": list.items.iter().map(|item| json!({
            "id": item.id,
            "content": item.content,
            "status": item.status,
        })).collect::<Vec<_>>(),
        "revision": list.revision,
        "updatedAtUtc": format_utc_iso(list.updated_at / 1000),
    })
}

pub(super) fn parse_sleep_request(input: &Value) -> Result<(Duration, String), String> {
    let seconds = input["seconds"]
        .as_f64()
        .ok_or_else(|| "oint_sleep 缺少有效的 seconds 参数".to_owned())?;
    if !seconds.is_finite() || seconds < MIN_SLEEP_SECONDS || seconds > MAX_SLEEP_SECONDS {
        return Err(format!(
            "oint_sleep seconds 必须在 {MIN_SLEEP_SECONDS} 到 {MAX_SLEEP_SECONDS} 之间"
        ));
    }
    let reason = match input.get("reason") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) if text.len() <= 512 => text.trim().to_owned(),
        _ => return Err("oint_sleep reason 必须是 512 字节以内的字符串".into()),
    };
    Ok((Duration::from_secs_f64(seconds), reason))
}

pub(super) fn format_sleep_result(
    woken_by: Option<&str>,
    requested: Duration,
    elapsed: Duration,
    reason: &str,
    budget_remaining_seconds: u64,
) -> Result<String, String> {
    let now_secs = now_unix_secs();
    let payload = json!({
        "status": if woken_by.is_some() { "woken" } else { "completed" },
        "wokenBy": woken_by,
        "requestedSeconds": (requested.as_secs_f64() * 100.0).round() / 100.0,
        "elapsedSeconds": (elapsed.as_secs_f64() * 100.0).round() / 100.0,
        "reason": if reason.is_empty() { Value::Null } else { json!(reason) },
        "currentTimeUtc": format_utc_iso(now_secs),
        "budgetRemainingSeconds": budget_remaining_seconds,
    });
    serde_json::to_string(&payload).map_err(|error| error.to_string())
}

fn checkpoint_json(cp: &PersistentCheckpoint) -> Value {
    json!({
        "sessionId": cp.session_id,
        "goal": cp.goal,
        "status": cp.status,
        "completed": cp.completed,
        "nextSteps": cp.next_steps,
        "notes": cp.notes,
        "revision": cp.revision,
        "updatedAtUtc": format_utc_iso(cp.updated_at / 1000),
    })
}

fn parse_string_list(value: &Value, field: &str) -> Result<Vec<String>, String> {
    let items = value
        .as_array()
        .ok_or_else(|| format!("checkpoint {field} 必须是字符串数组"))?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let text = item
            .as_str()
            .ok_or_else(|| format!("checkpoint {field} 的每一项都必须是字符串"))?;
        out.push(text.to_owned());
    }
    Ok(out)
}

fn now_unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn now_unix_secs() -> i64 {
    now_unix_millis() / 1000
}

/// Howard Hinnant's civil-from-days algorithm for dependency-free UTC ISO-8601 formatting.
pub(super) fn format_utc_iso(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_iso_formatting_matches_known_timestamps() {
        assert_eq!(format_utc_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_iso(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(format_utc_iso(1_709_164_800), "2024-02-29T00:00:00Z");
    }

    #[test]
    fn persistent_prompt_decoration_switches_between_full_refresh_and_compact_clock() {
        let mut state = PersistentState::new();
        let checkpoint = PersistentCheckpoint {
            session_id: "s1".into(),
            goal: "Ship persistent mode".into(),
            status: "in_progress".into(),
            completed: vec!["core schema".into()],
            next_steps: vec!["wire ui".into()],
            notes: "all tests green".into(),
            revision: 2,
            updated_at: 1_700_000_000_000,
        };
        let codex_first = decorate_prompt(BackendId::Codex, &state, Some(&checkpoint), "continue");
        assert!(codex_first.contains("<persistent_mode>"));
        assert!(codex_first.contains("<persistent_context>"));
        assert!(codex_first.contains("Ship persistent mode"));
        assert!(codex_first.ends_with("continue"));

        let claude_first =
            decorate_prompt(BackendId::Claude, &state, Some(&checkpoint), "continue");
        assert!(!claude_first.contains("<persistent_mode>"));
        assert!(claude_first.contains("<persistent_context>"));
        assert!(claude_first.contains("Ship persistent mode"));

        state.mark_dispatched();
        let next = decorate_prompt(BackendId::Codex, &state, Some(&checkpoint), "next step");
        assert!(!next.contains("<persistent_mode>"));
        assert!(!next.contains("<persistent_context>"));
        assert!(next.contains("<persistent_clock "));
        assert!(next.contains("rev 2 (in_progress)"));
        assert!(next.ends_with("next step"));

        state.mark_compacted();
        let after_compact = decorate_prompt(BackendId::Codex, &state, Some(&checkpoint), "resume");
        assert!(after_compact.contains("<persistent_mode>"));
        assert!(after_compact.contains("compactions_observed: 1"));
        assert!(after_compact.contains("Ship persistent mode"));
    }

    #[test]
    fn sleep_request_validates_bounds_and_reason() {
        assert!(parse_sleep_request(&json!({"seconds": 0.5})).is_err());
        assert!(parse_sleep_request(&json!({"seconds": 3601})).is_err());
        assert!(parse_sleep_request(&json!({"seconds": "10"})).is_err());
        let (dur, reason) =
            parse_sleep_request(&json!({"seconds": 15, "reason": " wait for CI "})).unwrap();
        assert_eq!(dur, Duration::from_secs(15));
        assert_eq!(reason, "wait for CI");
    }

    #[test]
    fn checkpoint_and_clock_handlers_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "oint-workbench-persistent-{}-{}",
            std::process::id(),
            now_unix_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Workbench::open(&dir).unwrap();
        let project = store
            .add_project(dir.to_str().unwrap(), "Persistent Demo")
            .unwrap();
        let session = store
            .create_session(&project.id, "codex", "Persistent Session")
            .unwrap();

        let empty_read: Value = serde_json::from_str(
            &handle_checkpoint(&store, &session.id, &json!({"action": "read"})).unwrap(),
        )
        .unwrap();
        assert_eq!(empty_read["exists"], json!(false));

        let saved: Value = serde_json::from_str(
            &handle_checkpoint(
                &store,
                &session.id,
                &json!({
                    "action": "save",
                    "goal": "Monitor deploy",
                    "completed": ["build"],
                    "nextSteps": ["verify health"]
                }),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(saved["checkpoint"]["revision"], json!(1));
        assert_eq!(saved["checkpoint"]["status"], json!("in_progress"));

        // Partial update preserves existing goal and completed items.
        let partial: Value = serde_json::from_str(
            &handle_checkpoint(
                &store,
                &session.id,
                &json!({"status": "waiting", "notes": "polling"}),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(partial["checkpoint"]["revision"], json!(2));
        assert_eq!(partial["checkpoint"]["goal"], json!("Monitor deploy"));
        assert_eq!(partial["checkpoint"]["status"], json!("waiting"));

        let state = PersistentState::new();
        let cp = store.load_checkpoint(&session.id).unwrap();
        let clock: Value =
            serde_json::from_str(&handle_clock(Some(&state), cp.as_ref()).unwrap()).unwrap();
        assert_eq!(clock["status"], json!("ok"));
        assert!(clock["currentTimeUtc"].as_str().unwrap().ends_with('Z'));
        assert_eq!(clock["checkpoint"]["revision"], json!(2));
        assert_eq!(clock["budgetSeconds"], json!(DEFAULT_BUDGET_SECONDS));

        let woken: Value = serde_json::from_str(
            &format_sleep_result(
                Some("turn_cancelled"),
                Duration::from_secs(60),
                Duration::from_secs(2),
                "waiting",
                1000,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(woken["status"], json!("woken"));
        assert_eq!(woken["wokenBy"], json!("turn_cancelled"));
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
