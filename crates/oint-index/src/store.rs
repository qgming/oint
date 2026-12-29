use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use ignore::{WalkBuilder, overrides::OverrideBuilder};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use sha2::{Digest, Sha256};

use crate::{
    model::{IndexProgress, IndexRunReport, IndexSummary, LanguageStat, ProjectIndexConfig},
    parser::{detect_language, parse_source_with_path},
    tokenize::{code_search_terms, split_identifier},
};

pub const INDEX_SCHEMA_VERSION: &str = "6";
const MAX_INDEXED_FILES: usize = 50_000;
const BATCH_SIZE: usize = 150;

const DEFAULT_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".idea",
    ".vscode",
    ".nsh",
    "coverage",
    ".turbo",
    ".cache",
];

const DEFAULT_IGNORED_FILES: &[&str] = &[
    "Cargo.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "poetry.lock",
    "nsh.lock",
    "composer.lock",
    "Gemfile.lock",
];

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn open_db(db_path: &Path) -> Result<Connection, String> {
    let conn = open_writer(db_path)?;
    ensure_schema(&conn)?;
    Ok(conn)
}

fn open_writer(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建索引目录：{e}"))?;
    }
    let conn = Connection::open(db_path).map_err(|e| format!("无法打开索引数据库：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("无法初始化索引数据库参数：{e}"))?;
    Ok(conn)
}

pub fn open_existing_db_readonly(db_path: &Path) -> Result<Option<Connection>, String> {
    if !db_path.is_file() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法打开索引数据库：{e}"))?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("无法配置索引数据库连接：{e}"))?;
    Ok(Some(conn))
}

pub fn is_schema_current(db_path: &Path) -> bool {
    let Ok(Some(conn)) = open_existing_db_readonly(db_path) else {
        return false;
    };
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);
    existing.as_deref() == Some(INDEX_SCHEMA_VERSION)
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);

    if existing.as_deref() == Some(INDEX_SCHEMA_VERSION) {
        return Ok(());
    }

    conn.execute_batch(
        "DROP TABLE IF EXISTS chunks_fts;
         DROP TABLE IF EXISTS route_endpoints;
         DROP TABLE IF EXISTS edges;
         DROP TABLE IF EXISTS imports;
         DROP TABLE IF EXISTS symbols;
         DROP TABLE IF EXISTS files;
         DROP TABLE IF EXISTS meta;

         CREATE TABLE meta (
             key TEXT PRIMARY KEY NOT NULL,
             value TEXT NOT NULL
         );

         CREATE TABLE files (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             rel_path TEXT NOT NULL UNIQUE,
             language TEXT NOT NULL,
             package_name TEXT NOT NULL DEFAULT '',
             sha256 TEXT NOT NULL,
             mtime INTEGER NOT NULL,
             bytes INTEGER NOT NULL,
             line_count INTEGER NOT NULL,
             indexed_at INTEGER NOT NULL,
             importer_count INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX files_lang_idx ON files(language);

         CREATE TABLE imports (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
             target TEXT NOT NULL,
             alias TEXT NOT NULL DEFAULT ''
         );
         CREATE INDEX imports_file_idx ON imports(file_id);

         CREATE TABLE symbols (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             qualified_name TEXT NOT NULL,
             kind TEXT NOT NULL,
             signature TEXT NOT NULL,
             doc_summary TEXT NOT NULL,
             start_line INTEGER NOT NULL,
             end_line INTEGER NOT NULL,
             parent_name TEXT NOT NULL,
             pagerank REAL NOT NULL DEFAULT 0.0
         );
         CREATE INDEX symbols_file_idx ON symbols(file_id, start_line);
         CREATE INDEX symbols_name_idx ON symbols(name COLLATE NOCASE);
         CREATE INDEX symbols_qname_idx ON symbols(qualified_name COLLATE NOCASE);
         CREATE INDEX symbols_kind_idx ON symbols(kind);

         CREATE TABLE edges (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             src_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
             src_symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
             dst_name TEXT NOT NULL,
             dst_qualifier TEXT NOT NULL DEFAULT '',
             call_style TEXT NOT NULL DEFAULT 'free',
             dst_symbol_id INTEGER,
             confidence TEXT NOT NULL DEFAULT 'low',
             kind TEXT NOT NULL,
             line INTEGER NOT NULL
         );
         CREATE INDEX edges_src_idx ON edges(src_symbol_id);
         CREATE INDEX edges_dst_name_idx ON edges(dst_name COLLATE NOCASE);
         CREATE INDEX edges_dst_sym_idx ON edges(dst_symbol_id);
         CREATE INDEX edges_kind_idx ON edges(kind);

         CREATE TABLE route_endpoints (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
             symbol_id INTEGER REFERENCES symbols(id) ON DELETE CASCADE,
             role TEXT NOT NULL,
             method TEXT NOT NULL,
             path_norm TEXT NOT NULL,
             raw_path TEXT NOT NULL,
             handler_name TEXT NOT NULL DEFAULT '',
             handler_qualifier TEXT NOT NULL DEFAULT '',
             line INTEGER NOT NULL
         );
         CREATE INDEX route_endpoints_norm_idx ON route_endpoints(path_norm);
         CREATE INDEX route_endpoints_role_idx ON route_endpoints(role);

         CREATE VIRTUAL TABLE chunks_fts USING fts5(
             file_id UNINDEXED,
             symbol_id UNINDEXED,
             rel_path,
             symbol_name,
             signature,
             body,
             tokenize = 'unicode61'
         );",
    )
    .map_err(|e| format!("无法创建索引表结构：{e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?1)",
        params![INDEX_SCHEMA_VERSION],
    )
    .map_err(|e| format!("无法写入索引版本：{e}"))?;
    Ok(())
}

/// A failed or cancelled initial build can leave an empty SQLite file behind.
pub fn has_index(db_path: &Path) -> bool {
    let Ok(Some(conn)) = open_existing_db_readonly(db_path) else {
        return false;
    };
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM meta WHERE key = 'last_indexed_at') OR EXISTS(SELECT 1 FROM files)",
        [], |row| row.get(0),
    ).unwrap_or(false)
}

pub fn read_summary(db_path: &Path) -> Result<IndexSummary, String> {
    let Some(mut database) = open_existing_db_readonly(db_path)? else {
        return Ok(IndexSummary::default());
    };
    // Keep every counter on one snapshot if a worker commits during this read.
    let conn = database
        .transaction()
        .map_err(|e| format!("读取索引快照失败：{e}"))?;
    let has_files: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("读取索引结构失败：{e}"))?;
    if has_files.is_none() {
        return Ok(IndexSummary::default());
    }

    let (total_files, total_lines): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(line_count), 0) FROM files",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("读取文件统计失败：{e}"))?;
    let total_symbols: i64 = conn
        .query_row("SELECT COUNT(*) FROM symbols", [], |row| row.get(0))
        .map_err(|e| format!("读取符号统计失败：{e}"))?;
    let total_edges: i64 = conn
        .query_row("SELECT COUNT(*) FROM edges", [], |row| row.get(0))
        .map_err(|e| format!("读取调用边统计失败：{e}"))?;
    let resolved_edges: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM edges WHERE dst_symbol_id IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let last_indexed_at: Option<i64> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'last_indexed_at'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|v| v.parse().ok());
    let last_duration_ms: Option<u64> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'last_duration_ms'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|v| v.parse().ok());

    let mut stmt = conn
        .prepare(
            "SELECT f.language,
                    COUNT(DISTINCT f.id) AS file_cnt,
                    COALESCE((SELECT COUNT(*) FROM symbols s JOIN files f2 ON s.file_id = f2.id WHERE f2.language = f.language), 0) AS sym_cnt,
                    COALESCE(SUM(f.line_count), 0) AS line_cnt
             FROM files f
             GROUP BY f.language
             ORDER BY file_cnt DESC, line_cnt DESC",
        )
        .map_err(|e| format!("读取语言统计失败：{e}"))?;
    let languages = stmt
        .query_map([], |row| {
            Ok(LanguageStat {
                language: row.get(0)?,
                files: row.get::<_, i64>(1)?.max(0) as u64,
                symbols: row.get::<_, i64>(2)?.max(0) as u64,
                lines: row.get::<_, i64>(3)?.max(0) as u64,
            })
        })
        .map_err(|e| format!("查询语言统计失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析语言统计失败：{e}"))?;

    let excluded_submodules: Vec<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'excluded_submodules'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(|v| {
            v.split('\n')
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let excluded_dirs: Vec<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'excluded_dirs'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(|v| {
            v.split('\n')
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let db_bytes = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let indexed = last_indexed_at.is_some() || total_files > 0;

    Ok(IndexSummary {
        indexed,
        total_files: total_files.max(0) as u64,
        total_symbols: total_symbols.max(0) as u64,
        total_edges: total_edges.max(0) as u64,
        resolved_edges: resolved_edges.max(0) as u64,
        total_lines: total_lines.max(0) as u64,
        db_bytes,
        last_indexed_at,
        last_duration_ms,
        languages,
        excluded_submodules,
        excluded_dirs,
    })
}

fn parse_gitmodules_paths(root: &Path) -> HashSet<String> {
    let mut submods = HashSet::new();
    let Ok(raw) = fs::read_to_string(root.join(".gitmodules")) else {
        return submods;
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some((key, val)) = trimmed.split_once('=')
            && key.trim().eq_ignore_ascii_case("path")
        {
            let norm = val
                .trim()
                .trim_matches('"')
                .trim_start_matches("./")
                .trim_end_matches('/')
                .replace('\\', "/");
            if !norm.is_empty() {
                submods.insert(norm);
            }
        }
    }
    submods
}

/// Collects actual existing excluded submodules (nested `.git` / `.gitmodules`)
/// and top-level ignored directories present under `root` for transparent reporting.
fn collect_excluded_entries(
    root: &Path,
    config: &ProjectIndexConfig,
) -> (Vec<String>, Vec<String>) {
    let mut submodules = HashSet::<String>::new();
    let mut dirs = HashSet::<String>::new();

    for sub in parse_gitmodules_paths(root) {
        if root.join(&sub).is_dir() {
            submodules.insert(sub);
        }
    }

    let extra_clean: Vec<String> = config
        .extra_ignores
        .iter()
        .map(|s| {
            s.trim()
                .trim_start_matches('!')
                .trim_start_matches("./")
                .trim_end_matches('/')
                .trim_end_matches("/**")
                .to_owned()
        })
        .filter(|s| !s.is_empty() && !s.contains('*'))
        .collect();

    if let Ok(read_dir) = fs::read_dir(root) {
        for entry in read_dir.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".git" {
                continue;
            }
            let p = entry.path();
            if DEFAULT_IGNORED_DIRS.contains(&name.as_str())
                || extra_clean.iter().any(|ex| ex == &name)
            {
                dirs.insert(name);
                continue;
            }
            if p.join(".git").exists() {
                submodules.insert(name);
                continue;
            }
            // Also check depth-2 nested git repos (e.g. `vendor/subrepo`, `packages/subrepo`)
            if let Ok(sub_entries) = fs::read_dir(&p) {
                for sub_entry in sub_entries.flatten() {
                    if !sub_entry.file_type().is_ok_and(|t| t.is_dir()) {
                        continue;
                    }
                    let sub_name = sub_entry.file_name().to_string_lossy().to_string();
                    if DEFAULT_IGNORED_DIRS.contains(&sub_name.as_str()) {
                        continue;
                    }
                    if sub_entry.path().join(".git").exists() {
                        submodules.insert(format!("{name}/{sub_name}"));
                    }
                }
            }
        }
    }

    let mut sub_vec: Vec<String> = submodules.into_iter().collect();
    sub_vec.sort();
    let mut dir_vec: Vec<String> = dirs.into_iter().collect();
    dir_vec.sort();
    (sub_vec, dir_vec)
}

fn build_walker(root: &Path, config: &ProjectIndexConfig) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .parents(true)
        .ignore(true)
        .follow_links(false);

    let submods = parse_gitmodules_paths(root);
    let mut overrides = OverrideBuilder::new(root);
    for dir in DEFAULT_IGNORED_DIRS {
        let _ = overrides.add(&format!("!{dir}/"));
        let _ = overrides.add(&format!("!**/{dir}/"));
    }
    for submod in &submods {
        let _ = overrides.add(&format!("!{submod}/"));
        let _ = overrides.add(&format!("!{submod}/**"));
    }
    for file in DEFAULT_IGNORED_FILES {
        let _ = overrides.add(&format!("!{file}"));
        let _ = overrides.add(&format!("!**/{file}"));
    }
    for pattern in &["!*.min.js", "!*.min.css", "!*.map", "!*.d.ts.map"] {
        let _ = overrides.add(pattern);
    }
    for custom in &config.extra_ignores {
        let trimmed = custom.trim();
        if trimmed.is_empty() {
            continue;
        }
        let negated = if trimmed.starts_with('!') {
            trimmed.to_owned()
        } else {
            format!("!{trimmed}")
        };
        let _ = overrides.add(&negated);
    }
    if let Ok(built) = overrides.build() {
        builder.overrides(built);
    }

    // Prune nested git repositories (submodules or cloned reference repos) that contain their own `.git`
    let root_owned = root.to_path_buf();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        if entry.file_type().is_some_and(|ft| ft.is_dir()) {
            let p = entry.path();
            if p != root_owned && p.join(".git").exists() {
                return false;
            }
            if !submods.is_empty()
                && let Some(rel) = normalize_rel_path(&root_owned, p)
                && submods.contains(&rel)
            {
                return false;
            }
        }
        true
    });
    builder
}

