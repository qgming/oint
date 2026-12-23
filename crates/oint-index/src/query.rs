use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    model::{
        CallEdgeView, CallGraphResult, DirectorySummary, HitLine, HubFileSummary, LanguageStat,
        OutlineResult, OutlineSymbol, OverviewResult, SearchHit, SymbolCandidate, SymbolDetail,
    },
    store::{INDEX_SCHEMA_VERSION, open_existing_db_readonly},
    tokenize::{
        build_fts_query, build_fts_query_and, build_fts_query_exact_identifiers, contains_cjk,
        extract_exact_identifiers, extract_query_tokens, split_identifier,
    },
};

pub(crate) fn require_db(db_path: &Path) -> Result<Connection, String> {
    let conn = open_existing_db_readonly(db_path)?.ok_or_else(|| {
        "该项目尚未建立代码索引。请在右侧“代码索引”面板建立索引，或调用 action=\"reindex\"。"
            .to_owned()
    })?;
    let schema_ver: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);
    if schema_ver.as_deref() != Some(INDEX_SCHEMA_VERSION) {
        return Err(
            "代码索引格式已升级，请调用 action=\"reindex\"（full=true）或在右侧“代码索引”面板重建索引。"
                .into(),
        );
    }
    Ok(conn)
}

pub(crate) fn parse_kind_filters(kind: Option<&str>) -> Vec<String> {
    kind.unwrap_or("")
        .split([',', '|', ' '])
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

pub(crate) fn matches_kind_filters(candidate_kind: &str, filters: &[String]) -> bool {
    if filters.is_empty() {
        return true;
    }
    let lower = candidate_kind.to_lowercase();
    filters.iter().any(|f| f == &lower)
}

pub(crate) fn format_call_site(
    dst_name: &str,
    qualifier: &str,
    call_style: &str,
    relation: &str,
) -> String {
    match relation {
        "route" => {
            if qualifier.is_empty() || qualifier == "ANY" {
                dst_name.to_owned()
            } else {
                format!("{qualifier} {dst_name}")
            }
        }
        "renders" => {
            if qualifier.is_empty() {
                format!("<{dst_name} />")
            } else {
                format!("<{qualifier}.{dst_name} />")
            }
        }
        "implements" => format!("impl {dst_name}"),
        "callback" => {
            if qualifier.is_empty() {
                dst_name.to_owned()
            } else {
                format!("{qualifier}.{dst_name}")
            }
        }
        _ => {
            if qualifier.is_empty() {
                format!("{dst_name}()")
            } else if call_style == "scoped" {
                format!("{qualifier}::{dst_name}()")
            } else {
                format!("{qualifier}.{dst_name}()")
            }
        }
    }
}

pub(crate) fn format_line_span(start_line: u32, end_line: u32) -> String {
    let loc = end_line.saturating_sub(start_line).saturating_add(1);
    format!("L{start_line}-L{end_line} ({loc} loc)")
}

pub fn query_overview(
    db_path: &Path,
    max_dirs: usize,
    max_files: usize,
) -> Result<OverviewResult, String> {
    let conn = require_db(db_path)?;
    let max_dirs = max_dirs.clamp(5, 60);
    let max_files = max_files.clamp(5, 40);

    let (total_files, total_lines): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(line_count), 0) FROM files",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("查询总览失败：{e}"))?;
    let total_symbols: i64 = conn
        .query_row("SELECT COUNT(*) FROM symbols", [], |row| row.get(0))
        .map_err(|e| format!("查询符号数失败：{e}"))?;
    let (total_edges, resolved_edges): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN dst_symbol_id IS NOT NULL THEN 1 ELSE 0 END), 0) FROM edges",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("查询关系数失败：{e}"))?;

    let mut lang_stmt = conn
        .prepare(
            "SELECT f.language,
                    COUNT(DISTINCT f.id) AS file_cnt,
                    COALESCE((SELECT COUNT(*) FROM symbols s JOIN files f2 ON s.file_id = f2.id WHERE f2.language = f.language), 0) AS sym_cnt,
                    COALESCE(SUM(f.line_count), 0) AS line_cnt
             FROM files f
             GROUP BY f.language
             ORDER BY file_cnt DESC, line_cnt DESC
             LIMIT 16",
        )
        .map_err(|e| format!("查询语言分布失败：{e}"))?;
    let languages = lang_stmt
        .query_map([], |row| {
            Ok(LanguageStat {
                language: row.get(0)?,
                files: row.get::<_, i64>(1)?.max(0) as u64,
                symbols: row.get::<_, i64>(2)?.max(0) as u64,
                lines: row.get::<_, i64>(3)?.max(0) as u64,
            })
        })
        .map_err(|e| format!("读取语言分布失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析语言分布失败：{e}"))?;

    // Aggregate top-2 level directory stats
    let mut dir_map = HashMap::<String, (u64, u64, u64)>::new();
    let mut file_stmt = conn
        .prepare(
            "SELECT f.rel_path, f.line_count,
                    (SELECT COUNT(*) FROM symbols s WHERE s.file_id = f.id)
             FROM files f",
        )
        .map_err(|e| format!("查询目录分布失败：{e}"))?;
    let file_rows = file_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?.max(0) as u64,
                row.get::<_, i64>(2)?.max(0) as u64,
            ))
        })
        .map_err(|e| format!("读取目录分布失败：{e}"))?;
    for row in file_rows {
        let (path, lines, syms) = row.map_err(|e| format!("解析目录分布失败：{e}"))?;
        let dir = top_dir_bucket(&path);
        let entry = dir_map.entry(dir).or_insert((0, 0, 0));
        entry.0 += 1;
        entry.1 += syms;
        entry.2 += lines;
    }
    let mut directories: Vec<DirectorySummary> = dir_map
        .into_iter()
        .map(|(path, (files, symbols, lines))| DirectorySummary {
            path,
            files,
            symbols,
            lines,
        })
        .collect();
    directories.sort_by(|a, b| b.files.cmp(&a.files).then_with(|| a.path.cmp(&b.path)));
    directories.truncate(max_dirs);

    // Key hub files ranked by distinct importing files + capped incoming references + symbol richness
    let fetch_limit = (max_files.saturating_mul(3)).max(24);
    let mut hub_stmt = conn
        .prepare(
            "SELECT f.rel_path, f.language, f.line_count, f.importer_count,
                    (SELECT COUNT(*) FROM symbols s WHERE s.file_id = f.id) AS sym_cnt,
                    (SELECT COUNT(*) FROM edges e JOIN symbols s2 ON e.dst_symbol_id = s2.id WHERE s2.file_id = f.id AND e.src_file_id != f.id) AS in_refs
             FROM files f
             ORDER BY (
                 (CASE
                     WHEN f.language = 'go' THEN MIN(f.importer_count, in_refs * 3)
                     ELSE f.importer_count
                  END) * 6
                 + MIN(in_refs, 60) * 2
                 + MIN(sym_cnt, 25)
             ) DESC,
                      in_refs DESC,
                      f.importer_count DESC,
                      sym_cnt DESC,
                      f.line_count DESC
             LIMIT ?1",
        )
        .map_err(|e| format!("查询核心文件失败：{e}"))?;
    let raw_key_files = hub_stmt
        .query_map([fetch_limit as i64], |row| {
            Ok(HubFileSummary {
                path: row.get(0)?,
                language: row.get(1)?,
                lines: row.get::<_, i64>(2)?.max(0) as u64,
                importer_count: row.get::<_, i64>(3)?.max(0) as u64,
                symbols: row.get::<_, i64>(4)?.max(0) as u64,
                incoming_refs: row.get::<_, i64>(5)?.max(0) as u64,
            })
        })
        .map_err(|e| format!("读取核心文件失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析核心文件失败：{e}"))?;
    // Cap generic UI primitive directories (e.g. /components/ui/) to at most 2 slots in Key Files
    // so core domain models/services/controllers are not crowded out by button/badge/dialog primitives.
    let mut key_files = Vec::with_capacity(max_files);
    let mut ui_primitive_count = 0usize;
    let mut overflow_ui = Vec::new();
    for item in raw_key_files {
        let lower = item.path.to_lowercase();
        let is_ui_primitive = lower.contains("/components/ui/")
            || lower.starts_with("components/ui/")
            || lower.contains("/ui/primitives/");
        if is_ui_primitive {
            if ui_primitive_count < 2 {
                ui_primitive_count += 1;
                key_files.push(item);
            } else {
                overflow_ui.push(item);
            }
        } else {
            key_files.push(item);
        }
        if key_files.len() >= max_files {
            break;
        }
    }
    if key_files.len() < max_files {
        for item in overflow_ui {
            key_files.push(item);
            if key_files.len() >= max_files {
                break;
            }
        }
    }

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

    Ok(OverviewResult {
        total_files: total_files.max(0) as u64,
        total_symbols: total_symbols.max(0) as u64,
        total_edges: total_edges.max(0) as u64,
        resolved_edges: resolved_edges.max(0) as u64,
        total_lines: total_lines.max(0) as u64,
        languages,
        directories,
        key_files,
        excluded_submodules,
        excluded_dirs,
    })
}

