use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use notify::{
    Config, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher, event::ModifyKind,
};
use oint_core::{ProjectIndexConfigRecord, Workbench};
use oint_index::store::{has_index, may_affect_index, sync_if_stale};
use oint_index::{
    ExploreParams, FileLineRange, GrepParams, IndexProgress, ProjectIndexConfig, SearchParams,
    clear_project_index, count_stale_files, format_batch_symbols_compact,
    format_call_graph_compact, format_explore_compact, format_grep_compact, format_impact_compact,
    format_outline_compact, format_overview_compact, format_search_compact, format_symbol_compact,
    is_schema_current, project_db_path, query_batch_symbols, query_call_graph, query_explore,
    query_grep, query_impact, query_outline_filtered, query_overview, query_search_with_root,
    query_symbol_detail_range, read_summary, run_index,
};
use serde_json::Value;

use super::{ActorWake, Reply};
use crate::code_index_dto::*;

const DEFAULT_AGENT_MAX_CHARS: usize = 6000;
const DEFAULT_SYMBOL_MAX_CHARS: usize = 10_000;
const DEFAULT_EXPLORE_MAX_CHARS: usize = 12_000;
const DEFAULT_BATCH_MAX_CHARS: usize = 20_000;
const MAX_AGENT_MAX_CHARS: usize = 32_000;

const SAVE_DELAY: Duration = Duration::from_millis(650);
const RECONCILE_INTERVAL: Duration = Duration::from_secs(300);
const POLL_INTERVAL: Duration = Duration::from_secs(15);

// Manual, automatic and agent writes must serialize their discovery scans too.
// Otherwise an older scan could commit after a newer one and undo a deletion.
pub(super) struct IndexAccess {
    db: PathBuf,
    writer: Mutex<()>,
    retired: AtomicBool,
    delete_on_drop: AtomicBool,
    agent_updated: AtomicBool,
}

impl IndexAccess {
    fn write(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        let guard = self.writer.lock().map_err(|_| "索引写入线程异常退出")?;
        if self.retired.load(Ordering::Acquire) {
            return Err("索引任务已取消".into());
        }
        Ok(guard)
    }
}

impl Drop for IndexAccess {
    fn drop(&mut self) {
        if self.delete_on_drop.load(Ordering::Acquire) {
            let _ = clear_project_index(&self.db);
        }
    }
}

struct AutoSync {
    due: Instant,
    dirty: Arc<AtomicBool>,
    watcher: Arc<OnceLock<RecommendedWatcher>>,
}

impl Default for AutoSync {
    fn default() -> Self {
        Self {
            due: Instant::now(),
            dirty: Arc::default(),
            watcher: Arc::default(),
        }
    }
}