/// Cheap event filter. The walker remains authoritative for project ignore rules.
pub fn may_affect_index(relative: &Path, directory_change: bool) -> bool {
    if relative
        .iter()
        .take(
            relative
                .components()
                .count()
                .saturating_sub(usize::from(directory_change)),
        )
        .any(|part| {
            part.to_str()
                .is_some_and(|name| DEFAULT_IGNORED_DIRS.contains(&name))
        })
    {
        return false;
    }
    let Some(name) = relative.file_name().and_then(|n| n.to_str()) else {
        return true;
    };
    directory_change
        || (!DEFAULT_IGNORED_FILES.contains(&name)
            && (matches!(name, ".gitignore" | ".ignore" | ".gitmodules")
                || relative.extension().is_none()
                || detect_language(name).is_some()))
}

#[cfg(test)]
mod watcher_filter_tests {
    use super::may_affect_index;
    use std::path::Path;

    #[test]
    fn structural_events_reconcile_ignored_file_names_as_directories() {
        assert!(may_affect_index(Path::new("Cargo.lock"), true));
        assert!(may_affect_index(Path::new("Cargo.lock/src/main.rs"), true));
        assert!(!may_affect_index(Path::new("src/Cargo.lock"), false));
        assert!(!may_affect_index(
            Path::new("node_modules/pkg/index.ts"),
            true
        ));
    }
}

struct DiscoveredFile {
    abs_path: PathBuf,
    rel_path: String,
    language: &'static str,
    mtime: i64,
    bytes: u64,
}

fn normalize_rel_path(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for component in rel.components() {
        let s = component.as_os_str().to_str()?;
        parts.push(s);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn file_mtime_nanos(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| i64::try_from(d.as_nanos()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

struct FileScan {
    started: Instant,
    files: Vec<DiscoveredFile>,
    skipped: u64,
}

fn discover_files(
    root: &Path,
    config: &ProjectIndexConfig,
    cancel: &AtomicBool,
) -> Result<FileScan, String> {
    let started = Instant::now();
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let mut files = Vec::new();
    let mut skipped = 0u64;
    let walker = build_walker(root, config).build();

    for entry in walker {
        if cancel.load(Ordering::Relaxed) {
            return Err("索引任务已取消".into());
        }
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let path = entry.path();
        let Some(rel_path) = normalize_rel_path(root, path) else {
            skipped += 1;
            continue;
        };
        let Some(language) = detect_language(&rel_path) else {
            skipped += 1;
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            skipped += 1;
            continue;
        };
        let bytes = meta.len();
        if bytes == 0 || bytes > config.max_file_bytes {
            skipped += 1;
            continue;
        }
        files.push(DiscoveredFile {
            abs_path: path.to_path_buf(),
            rel_path,
            language,
            mtime: file_mtime_nanos(&meta),
            bytes,
        });
        if files.len() >= MAX_INDEXED_FILES {
            break;
        }
    }
    files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(FileScan {
        started,
        files,
        skipped,
    })
}

/// Fast metadata-only staleness check (no file content reads).
pub fn count_stale_files(
    root: &Path,
    db_path: &Path,
    config: &ProjectIndexConfig,
) -> Result<u64, String> {
    if !db_path.is_file() {
        return Ok(0);
    }
    let scan = discover_files(root, config, &AtomicBool::new(false))?;
    stale_count(db_path, &scan.files)
}

fn stale_count(db_path: &Path, files: &[DiscoveredFile]) -> Result<u64, String> {
    let Some(conn) = open_existing_db_readonly(db_path)? else {
        return Ok(0);
    };
    let schema_ver: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);
    if schema_ver.as_deref() != Some(INDEX_SCHEMA_VERSION) {
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .unwrap_or(1);
        return Ok(total.max(1) as u64);
    }
    let mut existing = HashMap::<String, (i64, u64)>::new();
    let mut stmt = conn
        .prepare("SELECT rel_path, mtime, bytes FROM files")
        .map_err(|e| format!("读取索引元数据失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?.max(0) as u64,
            ))
        })
        .map_err(|e| format!("查询索引元数据失败：{e}"))?;
    for row in rows {
        let (path, mtime, bytes) = row.map_err(|e| format!("解析索引元数据失败：{e}"))?;
        existing.insert(path, (mtime, bytes));
    }

    let mut stale = 0u64;
    for file in files {
        if existing.remove(&file.rel_path) != Some((file.mtime, file.bytes)) {
            stale += 1;
        }
    }
    Ok(stale + existing.len() as u64)
}

#[derive(Clone)]
struct ExistingFile {
    id: i64,
    mtime: i64,
    bytes: u64,
    sha256: String,
}

pub fn run_index<F>(
    root: &Path,
    db_path: &Path,
    config: &ProjectIndexConfig,
    full: bool,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<IndexRunReport, String>
where
    F: FnMut(IndexProgress),
{
    on_progress(IndexProgress {
        phase: "scanning".into(),
        scanned_files: 0,
        total_files: 0,
        indexed_files: 0,
        skipped_files: 0,
    });

    let scan = discover_files(root, config, cancel)?;
    apply_scan(root, db_path, config, full, cancel, on_progress, scan)
}

/// A reconciliation reuses its metadata scan and leaves an up-to-date index untouched.
pub fn sync_if_stale(
    root: &Path,
    db_path: &Path,
    config: &ProjectIndexConfig,
    cancel: &AtomicBool,
    on_progress: impl FnMut(IndexProgress),
) -> Result<bool, String> {
    let scan = discover_files(root, config, cancel)?;
    if stale_count(db_path, &scan.files)? == 0 {
        return Ok(false);
    }
    apply_scan(root, db_path, config, false, cancel, on_progress, scan)?;
    Ok(true)
}

fn apply_scan(
    root: &Path,
    db_path: &Path,
    config: &ProjectIndexConfig,
    full: bool,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(IndexProgress),
    scan: FileScan,
) -> Result<IndexRunReport, String> {
    let FileScan {
        started,
        files: discovered,
        skipped: mut skipped_files,
    } = scan;
    let total_files = discovered.len() as u64;

    if cancel.load(Ordering::Relaxed) {
        return Err("索引任务已取消".into());
    }
    // Publish files, references and summary together. WAL readers keep seeing
    // the last completed index, including during rebuilds and cancellation.
    let mut database = open_writer(db_path)?;
    let conn = database
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启索引事务失败：{e}"))?;
    ensure_schema(&conn)?;
    if full {
        conn.execute_batch("DELETE FROM chunks_fts; DELETE FROM files;")
            .map_err(|e| format!("重置索引文件失败：{e}"))?;
    }

    let mut existing_map = HashMap::<String, ExistingFile>::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, rel_path, mtime, bytes, sha256 FROM files")
            .map_err(|e| format!("读取已有文件清单失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    ExistingFile {
                        id: row.get(0)?,
                        mtime: row.get(2)?,
                        bytes: row.get::<_, i64>(3)?.max(0) as u64,
                        sha256: row.get(4)?,
                    },
                ))
            })
            .map_err(|e| format!("查询已有文件清单失败：{e}"))?;
        for row in rows {
            let (path, info) = row.map_err(|e| format!("解析已有文件清单失败：{e}"))?;
            existing_map.insert(path, info);
        }
    }

    let discovered_paths: HashSet<&str> = discovered.iter().map(|f| f.rel_path.as_str()).collect();
    let removed_ids: Vec<i64> = existing_map
        .iter()
        .filter(|(path, _)| !discovered_paths.contains(path.as_str()))
        .map(|(_, info)| info.id)
        .collect();
    let mut removed_files = removed_ids.len() as u64;
    for file_id in &removed_ids {
        delete_file_records(&conn, *file_id)?;
    }

    let mut indexed_files = 0u64;
    let mut unchanged_files = 0u64;
    let mut scanned_files = 0u64;
    let mut last_report = Instant::now();

    on_progress(IndexProgress {
        phase: "indexing".into(),
        scanned_files: 0,
        total_files,
        indexed_files: 0,
        skipped_files,
    });

    for chunk in discovered.chunks(BATCH_SIZE) {
        if cancel.load(Ordering::Relaxed) {
            return Err("索引任务已取消".into());
        }
        for file in chunk {
            if cancel.load(Ordering::Relaxed) {
                return Err("索引任务已取消".into());
            }
            scanned_files += 1;
            let prev = existing_map.get(&file.rel_path);
            if !full
                && let Some(prev) = prev
                && prev.mtime == file.mtime
                && prev.bytes == file.bytes
            {
                unchanged_files += 1;
                continue;
            }

            let raw_bytes = match fs::read(&file.abs_path) {
                Ok(b) => b,
                Err(_) => {
                    skipped_files += 1;
                    continue;
                }
            };
            let check_len = raw_bytes.len().min(8192);
            let content = (!raw_bytes[..check_len].contains(&0))
                .then(|| String::from_utf8(raw_bytes).ok())
                .flatten();
            let Some(content) = content else {
                skipped_files += 1;
                if let Some(prev) = prev {
                    delete_file_records(&conn, prev.id)?;
                    removed_files += 1;
                }
                continue;
            };

            let sha256 = sha256_hex(content.as_bytes());
            if !full
                && let Some(prev) = prev
                && prev.sha256 == sha256
            {
                conn.execute(
                    "UPDATE files SET mtime = ?1, bytes = ?2 WHERE id = ?3",
                    params![file.mtime, file.bytes as i64, prev.id],
                )
                .map_err(|e| format!("更新文件时间戳失败：{e}"))?;
                unchanged_files += 1;
                continue;
            }

            if let Some(prev) = prev {
                delete_file_records(&conn, prev.id)?;
            }

            index_single_file(&conn, file, &sha256, &content)?;
            indexed_files += 1;
        }

        if last_report.elapsed().as_millis() >= 120 || scanned_files == total_files {
            on_progress(IndexProgress {
                phase: "indexing".into(),
                scanned_files,
                total_files,
                indexed_files,
                skipped_files,
            });
            last_report = Instant::now();
        }
    }

    if cancel.load(Ordering::Relaxed) {
        return Err("索引任务已取消".into());
    }

    on_progress(IndexProgress {
        phase: "linking".into(),
        scanned_files,
        total_files,
        indexed_files,
        skipped_files,
    });

    if indexed_files > 0 || removed_files > 0 || full {
        resolve_call_edges(&conn, root)?;
    }

    let (excluded_submodules, excluded_dirs) = collect_excluded_entries(root, config);
    let submods_val = excluded_submodules.join("\n");
    let dirs_val = excluded_dirs.join("\n");
    conn.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('excluded_submodules', ?1)",
        [submods_val],
    )
    .map_err(|e| format!("写入排除子模块元数据失败：{e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('excluded_dirs', ?1)",
        [dirs_val],
    )
    .map_err(|e| format!("写入排除目录元数据失败：{e}"))?;

    let duration_ms = started.elapsed().as_millis() as u64;
    let finished_at = now_millis();
    conn.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('last_indexed_at', ?1)",
        [finished_at.to_string()],
    )
    .map_err(|e| format!("写入索引时间失败：{e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('last_duration_ms', ?1)",
        [duration_ms.to_string()],
    )
    .map_err(|e| format!("写入索引耗时失败：{e}"))?;

    let total_symbols: i64 = conn
        .query_row("SELECT COUNT(*) FROM symbols", [], |row| row.get(0))
        .unwrap_or(0);
    let total_edges: i64 = conn
        .query_row("SELECT COUNT(*) FROM edges", [], |row| row.get(0))
        .unwrap_or(0);
    let resolved_edges: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM edges WHERE dst_symbol_id IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    if cancel.load(Ordering::Relaxed) {
        return Err("索引任务已取消".into());
    }
    conn.commit()
        .map_err(|e| format!("提交索引事务失败：{e}"))?;
    on_progress(IndexProgress {
        phase: "done".into(),
        scanned_files,
        total_files,
        indexed_files,
        skipped_files,
    });

    Ok(IndexRunReport {
        total_files,
        indexed_files,
        unchanged_files,
        removed_files,
        skipped_files,
        total_symbols: total_symbols.max(0) as u64,
        total_edges: total_edges.max(0) as u64,
        resolved_edges: resolved_edges.max(0) as u64,
        duration_ms,
    })
}