fn top_dir_bucket(rel_path: &str) -> String {
    let parts: Vec<&str> = rel_path.split('/').collect();
    match parts.len() {
        0 | 1 => ".".into(),
        2 => parts[0].into(),
        _ => format!("{}/{}", parts[0], parts[1]),
    }
}

pub struct SearchParams<'a> {
    pub query: &'a str,
    pub language: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub path_prefix: Option<&'a str>,
    pub limit: usize,
}

fn token_coverage(tokens: &[String], text: &str) -> f64 {
    if tokens.is_empty() || text.is_empty() {
        return 0.0;
    }
    let lower = text.to_lowercase();
    let split_set: HashSet<String> = split_identifier(text).into_iter().collect();
    let matched = tokens
        .iter()
        .filter(|tok| split_set.contains(tok.as_str()) || lower.contains(tok.as_str()))
        .count();
    matched as f64 / tokens.len() as f64
}

fn file_size_norm(line_count: u32) -> f64 {
    let ratio = (line_count as f64 / 150.0).max(1.0);
    1.0 / (1.0 + ratio.ln() * 0.45)
}

fn symbol_size_norm(start_line: u32, end_line: u32) -> f64 {
    let span = end_line.saturating_sub(start_line) + 1;
    let ratio = (span as f64 / 80.0).max(1.0);
    1.0 / (1.0 + ratio.ln() * 0.22)
}

pub(crate) fn is_test_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    lower.starts_with("tests/")
        || lower.contains("/tests/")
        || lower.contains("/__tests__/")
        || lower.ends_with("/tests.rs")
        || lower == "tests.rs"
        || lower.ends_with("_tests.rs")
        || lower.ends_with("_test.rs")
        || lower.ends_with("_test.go")
        || lower.ends_with("_test.py")
        || lower.contains(".test.")
        || lower.contains(".spec.")
}

pub(crate) fn is_test_symbol(path: &str, qualified_name: &str) -> bool {
    if is_test_path(path) {
        return true;
    }
    let lower = qualified_name.to_lowercase();
    lower == "tests"
        || lower == "test"
        || lower.ends_with("::tests")
        || lower.starts_with("tests::")
        || lower.contains("::tests::")
        || lower.starts_with("test_")
        || lower.ends_with("_test")
}

fn test_rank_multiplier(path: &str, qualified_name: &str, query_wants_tests: bool) -> f64 {
    if !query_wants_tests && is_test_symbol(path, qualified_name) {
        0.52
    } else {
        1.0
    }
}

fn non_code_rank_multiplier(
    language: &str,
    path: &str,
    has_explicit_filter: bool,
    is_cjk_query: bool,
) -> f64 {
    if has_explicit_filter {
        return 1.0;
    }
    let lower_path = path.to_lowercase();
    let is_locale = lower_path.starts_with("locales/") || lower_path.contains("/locales/");
    let is_non_code = matches!(language, "json" | "yaml" | "toml" | "css" | "html");
    if is_cjk_query {
        if is_locale {
            0.90
        } else if is_non_code {
            0.92
        } else {
            1.0
        }
    } else if is_locale {
        0.45
    } else if is_non_code {
        0.62
    } else {
        1.0
    }
}

fn collapse_enclosing_impl_hits(hits: &mut Vec<SearchHit>) {
    let method_spans: Vec<(String, u32, u32)> = hits
        .iter()
        .filter(|h| h.kind != "impl")
        .map(|h| (h.path.clone(), h.start_line, h.end_line))
        .collect();
    if method_spans.is_empty() {
        return;
    }
    hits.retain(|h| {
        if h.kind != "impl" {
            return true;
        }
        !method_spans.iter().any(|(p, ms, me)| {
            p == &h.path
                && *ms >= h.start_line
                && *me <= h.end_line
                && (*ms > h.start_line || *me < h.end_line)
        })
    });
}

fn apply_per_file_diversity_cap(
    hits: Vec<SearchHit>,
    limit: usize,
    max_per_file: usize,
) -> Vec<SearchHit> {
    if max_per_file == 0 || hits.len() <= limit {
        return hits.into_iter().take(limit).collect();
    }
    let mut selected = Vec::with_capacity(limit);
    let mut overflow = Vec::new();
    let mut counts = HashMap::<String, usize>::new();
    for hit in hits {
        let entry = counts.entry(hit.path.clone()).or_insert(0);
        if *entry < max_per_file {
            *entry += 1;
            selected.push(hit);
            if selected.len() >= limit {
                break;
            }
        } else {
            overflow.push(hit);
        }
    }
    if selected.len() < limit {
        for hit in overflow {
            selected.push(hit);
            if selected.len() >= limit {
                break;
            }
        }
    }
    selected
}

fn populate_hit_lines(
    root: &Path,
    hits: &mut [SearchHit],
    query_lower: &str,
    exact_idents: &[String],
    query_tokens: &[String],
) {
    let mut file_cache = HashMap::<String, Vec<String>>::new();
    for hit in hits.iter_mut() {
        let lines = file_cache.entry(hit.path.clone()).or_insert_with(|| {
            fs::read_to_string(root.join(&hit.path))
                .map(|s| s.lines().map(str::to_owned).collect())
                .unwrap_or_default()
        });
        if lines.is_empty() {
            continue;
        }
        let start_idx = hit.start_line.saturating_sub(1) as usize;
        let end_idx = (hit.end_line as usize).min(lines.len());
        if start_idx >= end_idx {
            continue;
        }
        let mut scored_lines: Vec<(u32, usize, String)> = Vec::new();
        for (offset, line) in lines[start_idx..end_idx].iter().enumerate() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_lowercase();
            let mut s = 0usize;
            if query_lower.chars().count() >= 3 && lower.contains(query_lower) {
                s += 100;
            }
            for ident in exact_idents {
                if lower.contains(ident.as_str()) {
                    s += 80;
                }
            }
            if s == 0 && !query_tokens.is_empty() {
                let matched = query_tokens
                    .iter()
                    .filter(|t| t.chars().count() >= 2 && lower.contains(t.as_str()))
                    .count();
                if matched > 0 {
                    s += matched * 15;
                }
            }
            if s > 0 {
                let line_no = (start_idx + offset + 1) as u32;
                let preview = if trimmed.chars().count() > 140 {
                    let cut: String = trimmed.chars().take(140).collect();
                    format!("{cut}…")
                } else {
                    trimmed.to_owned()
                };
                scored_lines.push((line_no, s, preview));
            }
        }
        scored_lines.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        scored_lines.truncate(3);
        scored_lines.sort_by_key(|x| x.0);
        hit.hit_lines = scored_lines
            .into_iter()
            .map(|(line, _, text)| HitLine { line, text })
            .collect();
    }
}

pub fn query_search(db_path: &Path, params_in: SearchParams<'_>) -> Result<Vec<SearchHit>, String> {
    query_search_with_root(None, db_path, params_in)
}

