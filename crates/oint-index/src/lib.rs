pub mod ast_parser;
pub mod explore;
pub mod model;
pub mod parser;
pub mod query;
pub mod store;
pub mod tokenize;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

pub use explore::{
    ExploreParams, GrepParams, format_batch_symbols_compact, format_explore_compact,
    format_grep_compact, format_impact_compact, query_batch_symbols, query_explore, query_grep,
    query_impact,
};
pub use model::{
    BatchSymbolEntry, BatchSymbolsResult, CallEdgeView, CallGraphResult, DEFAULT_MAX_FILE_BYTES,
    DirectorySummary, ExploreCodeSlice, ExploreFlowStep, ExploreRelatedSymbol, ExploreResult,
    FileLineRange, HitLine, HubFileSummary, ImpactEntry, ImpactResult, IndexProgress,
    IndexRunReport, IndexSummary, IndexedGrepHit, IndexedGrepResult, LanguageStat,
    MAX_MAX_FILE_BYTES, MIN_MAX_FILE_BYTES, OutlineResult, OutlineSymbol, OverviewResult,
    ProjectIndexConfig, SearchHit, SymbolCandidate, SymbolDetail,
};
pub use query::{
    SearchParams, format_call_graph_compact, format_outline_compact, format_overview_compact,
    format_search_compact, format_symbol_compact, query_call_graph, query_outline,
    query_outline_filtered, query_overview, query_search, query_search_with_root,
    query_symbol_detail, query_symbol_detail_range,
};
pub use store::{count_stale_files, is_schema_current, now_millis, read_summary, run_index};

/// Computes the deterministic per-project SQLite database path under `<data_home>/code-index/`.
pub fn project_db_path(data_home: &Path, project_id: &str) -> Result<PathBuf, String> {
    let clean: String = project_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() || clean.len() != project_id.len() {
        return Err("项目 ID 包含非法字符，无法定位索引文件。".into());
    }
    Ok(data_home.join("code-index").join(format!("{clean}.db")))
}

/// Removes a project's index SQLite database and WAL/SHM sidecar files.
pub fn clear_project_index(db_path: &Path) -> Result<bool, String> {
    let mut removed = false;
    for candidate in [
        db_path.to_path_buf(),
        PathBuf::from(format!("{}-wal", db_path.display())),
        PathBuf::from(format!("{}-shm", db_path.display())),
    ] {
        if candidate.exists() {
            fs::remove_file(&candidate)
                .map_err(|e| format!("无法删除索引文件 {}：{e}", candidate.display()))?;
            removed = true;
        }
    }
    Ok(removed)
}