fn delete_file_records(tx: &Transaction<'_>, file_id: i64) -> Result<(), String> {
    tx.execute("DELETE FROM chunks_fts WHERE file_id = ?1", [file_id])
        .map_err(|e| format!("删除旧全文索引失败：{e}"))?;
    tx.execute("DELETE FROM files WHERE id = ?1", [file_id])
        .map_err(|e| format!("删除旧文件记录失败：{e}"))?;
    Ok(())
}

fn normalize_route_path(raw: &str) -> String {
    let mut s = raw
        .split('?')
        .next()
        .unwrap_or(raw)
        .trim()
        .trim_matches('/')
        .to_ascii_lowercase();
    // Strip common API version prefixes so `/api/v1/kill-switch` matches `/kill-switch`
    loop {
        if let Some(rest) = s.strip_prefix("api/") {
            s = rest.to_owned();
        } else if let Some(rest) = s.strip_prefix("v1/") {
            s = rest.to_owned();
        } else if let Some(rest) = s.strip_prefix("v2/") {
            s = rest.to_owned();
        } else {
            break;
        }
    }
    let parts: Vec<String> = s
        .split('/')
        .filter(|seg| !seg.is_empty())
        .map(|seg| {
            if seg.starts_with(':')
                || (seg.starts_with('{') && seg.ends_with('}'))
                || seg.starts_with('*')
            {
                ":*".to_owned()
            } else {
                seg.to_owned()
            }
        })
        .collect();
    parts.join("/")
}

fn index_single_file(
    tx: &Transaction<'_>,
    file: &DiscoveredFile,
    sha256: &str,
    content: &str,
) -> Result<(), String> {
    let parsed = parse_source_with_path(&file.rel_path, file.language, content);
    let now = now_millis();

    tx.execute(
        "INSERT INTO files(rel_path, language, package_name, sha256, mtime, bytes, line_count, indexed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            file.rel_path,
            parsed.language,
            parsed.package_name,
            sha256,
            file.mtime,
            file.bytes as i64,
            parsed.line_count as i64,
            now
        ],
    )
    .map_err(|e| format!("写入文件记录失败：{e}"))?;
    let file_id = tx.last_insert_rowid();

    for imp in &parsed.imports {
        tx.execute(
            "INSERT INTO imports(file_id, target, alias) VALUES (?1, ?2, ?3)",
            params![file_id, imp.target, imp.alias],
        )
        .map_err(|e| format!("写入导入关系失败：{e}"))?;
    }

    let lines: Vec<&str> = content.lines().collect();
    let path_terms = code_search_terms(&file.rel_path);

    if parsed.symbols.is_empty() {
        let chunks = slice_line_chunks(&lines, 1, lines.len() as u32, 8_000, 4);
        let file_label =
            code_search_terms(file.rel_path.rsplit('/').next().unwrap_or(&file.rel_path));
        for chunk in chunks {
            tx.execute(
                "INSERT INTO chunks_fts(file_id, symbol_id, rel_path, symbol_name, signature, body)
                 VALUES (?1, 0, ?2, ?3, ?4, ?5)",
                params![
                    file_id,
                    path_terms,
                    file_label,
                    "",
                    code_search_terms(&chunk)
                ],
            )
            .map_err(|e| format!("写入文件全文索引失败：{e}"))?;
        }
        return Ok(());
    }

    let mut sym_ids = Vec::with_capacity(parsed.symbols.len());
    for sym in &parsed.symbols {
        tx.execute(
            "INSERT INTO symbols(file_id, name, qualified_name, kind, signature, doc_summary, start_line, end_line, parent_name, pagerank)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0.0)",
            params![
                file_id,
                sym.name,
                sym.qualified_name,
                sym.kind,
                sym.signature,
                sym.doc_summary,
                sym.start_line as i64,
                sym.end_line as i64,
                sym.parent_name
            ],
        )
        .map_err(|e| format!("写入符号记录失败：{e}"))?;
        let sym_id = tx.last_insert_rowid();
        sym_ids.push(sym_id);

        for call in &sym.calls {
            let edge_kind = if call.edge_kind.is_empty() {
                "calls"
            } else {
                call.edge_kind.as_str()
            };
            tx.execute(
                "INSERT INTO edges(src_file_id, src_symbol_id, dst_name, dst_qualifier, call_style, dst_symbol_id, confidence, kind, line)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL, 'low', ?6, ?7)",
                params![
                    file_id,
                    sym_id,
                    call.name,
                    call.qualifier,
                    call.call_style,
                    edge_kind,
                    call.line as i64
                ],
            )
            .map_err(|e| format!("写入调用边失败：{e}"))?;
        }

        let body_chunks = slice_line_chunks(&lines, sym.start_line, sym.end_line, 8_000, 12);
        let sym_name_terms = code_search_terms(&sym.qualified_name);
        let sym_sig_terms = code_search_terms(&sym.signature);
        let doc_terms = if sym.doc_summary.is_empty() {
            String::new()
        } else {
            code_search_terms(&sym.doc_summary)
        };

        for (chunk_idx, body_slice) in body_chunks.into_iter().enumerate() {
            let mut fts_body = String::new();
            if chunk_idx == 0 && !doc_terms.is_empty() {
                fts_body.push_str(&doc_terms);
                fts_body.push(' ');
            }
            fts_body.push_str(&code_search_terms(&body_slice));

            tx.execute(
                "INSERT INTO chunks_fts(file_id, symbol_id, rel_path, symbol_name, signature, body)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    file_id,
                    sym_id,
                    path_terms,
                    sym_name_terms,
                    sym_sig_terms,
                    fts_body
                ],
            )
            .map_err(|e| format!("写入符号全文索引失败：{e}"))?;
        }
    }

    for route in &parsed.routes {
        let norm = normalize_route_path(&route.path);
        if norm.is_empty() {
            continue;
        }
        let sym_id = route.symbol_index.and_then(|idx| sym_ids.get(idx).copied());
        tx.execute(
            "INSERT INTO route_endpoints(file_id, symbol_id, role, method, path_norm, raw_path, handler_name, handler_qualifier, line)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                file_id,
                sym_id,
                route.role,
                route.method,
                norm,
                route.path,
                route.handler_name,
                route.handler_qualifier,
                route.line as i64
            ],
        )
        .map_err(|e| format!("写入路由端点失败：{e}"))?;
    }

    Ok(())
}

struct FileScopeInfo {
    rel_path: String,
    language: String,
    package_name: String,
    dir: String,
    package_scope: String,
    package_ident: String,
    module_stem: String,
}

struct SymbolScopeInfo {
    id: i64,
    file_id: i64,
    name: String,
    parent_name: String,
    parent_tokens: Vec<String>,
    kind: String,
}