pub fn query_search_with_root(
    root: Option<&Path>,
    db_path: &Path,
    params_in: SearchParams<'_>,
) -> Result<Vec<SearchHit>, String> {
    let conn = require_db(db_path)?;
    let query = params_in.query.trim();
    if query.is_empty() {
        return Err("搜索关键词不能为空。".into());
    }
    let limit = params_in.limit.clamp(1, 50);
    let lang_filter = params_in.language.map(str::trim).filter(|s| !s.is_empty());
    let kind_filters = parse_kind_filters(params_in.kind);
    let path_filter = params_in
        .path_prefix
        .map(|s| s.trim().trim_start_matches("./").replace('\\', "/"))
        .filter(|s| !s.is_empty());
    let path_like = path_filter.as_ref().map(|p| format!("{p}%"));
    let is_single_file_filter = path_filter
        .as_deref()
        .is_some_and(|p| p.rsplit('/').next().is_some_and(|tail| tail.contains('.')));

    let query_lower = query.to_lowercase();
    let is_cjk_query = contains_cjk(query);
    let has_explicit_filter = lang_filter.is_some() || path_filter.is_some();
    let query_wants_tests = query_lower.contains("test")
        || query_lower.contains("spec")
        || path_filter
            .as_deref()
            .is_some_and(|p| p.to_lowercase().contains("test"));

    let query_tokens = extract_query_tokens(query);
    let exact_idents = extract_exact_identifiers(query);
    let mut best_by_key = HashMap::<(String, i64), SearchHit>::new();

    // Pass 1: Direct symbol name / qualified_name match (exact, prefix, substring)
    let like_pattern = format!("%{query}%");
    let prefix_pattern = format!("{query}%");
    {
        let mut sym_stmt = conn
            .prepare(
                "SELECT s.id, f.rel_path, f.language, f.line_count, s.name, s.qualified_name, s.kind,
                        s.signature, s.doc_summary, s.start_line, s.end_line, s.pagerank,
                        CASE
                            WHEN LOWER(s.name) = LOWER(?1) OR LOWER(s.qualified_name) = LOWER(?1) THEN 110.0
                            WHEN LOWER(s.name) LIKE LOWER(?2) OR LOWER(s.qualified_name) LIKE LOWER(?2) THEN 88.0
                            ELSE 64.0
                        END AS base_score
                 FROM symbols s
                 JOIN files f ON s.file_id = f.id
                 WHERE (s.name LIKE ?3 OR s.qualified_name LIKE ?3)
                   AND (?4 IS NULL OR f.language = ?4)
                   AND (?5 IS NULL OR f.rel_path LIKE ?5)
                 ORDER BY base_score DESC, LENGTH(s.name) ASC, f.rel_path ASC
                 LIMIT ?6",
            )
            .map_err(|e| format!("符号检索准备失败：{e}"))?;

        let sym_rows = sym_stmt
            .query_map(
                params![
                    query,
                    prefix_pattern,
                    like_pattern,
                    lang_filter,
                    path_like,
                    (limit * 4) as i64
                ],
                |row| {
                    let doc: String = row.get(8)?;
                    let sig: String = row.get(7)?;
                    let snippet = if doc.is_empty() { sig.clone() } else { doc };
                    let start_line = row.get::<_, i64>(9)?.max(1) as u32;
                    let end_line = row.get::<_, i64>(10)?.max(1) as u32;
                    let file_lines = row.get::<_, i64>(3)?.max(1) as u32;
                    let pagerank: f64 = row.get::<_, f64>(11).unwrap_or(0.0);
                    let base: f64 = row.get(12)?;
                    let kind: String = row.get(6)?;
                    let path: String = row.get(1)?;
                    let language: String = row.get(2)?;
                    let name: String = row.get(4)?;
                    let qname: String = row.get(5)?;
                    let mut score = base
                        * (0.75 + 0.25 * symbol_size_norm(start_line, end_line))
                        * (0.85 + 0.15 * file_size_norm(file_lines))
                        * (1.0 + 0.12 * pagerank)
                        + token_coverage(&query_tokens, &path) * 8.0;
                    score *= test_rank_multiplier(&path, &qname, query_wants_tests);
                    score *= non_code_rank_multiplier(
                        &language,
                        &path,
                        has_explicit_filter,
                        is_cjk_query,
                    );
                    Ok(SearchHit {
                        symbol_id: Some(row.get(0)?),
                        path,
                        language,
                        name,
                        qualified_name: qname,
                        kind,
                        signature: sig,
                        start_line,
                        end_line,
                        snippet,
                        hit_lines: Vec::new(),
                        score,
                    })
                },
            )
            .map_err(|e| format!("符号检索失败：{e}"))?;

        for row in sym_rows {
            let hit = row.map_err(|e| format!("解析符号检索结果失败：{e}"))?;
            if !matches_kind_filters(&hit.kind, &kind_filters) {
                continue;
            }
            let key = (hit.path.clone(), hit.symbol_id.unwrap_or(0));
            best_by_key
                .entry(key)
                .and_modify(|prev| {
                    if hit.score > prev.score {
                        *prev = hit.clone();
                    }
                })
                .or_insert(hit);
        }
    }

    // Pass 1b: Multi-token identifier / path lookup when user gives space-separated terms
    if query_tokens.len() >= 2 && !is_cjk_query {
        let primary = &query_tokens[0];
        let pat = format!("%{primary}%");
        let mut multi_stmt = conn
            .prepare(
                "SELECT s.id, f.rel_path, f.language, f.line_count, s.name, s.qualified_name, s.kind,
                        s.signature, s.doc_summary, s.start_line, s.end_line, s.pagerank
                 FROM symbols s
                 JOIN files f ON s.file_id = f.id
                 WHERE (LOWER(s.name) LIKE ?1 OR LOWER(s.qualified_name) LIKE ?1 OR LOWER(f.rel_path) LIKE ?1)
                   AND (?2 IS NULL OR f.language = ?2)
                   AND (?3 IS NULL OR f.rel_path LIKE ?3)
                 LIMIT 240",
            )
            .map_err(|e| format!("多词符号检索准备失败：{e}"))?;
        let rows = multi_stmt
            .query_map(params![pat, lang_filter, path_like], |row| {
                let id: i64 = row.get(0)?;
                let path: String = row.get(1)?;
                let language: String = row.get(2)?;
                let file_lines = row.get::<_, i64>(3)?.max(1) as u32;
                let name: String = row.get(4)?;
                let qname: String = row.get(5)?;
                let kind: String = row.get(6)?;
                let sig: String = row.get(7)?;
                let doc: String = row.get(8)?;
                let start_line = row.get::<_, i64>(9)?.max(1) as u32;
                let end_line = row.get::<_, i64>(10)?.max(1) as u32;
                let pagerank: f64 = row.get::<_, f64>(11).unwrap_or(0.0);
                Ok((
                    id, path, language, file_lines, name, qname, kind, sig, doc, start_line,
                    end_line, pagerank,
                ))
            })
            .map_err(|e| format!("多词符号检索失败：{e}"))?;

        for row in rows.flatten() {
            let (
                id,
                path,
                language,
                file_lines,
                name,
                qname,
                kind,
                sig,
                doc,
                start_line,
                end_line,
                pagerank,
            ) = row;
            if !matches_kind_filters(&kind, &kind_filters) {
                continue;
            }
            let combined_meta = format!("{qname} {path} {sig}");
            let total_cov = token_coverage(&query_tokens, &combined_meta);
            if total_cov < 0.99 {
                continue;
            }
            let name_cov = token_coverage(&query_tokens, &qname);
            let path_cov = token_coverage(&query_tokens, &path);
            let path_bonus = if path_cov >= 0.99 {
                18.0
            } else {
                path_cov * 12.0
            };
            let kind_bonus = match kind.as_str() {
                "function" | "method" | "class" | "struct" => 4.0,
                _ => 0.0,
            };
            let mut score = (52.0 + name_cov * 34.0 + path_bonus + kind_bonus)
                * (0.85 + 0.15 * symbol_size_norm(start_line, end_line))
                * (0.82 + 0.18 * file_size_norm(file_lines))
                * (1.0 + 0.12 * pagerank);
            // Cap pure path-token matches below actual symbol-name / body matches
            if name_cov == 0.0 {
                score = score.min(52.0);
            }
            if !exact_idents.is_empty() && !combined_meta.to_lowercase().contains(&exact_idents[0])
            {
                score *= 0.72;
            }
            score *= test_rank_multiplier(&path, &qname, query_wants_tests);
            score *= non_code_rank_multiplier(&language, &path, has_explicit_filter, is_cjk_query);
            let snippet = if doc.is_empty() { sig.clone() } else { doc };
            let hit = SearchHit {
                symbol_id: Some(id),
                path: path.clone(),
                language,
                name,
                qualified_name: qname,
                kind,
                signature: sig,
                start_line,
                end_line,
                snippet,
                hit_lines: Vec::new(),
                score,
            };
            let key = (path, id);
            best_by_key
                .entry(key)
                .and_modify(|prev| {
                    if hit.score > prev.score {
                        *prev = hit.clone();
                    }
                })
                .or_insert(hit);
        }
    }

    // Pass 2: FTS5 BM25 search — exact compound identifier pass, then strict AND, then OR fallback
    #[derive(Clone, Copy)]
    enum FtsMode {
        ExactIdent,
        StrictAnd,
        BroadOr,
    }

    let run_fts = |fts_expr: String,
                   mode: FtsMode,
                   best: &mut HashMap<(String, i64), SearchHit>|
     -> Result<(), String> {
        let mut fts_stmt = conn
            .prepare(
                "SELECT c.file_id, c.symbol_id, f.rel_path, f.language, f.line_count,
                        COALESCE(s.name, '') AS sym_name,
                        COALESCE(s.qualified_name, '') AS sym_qname,
                        COALESCE(s.kind, 'file') AS sym_kind,
                        COALESCE(s.signature, '') AS sym_sig,
                        COALESCE(s.start_line, 1) AS start_line,
                        COALESCE(s.end_line, f.line_count) AS end_line,
                        COALESCE(s.pagerank, 0.0) AS pagerank,
                        snippet(chunks_fts, 5, '[', ']', '…', 18) AS snip,
                        bm25(chunks_fts, 0.0, 0.0, 3.0, 8.0, 4.0, 1.0) AS rank_score
                 FROM chunks_fts c
                 JOIN files f ON c.file_id = f.id
                 LEFT JOIN symbols s ON c.symbol_id = s.id AND c.symbol_id > 0
                 WHERE chunks_fts MATCH ?1
                   AND (?2 IS NULL OR f.language = ?2)
                   AND (?3 IS NULL OR f.rel_path LIKE ?3)
                 ORDER BY rank_score ASC
                 LIMIT ?4",
            )
            .map_err(|e| format!("全文检索准备失败：{e}"))?;

        let fetch_limit = (limit * 6).clamp(30, 180) as i64;
        let fts_rows = fts_stmt.query_map(
            params![fts_expr, lang_filter, path_like, fetch_limit],
            |row| {
                let sym_id_raw: i64 = row.get(1)?;
                let path: String = row.get(2)?;
                let language: String = row.get(3)?;
                let file_lines = row.get::<_, i64>(4)?.max(1) as u32;
                let sym_name: String = row.get(5)?;
                let sym_qname: String = row.get(6)?;
                let kind: String = row.get(7)?;
                let signature: String = row.get(8)?;
                let start_line = row.get::<_, i64>(9)?.max(1) as u32;
                let end_line = row.get::<_, i64>(10)?.max(1) as u32;
                let pagerank: f64 = row.get::<_, f64>(11).unwrap_or(0.0);
                let snippet: String = row.get(12)?;
                let rank: f64 = row.get(13)?;
                Ok((
                    sym_id_raw, path, language, file_lines, sym_name, sym_qname, kind, signature,
                    start_line, end_line, pagerank, snippet, rank,
                ))
            },
        );

        if let Ok(rows) = fts_rows {
            for row in rows.flatten() {
                let (
                    sym_id_raw,
                    path,
                    language,
                    file_lines,
                    sym_name,
                    sym_qname,
                    kind,
                    signature,
                    start_line,
                    end_line,
                    pagerank,
                    snippet,
                    rank,
                ) = row;
                if !matches_kind_filters(&kind, &kind_filters) {
                    continue;
                }
                let is_file_chunk = sym_id_raw <= 0;
                let display_name = if sym_name.is_empty() {
                    path.rsplit('/').next().unwrap_or(&path).to_owned()
                } else {
                    sym_name
                };
                let display_qname = if sym_qname.is_empty() {
                    path.clone()
                } else {
                    sym_qname
                };

                let name_cov = token_coverage(&query_tokens, &display_qname);
                let path_cov = token_coverage(&query_tokens, &path);
                let combined_text = format!("{display_qname} {path} {signature} {snippet}");
                let combined_lower = combined_text.to_lowercase();
                let overall_cov = token_coverage(&query_tokens, &combined_text);
                let exact_sub =
                    query_lower.chars().count() >= 2 && combined_lower.contains(&query_lower);

                // In OR fallback mode, drop low-coverage noise (especially loose CJK bigram noise)
                if matches!(mode, FtsMode::BroadOr) && query_tokens.len() >= 2 {
                    let min_cov = if is_cjk_query {
                        0.45
                    } else if query_tokens.len() >= 3 {
                        0.5
                    } else {
                        0.45
                    };
                    if !exact_sub && overall_cov < min_cov && name_cov == 0.0 && path_cov == 0.0 {
                        continue;
                    }
                }

                // SQLite bm25() returns negative scores; more negative = stronger lexical match
                let raw_bm25 = (-rank).clamp(0.0, 40.0);
                let mut score = match mode {
                    FtsMode::ExactIdent => 82.0 + raw_bm25 * 1.15,
                    FtsMode::StrictAnd => 32.0 + raw_bm25 * 1.15,
                    FtsMode::BroadOr => 14.0 + raw_bm25 * 0.85,
                };

                // Multi-term coverage boost / penalty
                let cov_factor = match mode {
                    FtsMode::ExactIdent => 1.0,
                    FtsMode::StrictAnd => 0.85 + 0.35 * overall_cov,
                    FtsMode::BroadOr => 0.35 + 0.65 * overall_cov,
                };
                score *= cov_factor;

                // Boost when symbol name or file path directly matches query tokens
                let path_bonus = if path_cov >= 0.99 {
                    18.0
                } else {
                    path_cov * 11.0
                };
                score += name_cov * 26.0 + path_bonus;

                // Exact phrase / literal substring bonus (huge for CJK phrases and exact literals)
                if exact_sub {
                    score += if is_cjk_query { 28.0 } else { 18.0 };
                }

                // Size normalization + gentle PageRank structural boost
                if is_file_chunk {
                    score *= 0.68 * file_size_norm(file_lines);
                } else {
                    score *= symbol_size_norm(start_line, end_line)
                        * (0.82 + 0.18 * file_size_norm(file_lines))
                        * (1.0 + 0.12 * pagerank);
                }

                score *= test_rank_multiplier(&path, &display_qname, query_wants_tests);
                score *=
                    non_code_rank_multiplier(&language, &path, has_explicit_filter, is_cjk_query);

                let hit = SearchHit {
                    symbol_id: if sym_id_raw > 0 {
                        Some(sym_id_raw)
                    } else {
                        None
                    },
                    path: path.clone(),
                    language,
                    name: display_name,
                    qualified_name: display_qname,
                    kind,
                    signature,
                    start_line,
                    end_line,
                    snippet,
                    hit_lines: Vec::new(),
                    score: score.max(0.5),
                };
                let key = (path, hit.symbol_id.unwrap_or(0));
                best.entry(key)
                    .and_modify(|prev| {
                        if hit.score > prev.score {
                            *prev = hit.clone();
                        }
                    })
                    .or_insert(hit);
            }
        }
        Ok(())
    };

    if let Some(exact_expr) = build_fts_query_exact_identifiers(&exact_idents) {
        run_fts(exact_expr, FtsMode::ExactIdent, &mut best_by_key)?;
    }

    if let Some(and_expr) = build_fts_query_and(query) {
        run_fts(and_expr, FtsMode::StrictAnd, &mut best_by_key)?;
    }

    if best_by_key.len() < limit
        && query_tokens.len() >= 2
        && let Some(or_expr) = build_fts_query(query)
    {
        run_fts(or_expr, FtsMode::BroadOr, &mut best_by_key)?;
    }

    let mut results: Vec<SearchHit> = best_by_key.into_values().collect();
    collapse_enclosing_impl_hits(&mut results);
    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.start_line.cmp(&b.start_line))
    });
    let max_per_file = if is_single_file_filter { 0 } else { 3 };
    let mut results = apply_per_file_diversity_cap(results, limit, max_per_file);

    if let Some(project_root) = root {
        populate_hit_lines(
            project_root,
            &mut results,
            &query_lower,
            &exact_idents,
            &query_tokens,
        );
    }

    Ok(results)
}