fn watch_project(
    root: &Path,
    index_dir: &Path,
    dirty: Arc<AtomicBool>,
    wake: Arc<ActorWake>,
) -> notify::Result<RecommendedWatcher> {
    let base = root.to_owned();
    let index_dir = index_dir.to_owned();
    let config = Config::default()
        .with_follow_symlinks(false)
        .with_event_kinds(EventKindMask::CORE);
    let mut watcher = RecommendedWatcher::new(
        move |result: notify::Result<notify::Event>| {
            if let Ok(event) = result {
                // Windows can report directory renames and removals without a file type.
                let structural = matches!(
                    event.kind,
                    EventKind::Remove(_)
                        | EventKind::Create(_)
                        | EventKind::Modify(ModifyKind::Name(_))
                );
                if !event.need_rescan()
                    && !event.paths.is_empty()
                    && !event.paths.iter().any(|path| {
                        if path.starts_with(&index_dir) {
                            return false;
                        }
                        let relative = path.strip_prefix(&base).unwrap_or(path);
                        may_affect_index(relative, structural)
                    })
                {
                    return;
                }
            }
            if !dirty.swap(true, Ordering::Release) {
                wake.wake();
            }
        },
        config,
    )?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

struct ActiveIndexJob {
    cancel: Arc<AtomicBool>,
    background: bool,
    progress: Option<IndexProgress>,
    progress_rx: mpsc::Receiver<IndexProgress>,
    result_rx: mpsc::Receiver<Result<bool, String>>,
}

pub(super) struct CodeIndexRuntime {
    data_home: PathBuf,
    wake: Arc<ActorWake>,
    jobs: HashMap<String, ActiveIndexJob>,
    errors: HashMap<String, String>,
    access: HashMap<String, Arc<IndexAccess>>,
    sync: HashMap<String, AutoSync>,
}

fn to_index_config(record: &ProjectIndexConfigRecord) -> ProjectIndexConfig {
    ProjectIndexConfig {
        enabled: record.enabled,
        auto_sync: record.auto_sync,
        extra_ignores: record.extra_ignores.clone(),
        max_file_bytes: record.max_file_bytes,
    }
}

fn progress_to_view(p: &IndexProgress) -> IndexProgressView {
    IndexProgressView {
        phase: p.phase.clone(),
        scanned_files: p.scanned_files,
        total_files: p.total_files,
        indexed_files: p.indexed_files,
        skipped_files: p.skipped_files,
    }
}

impl CodeIndexRuntime {
    pub(super) fn new(data_home: PathBuf, wake: Arc<ActorWake>) -> Self {
        let mut sync = HashMap::new();
        if let Ok(entries) = std::fs::read_dir(data_home.join("code-index")) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|ext| ext == "db")
                    && let Some(id) = path.file_stem().and_then(|name| name.to_str())
                {
                    sync.insert(id.to_owned(), AutoSync::default());
                }
            }
        }
        Self {
            sync,
            access: HashMap::new(),
            data_home,
            wake,
            jobs: HashMap::new(),
            errors: HashMap::new(),
        }
    }

    pub(super) fn db_path(&self, project_id: &str) -> Result<PathBuf, String> {
        project_db_path(&self.data_home, project_id)
    }

    pub(super) fn access(&mut self, id: &str) -> Result<Arc<IndexAccess>, String> {
        let db = self.db_path(id)?;
        Ok(self
            .access
            .entry(id.to_owned())
            .or_insert_with(|| {
                Arc::new(IndexAccess {
                    db,
                    writer: Mutex::new(()),
                    retired: AtomicBool::new(false),
                    delete_on_drop: AtomicBool::new(false),
                    agent_updated: AtomicBool::new(false),
                })
            })
            .clone())
    }

    pub(super) fn has_active_jobs(&self) -> bool {
        !self.jobs.is_empty()
    }

    pub(super) fn cancel_all(&mut self) {
        self.sync.clear();
        for access in self.access.values() {
            access.retired.store(true, Ordering::Release);
        }
        for job in self.jobs.values() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub(super) fn cancel(&mut self, project_id: &str) -> bool {
        if let Some(job) = self.jobs.get(project_id) {
            job.cancel.store(true, Ordering::Relaxed);
            true
        } else {
            false
        }
    }

    pub(super) fn remove_project(&mut self, project_id: &str) {
        self.cancel(project_id);
        self.jobs.remove(project_id);
        self.errors.remove(project_id);
        self.sync.remove(project_id);
        if let Some(access) = self.access.remove(project_id) {
            // Delete after the final worker closes SQLite, including on Windows.
            access.delete_on_drop.store(true, Ordering::Release);
            access.retired.store(true, Ordering::Release);
        } else if let Ok(db) = self.db_path(project_id) {
            let _ = clear_project_index(&db);
        }
    }

    pub(super) fn pump(&mut self, store: &Workbench) -> bool {
        let mut changed = false;
        for (id, access) in &self.access {
            if access.agent_updated.swap(false, Ordering::Acquire) {
                self.sync.entry(id.clone()).or_default();
                changed = true;
            }
        }
        let mut finished = Vec::new();

        for (project_id, job) in &mut self.jobs {
            while let Ok(progress) = job.progress_rx.try_recv() {
                job.progress = Some(progress);
                changed = true;
            }
            match job.result_rx.try_recv() {
                Ok(outcome) => {
                    changed |= job.progress.is_some() || !matches!(outcome, Ok(false));
                    finished.push((project_id.clone(), outcome));
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    finished.push((project_id.clone(), Err("索引线程意外中止".into())));
                    changed = true;
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }

        for (project_id, outcome) in finished {
            let job = self.jobs.remove(&project_id).unwrap();
            if job.background
                && let Some(sync) = self.sync.get_mut(&project_id)
            {
                if job.cancel.load(Ordering::Relaxed) {
                    sync.due = Instant::now() + RECONCILE_INTERVAL;
                } else if sync.watcher.get().is_none() || outcome.is_err() {
                    sync.due = sync.due.min(Instant::now() + POLL_INTERVAL);
                }
            }
            match outcome {
                Ok(false) => {}
                Ok(true) => {
                    self.sync.entry(project_id.clone()).or_default();
                    self.errors.remove(&project_id);
                }
                Err(err) => {
                    if err != "索引任务已取消" {
                        self.errors.insert(project_id, err);
                    } else {
                        self.errors.remove(&project_id);
                    }
                }
            }
        }
        let now = Instant::now();
        for sync in self.sync.values_mut() {
            if sync.dirty.swap(false, Ordering::Acquire) {
                // Bound latency even if a formatter keeps saving continuously.
                sync.due = sync.due.min(now + SAVE_DELAY);
            }
        }
        if !self.jobs.values().any(|job| job.background)
            && let Some((id, _)) = self
                .sync
                .iter()
                .filter(|(id, sync)| sync.due <= now && !self.jobs.contains_key(*id))
                .min_by_key(|(_, sync)| sync.due)
        {
            let id = id.clone();
            if let Err(error) = self.spawn(store, &id, false, true) {
                self.sync.remove(&id);
                self.errors.insert(id, error);
                changed = true;
            }
        }
        changed
    }

    pub(super) fn request_status(
        &self,
        store: &Workbench,
        id: &str,
        check_stale: bool,
        reply: Reply<ProjectIndexStatusView>,
    ) {
        let result = self.status(store, id);
        if check_stale
            && result
                .as_ref()
                .is_ok_and(|view| view.indexed && view.progress.is_none())
        {
            let mut view = result.unwrap();
            let root = store.project_path(id);
            let config = store.project_index_config(id);
            let db = self.db_path(id);
            // Never traverse a project on the actor's command / approval thread.
            thread::spawn(move || {
                let result = (|| {
                    let root = root.map_err(|e| e.to_string())?;
                    let config = config.map_err(|e| e.to_string())?;
                    view.stale_files = count_stale_files(&root, &db?, &to_index_config(&config))?;
                    Ok(view)
                })();
                let _ = reply.send(result);
            });
        } else {
            let _ = reply.send(result);
        }
    }

    fn status(
        &self,
        store: &Workbench,
        project_id: &str,
    ) -> Result<ProjectIndexStatusView, String> {
        store.project_path(project_id).map_err(|e| e.to_string())?;
        let db = self.db_path(project_id)?;
        let summary = read_summary(&db).unwrap_or_default();
        let active = self
            .jobs
            .get(project_id)
            .and_then(|job| job.progress.as_ref());
        let error = self.errors.get(project_id).cloned().unwrap_or_default();

        let state = if active.is_some() {
            "indexing".to_owned()
        } else if !error.is_empty() {
            "error".to_owned()
        } else if summary.indexed {
            "ready".to_owned()
        } else {
            "idle".to_owned()
        };

        Ok(ProjectIndexStatusView {
            project_id: project_id.to_owned(),
            state,
            indexed: summary.indexed,
            total_files: summary.total_files,
            total_symbols: summary.total_symbols,
            total_edges: summary.total_edges,
            total_lines: summary.total_lines,
            db_bytes: summary.db_bytes,
            stale_files: 0,
            last_indexed_at: summary.last_indexed_at.unwrap_or(0).max(0) as u64,
            last_duration_ms: summary.last_duration_ms.unwrap_or(0),
            error,
            progress: active.map(progress_to_view),
            languages: summary
                .languages
                .into_iter()
                .map(|l| IndexLanguageStatView {
                    language: l.language,
                    files: l.files,
                    symbols: l.symbols,
                    lines: l.lines,
                })
                .collect(),
        })
    }

    pub(super) fn start(
        &mut self,
        store: &Workbench,
        project_id: &str,
        full: bool,
    ) -> Result<ProjectIndexStatusView, String> {
        if let Some(job) = self.jobs.get(project_id) {
            if !job.background || job.progress.is_some() {
                return self.status(store, project_id);
            }
            job.cancel.store(true, Ordering::Relaxed);
        }
        self.spawn(store, project_id, full, false)?;
        self.status(store, project_id)
    }

    fn spawn(
        &mut self,
        store: &Workbench,
        project_id: &str,
        full: bool,
        background: bool,
    ) -> Result<(), String> {
        let record = store
            .project_index_config(project_id)
            .map_err(|e| e.to_string())?;
        let cfg = to_index_config(&record);
        let access = self.access(project_id)?;
        let watch = if background {
            if !cfg.enabled || !cfg.auto_sync || !has_index(&access.db) {
                self.sync.remove(project_id);
                return Ok(());
            }
            let sync = self.sync.get_mut(project_id).unwrap();
            sync.due = Instant::now() + RECONCILE_INTERVAL;
            Some((sync.watcher.clone(), sync.dirty.clone()))
        } else {
            None
        };
        let root = store.project_path(project_id).map_err(|e| e.to_string())?;
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_worker = cancel.clone();
        let wake = self.wake.clone();
        let (progress_tx, progress_rx) = mpsc::channel();
        let (result_tx, result_rx) = mpsc::channel();

        let initial_progress = IndexProgress {
            phase: "scanning".into(),
            scanned_files: 0,
            total_files: 0,
            indexed_files: 0,
            skipped_files: 0,
        };

        thread::Builder::new()
            .name(format!("oint-index-{project_id}"))
            .spawn(move || {
                let outcome = (|| {
                    if let Some((watcher, dirty)) = watch
                        && watcher.get().is_none()
                        && let Some(index_dir) = access.db.parent()
                        && let Ok(handle) = watch_project(&root, index_dir, dirty, wake.clone())
                    {
                        let _ = watcher.set(handle);
                    }
                    let _guard = access.write()?;
                    if cancel_worker.load(Ordering::Relaxed) || (background && !access.db.is_file())
                    {
                        return Ok(false);
                    }
                    let started = Instant::now();
                    let report = |p| {
                        if !background || started.elapsed() >= Duration::from_millis(300) {
                            let _ = progress_tx.send(p);
                            wake.wake();
                        }
                    };
                    if background {
                        sync_if_stale(&root, &access.db, &cfg, &cancel_worker, report)
                    } else {
                        run_index(&root, &access.db, &cfg, full, &cancel_worker, report)
                            .map(|_| true)
                    }
                })();
                let _ = result_tx.send(outcome);
                wake.wake();
            })
            .map_err(|e| format!("无法启动代码索引线程：{e}"))?;

        if !background {
            self.errors.remove(project_id);
        }
        self.jobs.insert(
            project_id.to_owned(),
            ActiveIndexJob {
                cancel,
                background,
                progress: (!background).then_some(initial_progress),
                progress_rx,
                result_rx,
            },
        );
        Ok(())
    }

    pub(super) fn clear(
        &mut self,
        store: &Workbench,
        project_id: &str,
    ) -> Result<ProjectIndexStatusView, String> {
        store.project_path(project_id).map_err(|e| e.to_string())?;
        let busy = "该项目正在建立索引，请先取消后再清空。";
        if self
            .jobs
            .get(project_id)
            .is_some_and(|job| job.progress.is_some())
        {
            return Err(busy.into());
        }
        let access = self.access(project_id)?;
        let _guard = access.writer.try_lock().map_err(|_| busy)?;
        clear_project_index(&access.db)?;
        self.cancel(project_id);
        self.jobs.remove(project_id);
        self.sync.remove(project_id);
        self.access.remove(project_id);
        access.retired.store(true, Ordering::Release);
        self.errors.remove(project_id);
        self.status(store, project_id)
    }

    pub(super) fn prompt_prefix(&self, store: &Workbench, session_id: &str) -> Option<String> {
        let session = store.get_session(session_id).ok().flatten()?;
        let db = self.db_path(&session.project_id).ok()?;
        let summary = read_summary(&db).ok()?;
        if !summary.indexed || summary.total_files == 0 {
            return None;
        }
        Some(format!(
            r#"[Oint Code Index] Local index ready ({} files, {} symbols). For repository questions start with oint_tools {{"op":"call","tool":"oint_code_index","input":{{"action":"explore","query":"..."}}}}."#,
            summary.total_files, summary.total_symbols
        ))
    }
}

pub(super) fn preferred_max_chars(preferences: &[(String, String)]) -> usize {
    preferences
        .iter()
        .find(|(k, _)| k == "builtinTool.oint_code_index.maxChars")
        .and_then(|(_, v)| v.parse::<usize>().ok())
        .map(|v| v.clamp(1000, MAX_AGENT_MAX_CHARS))
        .unwrap_or(DEFAULT_AGENT_MAX_CHARS)
}

pub(super) fn tool_timeout(input: &Value) -> Duration {
    match input.get("action").and_then(Value::as_str) {
        Some("reindex") => Duration::from_secs(180),
        _ => Duration::from_secs(45),
    }
}

fn parse_string_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_i64_list(value: Option<&Value>) -> Vec<i64> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_i64)
                .filter(|v| *v > 0)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_ranges(value: Option<&Value>) -> Vec<FileLineRange> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let obj = item.as_object()?;
                    let path = obj.get("path").and_then(Value::as_str)?.trim();
                    if path.is_empty() {
                        return None;
                    }
                    let u32_field = |k: &str| {
                        obj.get(k)
                            .and_then(Value::as_u64)
                            .and_then(|v| u32::try_from(v).ok())
                            .filter(|v| *v >= 1)
                    };
                    Some(FileLineRange {
                        path: path.to_owned(),
                        start_line: u32_field("startLine"),
                        end_line: u32_field("endLine"),
                        around_line: u32_field("aroundLine"),
                        radius: u32_field("radius"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Runs an `oint_code_index` tool invocation on a dedicated worker thread.
pub(super) fn execute_agent_tool(
    root: &Path,
    access: &IndexAccess,
    config: &ProjectIndexConfig,
    input: Value,
    default_max_chars: usize,
) -> Result<String, String> {
    let db_path = &access.db;
    if !config.enabled {
        return Err("该项目的代码索引已在项目设置中禁用。".into());
    }
    let action = input
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("缺少 action 参数（支持 explore / grep / batch_symbols / impact / search / outline / symbol / call_graph / overview / status / reindex）。")?;
    let explicit_limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    let limit = explicit_limit.unwrap_or(15);
    let explicit_max_chars = input
        .get("maxChars")
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    let effective_default = match action {
        "explore" => default_max_chars.max(DEFAULT_EXPLORE_MAX_CHARS),
        "batch_symbols" => default_max_chars.max(DEFAULT_BATCH_MAX_CHARS),
        "symbol" => default_max_chars.max(DEFAULT_SYMBOL_MAX_CHARS),
        "grep" if explicit_limit.unwrap_or(0) > 25 => {
            default_max_chars.max((limit.saturating_mul(150)).min(18_000))
        }
        _ => default_max_chars,
    };
    let max_chars = explicit_max_chars
        .unwrap_or(effective_default)
        .clamp(500, MAX_AGENT_MAX_CHARS);
    let start_line = input
        .get("startLine")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v >= 1);
    let end_line = input
        .get("endLine")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v >= 1);

    // Auto-build or transparently upgrade outdated index schema when auto_sync is enabled
    if matches!(
        action,
        "overview"
            | "search"
            | "outline"
            | "symbol"
            | "call_graph"
            | "explore"
            | "batch_symbols"
            | "grep"
            | "impact"
    ) && config.auto_sync
        && (!is_schema_current(db_path) || !has_index(db_path))
    {
        let _guard = access.write()?;
        if !is_schema_current(db_path) || !has_index(db_path) {
            run_index(root, db_path, config, false, &access.retired, |_| {})?;
            access.agent_updated.store(true, Ordering::Release);
        }
    }

    match action {
        "status" => {
            let summary = read_summary(db_path)?;
            if !summary.indexed {
                return Ok(
                    "Code Index Status: Not built yet. Call action=\"reindex\" (or build from the Code Index sidebar) to index this project."
                        .into(),
                );
            }
            let stale = count_stale_files(root, db_path, config).unwrap_or(0);
            let langs: Vec<String> = summary
                .languages
                .iter()
                .take(8)
                .map(|l| format!("{}({})", l.language, l.files))
                .collect();
            let mut excl_parts = Vec::new();
            if !summary.excluded_submodules.is_empty() {
                excl_parts.push(format!(
                    "submodules=[{}]",
                    summary.excluded_submodules.join(", ")
                ));
            }
            if !summary.excluded_dirs.is_empty() {
                excl_parts.push(format!("dirs=[{}]", summary.excluded_dirs.join(", ")));
            }
            let excl_line = if excl_parts.is_empty() {
                String::new()
            } else {
                format!("\nExcluded (pruned): {}", excl_parts.join("; "))
            };
            Ok(format!(
                "Code Index Status: Ready\nFiles: {} | Symbols: {} | Edges: {} resolved / {} total | Lines: {}\nStale/Changed Files: {}\nIndex Size: {} KB | Last Build: {} ms\nLanguages: {}{excl_line}",
                summary.total_files,
                summary.total_symbols,
                summary.resolved_edges,
                summary.total_edges,
                summary.total_lines,
                stale,
                (summary.db_bytes / 1024).max(1),
                summary.last_duration_ms.unwrap_or(0),
                if langs.is_empty() {
                    "none".into()
                } else {
                    langs.join(", ")
                }
            ))
        }
        "reindex" => {
            let full = input.get("full").and_then(Value::as_bool).unwrap_or(false);
            let _guard = access.write()?;
            let report = run_index(root, db_path, config, full, &access.retired, |_| {})?;
            access.agent_updated.store(true, Ordering::Release);
            Ok(format!(
                "Code Index {} completed in {} ms: {} total files ({} indexed, {} unchanged, {} removed, {} skipped), {} symbols, {} resolved / {} total edges.",
                if full {
                    "full rebuild"
                } else {
                    "incremental sync"
                },
                report.duration_ms,
                report.total_files,
                report.indexed_files,
                report.unchanged_files,
                report.removed_files,
                report.skipped_files,
                report.total_symbols,
                report.resolved_edges,
                report.total_edges
            ))
        }
        "explore" => {
            let q = input
                .get("query")
                .and_then(Value::as_str)
                .or_else(|| input.get("pattern").and_then(Value::as_str))
                .unwrap_or("");
            let symbol_id = input.get("symbolId").and_then(Value::as_i64);
            let name = input.get("name").and_then(Value::as_str);
            let language = input.get("language").and_then(Value::as_str);
            let kind = input.get("kind").and_then(Value::as_str);
            let path_prefix = input.get("path").and_then(Value::as_str);
            let depth = input
                .get("depth")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(1);
            let res = query_explore(
                root,
                db_path,
                ExploreParams {
                    query: q,
                    symbol_id,
                    name,
                    language,
                    kind,
                    path_prefix,
                    depth,
                    max_chars,
                },
            )?;
            Ok(format_explore_compact(&res, max_chars))
        }
        "grep" => {
            let pat = input
                .get("pattern")
                .and_then(Value::as_str)
                .or_else(|| input.get("query").and_then(Value::as_str))
                .ok_or("action=\"grep\" 需要提供 pattern 参数。")?;
            let is_regex = input.get("regex").and_then(Value::as_bool).unwrap_or(false);
            let case_sensitive = input
                .get("caseSensitive")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let path_prefix = input.get("path").and_then(Value::as_str);
            let language = input.get("language").and_then(Value::as_str);
            let grep_limit = explicit_limit.unwrap_or(30);
            let res = query_grep(
                root,
                db_path,
                GrepParams {
                    pattern: pat,
                    is_regex,
                    case_sensitive,
                    language,
                    path_prefix,
                    limit: grep_limit,
                },
            )?;
            Ok(format_grep_compact(&res, max_chars))
        }
        "batch_symbols" => {
            let symbol_ids = parse_i64_list(input.get("symbolIds"));
            let names = parse_string_list(input.get("names"));
            let ranges = parse_ranges(input.get("ranges"));
            let res = query_batch_symbols(root, db_path, &symbol_ids, &names, &ranges, max_chars)?;
            Ok(format_batch_symbols_compact(&res))
        }
        "impact" => {
            let symbol_id = input.get("symbolId").and_then(Value::as_i64);
            let name = input.get("name").and_then(Value::as_str);
            let path = input.get("path").and_then(Value::as_str);
            let depth = input
                .get("depth")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(2);
            let impact_limit = explicit_limit.unwrap_or(30);
            let res = query_impact(db_path, symbol_id, name, path, depth, impact_limit)?;
            Ok(format_impact_compact(&res, max_chars))
        }
        "overview" => {
            let overview = query_overview(db_path, 24, 15)?;
            Ok(format_overview_compact(&overview, max_chars))
        }
        "search" => {
            let q = input
                .get("query")
                .and_then(Value::as_str)
                .ok_or("action=\"search\" 需要提供 query 参数。")?;
            let language = input.get("language").and_then(Value::as_str);
            let kind = input.get("kind").and_then(Value::as_str);
            let path_prefix = input.get("path").and_then(Value::as_str);
            let hits = query_search_with_root(
                Some(root),
                db_path,
                SearchParams {
                    query: q,
                    language,
                    kind,
                    path_prefix,
                    limit,
                },
            )?;
            Ok(format_search_compact(q, &hits, max_chars))
        }
        "outline" => {
            let path = input
                .get("path")
                .and_then(Value::as_str)
                .ok_or("action=\"outline\" 需要提供 path 参数（相对项目根目录的路径）。")?;
            let kind = input.get("kind").and_then(Value::as_str);
            let outline =
                query_outline_filtered(db_path, path, start_line, end_line, kind, explicit_limit)?;
            Ok(format_outline_compact(&outline, max_chars))
        }
        "symbol" => {
            let symbol_id = input.get("symbolId").and_then(Value::as_i64);
            let name = input.get("name").and_then(Value::as_str);
            let path = input.get("path").and_then(Value::as_str);
            let detail = query_symbol_detail_range(
                root, db_path, symbol_id, name, path, start_line, end_line, max_chars,
            )?;
            Ok(format_symbol_compact(&detail, max_chars))
        }
        "call_graph" => {
            let symbol_id = input.get("symbolId").and_then(Value::as_i64);
            let name = input.get("name").and_then(Value::as_str);
            let path = input.get("path").and_then(Value::as_str);
            let direction = input
                .get("direction")
                .and_then(Value::as_str)
                .unwrap_or("both");
            let graph = query_call_graph(db_path, symbol_id, name, path, direction, limit)?;
            Ok(format_call_graph_compact(&graph, max_chars))
        }
        other => Err(format!(
            "不支持的 action=\"{other}\"，可用值：explore, grep, batch_symbols, impact, search, outline, symbol, call_graph, overview, status, reindex。"
        )),
    }
}