struct EdgeRow {
    id: i64,
    src_file_id: i64,
    src_symbol_id: i64,
    dst_name: String,
    dst_qualifier: String,
    call_style: String,
    kind: String,
}

struct GoModuleRoot {
    subdir: String,
    module_path: String,
}

fn discover_go_modules(root: &Path) -> Vec<GoModuleRoot> {
    let mut mods = Vec::new();
    let mut candidates = vec![(String::new(), root.join("go.mod"))];
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|ft| ft.is_dir()) {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.starts_with('.') && !DEFAULT_IGNORED_DIRS.contains(&name.as_str()) {
                    let sub_gomod = entry.path().join("go.mod");
                    if sub_gomod.is_file() {
                        candidates.push((name, sub_gomod));
                    }
                }
            }
        }
    }
    for (subdir, path) in candidates {
        let Ok(raw) = fs::read_to_string(path) else {
            continue;
        };
        for line in raw.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("module ") {
                let mod_path = rest
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_matches('"');
                if !mod_path.is_empty() {
                    mods.push(GoModuleRoot {
                        subdir,
                        module_path: mod_path.to_owned(),
                    });
                    break;
                }
            }
        }
    }
    mods
}

fn go_import_to_rel_dir(import_path: &str, go_modules: &[GoModuleRoot]) -> Option<String> {
    for gm in go_modules {
        if import_path == gm.module_path {
            return Some(gm.subdir.clone());
        }
        if let Some(rest) = import_path
            .strip_prefix(&gm.module_path)
            .and_then(|s| s.strip_prefix('/'))
        {
            if gm.subdir.is_empty() {
                return Some(rest.to_owned());
            } else {
                return Some(format!("{}/{rest}", gm.subdir));
            }
        }
    }
    None
}

fn resolve_relative_import_dir_prefix(src_dir: &str, import_target: &str) -> Option<String> {
    if !import_target.starts_with("./") && !import_target.starts_with("../") {
        return None;
    }
    let mut parts: Vec<&str> = if src_dir.is_empty() {
        Vec::new()
    } else {
        src_dir.split('/').collect()
    };
    for seg in import_target.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/").to_lowercase())
    }
}

fn ts_import_matches_file(src_dir: &str, import_target: &str, cand_rel_path: &str) -> bool {
    let Some(resolved) = resolve_relative_import_dir_prefix(src_dir, import_target) else {
        return false;
    };
    let cand_lower = cand_rel_path.to_lowercase();
    let cand_no_ext = cand_lower
        .rsplit_once('.')
        .map(|(h, _)| h)
        .unwrap_or(&cand_lower);
    let resolved_no_ext = resolved
        .strip_suffix(".js")
        .or_else(|| resolved.strip_suffix(".ts"))
        .or_else(|| resolved.strip_suffix(".tsx"))
        .or_else(|| resolved.strip_suffix(".jsx"))
        .unwrap_or(&resolved);
    cand_no_ext == resolved_no_ext || cand_no_ext == format!("{resolved_no_ext}/index")
}

fn languages_compatible(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    matches!(
        (a, b),
        ("typescript", "javascript") | ("javascript", "typescript") | ("c", "cpp") | ("cpp", "c")
    )
}

fn build_file_scope(rel_path: String, language: String, package_name: String) -> FileScopeInfo {
    let parts: Vec<&str> = rel_path.split('/').collect();
    let dir = if parts.len() > 1 {
        parts[..parts.len() - 1].join("/")
    } else {
        String::new()
    };
    let (package_scope, package_ident) = if parts.len() >= 2
        && matches!(
            parts[0],
            "crates" | "packages" | "ext" | "apps" | "libs" | "services"
        ) {
        (
            format!("{}/{}", parts[0], parts[1]),
            parts[1].replace('-', "_").to_lowercase(),
        )
    } else if parts.len() >= 2 {
        (
            parts[0].to_owned(),
            parts[0].replace('-', "_").to_lowercase(),
        )
    } else {
        (".".to_owned(), String::new())
    };

    let file_name = parts.last().copied().unwrap_or("");
    let stem = file_name.split('.').next().unwrap_or(file_name);
    let module_stem = if matches!(stem, "mod" | "lib" | "index" | "__init__") && parts.len() >= 2 {
        parts[parts.len() - 2].replace('-', "_").to_lowercase()
    } else {
        stem.replace('-', "_").to_lowercase()
    };

    FileScopeInfo {
        rel_path,
        language,
        package_name,
        dir,
        package_scope,
        package_ident,
        module_stem,
    }
}

fn is_common_external_method(name: &str) -> bool {
    matches!(
        name,
        "prepare"
            | "execute"
            | "execute_batch"
            | "query"
            | "query_row"
            | "query_map"
            | "transaction"
            | "commit"
            | "rollback"
            | "get"
            | "set"
            | "push"
            | "pop"
            | "insert"
            | "remove"
            | "delete"
            | "contains"
            | "contains_key"
            | "entry"
            | "or_insert"
            | "or_default"
            | "clone"
            | "default"
            | "from"
            | "into"
            | "try_from"
            | "try_into"
            | "open"
            | "close"
            | "read"
            | "write"
            | "flush"
            | "send"
            | "recv"
            | "try_recv"
            | "lock"
            | "try_lock"
            | "unwrap"
            | "unwrap_or"
            | "unwrap_or_else"
            | "expect"
            | "ok"
            | "err"
            | "map"
            | "map_err"
            | "and_then"
            | "or_else"
            | "filter"
            | "find"
            | "collect"
            | "iter"
            | "into_iter"
            | "len"
            | "is_empty"
            | "clear"
            | "sort"
            | "sort_by"
            | "truncate"
            | "extend"
            | "retain"
            | "parse"
            | "to_string"
            | "to_owned"
            | "as_str"
            | "as_ref"
            | "join"
            | "split"
            | "trim"
            | "starts_with"
            | "ends_with"
            | "replace"
            | "format"
            | "update"
            | "then"
            | "catch"
            | "finally"
            | "forEach"
            | "slice"
            | "includes"
            | "indexOf"
            | "has"
            | "add"
            | "keys"
            | "values"
            | "entries"
    )
}

fn receiver_matches_parent(qualifier: &str, parent_name: &str, parent_tokens: &[String]) -> bool {
    if qualifier.is_empty() || parent_name.is_empty() {
        return false;
    }
    let q_lower = qualifier.to_lowercase();
    let p_lower = parent_name.to_lowercase();
    if q_lower == p_lower {
        return true;
    }
    let q_tokens = split_identifier(qualifier);
    if q_tokens.is_empty() || parent_tokens.is_empty() {
        return false;
    }
    // Check meaningful shared identifier tokens (>= 3 chars) such as `code_index` <-> `CodeIndexRuntime`
    q_tokens
        .iter()
        .any(|qt| qt.len() >= 3 && parent_tokens.iter().any(|pt| pt == qt))
}

fn import_mentions_target(
    imports: &[(String, String)],
    src_file: &FileScopeInfo,
    target_file: &FileScopeInfo,
    target_sym: &SymbolScopeInfo,
) -> bool {
    if imports.is_empty() {
        return false;
    }
    let sym_lower = target_sym.name.to_lowercase();
    let parent_lower = target_sym.parent_name.to_lowercase();
    let is_ts_js = matches!(src_file.language.as_str(), "typescript" | "javascript");
    for (imp, alias) in imports {
        if is_ts_js && ts_import_matches_file(&src_file.dir, imp, &target_file.rel_path) {
            return true;
        }
        let imp_norm = imp.replace('-', "_");
        if !alias.is_empty() {
            for a in alias.split(',') {
                let al = a.trim().to_lowercase();
                if al == sym_lower
                    || (!parent_lower.is_empty() && al == parent_lower)
                    || (!target_file.package_name.is_empty()
                        && al == target_file.package_name.to_lowercase())
                {
                    return true;
                }
            }
        }
        if !target_file.package_ident.is_empty()
            && target_file.package_ident.len() >= 3
            && imp_norm.contains(&target_file.package_ident)
        {
            return true;
        }
        if !parent_lower.is_empty()
            && parent_lower.len() >= 3
            && contains_ident_token(&imp_norm, &parent_lower)
        {
            return true;
        }
        if !target_file.module_stem.is_empty()
            && target_file.module_stem.len() >= 3
            && contains_ident_token(&imp_norm, &target_file.module_stem)
        {
            return true;
        }
        if sym_lower.len() >= 4 && contains_ident_token(&imp_norm, &sym_lower) {
            return true;
        }
    }
    false
}

fn contains_ident_token(haystack: &str, needle: &str) -> bool {
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0
            || !haystack.as_bytes()[abs - 1].is_ascii_alphanumeric()
                && haystack.as_bytes()[abs - 1] != b'_';
        let after = abs + needle.len();
        let after_ok = after == haystack.len()
            || !haystack.as_bytes()[after].is_ascii_alphanumeric()
                && haystack.as_bytes()[after] != b'_';
        if before_ok && after_ok {
            return true;
        }
        start = abs + needle.len();
    }
    false
}