pub fn query_outline(db_path: &Path, rel_path: &str) -> Result<OutlineResult, String> {
    query_outline_filtered(db_path, rel_path, None, None, None, None)
}

pub fn query_outline_filtered(
    db_path: &Path,
    rel_path: &str,
    start_line: Option<u32>,
    end_line: Option<u32>,
    kind: Option<&str>,
    limit: Option<usize>,
) -> Result<OutlineResult, String> {
    let conn = require_db(db_path)?;
    let normalized = rel_path.trim().trim_start_matches("./").replace('\\', "/");
    if normalized.is_empty() {
        return Err("请提供文件相对路径。".into());
    }
    let kind_filters = parse_kind_filters(kind);

    let file_row: Option<(i64, String, String, i64)> = conn
        .query_row(
            "SELECT id, rel_path, language, line_count FROM files WHERE rel_path = ?1",
            [&normalized],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("查询文件大纲失败：{e}"))?;

    let (file_id, exact_path, language, line_count) = match file_row {
        Some(row) => row,
        None => {
            let suffix = format!("%/{normalized}");
            conn.query_row(
                "SELECT id, rel_path, language, line_count FROM files WHERE rel_path LIKE ?1 ORDER BY LENGTH(rel_path) ASC LIMIT 1",
                [suffix],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|e| format!("查询文件大纲失败：{e}"))?
            .ok_or_else(|| format!("索引中未找到文件：{normalized}"))?
        }
    };

    let mut imp_stmt = conn
        .prepare("SELECT target FROM imports WHERE file_id = ?1 ORDER BY id ASC LIMIT 128")
        .map_err(|e| format!("查询文件导入失败：{e}"))?;
    let raw_imports = imp_stmt
        .query_map([file_id], |row| row.get::<_, String>(0))
        .map_err(|e| format!("读取文件导入失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析文件导入失败：{e}"))?;
    let mut seen_imports = HashSet::<String>::new();
    let mut imports = Vec::new();
    for imp in raw_imports {
        if seen_imports.insert(imp.clone()) {
            imports.push(imp);
            if imports.len() >= 64 {
                break;
            }
        }
    }

    let mut sym_stmt = conn
        .prepare(
            "SELECT id, name, qualified_name, kind, signature, doc_summary, start_line, end_line, parent_name
             FROM symbols
             WHERE file_id = ?1
             ORDER BY start_line ASC, id ASC",
        )
        .map_err(|e| format!("查询文件符号失败：{e}"))?;
    let mut symbols = sym_stmt
        .query_map([file_id], |row| {
            Ok(OutlineSymbol {
                id: row.get(0)?,
                name: row.get(1)?,
                qualified_name: row.get(2)?,
                kind: row.get(3)?,
                signature: row.get(4)?,
                doc_summary: row.get(5)?,
                start_line: row.get::<_, i64>(6)?.max(1) as u32,
                end_line: row.get::<_, i64>(7)?.max(1) as u32,
                parent_name: row.get(8)?,
            })
        })
        .map_err(|e| format!("读取文件符号失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析文件符号失败：{e}"))?;

    let paginated = start_line.is_some_and(|l| l > 1);

    if !kind_filters.is_empty() || start_line.is_some() || end_line.is_some() {
        let min_line = start_line.unwrap_or(1);
        let max_line = end_line.unwrap_or(u32::MAX);
        symbols.retain(|sym| {
            matches_kind_filters(&sym.kind, &kind_filters)
                && sym.end_line >= min_line
                && sym.start_line <= max_line
        });
    }

    let total_symbols = symbols.len() as u64;
    if let Some(lim) = limit {
        symbols.truncate(lim.clamp(1, 500));
    }

    Ok(OutlineResult {
        path: exact_path,
        language,
        line_count: line_count.max(0) as u32,
        total_symbols,
        paginated,
        imports,
        symbols,
    })
}