/// Convenience helper for synchronous indexing (used in tests and CLI tools).
pub fn index_project_sync(
    root: &Path,
    db_path: &Path,
    config: &ProjectIndexConfig,
    full: bool,
    cancel: &AtomicBool,
) -> Result<IndexRunReport, String> {
    run_index(root, db_path, config, full, cancel, |_| {})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "oint-index-test-{label}-{}-{}",
            std::process::id(),
            now_millis()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn same_second_edits_and_cancelled_rebuilds_preserve_the_last_commit() {
        use std::time::{Duration, UNIX_EPOCH};

        let root = temp_dir("fast-edit");
        let db = root.join(".index.db");
        let file = root.join("fast.rs");
        let config = ProjectIndexConfig::default();
        let cancel = AtomicBool::new(false);
        let write = |name: &str, millis: u64| {
            fs::write(&file, format!("fn {name}() {{}}\n")).unwrap();
            fs::File::options()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(1_700_000_000_000 + millis))
                .unwrap();
        };
        write("first", 100);
        index_project_sync(&root, &db, &config, false, &cancel).unwrap();
        write("later", 200);
        assert_eq!(count_stale_files(&root, &db, &config).unwrap(), 1);
        for full in [false, true] {
            cancel.store(false, std::sync::atomic::Ordering::Relaxed);
            let result = run_index(&root, &db, &config, full, &cancel, |p| {
                if p.phase == "linking" {
                    assert_eq!(
                        query_outline(&db, "fast.rs").unwrap().symbols[0].name,
                        "first"
                    );
                    cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            });
            assert!(result.is_err());
            assert_eq!(
                query_outline(&db, "fast.rs").unwrap().symbols[0].name,
                "first"
            );
        }
        cancel.store(false, std::sync::atomic::Ordering::Relaxed);
        let report = index_project_sync(&root, &db, &config, false, &cancel).unwrap();
        assert_eq!(report.indexed_files, 1);
        assert_eq!(
            query_outline(&db, "fast.rs").unwrap().symbols[0].name,
            "later"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn end_to_end_index_incremental_and_queries() {
        let root = temp_dir("e2e-repo");
        let data = temp_dir("e2e-data");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/auth.rs"),
            r#"
/// Validates user session tokens.
pub fn verify_token(raw: &str) -> bool {
    parse_claims(raw).is_some()
}

fn parse_claims(raw: &str) -> Option<String> {
    if raw.is_empty() { None } else { Some(raw.to_owned()) }
}
"#,
        )
        .unwrap();
        fs::write(
            root.join("src/handler.rs"),
            r#"
use crate::auth::verify_token;

pub fn handle_login(token: &str) -> bool {
    verify_token(token)
}
"#,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_1").unwrap();
        let config = ProjectIndexConfig::default();
        let cancel = AtomicBool::new(false);

        let report = index_project_sync(&root, &db, &config, false, &cancel).unwrap();
        assert_eq!(report.total_files, 2);
        assert_eq!(report.indexed_files, 2);
        assert!(report.total_symbols >= 3);
        assert!(report.total_edges >= 2);

        // Incremental run with no changes should skip re-indexing
        let report2 = index_project_sync(&root, &db, &config, false, &cancel).unwrap();
        assert_eq!(report2.indexed_files, 0);
        assert_eq!(report2.unchanged_files, 2);

        // Search by split identifier token
        let hits = query_search(
            &db,
            SearchParams {
                query: "verify token",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].name, "verify_token");

        // Outline
        let outline = query_outline(&db, "src/auth.rs").unwrap();
        assert_eq!(outline.symbols.len(), 2);

        // Read symbol code
        let detail =
            query_symbol_detail(&root, &db, None, Some("verify_token"), None, 4000).unwrap();
        assert!(detail.code.contains("parse_claims(raw)"));

        // Call graph: handle_login -> verify_token -> parse_claims
        let graph = query_call_graph(&db, None, Some("verify_token"), None, "both", 20).unwrap();
        assert!(graph.callers.iter().any(|c| c.name == "handle_login"));
        assert!(graph.callees.iter().any(|c| c.name == "parse_claims"));

        // Delete a file and re-index incrementally
        fs::remove_file(root.join("src/handler.rs")).unwrap();
        let report3 = index_project_sync(&root, &db, &config, false, &cancel).unwrap();
        assert_eq!(report3.removed_files, 1);
        let summary = read_summary(&db).unwrap();
        assert_eq!(summary.total_files, 1);

        // Clear index cleanly
        assert!(clear_project_index(&db).unwrap());
        assert!(!read_summary(&db).unwrap().indexed);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn call_graph_disambiguates_external_prepare_false_positives() {
        let root = temp_dir("cg-disambig");
        let data = temp_dir("cg-disambig-data");
        fs::create_dir_all(root.join("crates/app/src")).unwrap();
        fs::create_dir_all(root.join("crates/db/src")).unwrap();

        fs::write(
            root.join("crates/app/src/workbench.rs"),
            r#"
pub struct Workbench;

impl Workbench {
    pub fn prepare(&self) -> bool {
        true
    }

    pub fn boot(&self) -> bool {
        self.prepare()
    }
}

pub fn start_app(workbench: &Workbench) -> bool {
    workbench.prepare()
}
"#,
        )
        .unwrap();

        // Separate crate calling rusqlite::Connection::prepare — must NOT pollute Workbench::prepare callers
        fs::write(
            root.join("crates/db/src/store.rs"),
            r#"
use rusqlite::Connection;

pub fn query_rows(conn: &Connection) -> usize {
    let _stmt = conn.prepare("SELECT 1");
    1
}

pub fn count_rows(tx: &Connection) -> usize {
    let _stmt = tx.prepare("SELECT COUNT(*) FROM items");
    0
}
"#,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_cg").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        let graph =
            query_call_graph(&db, None, Some("Workbench::prepare"), None, "callers", 20).unwrap();
        let caller_names: Vec<&str> = graph.callers.iter().map(|c| c.name.as_str()).collect();
        assert!(
            caller_names.contains(&"boot"),
            "self.prepare() should match: {caller_names:?}"
        );
        assert!(
            caller_names.contains(&"start_app"),
            "workbench.prepare() should match: {caller_names:?}"
        );
        assert!(
            !caller_names.contains(&"query_rows"),
            "conn.prepare() must not false-positive: {caller_names:?}"
        );
        assert!(
            !caller_names.contains(&"count_rows"),
            "tx.prepare() must not false-positive: {caller_names:?}"
        );
        assert!(graph.callers.iter().all(|c| c.confidence == "high"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn search_normalizes_large_files_and_filters_kind() {
        let root = temp_dir("search-rank");
        let data = temp_dir("search-rank-data");
        fs::create_dir_all(root.join("src/settings")).unwrap();

        // Focused settings component
        fs::write(
            root.join("src/settings/builtin-tools.tsx"),
            r#"
export function BuiltinToolsSettings() {
    const settings = loadToolSettings();
    return settings;
}
"#,
        )
        .unwrap();

        // Giant App.tsx mentioning settings once among hundreds of lines
        let mut big_app =
            String::from("export function AppRoot() {\n  const x = openSettings();\n");
        for i in 0..400 {
            big_app.push_str(&format!("  const line_{i} = {i};\n"));
        }
        big_app.push_str("  return line_0;\n}\n");
        fs::write(root.join("src/App.tsx"), big_app).unwrap();

        // Unrelated file with UpdateStatus
        fs::write(
            root.join("src/updater.ts"),
            r#"
export interface UpdateStatus {
    available: boolean;
    panel: string;
}
"#,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_rank").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        let hits = query_search(
            &db,
            SearchParams {
                query: "builtin tools settings",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].name, "BuiltinToolsSettings");
        assert!(
            !hits.iter().any(|h| h.name == "UpdateStatus"),
            "unrelated UpdateStatus should not pollute settings search: {hits:?}"
        );

        // Comma-separated kind filter
        let iface_only = query_search(
            &db,
            SearchParams {
                query: "UpdateStatus",
                language: None,
                kind: Some("interface,type"),
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(iface_only.len(), 1);
        assert_eq!(iface_only[0].kind, "interface");

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn symbol_and_outline_pagination_report_remaining_lines() {
        let root = temp_dir("paginate");
        let data = temp_dir("paginate-data");
        fs::create_dir_all(root.join("src")).unwrap();

        let mut src = String::new();
        src.push_str("pub fn long_worker() -> usize {\n");
        for i in 1..=60 {
            src.push_str(&format!("    let step_{i:02} = compute_step({i});\n"));
        }
        src.push_str("    step_60\n}\n\n");
        for i in 1..=25 {
            src.push_str(&format!(
                "pub fn helper_func_{i:02}(arg: usize) -> usize {{ arg + {i} }}\n"
            ));
        }
        fs::write(root.join("src/runtime.rs"), src).unwrap();

        let db = project_db_path(&data, "proj_page").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // Symbol truncation preserves closing fence and reports remaining lines + startLine hint
        let part1 =
            query_symbol_detail_range(&root, &db, None, Some("long_worker"), None, None, None, 800)
                .unwrap();
        assert!(part1.truncated);
        assert!(part1.remaining_lines > 0);
        let compact1 = format_symbol_compact(&part1, 800);
        assert!(compact1.contains("```rust"));
        assert!(compact1.contains("lines remaining in this symbol"));
        assert!(compact1.contains("startLine="));

        // Continue reading from next line
        let next_start = part1.shown_end_line + 1;
        let part2 = query_symbol_detail_range(
            &root,
            &db,
            Some(part1.id),
            None,
            None,
            Some(next_start),
            None,
            8000,
        )
        .unwrap();
        assert_eq!(part2.shown_start_line, next_start);
        assert_eq!(part2.remaining_lines, 0);
        assert!(!part2.truncated);
        assert!(part2.code.contains("step_60"));

        // Outline truncation stops cleanly at symbol boundary and reports remaining symbols + lines
        let outline = query_outline(&db, "src/runtime.rs").unwrap();
        assert!(outline.symbols.len() >= 26);
        let outline_text = format_outline_compact(&outline, 700);
        assert!(outline_text.contains("symbols remaining starting at L"));
        assert!(outline_text.contains("lines left of"));

        // Outline range filter continues from later line and omits repeated Imports
        let outline_tail = query_outline_filtered(
            &db,
            "src/runtime.rs",
            Some(70),
            None,
            Some("function"),
            None,
        )
        .unwrap();
        assert!(!outline_tail.symbols.is_empty());
        assert!(outline_tail.paginated);
        assert!(outline_tail.symbols.iter().all(|s| s.end_line >= 70));

        // Explicit limit trims symbol list while recording total_symbols
        let outline_limited =
            query_outline_filtered(&db, "src/runtime.rs", None, None, Some("function"), Some(3))
                .unwrap();
        assert_eq!(outline_limited.symbols.len(), 3);
        assert!(outline_limited.total_symbols > 3);

        // Explicit endLine slice is not marked truncated and closes its code fence cleanly
        let slice = query_symbol_detail_range(
            &root,
            &db,
            Some(part1.id),
            None,
            None,
            Some(5),
            Some(12),
            2000,
        )
        .unwrap();
        assert!(!slice.truncated);
        assert!(slice.remaining_lines > 0);
        let slice_text = format_symbol_compact(&slice, 2000);
        assert!(slice_text.contains("\n```\n"));
        assert!(slice_text.contains("requested slice complete"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn raw_strings_and_multiline_templates_do_not_emit_fake_symbols_or_edges() {
        let root = temp_dir("raw-strings");
        let data = temp_dir("raw-strings-data");
        fs::create_dir_all(root.join("src")).unwrap();

        fs::write(
            root.join("src/fixture.rs"),
            concat!(
                "pub fn real_fn() -> &'static str {\n",
                "    let sample = r#\"\n",
                "use fake_crate::ghost;\n",
                "pub struct FakeStruct;\n",
                "impl FakeStruct {\n",
                "    pub fn prepare(&self) -> bool { true }\n",
                "}\n",
                "pub fn query_rows() { conn.prepare(\"SELECT 1\"); }\n",
                "\"#;\n",
                "    sample\n",
                "}\n"
            ),
        )
        .unwrap();

        fs::write(
            root.join("src/template.ts"),
            concat!(
                "export function renderDoc() {\n",
                "  return `\n",
                "export function fakeTsFn() { return 1; }\n",
                "class FakeTsClass {}\n",
                "`;\n",
                "}\n"
            ),
        )
        .unwrap();

        let db = project_db_path(&data, "proj_raw").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        let rust_outline = query_outline(&db, "src/fixture.rs").unwrap();
        let rust_names: Vec<&str> = rust_outline
            .symbols
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        assert_eq!(rust_names, vec!["real_fn"]);
        assert!(
            rust_outline.imports.is_empty(),
            "imports inside raw string must be ignored: {:?}",
            rust_outline.imports
        );

        let ts_outline = query_outline(&db, "src/template.ts").unwrap();
        let ts_names: Vec<&str> = ts_outline.symbols.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(ts_names, vec!["renderDoc"]);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn module_qualified_call_graph_resolves_respawn_and_avoids_low_ties() {
        let root = temp_dir("mod-cg");
        let data = temp_dir("mod-cg-data");
        fs::create_dir_all(root.join("ext/wb/src/runtime/collaboration/teams/respawn")).unwrap();

        fs::write(
            root.join("ext/wb/src/runtime/capabilities.rs"),
            "pub fn prepare() -> usize { 1 }\n",
        )
        .unwrap();
        fs::write(
            root.join("ext/wb/src/runtime/collaboration/teams/respawn.rs"),
            "pub(super) fn prepare() -> usize { 2 }\n",
        )
        .unwrap();
        fs::write(
            root.join("ext/wb/src/runtime/collaboration/teams/respawn/tests.rs"),
            "use super::*;\n\n#[test]\nfn test_respawn_prepare() {\n    let _ = prepare();\n}\n",
        )
        .unwrap();

        // Long function with > 70 calls before calling `respawn::prepare()`
        let mut teams_src = String::from("mod respawn;\n\npub fn action() -> usize {\n");
        for i in 0..80 {
            teams_src.push_str(&format!("    let v_{i} = helper_{i}();\n"));
        }
        teams_src.push_str("    respawn::prepare()\n}\n");
        fs::write(
            root.join("ext/wb/src/runtime/collaboration/teams.rs"),
            teams_src,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_modcg").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // Module-qualified lookup `respawn::prepare` must work and find BOTH `action` and `test_respawn_prepare`
        let respawn_cg =
            query_call_graph(&db, None, Some("respawn::prepare"), None, "callers", 20).unwrap();
        assert_eq!(
            respawn_cg.target_path,
            "ext/wb/src/runtime/collaboration/teams/respawn.rs"
        );
        let respawn_callers: Vec<&str> =
            respawn_cg.callers.iter().map(|c| c.name.as_str()).collect();
        assert!(
            respawn_callers.contains(&"action"),
            "teams.rs::action calling respawn::prepare must be indexed: {respawn_callers:?}"
        );
        assert!(
            respawn_callers.contains(&"test_respawn_prepare"),
            "respawn/tests.rs calling prepare() via super::* must link to respawn::prepare: {respawn_callers:?}"
        );
        assert!(respawn_cg.callers.iter().all(|c| c.confidence == "high"));

        // `capabilities::prepare` must NOT absorb `respawn/tests.rs` callers
        let cap_cg = query_call_graph(
            &db,
            None,
            Some("capabilities::prepare"),
            None,
            "callers",
            20,
        )
        .unwrap();
        assert_eq!(cap_cg.target_path, "ext/wb/src/runtime/capabilities.rs");
        assert!(
            cap_cg.callers.is_empty(),
            "capabilities::prepare should have no false-positive callers: {:?}",
            cap_cg.callers
        );

        // Bare `prepare` lookup must list the other ambiguous candidate
        let bare_cg = query_call_graph(&db, None, Some("prepare"), None, "callers", 20).unwrap();
        assert!(
            !bare_cg.other_candidates.is_empty(),
            "ambiguous bare name lookup should report other candidates"
        );
        let formatted = format_call_graph_compact(&bare_cg, 4000);
        assert!(formatted.contains("other symbol(s) also match"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn search_supports_cjk_exact_identifiers_and_downranks_tests_and_locales() {
        let root = temp_dir("search-v3");
        let data = temp_dir("search-v3-data");
        fs::create_dir_all(root.join("src/settings")).unwrap();
        fs::create_dir_all(root.join("locales")).unwrap();
        fs::create_dir_all(root.join("crates/cli/src/bridge")).unwrap();
        fs::create_dir_all(root.join("crates/cli/src/permissions")).unwrap();
        fs::create_dir_all(root.join("ext/wb/src")).unwrap();

        fs::write(
            root.join("src/settings/builtin-tools.tsx"),
            "/// 内置工具控制设置面板\nexport function BuiltinToolsSection() {\n  return \"内置工具设置\";\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("locales/settings.json"),
            "{\n  \"settings\": {\n    \"builtinTools\": \"内置工具控制\",\n    \"title\": \"设置\"\n  }\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("crates/cli/src/permissions/install.rs"),
            "#[cfg(test)]\nmod tests {\n    fn claude_settings_allows_builtin_oint_tools_and_wires_hook() {}\n}\n",
        )
        .unwrap();

        // Long function where `"oint_code_index"` appears well past 2,500 chars
        let mut bridge_src = String::from("pub fn definitions_with_backends() -> &'static str {\n");
        for i in 0..90 {
            bridge_src.push_str(&format!(
                "    let _doc_{i} = \"padding description text for other tools number {i:03}\";\n"
            ));
        }
        bridge_src.push_str("    \"oint_code_index\"\n}\n");
        fs::write(root.join("crates/cli/src/bridge/tools.rs"), bridge_src).unwrap();

        // DTO struct matching split sub-tokens `oint`, `code`, `index`
        fs::write(
            root.join("ext/wb/src/code_index_dto.rs"),
            "pub struct CodeIndexStatusView { pub indexed: bool }\n",
        )
        .unwrap();

        let db = project_db_path(&data, "proj_v3").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // 1. Pure Chinese query returns results
        let cjk_hits = query_search(
            &db,
            SearchParams {
                query: "内置工具设置",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(
            !cjk_hits.is_empty(),
            "CJK query should match indexed Chinese comments/strings/locales"
        );
        assert!(
            cjk_hits
                .iter()
                .any(|h| h.path == "src/settings/builtin-tools.tsx"),
            "expected builtin-tools.tsx in CJK hits: {cjk_hits:?}"
        );

        // 2. Exact compound identifier `oint_code_index` finds bridge/tools.rs (past 2500 chars) ahead of DTOs
        let ident_hits = query_search(
            &db,
            SearchParams {
                query: "oint_code_index",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(!ident_hits.is_empty());
        assert_eq!(
            ident_hits[0].path, "crates/cli/src/bridge/tools.rs",
            "exact compound identifier hit should rank #1 ahead of DTOs: {ident_hits:?}"
        );

        // 3. `builtin tools settings` ranks BuiltinToolsSection above test functions
        let settings_hits = query_search(
            &db,
            SearchParams {
                query: "builtin tools settings",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(!settings_hits.is_empty());
        assert_eq!(
            settings_hits[0].path, "src/settings/builtin-tools.tsx",
            "production settings component should outrank unit tests: {settings_hits:?}"
        );

        // 4. `settings` query ranks source code above locales/settings.json
        let bare_settings = query_search(
            &db,
            SearchParams {
                query: "settings",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert!(!bare_settings.is_empty());
        assert_ne!(
            bare_settings[0].path, "locales/settings.json",
            "locale JSON key should be down-ranked below source code: {bare_settings:?}"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v4_go_ts_cross_language_routes_callbacks_renders_submodules_and_explore() {
        let root = temp_dir("v4-fullstack");
        let data = temp_dir("v4-fullstack-data");

        fs::create_dir_all(root.join("internal/store")).unwrap();
        fs::create_dir_all(root.join("internal/server")).unwrap();
        fs::create_dir_all(root.join("web/src/api")).unwrap();
        fs::create_dir_all(root.join("web/src/components")).unwrap();
        fs::create_dir_all(root.join("third_party/subrepo")).unwrap();
        fs::create_dir_all(root.join("nested_repo/.git")).unwrap();

        // Submodule and nested git repo that MUST be pruned
        fs::write(
            root.join(".gitmodules"),
            "[submodule \"sub\"]\n\tpath = third_party/subrepo\n\turl = https://example.com/sub.git\n",
        )
        .unwrap();
        fs::write(
            root.join("third_party/subrepo/noise.go"),
            "package noise\nfunc SetKillSwitch() {}\n",
        )
        .unwrap();
        fs::write(
            root.join("nested_repo/ignored.ts"),
            "export function SetKillSwitch() {}\n",
        )
        .unwrap();

        fs::write(
            root.join("go.mod"),
            "module github.com/example/aiok\n\ngo 1.23\n",
        )
        .unwrap();

        fs::write(
            root.join("internal/store/sqlite.go"),
            r#"package store

type Store struct{}

func NewStore() *Store {
	return &Store{}
}

func (s *Store) SetKillSwitch(enabled bool) error {
	return nil
}
"#,
        )
        .unwrap();

        fs::write(
            root.join("internal/server/api.go"),
            r#"package server

import (
	"net/http"
	"github.com/example/aiok/internal/store"
)

type API struct {
	store *store.Store
}

func NewAPI() *API {
	return &API{store: store.NewStore()}
}

func (a *API) registerRoutes(r *Router) {
	authed := r.Group("/api/v1")
	authed.POST("/kill-switch", a.handleSetKillSwitch)
}

func (a *API) handleSetKillSwitch(w http.ResponseWriter, r *http.Request) {
	_ = a.store.SetKillSwitch(true)
}
"#,
        )
        .unwrap();

        fs::write(
            root.join("web/src/api/client.ts"),
            r#"export const api = {
  setKillSwitch: (enabled: boolean): Promise<Array<{ ok: boolean }>> => {
    return fetch('/api/v1/kill-switch', { method: 'POST', body: JSON.stringify({ enabled }) }) as any;
  },
};
"#,
        )
        .unwrap();

        fs::write(
            root.join("web/src/components/KillSwitchModal.tsx"),
            r#"export function KillSwitchModal({ open }: { open: boolean }) {
  return open ? <div>Confirm Kill Switch</div> : null;
}
"#,
        )
        .unwrap();

        fs::write(
            root.join("web/src/components/RiskBanner.tsx"),
            r#"import { api } from '../api/client';
import { KillSwitchModal } from './KillSwitchModal';

export function RiskBanner() {
  const trigger = () => api.setKillSwitch(true);
  return (
    <div>
      <button onClick={trigger}>Halt</button>
      <KillSwitchModal open={true} />
    </div>
  );
}
"#,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_v4_full").unwrap();
        let cancel = AtomicBool::new(false);
        let report =
            index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();
        assert!(report.resolved_edges > 0);
        assert!(report.resolved_edges <= report.total_edges);

        // Verify submodule & nested .git repo were completely pruned
        let overview = query_overview(&db, 20, 20).unwrap();
        assert_eq!(overview.resolved_edges, report.resolved_edges);
        assert_eq!(overview.total_edges, report.total_edges);
        assert!(
            !overview
                .key_files
                .iter()
                .any(|f| f.path.contains("third_party") || f.path.contains("nested_repo")),
            "submodules and nested git repos must be excluded: {:?}",
            overview.key_files
        );

        // 1. Go struct-field resolution: a.store.SetKillSwitch() -> Store::SetKillSwitch
        let store_cg =
            query_call_graph(&db, None, Some("Store.SetKillSwitch"), None, "callers", 20).unwrap();
        assert!(
            store_cg
                .callers
                .iter()
                .any(|c| c.qualified_name == "API::handleSetKillSwitch"),
            "Go a.store.SetKillSwitch should resolve to Store::SetKillSwitch: {:?}",
            store_cg.callers
        );

        // 2. Go route callback + cross-language TS->Go HTTP route synthesis!
        let handler_cg =
            query_call_graph(&db, None, Some("API.handleSetKillSwitch"), None, "both", 20).unwrap();
        assert!(
            handler_cg
                .callers
                .iter()
                .any(|c| c.qualified_name == "API::registerRoutes" && c.relation == "callback"),
            "Go route registration callback should link registerRoutes -> handleSetKillSwitch: {:?}",
            handler_cg.callers
        );
        assert!(
            handler_cg
                .callers
                .iter()
                .any(|c| c.qualified_name == "api.setKillSwitch" && c.relation == "route"),
            "Cross-language HTTP route should link TS api.setKillSwitch -> Go API::handleSetKillSwitch: {:?}",
            handler_cg.callers
        );

        // 3. JSX renders edge: RiskBanner -> KillSwitchModal
        let risk_cg = query_call_graph(&db, None, Some("RiskBanner"), None, "callees", 20).unwrap();
        assert!(
            risk_cg
                .callees
                .iter()
                .any(|c| c.name == "KillSwitchModal" && c.relation == "renders"),
            "JSX component usage should create renders edge: {:?}",
            risk_cg.callees
        );

        // 4. TS object-literal signature did not truncate at `Array<{`
        let client_outline = query_outline(&db, "web/src/api/client.ts").unwrap();
        let set_ks = client_outline
            .symbols
            .iter()
            .find(|s| s.qualified_name == "api.setKillSwitch")
            .expect("api.setKillSwitch must be extracted from object literal namespace");
        assert!(
            set_ks.signature.contains("Promise<Array<{ ok: boolean }>>"),
            "TS signature must preserve inline generic object types: {}",
            set_ks.signature
        );

        // 5. One-shot `explore` returns cross-language flow graph + verbatim Go & TS slices
        let exp = query_explore(
            &root,
            &db,
            ExploreParams {
                query: "kill-switch",
                symbol_id: None,
                name: None,
                language: None,
                kind: None,
                path_prefix: None,
                depth: 2,
                max_chars: 14_000,
            },
        )
        .unwrap();
        assert!(
            !exp.flow_steps.is_empty(),
            "explore should discover cross-language flow steps"
        );
        assert!(
            exp.flow_steps.iter().any(|s| s.relation == "route"),
            "explore flow should include cross-language route edge: {:?}",
            exp.flow_steps
        );
        assert!(
            exp.slices.iter().any(|s| s.path.ends_with(".go"))
                && exp
                    .slices
                    .iter()
                    .any(|s| s.path.ends_with(".ts") || s.path.ends_with(".tsx")),
            "explore slices should span both backend Go and frontend TS: {:?}",
            exp.slices.iter().map(|s| &s.path).collect::<Vec<_>>()
        );

        // 6. Multi-hop `impact` from Go Store.SetKillSwitch reaches TS frontend!
        let impact = query_impact(&db, None, Some("Store.SetKillSwitch"), None, 3, 40).unwrap();
        let impacted_names: Vec<&str> = impact
            .confirmed
            .iter()
            .map(|e| e.qualified_name.as_str())
            .collect();
        assert!(
            impacted_names.contains(&"API::handleSetKillSwitch")
                && impacted_names.contains(&"api.setKillSwitch")
                && impacted_names.contains(&"RiskBanner"),
            "3-hop impact from Go store should reach React RiskBanner: {impacted_names:?}"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v4_grep_batch_symbols_json_keys_and_search_hit_lines() {
        let root = temp_dir("v4-grep-batch");
        let data = temp_dir("v4-grep-batch-data");
        fs::create_dir_all(root.join("locales")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();

        fs::write(
            root.join("locales/approval.json"),
            r#"{
  "approval": {
    "title": {
      "zh-CN": "工具执行审批",
      "en": "Tool Execution Approval"
    }
  }
}
"#,
        )
        .unwrap();

        fs::write(
            root.join("src/policy.rs"),
            r#"pub fn check_approval(tool: &str) -> bool {
    let label = "approval.title.zh-CN";
    tool == "oint_code_index" && !label.is_empty()
}

pub fn enforce_policy(tool: &str) -> bool {
    check_approval(tool)
}
"#,
        )
        .unwrap();

        let db = project_db_path(&data, "proj_v4_gb").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // Nested JSON keys indexed with exact line numbers
        let json_outline = query_outline(&db, "locales/approval.json").unwrap();
        assert!(
            json_outline
                .symbols
                .iter()
                .any(|s| s.qualified_name == "approval.title.zh-CN"),
            "nested JSON key path should be indexed: {:?}",
            json_outline.symbols
        );

        // Search with root populates exact hit_lines
        let hits = query_search_with_root(
            Some(&root),
            &db,
            SearchParams {
                query: "oint_code_index",
                language: None,
                kind: None,
                path_prefix: None,
                limit: 5,
            },
        )
        .unwrap();
        assert!(!hits.is_empty());
        assert!(
            hits[0]
                .hit_lines
                .iter()
                .any(|hl| hl.line == 3 && hl.text.contains("oint_code_index")),
            "search with root should populate exact hit_lines: {:?}",
            hits[0].hit_lines
        );

        // AST-attributed indexed grep attaches enclosing symbol + caller count
        let grep = query_grep(
            &root,
            &db,
            GrepParams {
                pattern: "approval.title.zh-CN",
                is_regex: false,
                case_sensitive: false,
                language: None,
                path_prefix: None,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(grep.hits.len(), 1);
        assert_eq!(grep.hits[0].symbol_name, "check_approval");
        assert_eq!(grep.hits[0].caller_count, 1);

        // batch_symbols fetches symbols + file ranges in 1 call
        let batch = query_batch_symbols(
            &root,
            &db,
            &[],
            &["check_approval".into(), "enforce_policy".into()],
            &[FileLineRange {
                path: "locales/approval.json".into(),
                start_line: Some(1),
                end_line: Some(8),
                around_line: None,
                radius: None,
            }],
            8_000,
        )
        .unwrap();
        assert_eq!(batch.returned, 3);
        let formatted = format_batch_symbols_compact(&batch);
        assert!(formatted.contains("check_approval"));
        assert!(formatted.contains("enforce_policy"));
        assert!(formatted.contains("工具执行审批"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v5_grep_removes_per_file_cap_and_reports_totals() {
        let root = temp_dir("v5-grep");
        let data = temp_dir("v5-grep-data");
        fs::create_dir_all(root.join("src")).unwrap();

        let mut big = String::from("pub fn dispatch_all() {\n");
        for i in 0..12 {
            big.push_str(&format!("    let _x{i} = \"needle_token_{i}\";\n"));
        }
        big.push_str("}\n");
        fs::write(root.join("src/many.rs"), &big).unwrap();
        fs::write(
            root.join("src/other.rs"),
            "pub fn other_fn() {\n    let _a = \"needle_token_a\";\n    let _b = \"needle_token_b\";\n}\n",
        )
        .unwrap();

        let db = project_db_path(&data, "v5_grep").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // Single file with 12 matches and limit 20 must return ALL 12 (no old 6-per-file cap)
        let grep_single = query_grep(
            &root,
            &db,
            GrepParams {
                pattern: "needle_token",
                is_regex: false,
                case_sensitive: false,
                language: None,
                path_prefix: Some("src/many.rs"),
                limit: 20,
            },
        )
        .unwrap();
        assert_eq!(grep_single.total_matches, 12);
        assert_eq!(grep_single.hits.len(), 12);
        assert_eq!(grep_single.per_file_totals.get("src/many.rs"), Some(&12));

        // When total (14) > limit (8), water-filling keeps all 2 from other.rs and 6 from many.rs
        // while compact format explicitly announces the 6 hidden matches in many.rs
        let grep_capped = query_grep(
            &root,
            &db,
            GrepParams {
                pattern: "needle_token",
                is_regex: false,
                case_sensitive: false,
                language: None,
                path_prefix: None,
                limit: 8,
            },
        )
        .unwrap();
        assert_eq!(grep_capped.total_matches, 14);
        assert_eq!(grep_capped.hits.len(), 8);
        assert_eq!(grep_capped.per_file_totals.get("src/many.rs"), Some(&12));
        assert_eq!(grep_capped.per_file_totals.get("src/other.rs"), Some(&2));
        let rendered = format_grep_compact(&grep_capped, 4_000);
        assert!(
            rendered.contains("src/many.rs [rust] (12 matches)"),
            "missing total count:\n{rendered}"
        );
        assert!(
            rendered.contains("+6 more matches in this file"),
            "missing hidden-match hint:\n{rendered}"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v5_batch_symbols_water_filling_and_case_sensitive_disambiguation() {
        let root = temp_dir("v5-batch");
        let data = temp_dir("v5-batch-data");
        fs::create_dir_all(root.join("src")).unwrap();

        let mut long_fn = String::from("pub fn long_worker() -> usize {\n    let mut total = 0;\n");
        for i in 0..90 {
            long_fn.push_str(&format!("    total += {i};\n"));
        }
        long_fn.push_str("    total\n}\n");

        fs::write(
            root.join("src/types.rs"),
            format!(
                "pub struct Provider {{ pub id: u32 }}\n\npub fn provider() -> u32 {{ 1 }}\n\npub fn tiny_helper() -> u32 {{ 42 }}\n\n{long_fn}"
            ),
        )
        .unwrap();

        let db = project_db_path(&data, "v5_batch").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        let batch = query_batch_symbols(
            &root,
            &db,
            &[],
            &[
                "Provider".into(),
                "tiny_helper".into(),
                "long_worker".into(),
            ],
            &[],
            5_000,
        )
        .unwrap();
        assert_eq!(batch.returned, 3);
        // Exact case-sensitive match must pick `struct Provider` over `fn provider`
        assert_eq!(batch.entries[0].kind, "struct");
        assert_eq!(batch.entries[0].qualified_name, "Provider");
        assert!(
            batch.entries[0]
                .other_candidates
                .iter()
                .any(|c| c.name == "provider"),
            "expected case-insensitive sibling in other_candidates: {:?}",
            batch.entries[0].other_candidates
        );
        // Water-filling lets tiny items use only what they need so long_worker gets the bulk of 5_000 chars
        assert!(
            !batch.entries[2].truncated,
            "long_worker should fit intact via water-filling"
        );
        let rendered = format_batch_symbols_compact(&batch);
        assert!(
            rendered.contains("Disambiguation: other matches exist"),
            "missing disambiguation hint:\n{rendered}"
        );
        assert!(
            rendered.contains("loc)"),
            "missing true line-count header:\n{rendered}"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v5_multiline_call_sites_macro_calls_and_verified_impact_dependents() {
        let root = temp_dir("v5-calls-impact");
        let data = temp_dir("v5-calls-impact-data");
        fs::create_dir_all(root.join("crates/alpha/src")).unwrap();
        fs::create_dir_all(root.join("crates/beta/src")).unwrap();
        fs::create_dir_all(root.join("web/src")).unwrap();

        fs::write(
            root.join("crates/alpha/src/core.rs"),
            "pub fn target_op(v: i32) -> i32 {\n    v + 1\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("crates/alpha/src/caller.rs"),
            concat!(
                "use crate::core::target_op;\n\n",
                "pub fn multi_caller() -> i32 {\n",
                "    let a = target_op(1);\n",
                "    assert_eq!(target_op(2), 3);\n",
                "    a + target_op(3)\n",
                "}\n",
            ),
        )
        .unwrap();
        // Same-crate module import without direct call (legitimate potential dependent)
        fs::write(
            root.join("crates/alpha/src/importer.rs"),
            "use crate::core::target_op;\npub fn reexport_note() -> &'static str { \"ok\" }\n",
        )
        .unwrap();
        // Unrelated TS file importing a different file whose name contains "core" (must NOT match Rust core.rs)
        fs::write(
            root.join("web/src/app.ts"),
            "import { core } from './ui/core';\nexport const label = core;\n",
        )
        .unwrap();
        // Unrelated Rust crate importing `other::core` (must NOT match alpha/src/core.rs)
        fs::write(
            root.join("crates/beta/src/main.rs"),
            "use other_crate::core::something;\npub fn main() {}\n",
        )
        .unwrap();

        let db = project_db_path(&data, "v5_calls_impact").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        let cg = query_call_graph(&db, None, Some("target_op"), None, "callers", 10).unwrap();
        let mc = cg
            .callers
            .iter()
            .find(|c| c.name == "multi_caller")
            .expect("multi_caller should be in callers");
        assert_eq!(
            mc.lines,
            vec![4, 5, 6],
            "expected all 3 call lines including assert_eq! macro call: {:?}",
            mc.lines
        );
        let cg_text = format_call_graph_compact(&cg, 2_000);
        assert!(
            cg_text.contains("L4, L5, L6"),
            "expected formatted multi-line list:\n{cg_text}"
        );

        let impact = query_impact(&db, None, Some("target_op"), None, 2, 15).unwrap();
        let mc_imp = impact
            .confirmed
            .iter()
            .find(|e| e.qualified_name == "multi_caller")
            .expect("multi_caller should be in confirmed callers");
        assert_eq!(mc_imp.lines, vec![4, 5, 6]);
        assert!(
            impact
                .potential_files
                .iter()
                .any(|p| p == "crates/alpha/src/importer.rs"),
            "same-crate importer should be included: {:?}",
            impact.potential_files
        );
        assert!(
            !impact.potential_files.iter().any(|p| p == "web/src/app.ts"),
            "cross-language TS file must not appear as Rust import dependent: {:?}",
            impact.potential_files
        );
        assert!(
            !impact
                .potential_files
                .iter()
                .any(|p| p == "crates/beta/src/main.rs"),
            "unrelated crate importing generic `core` must not appear: {:?}",
            impact.potential_files
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v5_ts_const_vs_variable_overview_importers_and_excluded_dirs() {
        let root = temp_dir("v5-overview");
        let data = temp_dir("v5-overview-data");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("vendor_sub")).unwrap();
        // Fake git submodule marker
        fs::write(
            root.join("vendor_sub/.git"),
            "gitdir: ../.git/modules/vendor_sub\n",
        )
        .unwrap();
        fs::write(root.join("vendor_sub/ignored.ts"), "export const x = 1;\n").unwrap();
        fs::write(
            root.join("node_modules/pkg/index.js"),
            "module.exports = 1;\n",
        )
        .unwrap();

        fs::write(
            root.join("src/shared.ts"),
            "export const API_URL = 'https://example.test';\nexport let mutableCounter = 0;\n",
        )
        .unwrap();
        fs::write(
            root.join("src/a.ts"),
            "import { API_URL } from './shared';\nimport { mutableCounter } from './shared';\nexport const a = API_URL + mutableCounter;\n",
        )
        .unwrap();
        fs::write(
            root.join("src/b.ts"),
            "import { API_URL } from './shared';\nexport const b = API_URL;\n",
        )
        .unwrap();

        let db = project_db_path(&data, "v5_overview").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // TS `const` vs `let` kinds + deduplicated imports
        let shared_outline = query_outline(&db, "src/shared.ts").unwrap();
        assert!(
            shared_outline
                .symbols
                .iter()
                .any(|s| s.name == "API_URL" && s.kind == "const")
        );
        assert!(
            shared_outline
                .symbols
                .iter()
                .any(|s| s.name == "mutableCounter" && s.kind == "variable")
        );

        let a_outline = query_outline(&db, "src/a.ts").unwrap();
        assert_eq!(
            a_outline.imports,
            vec!["./shared".to_string()],
            "imports should be deduplicated"
        );

        // Overview surfaces importer_count + excluded_dirs + excluded_submodules
        let ov = query_overview(&db, 10, 10).unwrap();
        assert!(
            ov.excluded_dirs.contains(&"node_modules".to_string()),
            "excluded_dirs: {:?}",
            ov.excluded_dirs
        );
        assert!(
            ov.excluded_submodules.contains(&"vendor_sub".to_string()),
            "excluded_submodules: {:?}",
            ov.excluded_submodules
        );
        let shared_hub = ov
            .key_files
            .iter()
            .find(|f| f.path == "src/shared.ts")
            .expect("src/shared.ts should appear in key_files");
        assert_eq!(shared_hub.importer_count, 2);
        let ov_text = format_overview_compact(&ov, 2_500);
        assert!(
            ov_text.contains("Excluded (pruned):"),
            "missing excluded summary:\n{ov_text}"
        );
        assert!(
            ov_text.contains("2 importers"),
            "missing importer count:\n{ov_text}"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v5_explore_doc_to_code_pivot_ffi_and_rust_dispatch_edges() {
        let root = temp_dir("v5-explore-cross");
        let data = temp_dir("v5-explore-cross-data");
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("locales")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("crates/backend/src")).unwrap();

        // Markdown docs must NOT be indexed (pure code index)
        fs::write(
            root.join("docs/guide.md"),
            "# Kill Switch Guide\n\nTrigger `toggleKillSwitch` to pause execution.\n",
        )
        .unwrap();
        // Config/locale JSON files remain indexed and pivot into code
        fs::write(
            root.join("locales/control.json"),
            "{\"killSwitchGuide\": \"Kill Switch Guide pause execution via toggleKillSwitch\"}\n",
        )
        .unwrap();
        fs::write(
            root.join("src/client.ts"),
            "export function triggerPause(wb: any) {\n  return wb.toggleKillSwitch();\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("crates/backend/src/lib.rs"),
            concat!(
                "pub enum ControlCmd { ToggleKillSwitch }\n\n",
                "pub fn toggle_kill_switch() {\n",
                "    send_cmd(ControlCmd::ToggleKillSwitch);\n",
                "}\n\n",
                "fn send_cmd(_c: ControlCmd) {}\n\n",
                "pub fn handle_control_cmd(cmd: ControlCmd) {\n",
                "    match cmd {\n",
                "        ControlCmd::ToggleKillSwitch => apply_pause(),\n",
                "    }\n",
                "}\n\n",
                "fn apply_pause() {}\n",
            ),
        )
        .unwrap();

        let db = project_db_path(&data, "v5_explore_cross").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // Markdown files must not be indexed
        let ov_check = query_overview(&db, 10, 10).unwrap();
        assert!(
            !ov_check.languages.iter().any(|l| l.language == "markdown"),
            "markdown files should not be indexed: {:?}",
            ov_check.languages
        );
        assert!(query_outline(&db, "docs/guide.md").is_err());

        // TS -> Rust FFI edge
        let cg_ffi =
            query_call_graph(&db, None, Some("toggle_kill_switch"), None, "callers", 10).unwrap();
        assert!(
            cg_ffi
                .callers
                .iter()
                .any(|c| c.name == "triggerPause" && c.relation == "ffi"),
            "expected TS->Rust ffi edge from triggerPause: {:?}",
            cg_ffi.callers
        );

        // Rust enum dispatch edge from toggle_kill_switch -> apply_pause (resolved arm handler)
        let cg_disp =
            query_call_graph(&db, None, Some("toggle_kill_switch"), None, "callees", 10).unwrap();
        assert!(
            cg_disp
                .callees
                .iter()
                .any(|c| c.name == "apply_pause" && c.relation == "dispatch"),
            "expected Rust enum dispatch edge to apply_pause: {:?}",
            cg_disp.callees
        );

        // Explore with prose query matching doc should pivot to code symbols (`toggle_kill_switch` / `triggerPause`)
        let exp = query_explore(
            &root,
            &db,
            ExploreParams {
                query: "Kill Switch Guide pause execution",
                symbol_id: None,
                name: None,
                language: None,
                kind: None,
                path_prefix: None,
                depth: 1,
                max_chars: 4_500,
            },
        )
        .unwrap();
        assert!(
            exp.slices
                .iter()
                .any(|s| s.path.ends_with(".rs") || s.path.ends_with(".ts")),
            "expected doc-to-code 2nd-hop pivot to pull in code slices: {:?}",
            exp.slices
                .iter()
                .map(|s| (&s.path, &s.qualified_name))
                .collect::<Vec<_>>()
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn v6_ffi_disambig_large_ts_closure_go_uses_type_and_overview_balance() {
        let root = temp_dir("v6-code-index");
        let data = temp_dir("v6-code-index-data");
        fs::create_dir_all(root.join("src/workspace")).unwrap();
        fs::create_dir_all(root.join("ext/my-bridge/src")).unwrap();
        fs::create_dir_all(root.join("crates/core/src")).unwrap();
        fs::create_dir_all(root.join("server/internal/store")).unwrap();
        fs::create_dir_all(root.join("server/internal/service")).unwrap();
        fs::create_dir_all(root.join("web/src/components/ui")).unwrap();
        fs::create_dir_all(root.join("web/src/pages")).unwrap();

        // Markdown must be skipped completely
        fs::write(
            root.join("README.md"),
            "# Ignored Readme\n\nfunc fake() {}\n",
        )
        .unwrap();

        // Large TS closure with >450 repeated signal() calls before calling deleteKanbanBoard()
        let mut big_ts = String::from(
            "import { Workbench } from '../../ext/my-bridge';\n\
             export function createWorkspace(wb: Workbench) {\n",
        );
        for i in 0..450 {
            big_ts.push_str(&format!("  const s{i} = signal({i});\n"));
        }
        big_ts.push_str(
            "  const deleteBoard = (id: string) => wb.deleteKanbanBoard(id);\n\
               return { deleteBoard };\n\
             }\n\
             function signal<T>(v: T): T { return v; }\n",
        );
        fs::write(root.join("src/workspace/controller.ts"), &big_ts).unwrap();

        // Duplicate Rust target name across bridge crate (`ext/`) and core crate (`crates/`)
        fs::write(
            root.join("ext/my-bridge/src/lib.rs"),
            "pub struct Workbench;\nimpl Workbench {\n  pub fn delete_kanban_board(&self, _id: &str) {}\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("crates/core/src/kanban.rs"),
            "pub struct Workbench;\nimpl Workbench {\n  pub fn delete_kanban_board(&self, _id: &str) {}\n}\n",
        )
        .unwrap();

        // Go module with store.Account referenced purely as a qualified type (no function calls)
        fs::write(
            root.join("server/go.mod"),
            "module example.com/app\n\ngo 1.22\n",
        )
        .unwrap();
        fs::write(
            root.join("server/internal/store/models.go"),
            "package store\n\ntype Account struct {\n\tID string\n\tName string\n}\n",
        )
        .unwrap();
        for idx in 0..3 {
            fs::write(
                root.join(format!("server/internal/service/svc{idx}.go")),
                format!(
                    "package service\n\nimport \"example.com/app/internal/store\"\n\ntype Runner{idx} struct {{\n\tAcct *store.Account\n}}\n\nfunc Run{idx}(a *store.Account) *store.Account {{\n\treturn &store.Account{{ID: a.ID}}\n}}\n"
                ),
            )
            .unwrap();
        }

        // 4 UI primitives each imported by 4 pages to test the /components/ui/ cap (max 2 slots)
        for name in ["button", "badge", "card", "dialog"] {
            fs::write(
                root.join(format!("web/src/components/ui/{name}.tsx")),
                format!("export function Ui{name}() {{ return null; }}\n"),
            )
            .unwrap();
        }
        for p in 0..4 {
            fs::write(
                root.join(format!("web/src/pages/page{p}.tsx")),
                "import { Uibutton } from '@/components/ui/button';\n\
                 import { Uibadge } from '@/components/ui/badge';\n\
                 import { Uicard } from '@/components/ui/card';\n\
                 import { Uidialog } from '@/components/ui/dialog';\n\
                 export function Page() { return [Uibutton(), Uibadge(), Uicard(), Uidialog()]; }\n",
            )
            .unwrap();
        }

        let db = project_db_path(&data, "v6_test").unwrap();
        let cancel = AtomicBool::new(false);
        index_project_sync(&root, &db, &ProjectIndexConfig::default(), true, &cancel).unwrap();

        // 1. Markdown excluded
        let ov = query_overview(&db, 10, 6).unwrap();
        assert!(!ov.languages.iter().any(|l| l.language == "markdown"));
        assert!(query_outline(&db, "README.md").is_err());

        // 2. Large TS closure retained deleteKanbanBoard AND FFI disambiguated to ext/my-bridge/src/lib.rs
        let cg_bridge = query_call_graph(
            &db,
            None,
            Some("Workbench::delete_kanban_board"),
            Some("ext/my-bridge/src/lib.rs"),
            "callers",
            10,
        )
        .unwrap();
        assert!(
            cg_bridge
                .callers
                .iter()
                .any(|c| c.name == "createWorkspace" && c.relation == "ffi"),
            "expected createWorkspace -> ext/my-bridge Workbench::delete_kanban_board ffi edge: {:?}",
            cg_bridge.callers
        );

        // 3. Go qualified_type uses_type edges resolve to store.Account
        let cg_acct = query_call_graph(
            &db,
            None,
            Some("Account"),
            Some("server/internal/store/models.go"),
            "callers",
            10,
        )
        .unwrap();
        assert!(
            cg_acct.callers.iter().any(|c| c.relation == "uses_type"),
            "expected Go uses_type callers on store.Account: {:?}",
            cg_acct.callers
        );

        // 4. Overview Key Files caps /components/ui/ to at most 2 slots and includes models.go
        let ui_slots = ov
            .key_files
            .iter()
            .filter(|f| f.path.contains("/components/ui/"))
            .count();
        assert!(
            ui_slots <= 2,
            "expected at most 2 /components/ui/ key files, got {ui_slots}: {:?}",
            ov.key_files
        );
        assert!(
            ov.key_files
                .iter()
                .any(|f| f.path == "server/internal/store/models.go"),
            "expected models.go in overview key_files: {:?}",
            ov.key_files
        );

        // 5. Explicit truncation warning text in batch_symbols
        let batch =
            query_batch_symbols(&root, &db, &[], &["createWorkspace".to_string()], &[], 900)
                .unwrap();
        let batch_txt = format_batch_symbols_compact(&batch);
        assert!(
            batch_txt.contains("do NOT treat L") && batch_txt.contains("as block end"),
            "expected explicit end-line truncation warning:\n{batch_txt}"
        );

        // 6. Compact grep fits many hits under a tight maxChars without crashing or blowing budget
        let grep = query_grep(
            &root,
            &db,
            GrepParams {
                pattern: "signal(",
                is_regex: false,
                case_sensitive: true,
                language: None,
                path_prefix: None,
                limit: 60,
            },
        )
        .unwrap();
        let grep_txt = format_grep_compact(&grep, 3_200);
        assert!(grep_txt.chars().count() <= 3_400);
        assert!(grep_txt.contains("60 shown") || grep_txt.contains("total matches"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    #[ignore = "indexes the real repository for manual benchmark verification"]
    fn real_repo_benchmark_smoke() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let data = temp_dir("real-repo-smoke");
        let db = project_db_path(&data, "oint_real").unwrap();
        let cancel = AtomicBool::new(false);
        let summary = index_project_sync(
            &repo_root,
            &db,
            &ProjectIndexConfig::default(),
            true,
            &cancel,
        )
        .unwrap();
        eprintln!(
            "=== OINT SUMMARY: files={} symbols={} resolved_edges={}/{} ({:.1}%) duration={}ms ===",
            summary.total_files,
            summary.total_symbols,
            summary.resolved_edges,
            summary.total_edges,
            if summary.total_edges > 0 {
                (summary.resolved_edges as f64 / summary.total_edges as f64) * 100.0
            } else {
                0.0
            },
            summary.duration_ms
        );

        // Task 2: raw strings in crates/oint-index/src/lib.rs
        let lib_outline = query_outline(&db, "crates/oint-index/src/lib.rs").unwrap();
        let lib_syms: Vec<&str> = lib_outline
            .symbols
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        eprintln!(
            "=== lib.rs symbols ({}): {:?} ===",
            lib_syms.len(),
            lib_syms
        );
        assert!(
            !lib_syms.contains(&"prepare"),
            "fake prepare from raw string leaked!"
        );
        assert!(
            !lib_syms.contains(&"query_rows"),
            "fake query_rows from raw string leaked!"
        );

        // Task 2: call_graph for prepare / capabilities::prepare / respawn::prepare
        for q in ["prepare", "capabilities::prepare", "respawn::prepare"] {
            let cg = query_call_graph(&db, None, Some(q), None, "both", 12).unwrap();
            eprintln!(
                "=== call_graph({q}) ===\n{}",
                format_call_graph_compact(&cg, 2000)
            );
            if q == "capabilities::prepare" {
                assert!(
                    !cg.callees.iter().any(|c| c.path.contains("tests/")),
                    "production function should never link to integration test helper: {:?}",
                    cg.callees
                );
            }
        }

        // Task 3 & 4 & 5: searches with exact hit lines
        for q in ["内置工具设置", "builtin tools settings", "oint_code_index"] {
            let hits = query_search_with_root(
                Some(&repo_root),
                &db,
                SearchParams {
                    query: q,
                    language: None,
                    kind: None,
                    path_prefix: None,
                    limit: 6,
                },
            )
            .unwrap();
            eprintln!(
                "=== search({q}) ===\n{}",
                format_search_compact(q, &hits, 2000)
            );
        }

        // V4 Hero: explore + grep + impact on oint
        let exp = query_explore(
            &repo_root,
            &db,
            ExploreParams {
                query: "permission approval hook",
                symbol_id: None,
                name: None,
                language: None,
                kind: None,
                path_prefix: None,
                depth: 1,
                max_chars: 4500,
            },
        )
        .unwrap();
        eprintln!(
            "=== OINT explore(permission approval hook) ===\n{}",
            format_explore_compact(&exp, 4500)
        );

        let imp = query_impact(&db, None, Some("capabilities::prepare"), None, 2, 15).unwrap();
        eprintln!(
            "=== OINT impact(capabilities::prepare) ===\n{}",
            format_impact_compact(&imp, 2000)
        );

        // v6 checks on Oint: zero markdown, deleteKanbanBoard -> ext/oint-workbench FFI + createWorkspace caller
        let oint_ov = query_overview(&db, 12, 10).unwrap();
        assert!(
            !oint_ov.languages.iter().any(|l| l.language == "markdown"),
            "oint index should contain zero markdown files: {:?}",
            oint_ov.languages
        );
        let del_cg = query_call_graph(
            &db,
            None,
            Some("deleteKanbanBoard"),
            Some("src/workbench.ts"),
            "both",
            15,
        )
        .unwrap();
        eprintln!(
            "=== OINT call_graph(deleteKanbanBoard) ===\n{}",
            format_call_graph_compact(&del_cg, 2000)
        );
        let rust_del_cg = query_call_graph(
            &db,
            None,
            Some("Workbench::delete_kanban_board"),
            Some("ext/oint-workbench/src/lib.rs"),
            "callers",
            15,
        )
        .unwrap();
        eprintln!(
            "=== OINT call_graph(ext Workbench::delete_kanban_board) ===\n{}",
            format_call_graph_compact(&rust_del_cg, 2000)
        );

        // Optional extra real repo check via OINT_INDEX_BENCH_EXTRA_REPO env var
        if let Some(extra_root) = std::env::var_os("OINT_INDEX_BENCH_EXTRA_REPO").map(PathBuf::from)
            && extra_root.is_dir()
        {
            let extra_db = project_db_path(&data, "extra_real").unwrap();
            let extra_rep = index_project_sync(
                &extra_root,
                &extra_db,
                &ProjectIndexConfig::default(),
                true,
                &cancel,
            )
            .unwrap();
            eprintln!(
                "=== EXTRA REPO SUMMARY: files={} symbols={} resolved_edges={}/{} ({:.1}%) duration={}ms ===",
                extra_rep.total_files,
                extra_rep.total_symbols,
                extra_rep.resolved_edges,
                extra_rep.total_edges,
                if extra_rep.total_edges > 0 {
                    (extra_rep.resolved_edges as f64 / extra_rep.total_edges as f64) * 100.0
                } else {
                    0.0
                },
                extra_rep.duration_ms
            );
            let extra_ov = query_overview(&extra_db, 15, 10).unwrap();
            eprintln!(
                "=== EXTRA REPO overview ===\n{}",
                format_overview_compact(&extra_ov, 2500)
            );
            let extra_exp = query_explore(
                &extra_root,
                &extra_db,
                ExploreParams {
                    query: "kill-switch",
                    symbol_id: None,
                    name: None,
                    language: None,
                    kind: None,
                    path_prefix: None,
                    depth: 2,
                    max_chars: 5000,
                },
            )
            .unwrap();
            eprintln!(
                "=== EXTRA REPO explore(kill-switch) ===\n{}",
                format_explore_compact(&extra_exp, 5000)
            );
        }

        let _ = fs::remove_dir_all(&data);
    }
}