/// Resolves `edges` to concrete `dst_symbol_id` targets with disambiguation by
/// receiver/qualifier, Go module paths, TS relative imports, JSX renders, callbacks,
/// cross-language HTTP route synthesis, and symbol PageRank computation.
fn resolve_call_edges(conn: &Transaction<'_>, root: &Path) -> Result<(), String> {
    // Clear previous synthesized route/dispatch edges before re-linking
    conn.execute("DELETE FROM edges WHERE kind IN ('route', 'dispatch')", [])
        .map_err(|e| format!("清理旧路由边失败：{e}"))?;

    let go_modules = discover_go_modules(root);

    let mut files = HashMap::<i64, FileScopeInfo>::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, rel_path, language, package_name FROM files")
            .map_err(|e| format!("读取文件作用域失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| format!("查询文件作用域失败：{e}"))?;
        for row in rows {
            let (id, rel_path, language, package_name) =
                row.map_err(|e| format!("解析文件作用域失败：{e}"))?;
            files.insert(id, build_file_scope(rel_path, language, package_name));
        }
    }

    let mut file_imports = HashMap::<i64, Vec<(String, String)>>::new();
    {
        let mut stmt = conn
            .prepare("SELECT file_id, target, alias FROM imports")
            .map_err(|e| format!("读取导入作用域失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("查询导入作用域失败：{e}"))?;
        for row in rows {
            let (file_id, target, alias) = row.map_err(|e| format!("解析导入作用域失败：{e}"))?;
            file_imports
                .entry(file_id)
                .or_default()
                .push((target.to_lowercase(), alias));
        }
    }

    let mut symbols = Vec::<SymbolScopeInfo>::new();
    let mut by_name = HashMap::<String, Vec<usize>>::new();
    let mut src_parents = HashMap::<i64, String>::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, file_id, name, parent_name, kind FROM symbols")
            .map_err(|e| format!("读取符号索引失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| format!("查询符号索引失败：{e}"))?;
        for row in rows {
            let (id, file_id, name, parent_name, kind) =
                row.map_err(|e| format!("解析符号索引失败：{e}"))?;
            if !parent_name.is_empty() {
                src_parents.insert(id, parent_name.clone());
            }
            let parent_tokens = split_identifier(&parent_name);
            let idx = symbols.len();
            by_name.entry(name.clone()).or_default().push(idx);
            symbols.push(SymbolScopeInfo {
                id,
                file_id,
                name,
                parent_name,
                parent_tokens,
                kind,
            });
        }
    }

    let mut edges = Vec::<EdgeRow>::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, src_file_id, src_symbol_id, dst_name, dst_qualifier, call_style, kind
                 FROM edges",
            )
            .map_err(|e| format!("读取调用边失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(EdgeRow {
                    id: row.get(0)?,
                    src_file_id: row.get(1)?,
                    src_symbol_id: row.get(2)?,
                    dst_name: row.get(3)?,
                    dst_qualifier: row.get(4)?,
                    call_style: row.get(5)?,
                    kind: row.get(6)?,
                })
            })
            .map_err(|e| format!("查询调用边失败：{e}"))?;
        for row in rows {
            edges.push(row.map_err(|e| format!("解析调用边失败：{e}"))?);
        }
    }

    // Index Rust non-test callables by snake_case name for cross-language TS/JS -> Rust FFI bridging
    let mut rust_callables_by_name = HashMap::<String, Vec<usize>>::new();
    for (idx, sym) in symbols.iter().enumerate() {
        if matches!(sym.kind.as_str(), "method" | "function")
            && files
                .get(&sym.file_id)
                .is_some_and(|f| f.language == "rust" && !is_test_file_path(&f.rel_path))
        {
            rust_callables_by_name
                .entry(sym.name.clone())
                .or_default()
                .push(idx);
        }
    }

    let empty_imports: Vec<(String, String)> = Vec::new();
    let mut resolved =
        Vec::<(i64, Option<i64>, &'static str, Option<&'static str>)>::with_capacity(edges.len());

    for edge in &edges {
        let Some(src_file) = files.get(&edge.src_file_id) else {
            resolved.push((edge.id, None, "low", None));
            continue;
        };
        let reset_ffi = if edge.kind == "ffi" {
            Some("calls")
        } else {
            None
        };
        let imports = file_imports
            .get(&edge.src_file_id)
            .unwrap_or(&empty_imports);
        let src_parent = src_parents
            .get(&edge.src_symbol_id)
            .map(String::as_str)
            .unwrap_or("");
        let src_is_test = is_test_file_path(&src_file.rel_path);

        let decision = by_name.get(&edge.dst_name).and_then(|cand_indices| {
            let compatible_cands: Vec<&SymbolScopeInfo> = cand_indices
                .iter()
                .map(|&i| &symbols[i])
                .filter(|cand| {
                    cand.id != edge.src_symbol_id
                        && files.get(&cand.file_id).is_some_and(|f| {
                            languages_compatible(&src_file.language, &f.language)
                                && (src_is_test || !is_test_file_path(&f.rel_path))
                        })
                })
                .collect();
            if compatible_cands.is_empty() {
                None
            } else {
                resolve_single_edge(
                    edge,
                    src_file,
                    src_parent,
                    imports,
                    &compatible_cands,
                    &files,
                    &go_modules,
                )
            }
        });

        if let Some((dst_id, conf)) = decision {
            resolved.push((edge.id, Some(dst_id), conf, reset_ffi));
            continue;
        }

        // Cross-language TS/JS -> Rust FFI fallback (e.g., `Workbench.addKanbanStage` -> `Workbench::add_kanban_stage`)
        if !src_is_test
            && matches!(src_file.language.as_str(), "typescript" | "javascript")
            && !rust_callables_by_name.is_empty()
            && let Some(snake) = camel_to_snake_ident(&edge.dst_name)
            && let Some(rust_indices) = rust_callables_by_name.get(&snake)
        {
            let qual_lower = edge.dst_qualifier.to_ascii_lowercase();
            let qual_match: Vec<&SymbolScopeInfo> = if !qual_lower.is_empty() {
                rust_indices
                    .iter()
                    .map(|&i| &symbols[i])
                    .filter(|s| {
                        !s.parent_name.is_empty()
                            && s.parent_name.to_ascii_lowercase() == qual_lower
                    })
                    .collect()
            } else {
                Vec::new()
            };
            if qual_match.len() == 1 {
                resolved.push((edge.id, Some(qual_match[0].id), "medium", Some("ffi")));
                continue;
            }
            let pick_bridge_ffi = |cands: &[&SymbolScopeInfo], min_score: i32| -> Option<i64> {
                let mut scored_ffi: Vec<(i32, i64)> = cands
                    .iter()
                    .filter_map(|cand| {
                        let cf = files.get(&cand.file_id)?;
                        let p = cf.rel_path.to_ascii_lowercase();
                        let mut score = 0i32;
                        if !cf.package_ident.is_empty()
                            && imports.iter().any(|(imp, _)| {
                                let imp_norm = imp.replace('-', "_");
                                imp_norm == cf.package_ident
                                    || imp_norm.ends_with(&format!("/{}", cf.package_ident))
                                    || imp_norm.contains(&cf.package_ident)
                            })
                        {
                            score += 50;
                        }
                        if p.starts_with("ext/")
                            || p.contains("/ffi/")
                            || p.contains("/napi/")
                            || p.contains("/bindings/")
                            || p.contains("/wasm/")
                            || p.contains("/bridge/")
                        {
                            score += 30;
                        }
                        if p.ends_with("/src/lib.rs") {
                            score += 10;
                        }
                        Some((score, cand.id))
                    })
                    .collect();
                scored_ffi.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
                let &(best_score, best_id) = scored_ffi.first()?;
                let second_score = scored_ffi.get(1).map(|x| x.0).unwrap_or(-1);
                if best_score >= min_score && best_score > second_score {
                    Some(best_id)
                } else {
                    None
                }
            };
            if qual_match.len() > 1 {
                // Disambiguate when both a bridge/FFI layer (e.g. `ext/oint-workbench/src/lib.rs`)
                // and an internal core crate (`crates/oint-core/...`) define the same struct method.
                if let Some(best_id) = pick_bridge_ffi(&qual_match, 1) {
                    resolved.push((edge.id, Some(best_id), "medium", Some("ffi")));
                    continue;
                }
            }
            if qual_match.is_empty() && snake.len() >= 10 {
                if rust_indices.len() == 1 {
                    let cand = &symbols[rust_indices[0]];
                    resolved.push((edge.id, Some(cand.id), "medium", Some("ffi")));
                    continue;
                }
                let all_cands: Vec<&SymbolScopeInfo> =
                    rust_indices.iter().map(|&i| &symbols[i]).collect();
                if let Some(best_id) = pick_bridge_ffi(&all_cands, 30) {
                    resolved.push((edge.id, Some(best_id), "medium", Some("ffi")));
                    continue;
                }
            }
        }

        resolved.push((edge.id, None, "low", reset_ffi));
    }

    let importer_counts = compute_file_importer_counts(&files, &file_imports, &go_modules);

    {
        let mut update_stmt = conn
            .prepare("UPDATE edges SET dst_symbol_id = ?1, confidence = ?2 WHERE id = ?3")
            .map_err(|e| format!("准备调用边更新失败：{e}"))?;
        let mut update_kind_stmt = conn
            .prepare(
                "UPDATE edges SET dst_symbol_id = ?1, confidence = ?2, kind = ?3 WHERE id = ?4",
            )
            .map_err(|e| format!("准备 FFI 调用边更新失败：{e}"))?;
        for (edge_id, dst_id, confidence, new_kind) in resolved {
            if let Some(kind) = new_kind {
                update_kind_stmt
                    .execute(params![dst_id, confidence, kind, edge_id])
                    .map_err(|e| format!("更新 FFI 调用边失败：{e}"))?;
            } else {
                update_stmt
                    .execute(params![dst_id, confidence, edge_id])
                    .map_err(|e| format!("更新调用边失败：{e}"))?;
            }
        }
    }
    {
        let mut imp_stmt = conn
            .prepare("UPDATE files SET importer_count = ?1 WHERE id = ?2")
            .map_err(|e| format!("准备更新文件被导入计数失败：{e}"))?;
        for (&file_id, &count) in &importer_counts {
            imp_stmt
                .execute(params![count as i64, file_id])
                .map_err(|e| format!("更新文件被导入计数失败：{e}"))?;
        }
    }
    synthesize_route_edges(conn, &files, &symbols, &by_name)?;
    compute_symbol_pagerank(conn)?;
    Ok(())
}

/// Converts a camelCase identifier with at least one internal uppercase transition
/// (e.g. `addKanbanStage`) into `snake_case` (`add_kanban_stage`). Returns `None` for
/// plain lowercase identifiers or very short names to prevent noisy cross-language matches.
fn camel_to_snake_ident(name: &str) -> Option<String> {
    if name.len() < 5 {
        return None;
    }
    let mut out = String::with_capacity(name.len() + 4);
    let mut has_upper = false;
    let chars: Vec<char> = name.chars().collect();
    for (idx, &ch) in chars.iter().enumerate() {
        if ch.is_ascii_uppercase() {
            if idx > 0 {
                let prev = chars[idx - 1];
                let next_is_lower = chars.get(idx + 1).is_some_and(|c| c.is_ascii_lowercase());
                if prev.is_ascii_lowercase()
                    || prev.is_ascii_digit()
                    || (prev.is_ascii_uppercase() && next_is_lower)
                {
                    out.push('_');
                    has_upper = true;
                }
            }
            out.push(ch.to_ascii_lowercase());
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch);
        } else {
            return None;
        }
    }
    if has_upper && out.contains('_') {
        Some(out)
    } else {
        None
    }
}