pub fn query_symbol_detail(
    root: &Path,
    db_path: &Path,
    symbol_id: Option<i64>,
    name: Option<&str>,
    file_hint: Option<&str>,
    max_chars: usize,
) -> Result<SymbolDetail, String> {
    query_symbol_detail_range(
        root, db_path, symbol_id, name, file_hint, None, None, max_chars,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn query_symbol_detail_range(
    root: &Path,
    db_path: &Path,
    symbol_id: Option<i64>,
    name: Option<&str>,
    file_hint: Option<&str>,
    range_start_line: Option<u32>,
    range_end_line: Option<u32>,
    max_chars: usize,
) -> Result<SymbolDetail, String> {
    let conn = require_db(db_path)?;
    // Reserve ~360 chars for header, markdown fences, and continuation footer
    let total_budget = max_chars.clamp(500, 32_000);
    let code_budget = total_budget.saturating_sub(360).max(256);

    let (row, other_candidates) =
        resolve_symbol_with_candidates(&conn, symbol_id, name, file_hint)?;
    let (
        id,
        rel_path,
        language,
        sym_name,
        qname,
        kind,
        signature,
        doc_summary,
        start_line,
        end_line,
    ) = row;

    let abs_path = root.join(&rel_path);
    let content = fs::read_to_string(&abs_path)
        .map_err(|e| format!("无法读取符号所在源码文件 {rel_path}：{e}"))?;
    let lines: Vec<&str> = content.lines().collect();
    let sym_end_clamped = (end_line as usize).min(lines.len()) as u32;
    let total_lines = sym_end_clamped.saturating_sub(start_line).saturating_add(1);

    let req_start = range_start_line.unwrap_or(start_line).max(start_line);
    if req_start > sym_end_clamped {
        return Err(format!(
            "请求的起始行 L{req_start} 超出了符号 {qname} 的范围（L{start_line}-L{sym_end_clamped}）。"
        ));
    }
    let req_end = range_end_line
        .unwrap_or(sym_end_clamped)
        .min(sym_end_clamped)
        .max(req_start);

    let start_idx = req_start.saturating_sub(1) as usize;
    let end_idx = (req_end as usize).min(lines.len());

    let mut code = String::new();
    let mut code_chars = 0usize;
    let mut shown_end_line = req_start.saturating_sub(1);
    let mut budget_hit = false;
    if start_idx < end_idx {
        for (offset, line) in lines[start_idx..end_idx].iter().enumerate() {
            let line_no = (start_idx + offset + 1) as u32;
            let formatted = format!("{line_no:>4} | {line}\n");
            let formatted_chars = formatted.chars().count();
            if code_chars > 0 && code_chars + formatted_chars > code_budget {
                budget_hit = true;
                break;
            }
            code.push_str(&formatted);
            code_chars += formatted_chars;
            shown_end_line = line_no;
        }
    }
    if shown_end_line < req_start {
        shown_end_line = req_start;
    }

    let remaining_lines = sym_end_clamped.saturating_sub(shown_end_line);
    // Only mark truncated when maxChars budget cut the requested slice short
    let truncated = budget_hit;

    Ok(SymbolDetail {
        id,
        path: rel_path,
        language,
        name: sym_name,
        qualified_name: qname,
        kind,
        signature,
        doc_summary,
        start_line,
        end_line: sym_end_clamped,
        shown_start_line: req_start,
        shown_end_line,
        total_lines,
        remaining_lines,
        code,
        truncated,
        other_candidates,
    })
}

pub(crate) type SymbolRow = (
    i64,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    u32,
    u32,
);

fn path_matches_module_prefix(rel_path: &str, module_prefix: &str) -> bool {
    let norm_path = rel_path.replace('-', "_").to_lowercase();
    let norm_prefix = module_prefix
        .trim_matches(':')
        .replace("::", "/")
        .replace('-', "_")
        .to_lowercase();
    if norm_prefix.is_empty() {
        return false;
    }
    let stem_path = norm_path
        .rsplit_once('.')
        .map(|(head, _)| head)
        .unwrap_or(&norm_path);
    if stem_path == norm_prefix
        || stem_path.ends_with(&format!("/{norm_prefix}"))
        || stem_path.ends_with(&format!("/{norm_prefix}/mod"))
        || stem_path.ends_with(&format!("/{norm_prefix}/lib"))
        || stem_path.ends_with(&format!("/{norm_prefix}/index"))
    {
        return true;
    }
    norm_path.contains(&format!("/{norm_prefix}/"))
}

fn rank_symbol_rows(rows: &mut [SymbolRow], raw_name: &str) {
    let raw_lower = raw_name.to_lowercase();
    let match_tier = |row: &SymbolRow| -> u8 {
        if row.4 == raw_name {
            0 // Exact case-sensitive qualified_name
        } else if row.3 == raw_name {
            1 // Exact case-sensitive short name
        } else if row.4.to_lowercase() == raw_lower {
            2 // Case-insensitive qualified_name
        } else if row.3.to_lowercase() == raw_lower {
            3 // Case-insensitive short name
        } else {
            4
        }
    };
    let kind_rank = |k: &str| match k {
        "function" => 0,
        "method" => 1,
        "struct" | "class" | "interface" | "trait" | "enum" => 2,
        _ => 3,
    };
    rows.sort_by(|a, b| {
        let a_tier = match_tier(a);
        let b_tier = match_tier(b);
        let a_test = is_test_symbol(&a.1, &a.4);
        let b_test = is_test_symbol(&b.1, &b.4);
        a_tier
            .cmp(&b_tier)
            .then_with(|| a_test.cmp(&b_test))
            .then_with(|| kind_rank(&a.5).cmp(&kind_rank(&b.5)))
            .then_with(|| a.0.cmp(&b.0))
    });
}

pub(crate) fn resolve_symbol_with_candidates(
    conn: &Connection,
    symbol_id: Option<i64>,
    name: Option<&str>,
    file_hint: Option<&str>,
) -> Result<(SymbolRow, Vec<SymbolCandidate>), String> {
    if let Some(id) = symbol_id {
        let row = conn
            .query_row(
                "SELECT s.id, f.rel_path, f.language, s.name, s.qualified_name, s.kind,
                        s.signature, s.doc_summary, s.start_line, s.end_line
                 FROM symbols s JOIN files f ON s.file_id = f.id
                 WHERE s.id = ?1",
                [id],
                map_symbol_row,
            )
            .optional()
            .map_err(|e| format!("查询符号失败：{e}"))?
            .ok_or_else(|| format!("索引中未找到符号 ID：{id}"))?;
        return Ok((row, Vec::new()));
    }

    let raw_name = name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("请提供 symbolId 或 name 参数。")?;
    let file_like = file_hint
        .map(|s| format!("%{}%", s.trim().replace('\\', "/")))
        .filter(|s| s != "%%");

    let mut stmt = conn
        .prepare(
            "SELECT s.id, f.rel_path, f.language, s.name, s.qualified_name, s.kind,
                    s.signature, s.doc_summary, s.start_line, s.end_line
             FROM symbols s JOIN files f ON s.file_id = f.id
             WHERE (LOWER(s.qualified_name) = LOWER(?1) OR LOWER(s.name) = LOWER(?1))
               AND (?2 IS NULL OR f.rel_path LIKE ?2)
             LIMIT 32",
        )
        .map_err(|e| format!("查询符号失败：{e}"))?;
    let mut matches: Vec<SymbolRow> = stmt
        .query_map(params![raw_name, file_like], map_symbol_row)
        .map_err(|e| format!("查询符号失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析符号失败：{e}"))?;

    // Fallback: module/path-qualified names like `capabilities::prepare`, `teams::respawn::prepare`, or `api.setKillSwitch`
    if matches.is_empty()
        && let Some((prefix, short_name)) = raw_name
            .rsplit_once("::")
            .or_else(|| raw_name.rsplit_once('.'))
        && !prefix.is_empty()
        && !short_name.is_empty()
    {
        let mut mod_stmt = conn
            .prepare(
                "SELECT s.id, f.rel_path, f.language, s.name, s.qualified_name, s.kind,
                        s.signature, s.doc_summary, s.start_line, s.end_line
                 FROM symbols s JOIN files f ON s.file_id = f.id
                 WHERE LOWER(s.name) = LOWER(?1)
                   AND (?2 IS NULL OR f.rel_path LIKE ?2)
                 LIMIT 64",
            )
            .map_err(|e| format!("按模块限定名查询符号失败：{e}"))?;
        let suffix_q = format!("::{}", raw_name.to_lowercase());
        let suffix_dot = format!(".{}", raw_name.to_lowercase());
        let mod_rows: Vec<SymbolRow> = mod_stmt
            .query_map(params![short_name, file_like], map_symbol_row)
            .map_err(|e| format!("按模块限定名查询符号失败：{e}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("解析符号失败：{e}"))?;
        matches = mod_rows
            .into_iter()
            .filter(|row| {
                let qlow = row.4.to_lowercase();
                qlow.ends_with(&suffix_q)
                    || qlow.ends_with(&suffix_dot)
                    || path_matches_module_prefix(&row.1, prefix)
            })
            .collect();
    }

    if matches.is_empty() {
        return Err(format!("索引中未找到符号：{raw_name}"));
    }

    rank_symbol_rows(&mut matches, raw_name);
    let primary = matches.remove(0);
    let others = matches
        .into_iter()
        .take(8)
        .map(|row| SymbolCandidate {
            id: row.0,
            path: row.1,
            name: row.3,
            qualified_name: row.4,
            kind: row.5,
            start_line: row.8,
            end_line: row.9,
        })
        .collect();
    Ok((primary, others))
}

fn map_symbol_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SymbolRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
        row.get::<_, i64>(8)?.max(1) as u32,
        row.get::<_, i64>(9)?.max(1) as u32,
    ))
}

fn aggregate_call_edges(raw: Vec<CallEdgeView>) -> Vec<CallEdgeView> {
    let mut out = Vec::<CallEdgeView>::new();
    let mut index_by_key = HashMap::<(Option<i64>, String, String, String), usize>::new();
    for mut edge in raw {
        let key = (
            edge.symbol_id,
            edge.qualified_name.clone(),
            edge.path.clone(),
            edge.relation.clone(),
        );
        if let Some(&idx) = index_by_key.get(&key) {
            let existing = &mut out[idx];
            if !existing.lines.contains(&edge.line) {
                existing.lines.push(edge.line);
                existing.lines.sort_unstable();
                existing.line = existing.lines[0];
            }
        } else {
            if edge.lines.is_empty() {
                edge.lines.push(edge.line);
            }
            index_by_key.insert(key, out.len());
            out.push(edge);
        }
    }
    out
}

pub(crate) fn format_line_list(lines: &[u32], fallback: u32) -> String {
    if lines.is_empty() {
        return format!("L{fallback}");
    }
    if lines.len() == 1 {
        return format!("L{}", lines[0]);
    }
    let shown: Vec<String> = lines.iter().take(6).map(|l| format!("L{l}")).collect();
    if lines.len() > 6 {
        format!("{}, +{} more", shown.join(", "), lines.len() - 6)
    } else {
        shown.join(", ")
    }
}

pub fn query_call_graph(
    db_path: &Path,
    symbol_id: Option<i64>,
    name: Option<&str>,
    file_hint: Option<&str>,
    direction: &str,
    limit: usize,
) -> Result<CallGraphResult, String> {
    let conn = require_db(db_path)?;
    let limit = limit.clamp(1, 60);
    let fetch_cap = (limit * 4).clamp(40, 240) as i64;
    let (row, other_candidates) =
        resolve_symbol_with_candidates(&conn, symbol_id, name, file_hint)?;
    let (id, rel_path, _, sym_name, qname, _, _, _, start_line, end_line) = row;

    let want_callers = matches!(direction, "callers" | "both" | "");
    let want_callees = matches!(direction, "callees" | "both" | "");

    let mut callers = Vec::new();
    let mut total_callers = 0u64;
    if want_callers {
        total_callers = conn
            .query_row(
                "SELECT COUNT(DISTINCT e.src_symbol_id || ':' || e.kind) FROM edges e WHERE e.dst_symbol_id = ?1 AND e.src_symbol_id != ?1",
                [id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|e| format!("统计调用方数量失败：{e}"))?
            .max(0) as u64;

        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.name, s.qualified_name, s.kind, f.rel_path, e.line,
                        e.confidence, e.dst_name, e.dst_qualifier, e.call_style, e.kind
                 FROM edges e
                 JOIN symbols s ON e.src_symbol_id = s.id
                 JOIN files f ON e.src_file_id = f.id
                 WHERE e.dst_symbol_id = ?1
                   AND e.src_symbol_id != ?1
                 ORDER BY CASE e.confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                          CASE e.kind WHEN 'route' THEN 0 WHEN 'ffi' THEN 1 WHEN 'dispatch' THEN 2 WHEN 'calls' THEN 3 WHEN 'callback' THEN 4 WHEN 'renders' THEN 5 ELSE 6 END,
                          f.rel_path ASC, e.line ASC
                 LIMIT ?2",
            )
            .map_err(|e| format!("查询调用方失败：{e}"))?;
        let raw_callers = stmt
            .query_map(params![id, fetch_cap], |row| {
                let dst_name: String = row.get(7)?;
                let dst_qual: String = row.get(8)?;
                let style: String = row.get(9)?;
                let relation: String = row.get(10)?;
                let line = row.get::<_, i64>(5)?.max(1) as u32;
                Ok(CallEdgeView {
                    direction: "caller".into(),
                    call_site: format_call_site(&dst_name, &dst_qual, &style, &relation),
                    relation,
                    symbol_id: Some(row.get(0)?),
                    name: row.get(1)?,
                    qualified_name: row.get(2)?,
                    kind: row.get(3)?,
                    path: row.get(4)?,
                    line,
                    lines: vec![line],
                    confidence: row.get(6)?,
                })
            })
            .map_err(|e| format!("读取调用方失败：{e}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("解析调用方失败：{e}"))?;
        callers = aggregate_call_edges(raw_callers);
        callers.truncate(limit);
    }

    let mut callees = Vec::new();
    let mut total_callees = 0u64;
    if want_callees {
        total_callees = conn
            .query_row(
                "SELECT COUNT(DISTINCT COALESCE(CAST(e.dst_symbol_id AS TEXT), e.dst_name) || ':' || e.kind) FROM edges e WHERE e.src_symbol_id = ?1",
                [id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|e| format!("统计被调用方数量失败：{e}"))?
            .max(0) as u64;

        let mut stmt = conn
            .prepare(
                "SELECT e.dst_symbol_id,
                        COALESCE(s.name, e.dst_name) AS name,
                        COALESCE(s.qualified_name, e.dst_name) AS qname,
                        COALESCE(s.kind, 'external') AS kind,
                        COALESCE(f.rel_path, '') AS path,
                        e.line,
                        CASE WHEN e.dst_symbol_id IS NOT NULL THEN e.confidence ELSE 'external' END AS conf,
                        e.dst_name, e.dst_qualifier, e.call_style, e.kind
                 FROM edges e
                 LEFT JOIN symbols s ON e.dst_symbol_id = s.id
                 LEFT JOIN files f ON s.file_id = f.id
                 WHERE e.src_symbol_id = ?1
                 ORDER BY CASE WHEN e.dst_symbol_id IS NOT NULL THEN 0 ELSE 1 END,
                          CASE e.confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                          CASE e.kind WHEN 'route' THEN 0 WHEN 'ffi' THEN 1 WHEN 'dispatch' THEN 2 WHEN 'calls' THEN 3 WHEN 'callback' THEN 4 WHEN 'renders' THEN 5 ELSE 6 END,
                          e.line ASC
                 LIMIT ?2",
            )
            .map_err(|e| format!("查询被调用方失败：{e}"))?;
        let raw_callees = stmt
            .query_map(params![id, fetch_cap], |row| {
                let dst_name: String = row.get(7)?;
                let dst_qual: String = row.get(8)?;
                let style: String = row.get(9)?;
                let relation: String = row.get(10)?;
                let line = row.get::<_, i64>(5)?.max(1) as u32;
                Ok(CallEdgeView {
                    direction: "callee".into(),
                    call_site: format_call_site(&dst_name, &dst_qual, &style, &relation),
                    relation,
                    symbol_id: row.get(0)?,
                    name: row.get(1)?,
                    qualified_name: row.get(2)?,
                    kind: row.get(3)?,
                    path: row.get(4)?,
                    line,
                    lines: vec![line],
                    confidence: row.get(6)?,
                })
            })
            .map_err(|e| format!("读取被调用方失败：{e}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("解析被调用方失败：{e}"))?;
        callees = aggregate_call_edges(raw_callees);
        callees.truncate(limit);
    }

    let mut imp_stmt = conn
        .prepare(
            "SELECT i.target FROM imports i
             JOIN files f ON i.file_id = f.id
             WHERE f.rel_path = ?1
             ORDER BY i.id ASC LIMIT 32",
        )
        .map_err(|e| format!("查询导入失败：{e}"))?;
    let imports = imp_stmt
        .query_map([&rel_path], |row| row.get::<_, String>(0))
        .map_err(|e| format!("读取导入失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析导入失败：{e}"))?;

    Ok(CallGraphResult {
        target_symbol_id: id,
        target_name: sym_name,
        target_qualified_name: qname,
        target_path: rel_path,
        target_start_line: start_line,
        target_end_line: end_line,
        total_callers,
        total_callees,
        callers,
        callees,
        imports,
        other_candidates,
    })
}

pub fn format_overview_compact(overview: &OverviewResult, max_chars: usize) -> String {
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 120usize;
    let mut out = format!(
        "Codebase Overview: {} files, {} symbols, {}/{} edges resolved, {} lines\n",
        overview.total_files,
        overview.total_symbols,
        overview.resolved_edges,
        overview.total_edges,
        overview.total_lines
    );
    let mut out_chars = out.chars().count();

    if !overview.excluded_submodules.is_empty() || !overview.excluded_dirs.is_empty() {
        let mut parts = Vec::new();
        if !overview.excluded_submodules.is_empty() {
            parts.push(format!(
                "submodules=[{}]",
                overview.excluded_submodules.join(", ")
            ));
        }
        if !overview.excluded_dirs.is_empty() {
            parts.push(format!("dirs=[{}]", overview.excluded_dirs.join(", ")));
        }
        let line = format!("Excluded (pruned): {}\n", parts.join("; "));
        out_chars += line.chars().count();
        out.push_str(&line);
    }

    if !overview.languages.is_empty() {
        let header = "\nLanguages:\n";
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(header);
            out_chars += header.len();
            for l in overview.languages.iter().take(10) {
                let line = format!(
                    "- {}: {} files, {} symbols, {} lines\n",
                    l.language, l.files, l.symbols, l.lines
                );
                let c = line.chars().count();
                if out_chars + c + reserve > max_chars {
                    break;
                }
                out.push_str(&line);
                out_chars += c;
            }
        }
    }
    if !overview.directories.is_empty() {
        let header = "\nDirectories:\n";
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(header);
            out_chars += header.len();
            for (shown, d) in overview.directories.iter().take(20).enumerate() {
                let line = format!("- {} ({} files, {} symbols)\n", d.path, d.files, d.symbols);
                let c = line.chars().count();
                if out_chars + c + reserve > max_chars {
                    let omitted = overview.directories.len().saturating_sub(shown);
                    out.push_str(&format!(
                        "…({omitted} more directories omitted; increase maxChars)\n"
                    ));
                    return out;
                }
                out.push_str(&line);
                out_chars += c;
            }
        }
    }
    if !overview.key_files.is_empty() {
        let header = "\nKey Files (by importers, references & symbols):\n";
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(header);
            out_chars += header.len();
            for (shown, f) in overview.key_files.iter().take(15).enumerate() {
                let line = format!(
                    "- {} [{}] ({} importers, {} incoming refs, {} symbols, {} lines)\n",
                    f.path, f.language, f.importer_count, f.incoming_refs, f.symbols, f.lines
                );
                let c = line.chars().count();
                if out_chars + c + reserve > max_chars {
                    let omitted = overview.key_files.len().saturating_sub(shown);
                    out.push_str(&format!(
                        "…({omitted} more key files omitted; increase maxChars)\n"
                    ));
                    return out;
                }
                out.push_str(&line);
                out_chars += c;
            }
        }
    }
    out
}

pub fn format_search_compact(query: &str, hits: &[SearchHit], max_chars: usize) -> String {
    if hits.is_empty() {
        return format!("No index matches found for \"{query}\".");
    }
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 120usize;
    let mut out = format!("Index Search \"{query}\" ({} matches):\n", hits.len());
    let mut out_chars = out.chars().count();

    for (idx, h) in hits.iter().enumerate() {
        let id_tag = h.symbol_id.map(|id| format!(" #{id}")).unwrap_or_default();
        let span = format_line_span(h.start_line, h.end_line);
        let mut entry = format!(
            "{}. [{}{}] {} ({}:{span})\n",
            idx + 1,
            h.kind,
            id_tag,
            h.qualified_name,
            h.path
        );
        if !h.signature.is_empty() {
            entry.push_str(&format!("   sig: {}\n", h.signature));
        }
        if !h.hit_lines.is_empty() {
            for hl in &h.hit_lines {
                entry.push_str(&format!("   L{}: {}\n", hl.line, hl.text));
            }
        } else if !h.snippet.is_empty() && h.snippet != h.signature {
            let clean = h.snippet.replace('\n', " ");
            entry.push_str(&format!("   match: {clean}\n"));
        }
        let c = entry.chars().count();
        if idx > 0 && out_chars + c + reserve > max_chars {
            let omitted = hits.len().saturating_sub(idx);
            out.push_str(&format!(
                "…({omitted} more matches omitted due to maxChars={max_chars}; increase maxChars or add kind/pathPrefix filters)\n"
            ));
            break;
        }
        out.push_str(&entry);
        out_chars += c;
    }
    out
}

pub fn format_outline_compact(outline: &OutlineResult, max_chars: usize) -> String {
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 190usize;
    let total = outline.total_symbols.max(outline.symbols.len() as u64);
    let sym_count_note = if outline.symbols.len() as u64 != total {
        format!("{}/{} symbols", outline.symbols.len(), total)
    } else {
        format!("{total} symbols")
    };
    let mut out = format!(
        "Outline: {} [{}] ({} lines, {})\n",
        outline.path, outline.language, outline.line_count, sym_count_note
    );
    if !outline.paginated && !outline.imports.is_empty() {
        out.push_str("Imports: ");
        out.push_str(
            &outline
                .imports
                .iter()
                .take(16)
                .cloned()
                .collect::<Vec<_>>()
                .join(", "),
        );
        if outline.imports.len() > 16 {
            out.push_str(&format!(" (+{} more)", outline.imports.len() - 16));
        }
        out.push('\n');
    }

    let mut out_chars = out.chars().count();
    if !outline.symbols.is_empty() {
        out.push_str("Symbols:\n");
        out_chars += "Symbols:\n".len();
        let mut shown = 0usize;
        let mut truncated_by_budget = false;

        for (idx, sym) in outline.symbols.iter().enumerate() {
            let indent = if sym.parent_name.is_empty() { "" } else { "  " };
            let span = format_line_span(sym.start_line, sym.end_line);
            let line = format!(
                "{indent}- #{} [{}] {} ({span}): {}\n",
                sym.id, sym.kind, sym.qualified_name, sym.signature
            );
            let line_chars = line.chars().count();
            if shown > 0 && out_chars + line_chars + reserve > max_chars {
                let remaining_symbols = (total as usize).saturating_sub(idx);
                let next_start = sym.start_line;
                let remaining_lines = outline
                    .line_count
                    .saturating_sub(next_start.saturating_sub(1));
                out.push_str(&format!(
                    "…(truncated: {remaining_symbols} symbols remaining starting at L{next_start}, ~{remaining_lines} lines left of {}; pass startLine={next_start}, kind=\"function,method\", or increase maxChars)\n",
                    outline.line_count
                ));
                truncated_by_budget = true;
                break;
            }
            out.push_str(&line);
            out_chars += line_chars;
            shown += 1;
        }
        if !truncated_by_budget && (shown as u64) < total {
            let remaining_symbols = (total as usize).saturating_sub(shown);
            let next_hint = outline
                .symbols
                .last()
                .map(|s| s.start_line.saturating_add(1))
                .unwrap_or(1);
            out.push_str(&format!(
                "…({remaining_symbols} more symbols omitted by limit={shown}; increase limit or pass startLine={next_hint})\n"
            ));
        }
    }
    out
}

pub(crate) fn format_other_candidates_note(
    target_name: &str,
    others: &[SymbolCandidate],
) -> String {
    if others.is_empty() {
        return String::new();
    }
    let mut note = format!(
        "Note: {} other symbol(s) also match \"{target_name}\" (pass symbolId or path/module::name to disambiguate):\n",
        others.len()
    );
    for cand in others.iter().take(6) {
        let span = format_line_span(cand.start_line, cand.end_line);
        note.push_str(&format!(
            "- #{} [{}] {} ({}:{span})\n",
            cand.id, cand.kind, cand.qualified_name, cand.path
        ));
    }
    note
}

pub fn format_symbol_compact(detail: &SymbolDetail, _max_chars: usize) -> String {
    let range_note = if detail.shown_start_line != detail.start_line
        || detail.shown_end_line != detail.end_line
    {
        format!(
            ", showing L{}-L{} of {} lines",
            detail.shown_start_line, detail.shown_end_line, detail.total_lines
        )
    } else {
        format!(", {} lines", detail.total_lines)
    };
    let mut out = format!(
        "Symbol #{} [{}] {} ({}:L{}-L{}{})\n",
        detail.id,
        detail.kind,
        detail.qualified_name,
        detail.path,
        detail.start_line,
        detail.end_line,
        range_note
    );
    if !detail.doc_summary.is_empty() {
        out.push_str(&format!("Doc: {}\n", detail.doc_summary));
    }
    let fence = if detail.code.contains("```") {
        "````"
    } else {
        "```"
    };
    out.push_str(fence);
    out.push_str(&detail.language);
    out.push('\n');
    out.push_str(&detail.code);
    if !detail.code.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(fence);
    out.push('\n');
    if detail.truncated && detail.remaining_lines > 0 {
        let next_line = detail.shown_end_line.saturating_add(1);
        out.push_str(&format!(
            "…(truncated by maxChars: {} lines remaining in this symbol: L{}-L{}; pass symbolId={}, startLine={} or increase maxChars to continue)\n",
            detail.remaining_lines, next_line, detail.end_line, detail.id, next_line
        ));
    } else if detail.remaining_lines > 0 {
        let next_line = detail.shown_end_line.saturating_add(1);
        out.push_str(&format!(
            "…(requested slice complete; {} more lines follow in this symbol: L{}-L{}; pass symbolId={}, startLine={} to continue)\n",
            detail.remaining_lines, next_line, detail.end_line, detail.id, next_line
        ));
    } else if detail.truncated {
        out.push_str(
            "…(truncated due to maxChars budget; increase maxChars to view full symbol)\n",
        );
    }
    if !detail.other_candidates.is_empty() {
        out.push_str(&format_other_candidates_note(
            &detail.name,
            &detail.other_candidates,
        ));
    }
    out
}

pub fn format_call_graph_compact(graph: &CallGraphResult, max_chars: usize) -> String {
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 130usize;
    let target_span = format_line_span(graph.target_start_line, graph.target_end_line);
    let mut out = format!(
        "Call Graph for #{} {} ({}:{target_span})\n",
        graph.target_symbol_id, graph.target_qualified_name, graph.target_path
    );
    if !graph.other_candidates.is_empty() {
        out.push_str(&format_other_candidates_note(
            &graph.target_name,
            &graph.other_candidates,
        ));
    }
    let mut out_chars = out.chars().count();

    if !graph.callers.is_empty() {
        let header = format!(
            "\nCallers ({} shown / {} total):\n",
            graph.callers.len(),
            graph.total_callers.max(graph.callers.len() as u64)
        );
        out.push_str(&header);
        out_chars += header.chars().count();
        for (shown, edge) in graph.callers.iter().enumerate() {
            let id_tag = edge
                .symbol_id
                .map(|id| format!(" #{id}"))
                .unwrap_or_default();
            let rel_tag = if edge.relation != "calls" {
                format!("[{}]", edge.relation)
            } else {
                String::new()
            };
            let site_tag = if edge.call_site.is_empty() {
                String::new()
            } else {
                format!(" via `{}`", edge.call_site)
            };
            let line_label = format_line_list(&edge.lines, edge.line);
            let line = format!(
                "- [{}]{rel_tag}[{}{}] {} ({}:{line_label}){}\n",
                edge.confidence, edge.kind, id_tag, edge.qualified_name, edge.path, site_tag
            );
            let c = line.chars().count();
            if shown > 0 && out_chars + c + reserve > max_chars {
                let omitted = graph.callers.len().saturating_sub(shown);
                out.push_str(&format!(
                    "…({omitted} more callers omitted; increase maxChars)\n"
                ));
                return out;
            }
            out.push_str(&line);
            out_chars += c;
        }
    } else {
        out.push_str("\nCallers: (none indexed)\n");
        out_chars = out.chars().count();
    }

    if !graph.callees.is_empty() {
        let header = format!(
            "\nCallees ({} shown / {} total):\n",
            graph.callees.len(),
            graph.total_callees.max(graph.callees.len() as u64)
        );
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(&header);
            out_chars += header.chars().count();
            for (shown, edge) in graph.callees.iter().enumerate() {
                let id_tag = edge
                    .symbol_id
                    .map(|id| format!(" #{id}"))
                    .unwrap_or_default();
                let rel_tag = if edge.relation != "calls" {
                    format!("[{}]", edge.relation)
                } else {
                    String::new()
                };
                let line_label = format_line_list(&edge.lines, edge.line);
                let loc = if edge.path.is_empty() {
                    format!("at {line_label}")
                } else {
                    format!("{} (at {line_label})", edge.path)
                };
                let site_tag = if edge.call_site.is_empty() {
                    String::new()
                } else {
                    format!(" via `{}`", edge.call_site)
                };
                let line = format!(
                    "- [{}]{rel_tag}[{}{}] {} -> {loc}{}\n",
                    edge.confidence, edge.kind, id_tag, edge.qualified_name, site_tag
                );
                let c = line.chars().count();
                if shown > 0 && out_chars + c + reserve > max_chars {
                    let omitted = graph.callees.len().saturating_sub(shown);
                    out.push_str(&format!(
                        "…({omitted} more callees omitted; increase maxChars)\n"
                    ));
                    return out;
                }
                out.push_str(&line);
                out_chars += c;
            }
        }
    }
    out
}