fn resolve_rel_path_parts(base_dir: &str, rel_spec: &str) -> Option<String> {
    let mut parts: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in rel_spec.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

fn rust_crate_root_of(rel_path: &str) -> (&str, Option<&str>) {
    if let Some((prefix, _)) = rel_path.split_once("/src/") {
        let crate_dir = prefix.rsplit('/').next().unwrap_or(prefix);
        (prefix, Some(crate_dir))
    } else {
        ("", None)
    }
}

/// Computes distinct importing file counts per indexed file across TS/JS, Go, Rust, and Python
/// so heavily-imported type/model/barrel files (`models.go`, `i18n.ts`, etc.) rank as Hub Files.
fn compute_file_importer_counts(
    files: &HashMap<i64, FileScopeInfo>,
    file_imports: &HashMap<i64, Vec<(String, String)>>,
    go_modules: &[GoModuleRoot],
) -> HashMap<i64, u64> {
    let mut counts: HashMap<i64, u64> = files.keys().map(|&id| (id, 0)).collect();
    let mut path_to_id = HashMap::<String, i64>::with_capacity(files.len());
    let mut go_dir_files = HashMap::<String, Vec<i64>>::new();
    let mut rust_crate_mod_files = HashMap::<(String, String), Vec<i64>>::new();
    let mut rust_crate_roots = HashMap::<String, String>::new();

    for (&fid, info) in files {
        path_to_id.insert(info.rel_path.clone(), fid);
        if info.language == "go" && !is_test_file_path(&info.rel_path) {
            go_dir_files.entry(info.dir.clone()).or_default().push(fid);
        } else if info.language == "rust" && !is_test_file_path(&info.rel_path) {
            let (crate_prefix, crate_dir) = rust_crate_root_of(&info.rel_path);
            if let Some(cd) = crate_dir {
                rust_crate_roots.insert(cd.replace('-', "_"), crate_prefix.to_owned());
            }
            let stem = info.module_stem.clone();
            if !stem.is_empty() && stem != "mod" && stem != "lib" && stem != "main" {
                rust_crate_mod_files
                    .entry((crate_prefix.to_owned(), stem))
                    .or_default()
                    .push(fid);
            }
            if info.rel_path.ends_with("/mod.rs")
                && let Some(parent_dir) = info.dir.rsplit('/').next()
            {
                rust_crate_mod_files
                    .entry((crate_prefix.to_owned(), parent_dir.to_ascii_lowercase()))
                    .or_default()
                    .push(fid);
            }
            if info.rel_path.ends_with("/lib.rs") {
                rust_crate_mod_files
                    .entry((crate_prefix.to_owned(), "lib".into()))
                    .or_default()
                    .push(fid);
            }
        }
    }

    const TS_SUFFIXES: &[&str] = &[
        "",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mts",
        ".mjs",
        "/index.ts",
        "/index.tsx",
        "/index.js",
        "/index.jsx",
    ];

    for (&src_fid, imports) in file_imports {
        let Some(src_file) = files.get(&src_fid) else {
            continue;
        };
        let mut imported_fids = HashSet::<i64>::new();

        for (raw_target, _) in imports {
            let target = raw_target.trim();
            if target.is_empty() {
                continue;
            }
            match src_file.language.as_str() {
                "typescript" | "javascript" => {
                    let candidate_base = if target.starts_with('.') {
                        resolve_rel_path_parts(&src_file.dir, target)
                    } else if let Some(rest) = target
                        .strip_prefix("@/")
                        .or_else(|| target.strip_prefix("~/"))
                    {
                        let src_root = src_file
                            .rel_path
                            .find("/src/")
                            .map(|idx| &src_file.rel_path[..idx + 4])
                            .unwrap_or("src");
                        Some(format!("{src_root}/{rest}"))
                    } else {
                        None
                    };
                    if let Some(base) = candidate_base {
                        let base_stripped = base
                            .strip_suffix(".js")
                            .or_else(|| base.strip_suffix(".jsx"))
                            .or_else(|| base.strip_suffix(".ts"))
                            .or_else(|| base.strip_suffix(".tsx"))
                            .unwrap_or(&base);
                        for suffix in TS_SUFFIXES {
                            let cand = format!("{base_stripped}{suffix}");
                            if let Some(&tid) = path_to_id.get(&cand) {
                                if tid != src_fid {
                                    imported_fids.insert(tid);
                                }
                                break;
                            }
                        }
                    }
                }
                "go" => {
                    for go_mod in go_modules {
                        let mod_dir = &go_mod.subdir;
                        let mod_path = &go_mod.module_path;
                        if let Some(rest) = target.strip_prefix(mod_path.as_str()) {
                            let sub = rest.trim_start_matches('/');
                            let pkg_dir = if mod_dir.is_empty() {
                                sub.to_owned()
                            } else if sub.is_empty() {
                                mod_dir.clone()
                            } else {
                                format!("{mod_dir}/{sub}")
                            };
                            if let Some(fids) = go_dir_files.get(&pkg_dir) {
                                for &tid in fids {
                                    if tid != src_fid {
                                        imported_fids.insert(tid);
                                    }
                                }
                            }
                            break;
                        }
                    }
                }
                "rust" => {
                    let clean = target
                        .trim_start_matches("pub use ")
                        .trim_start_matches("use ")
                        .trim_end_matches(';')
                        .trim();
                    let (src_crate_prefix, _) = rust_crate_root_of(&src_file.rel_path);
                    let segs: Vec<&str> = clean
                        .split("::")
                        .map(|s| s.trim().trim_start_matches('{'))
                        .filter(|s| !s.is_empty())
                        .collect();
                    if segs.is_empty() {
                        continue;
                    }
                    let (target_crate_prefix, mod_seg) = match segs[0] {
                        "crate" => (src_crate_prefix.to_owned(), segs.get(1).copied()),
                        "super" => (src_crate_prefix.to_owned(), segs.get(1).copied()),
                        "self" => (src_crate_prefix.to_owned(), segs.get(1).copied()),
                        other => {
                            if let Some(cp) = rust_crate_roots.get(other) {
                                (cp.clone(), segs.get(1).copied())
                            } else {
                                continue;
                            }
                        }
                    };
                    if let Some(m) = mod_seg {
                        let m_clean = m
                            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        if let Some(fids) =
                            rust_crate_mod_files.get(&(target_crate_prefix.clone(), m_clean))
                        {
                            for &tid in fids {
                                if tid != src_fid {
                                    imported_fids.insert(tid);
                                }
                            }
                        } else if let Some(fids) =
                            rust_crate_mod_files.get(&(target_crate_prefix, "lib".into()))
                        {
                            for &tid in fids {
                                if tid != src_fid {
                                    imported_fids.insert(tid);
                                }
                            }
                        }
                    }
                }
                "python" => {
                    let mod_path = target.trim_start_matches('.').replace('.', "/");
                    for suffix in [".py", "/__init__.py"] {
                        let cand = format!("{mod_path}{suffix}");
                        if let Some(&tid) = path_to_id.get(&cand) {
                            if tid != src_fid {
                                imported_fids.insert(tid);
                            }
                            break;
                        }
                    }
                }
                _ => {}
            }
        }

        for tid in imported_fids {
            *counts.entry(tid).or_insert(0) += 1;
        }
    }

    counts
}

struct RouteEndpointRow {
    file_id: i64,
    symbol_id: Option<i64>,
    role: String,
    method: String,
    path_norm: String,
    raw_path: String,
    handler_name: String,
    handler_qualifier: String,
    line: i64,
}

fn synthesize_route_edges(
    tx: &Transaction<'_>,
    files: &HashMap<i64, FileScopeInfo>,
    symbols: &[SymbolScopeInfo],
    by_name: &HashMap<String, Vec<usize>>,
) -> Result<(), String> {
    let mut endpoints = Vec::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT file_id, symbol_id, role, method, path_norm, raw_path, handler_name, handler_qualifier, line
                 FROM route_endpoints",
            )
            .map_err(|e| format!("读取路由端点失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(RouteEndpointRow {
                    file_id: row.get(0)?,
                    symbol_id: row.get(1)?,
                    role: row.get(2)?,
                    method: row.get(3)?,
                    path_norm: row.get(4)?,
                    raw_path: row.get(5)?,
                    handler_name: row.get(6)?,
                    handler_qualifier: row.get(7)?,
                    line: row.get(8)?,
                })
            })
            .map_err(|e| format!("查询路由端点失败：{e}"))?;
        for row in rows {
            endpoints.push(row.map_err(|e| format!("解析路由端点失败：{e}"))?);
        }
    }

    if endpoints.is_empty() {
        return Ok(());
    }

    // 1. Cross-language HTTP route synthesis (client -> server)
    let mut server_by_path = HashMap::<String, Vec<(String, i64, String)>>::new();
    for ep in endpoints.iter().filter(|e| e.role == "server") {
        let handler_id = resolve_route_handler_symbol(ep, files, symbols, by_name).or(ep.symbol_id);
        if let Some(hid) = handler_id {
            server_by_path
                .entry(ep.path_norm.clone())
                .or_default()
                .push((ep.method.clone(), hid, ep.raw_path.clone()));
        }
    }

    if !server_by_path.is_empty() {
        let mut insert_stmt = tx
            .prepare(
                "INSERT INTO edges(src_file_id, src_symbol_id, dst_name, dst_qualifier, call_style, dst_symbol_id, confidence, kind, line)
                 VALUES (?1, ?2, ?3, ?4, 'route', ?5, 'high', 'route', ?6)",
            )
            .map_err(|e| format!("准备写入跨语言路由边失败：{e}"))?;

        let mut seen = HashSet::<(i64, i64, String)>::new();
        for client in endpoints.iter().filter(|e| e.role == "client") {
            let Some(src_sym_id) = client.symbol_id else {
                continue;
            };
            if let Some(servers) = server_by_path.get(&client.path_norm) {
                for (srv_method, srv_sym_id, srv_raw) in servers {
                    if *srv_sym_id == src_sym_id {
                        continue;
                    }
                    let method_ok = client.method == "ANY"
                        || srv_method == "ANY"
                        || client.method.eq_ignore_ascii_case(srv_method);
                    if !method_ok {
                        continue;
                    }
                    let method_label = if srv_method != "ANY" {
                        srv_method.as_str()
                    } else {
                        client.method.as_str()
                    };
                    if seen.insert((src_sym_id, *srv_sym_id, client.path_norm.clone())) {
                        insert_stmt
                            .execute(params![
                                client.file_id,
                                src_sym_id,
                                srv_raw,
                                method_label,
                                srv_sym_id,
                                client.line
                            ])
                            .map_err(|e| format!("写入跨语言路由边失败：{e}"))?;
                    }
                }
            }
        }
    }

    // 2. Rust enum command dispatch synthesis (dispatch_send -> dispatch_recv handler)
    let mut recv_by_variant = HashMap::<String, Vec<i64>>::new();
    for ep in endpoints.iter().filter(|e| e.role == "dispatch_recv") {
        let handler_id = resolve_route_handler_symbol(ep, files, symbols, by_name).or(ep.symbol_id);
        if let Some(hid) = handler_id {
            let list = recv_by_variant.entry(ep.raw_path.clone()).or_default();
            if !list.contains(&hid) {
                list.push(hid);
            }
        }
    }

    if !recv_by_variant.is_empty() {
        let mut insert_dispatch = tx
            .prepare(
                "INSERT INTO edges(src_file_id, src_symbol_id, dst_name, dst_qualifier, call_style, dst_symbol_id, confidence, kind, line)
                 VALUES (?1, ?2, ?3, 'dispatch', 'dispatch', ?4, 'medium', 'dispatch', ?5)",
            )
            .map_err(|e| format!("准备写入枚举分发边失败：{e}"))?;
        let mut seen_dispatch = HashSet::<(i64, i64, String)>::new();
        for send in endpoints.iter().filter(|e| e.role == "dispatch_send") {
            let Some(src_sym_id) = send.symbol_id else {
                continue;
            };
            if let Some(targets) = recv_by_variant.get(&send.raw_path) {
                for &dst_sym_id in targets {
                    if dst_sym_id == src_sym_id {
                        continue;
                    }
                    if seen_dispatch.insert((src_sym_id, dst_sym_id, send.raw_path.clone())) {
                        insert_dispatch
                            .execute(params![
                                send.file_id,
                                src_sym_id,
                                send.raw_path,
                                dst_sym_id,
                                send.line
                            ])
                            .map_err(|e| format!("写入枚举分发边失败：{e}"))?;
                    }
                }
            }
        }
    }
    Ok(())
}

fn resolve_route_handler_symbol(
    ep: &RouteEndpointRow,
    files: &HashMap<i64, FileScopeInfo>,
    symbols: &[SymbolScopeInfo],
    by_name: &HashMap<String, Vec<usize>>,
) -> Option<i64> {
    if ep.handler_name.is_empty() {
        return None;
    }
    let indices = by_name.get(&ep.handler_name)?;
    let ep_file = files.get(&ep.file_id)?;
    let mut best: Option<(i32, i64)> = None;
    for &idx in indices {
        let sym = &symbols[idx];
        let Some(sym_file) = files.get(&sym.file_id) else {
            continue;
        };
        if !languages_compatible(&ep_file.language, &sym_file.language) {
            continue;
        }
        let mut score = 0i32;
        if sym.file_id == ep.file_id {
            score += 60;
        } else if !ep_file.dir.is_empty() && sym_file.dir == ep_file.dir {
            score += 45;
        } else if sym_file.package_scope == ep_file.package_scope {
            score += 25;
        }
        if !ep.handler_qualifier.is_empty()
            && sym.parent_name.eq_ignore_ascii_case(&ep.handler_qualifier)
        {
            score += 50;
        }
        if matches!(sym.kind.as_str(), "method" | "function") {
            score += 10;
        }
        if score > 0 && best.is_none_or(|(b, _)| score > b) {
            best = Some((score, sym.id));
        }
    }
    best.map(|(_, id)| id)
}

fn compute_symbol_pagerank(tx: &Transaction<'_>) -> Result<(), String> {
    let mut sym_ids = Vec::<i64>::new();
    let mut id_to_idx = HashMap::<i64, usize>::new();
    {
        let mut stmt = tx
            .prepare("SELECT id FROM symbols")
            .map_err(|e| format!("读取符号ID用于PageRank失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(|e| format!("查询符号ID失败：{e}"))?;
        for row in rows {
            let id = row.map_err(|e| format!("解析符号ID失败：{e}"))?;
            id_to_idx.insert(id, sym_ids.len());
            sym_ids.push(id);
        }
    }
    let n = sym_ids.len();
    if n == 0 {
        return Ok(());
    }

    let mut out_adj = vec![Vec::<usize>::new(); n];
    {
        let mut stmt = tx
            .prepare(
                "SELECT src_symbol_id, dst_symbol_id
                 FROM edges
                 WHERE dst_symbol_id IS NOT NULL AND src_symbol_id != dst_symbol_id",
            )
            .map_err(|e| format!("读取解析边用于PageRank失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
            .map_err(|e| format!("查询解析边失败：{e}"))?;
        for row in rows.flatten() {
            if let (Some(&u), Some(&v)) = (id_to_idx.get(&row.0), id_to_idx.get(&row.1)) {
                out_adj[u].push(v);
            }
        }
    }

    let mut rank = vec![1.0f64 / n as f64; n];
    let mut next = vec![0.0f64; n];
    let damping = 0.85f64;
    let base = (1.0 - damping) / n as f64;

    for _ in 0..10 {
        next.fill(base);
        for (u, neighbors) in out_adj.iter().enumerate() {
            if neighbors.is_empty() {
                continue;
            }
            let share = damping * rank[u] / neighbors.len() as f64;
            for &v in neighbors {
                next[v] += share;
            }
        }
        std::mem::swap(&mut rank, &mut next);
    }

    let max_rank = rank.iter().copied().fold(0.0f64, f64::max).max(1e-12);

    let mut upd = tx
        .prepare("UPDATE symbols SET pagerank = ?1 WHERE id = ?2")
        .map_err(|e| format!("准备更新PageRank失败：{e}"))?;
    for (idx, &sym_id) in sym_ids.iter().enumerate() {
        let norm = (rank[idx] / max_rank).clamp(0.0, 1.0);
        if norm > 0.001 {
            upd.execute(params![norm, sym_id])
                .map_err(|e| format!("更新PageRank失败：{e}"))?;
        }
    }
    Ok(())
}

/// Returns true when `parent` is the enclosing module of `child` in Rust/module hierarchy:
/// - `child` is `a/b/respawn/tests.rs` (`dir = "a/b/respawn"`) and `parent` is `a/b/respawn.rs`
///   (`dir = "a/b"`, `module_stem = "respawn"`)
/// - or `parent` is `a/b/respawn/mod.rs` / `a/b/mod.rs` in the immediate parent directory.
fn is_test_file_path(rel_path: &str) -> bool {
    let lower = rel_path.to_lowercase();
    lower.starts_with("tests/")
        || lower.starts_with("test/")
        || lower.contains("/tests/")
        || lower.contains("/__tests__/")
        || lower.ends_with("/tests.rs")
        || lower.ends_with("_tests.rs")
        || lower.ends_with("_test.rs")
        || lower.ends_with("_test.go")
        || lower.ends_with(".test.ts")
        || lower.ends_with(".test.tsx")
        || lower.ends_with(".spec.ts")
        || lower.ends_with(".spec.tsx")
        || lower.ends_with(".test.js")
        || lower.ends_with(".spec.js")
}

fn is_parent_module_of(child: &FileScopeInfo, parent: &FileScopeInfo) -> bool {
    if child.package_scope != parent.package_scope || child.dir.is_empty() {
        return false;
    }
    let expected_child_dir = if parent.dir.is_empty() {
        parent.module_stem.clone()
    } else {
        format!("{}/{}", parent.dir, parent.module_stem)
    };
    if child.dir == expected_child_dir {
        return true;
    }
    // Also handle `dir/mod.rs` or `dir/lib.rs` as parent of `dir/sub.rs`
    if child.dir == parent.dir
        && (parent.rel_path.ends_with("/mod.rs") || parent.rel_path.ends_with("/lib.rs"))
    {
        return true;
    }
    false
}

fn has_super_import(imports: &[(String, String)]) -> bool {
    imports
        .iter()
        .any(|(imp, _)| imp == "super::*" || imp.starts_with("super::"))
}

fn resolve_single_edge(
    edge: &EdgeRow,
    src_file: &FileScopeInfo,
    src_parent: &str,
    imports: &[(String, String)],
    cands: &[&SymbolScopeInfo],
    files: &HashMap<i64, FileScopeInfo>,
    go_modules: &[GoModuleRoot],
) -> Option<(i64, &'static str)> {
    let q = edge.dst_qualifier.as_str();
    let style = edge.call_style.as_str();

    // Case 0a: `implements` edges (trait / interface / base class)
    if edge.kind == "implements" {
        let mut best: Option<(i32, i64, &'static str)> = None;
        for cand in cands {
            if !matches!(cand.kind.as_str(), "trait" | "interface" | "class") {
                continue;
            }
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            let same_file = cand.file_id == edge.src_file_id;
            let same_pkg = cand_file.package_scope == src_file.package_scope;
            let imported = import_mentions_target(imports, src_file, cand_file, cand);
            let score = if same_file {
                120
            } else if imported {
                100
            } else if same_pkg {
                80
            } else {
                50
            };
            let conf = if score >= 80 { "high" } else { "medium" };
            if best.is_none_or(|(b, _, _)| score > b) {
                best = Some((score, cand.id, conf));
            }
        }
        return best.map(|(_, id, conf)| (id, conf));
    }

    // Case 0b: JSX component renders (`<KanbanSurface />`, `<Icons.Check />`)
    if edge.kind == "renders" || style == "jsx" {
        let mut scored: Vec<(i32, i64, &'static str)> = Vec::new();
        for cand in cands {
            if !matches!(
                cand.kind.as_str(),
                "function" | "class" | "const" | "method"
            ) {
                continue;
            }
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            let same_file = cand.file_id == edge.src_file_id;
            let imported = import_mentions_target(imports, src_file, cand_file, cand);
            let same_dir = !src_file.dir.is_empty() && cand_file.dir == src_file.dir;
            let same_pkg = cand_file.package_scope == src_file.package_scope;
            let score = if same_file {
                125
            } else if imported {
                110
            } else if same_dir {
                85
            } else if same_pkg {
                70
            } else {
                50
            };
            let conf = if score >= 100 { "high" } else { "medium" };
            scored.push((score, cand.id, conf));
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        if let Some(&(top, id, conf)) = scored.first() {
            if scored
                .get(1)
                .is_some_and(|&(s2, _, _)| s2 == top && top < 100)
            {
                return None;
            }
            return Some((id, conf));
        }
        return None;
    }

    // Case 0c: Go package-qualified calls (`backtest.Run()`, `store.New()`) and type refs (`store.BacktestRun`)
    if style == "package" && !q.is_empty() {
        let target_rel_dir = go_import_to_rel_dir(q, go_modules);
        let q_pkg_tail = q.rsplit('/').next().unwrap_or(q).to_lowercase();
        let is_type_ref = edge.kind == "uses_type";
        let mut scored: Vec<(i32, i64, &'static str)> = Vec::new();
        for cand in cands {
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            if is_type_ref {
                if !matches!(cand.kind.as_str(), "struct" | "interface" | "type") {
                    continue;
                }
            } else if cand.kind == "method" {
                continue;
            }
            if let Some(ref rel_dir) = target_rel_dir {
                if cand_file.dir.eq_ignore_ascii_case(rel_dir) {
                    let kind_bonus = if is_type_ref {
                        if matches!(cand.kind.as_str(), "struct" | "interface") {
                            10
                        } else {
                            5
                        }
                    } else if cand.kind == "function" {
                        10
                    } else {
                        0
                    };
                    scored.push((120 + kind_bonus, cand.id, "high"));
                }
            } else if !cand_file.package_name.is_empty()
                && cand_file.package_name.eq_ignore_ascii_case(&q_pkg_tail)
            {
                let suffix_match = cand_file.dir.to_lowercase().ends_with(&q_pkg_tail);
                if suffix_match {
                    scored.push((95, cand.id, "high"));
                }
            }
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        if let Some(&(top, id, conf)) = scored.first() {
            if scored
                .get(1)
                .is_some_and(|&(s2, _, _)| s2 == top && top < 100)
            {
                return None;
            }
            return Some((id, conf));
        }
        // External Go stdlib / third-party package call (e.g. `fmt.Sprintf`, `http.ListenAndServe`)
        return None;
    }

    // Case 1: `self.foo()` / `this.foo()` / `Self::foo()` — strictly match enclosing type
    if matches!(q, "self" | "this" | "Self") {
        if src_parent.is_empty() {
            return None;
        }
        let mut best: Option<(i32, i64)> = None;
        for cand in cands {
            if cand.parent_name != src_parent {
                continue;
            }
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            let score = if cand.file_id == edge.src_file_id {
                120
            } else if !src_file.dir.is_empty() && cand_file.dir == src_file.dir {
                110
            } else if cand_file.package_scope == src_file.package_scope {
                100
            } else {
                0
            };
            if score > 0 && best.is_none_or(|(b, _)| score > b) {
                best = Some((score, cand.id));
            }
        }
        return best.map(|(_, id)| (id, "high"));
    }

    // Case 2: Scoped calls (`Type::method()`, `module::func()`, `super::func()`)
    if style == "scoped" && !q.is_empty() {
        if q == "super" {
            let mut scored: Vec<(i32, i64)> = cands
                .iter()
                .filter_map(|cand| {
                    let cand_file = files.get(&cand.file_id)?;
                    if cand_file.package_scope != src_file.package_scope {
                        return None;
                    }
                    let mut s = 60;
                    if is_parent_module_of(src_file, cand_file) {
                        s += 50;
                    } else if src_file.dir.starts_with(&cand_file.dir) {
                        s += 30;
                    }
                    if matches!(cand.kind.as_str(), "function" | "method") {
                        s += 10;
                    }
                    Some((s, cand.id))
                })
                .collect();
            scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            if let Some(&(top_score, id)) = scored.first() {
                if scored
                    .get(1)
                    .is_some_and(|&(s2, _)| s2 == top_score && top_score < 100)
                {
                    return None;
                }
                return Some((id, "high"));
            }
            return None;
        }

        let starts_upper = q.chars().next().is_some_and(char::is_uppercase);
        let q_lower = q.replace('-', "_").to_lowercase();
        let mut scored: Vec<(i32, i64, &'static str)> = Vec::new();
        for cand in cands {
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            let same_file = cand.file_id == edge.src_file_id;
            let same_pkg = cand_file.package_scope == src_file.package_scope;
            let imported = import_mentions_target(imports, src_file, cand_file, cand);
            let is_direct_submodule = is_parent_module_of(cand_file, src_file);

            if starts_upper {
                if !cand.parent_name.eq_ignore_ascii_case(q) {
                    continue;
                }
                let mut score = 80;
                if same_file {
                    score += 40;
                } else if same_pkg || imported {
                    score += 25;
                }
                let conf = if same_file || same_pkg || imported {
                    "high"
                } else {
                    "medium"
                };
                scored.push((score, cand.id, conf));
            } else {
                let mod_match = cand_file.module_stem == q_lower
                    || cand_file.package_ident == q_lower
                    || cand_file
                        .rel_path
                        .to_lowercase()
                        .split('/')
                        .any(|seg| seg.replace('-', "_") == q_lower);
                if !mod_match {
                    continue;
                }
                let mut score = 85;
                if is_direct_submodule {
                    score += 35;
                } else if same_pkg || imported {
                    score += 25;
                }
                if matches!(cand.kind.as_str(), "function" | "method") {
                    score += 10;
                }
                let conf = if is_direct_submodule || same_pkg || imported {
                    "high"
                } else {
                    "medium"
                };
                scored.push((score, cand.id, conf));
            }
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        if let Some(&(top_score, id, conf)) = scored.first() {
            if scored
                .get(1)
                .is_some_and(|&(s2, _, _)| s2 == top_score && top_score < 100)
            {
                return None;
            }
            return Some((id, conf));
        }
        return None;
    }

    // Case 3: Receiver method calls & method-value callbacks (`obj.prepare()`, `a.handleKillSwitch`)
    if style == "method" {
        let is_js_like = matches!(src_file.language.as_str(), "typescript" | "javascript");
        let is_go = src_file.language == "go";
        let common_ext = is_common_external_method(&edge.dst_name);
        let q_is_type = q.chars().next().is_some_and(char::is_uppercase);
        let mut scored: Vec<(i32, i64, &'static str)> = Vec::new();

        for cand in cands {
            if cand.kind != "method" && !(is_js_like && cand.kind == "function" && !q.is_empty()) {
                continue;
            }
            let Some(cand_file) = files.get(&cand.file_id) else {
                continue;
            };
            let same_file = cand.file_id == edge.src_file_id;
            let same_dir = !src_file.dir.is_empty() && cand_file.dir == src_file.dir;
            let same_go_pkg = is_go
                && same_dir
                && !src_file.package_name.is_empty()
                && src_file.package_name == cand_file.package_name;
            let same_pkg = cand_file.package_scope == src_file.package_scope;
            let imported = import_mentions_target(imports, src_file, cand_file, cand);
            let exact_type_match = !q.is_empty() && cand.parent_name.eq_ignore_ascii_case(q);
            let recv_match = exact_type_match
                || receiver_matches_parent(q, &cand.parent_name, &cand.parent_tokens)
                || (is_js_like && !q.is_empty() && cand_file.module_stem == q.to_lowercase());

            // If AST already resolved receiver to an explicit capitalized type (e.g. `Connection`),
            // never bind it to a DIFFERENT type's method!
            if q_is_type && !exact_type_match && !recv_match {
                continue;
            }

            if common_ext
                && !(recv_match && (same_file || same_go_pkg || same_pkg || imported))
                && !same_file
            {
                continue;
            }

            if exact_type_match && (same_file || same_go_pkg || same_pkg || imported) {
                let score = 110
                    + if same_file {
                        20
                    } else if same_go_pkg || same_dir {
                        15
                    } else {
                        8
                    };
                scored.push((score, cand.id, "high"));
            } else if recv_match && (same_file || same_go_pkg || same_pkg || imported) {
                let score = 95
                    + if same_file {
                        20
                    } else if same_dir {
                        12
                    } else {
                        8
                    };
                scored.push((score, cand.id, "high"));
            } else if exact_type_match {
                scored.push((85, cand.id, "high"));
            } else if same_file {
                scored.push((80, cand.id, "medium"));
            } else if recv_match {
                scored.push((70, cand.id, "medium"));
            } else if !common_ext && imported {
                scored.push((65, cand.id, "medium"));
            } else if !common_ext
                && (same_go_pkg || same_pkg)
                && cands.iter().filter(|c| c.kind == "method").count() == 1
            {
                scored.push((55, cand.id, "medium"));
            }
        }

        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        if let Some(&(top_score, id, conf)) = scored.first() {
            if scored.get(1).is_some_and(|&(s2, _, _)| s2 == top_score) {
                if top_score >= 100 {
                    return Some((id, "medium"));
                }
                return None;
            }
            return Some((id, conf));
        }
        return None;
    }

    // Case 4: Free function / constructor calls (`validate_id()`, `renderWidget()`, `prepare()`)
    let mut scored: Vec<(i32, i64, &'static str)> = Vec::new();
    let common_ext = is_common_external_method(&edge.dst_name);
    let super_imported = has_super_import(imports);
    let is_test_submod = src_file.module_stem == "tests"
        || src_file.rel_path.ends_with("/tests.rs")
        || src_file.rel_path.contains("/tests/");
    let fn_cands_count = cands
        .iter()
        .filter(|c| matches!(c.kind.as_str(), "function" | "struct" | "class"))
        .count();

    for cand in cands {
        if cand.kind == "method" && cand.file_id != edge.src_file_id {
            continue;
        }
        let Some(cand_file) = files.get(&cand.file_id) else {
            continue;
        };
        let same_file = cand.file_id == edge.src_file_id;
        let parent_mod = is_parent_module_of(src_file, cand_file);
        let same_dir = !src_file.dir.is_empty() && cand_file.dir == src_file.dir;
        let same_go_pkg = src_file.language == "go"
            && same_dir
            && !src_file.package_name.is_empty()
            && src_file.package_name == cand_file.package_name;
        let same_pkg = cand_file.package_scope == src_file.package_scope;
        let imported = import_mentions_target(imports, src_file, cand_file, cand);
        let kind_bonus = match cand.kind.as_str() {
            "function" => 12,
            "struct" | "class" => 6,
            _ => 0,
        };

        if same_file {
            scored.push((110 + kind_bonus, cand.id, "high"));
        } else if same_go_pkg {
            scored.push((105 + kind_bonus, cand.id, "high"));
        } else if parent_mod && (super_imported || is_test_submod) {
            scored.push((100 + kind_bonus, cand.id, "high"));
        } else if imported {
            scored.push((92 + kind_bonus, cand.id, "high"));
        } else if parent_mod {
            scored.push((82 + kind_bonus, cand.id, "high"));
        } else if same_dir {
            scored.push((70 + kind_bonus, cand.id, "medium"));
        } else if same_pkg && !common_ext {
            scored.push((55 + kind_bonus, cand.id, "medium"));
        } else if fn_cands_count == 1 && !common_ext {
            scored.push((30 + kind_bonus, cand.id, "low"));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    if let Some(&(top_score, id, conf)) = scored.first() {
        if scored
            .get(1)
            .is_some_and(|&(s2, _, _)| s2 == top_score && top_score < 90)
        {
            return None;
        }
        return Some((id, conf));
    }
    None
}

fn slice_line_chunks(
    lines: &[&str],
    start_line: u32,
    end_line: u32,
    chunk_bytes: usize,
    max_chunks: usize,
) -> Vec<String> {
    if lines.is_empty() || max_chunks == 0 {
        return Vec::new();
    }
    let start = start_line.saturating_sub(1) as usize;
    let end = (end_line as usize).min(lines.len());
    if start >= end {
        return Vec::new();
    }
    let mut chunks = Vec::new();
    let mut buf = String::new();
    for line in &lines[start..end] {
        if !buf.is_empty() && buf.len() + 1 + line.len() > chunk_bytes {
            chunks.push(std::mem::take(&mut buf));
            if chunks.len() >= max_chunks {
                return chunks;
            }
        }
        if !buf.is_empty() {
            buf.push('\n');
        }
        if line.len() > chunk_bytes {
            let mut taken = 0usize;
            for ch in line.chars() {
                let len = ch.len_utf8();
                if taken + len > chunk_bytes {
                    break;
                }
                buf.push(ch);
                taken += len;
            }
        } else {
            buf.push_str(line);
        }
    }
    if !buf.is_empty() && chunks.len() < max_chunks {
        chunks.push(buf);
    }
    chunks
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}
