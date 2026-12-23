use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    path::Path,
};

use regex::RegexBuilder;
use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    model::{
        BatchSymbolEntry, BatchSymbolsResult, ExploreCodeSlice, ExploreFlowStep,
        ExploreRelatedSymbol, ExploreResult, FileLineRange, ImpactEntry, ImpactResult,
        IndexedGrepHit, IndexedGrepResult, SymbolCandidate,
    },
    query::{
        SearchParams, format_call_site, format_line_list, format_line_span, is_test_path,
        is_test_symbol, query_search_with_root, require_db, resolve_symbol_with_candidates,
    },
    tokenize::{contains_cjk, extract_exact_identifiers, extract_query_tokens},
};

struct LoadedSymbol {
    id: i64,
    path: String,
    language: String,
    qualified_name: String,
    kind: String,
    signature: String,
    start_line: u32,
    end_line: u32,
}

fn load_symbol_by_id(conn: &Connection, id: i64) -> Result<Option<LoadedSymbol>, String> {
    conn.query_row(
        "SELECT s.id, f.rel_path, f.language, s.qualified_name, s.kind,
                s.signature, s.start_line, s.end_line
         FROM symbols s
         JOIN files f ON s.file_id = f.id
         WHERE s.id = ?1",
        [id],
        |row| {
            Ok(LoadedSymbol {
                id: row.get(0)?,
                path: row.get(1)?,
                language: row.get(2)?,
                qualified_name: row.get(3)?,
                kind: row.get(4)?,
                signature: row.get(5)?,
                start_line: row.get::<_, i64>(6)?.max(1) as u32,
                end_line: row.get::<_, i64>(7)?.max(1) as u32,
            })
        },
    )
    .optional()
    .map_err(|e| format!("读取符号失败：{e}"))
}

fn read_file_lines_cached<'a>(
    root: &Path,
    rel_path: &str,
    cache: &'a mut HashMap<String, Vec<String>>,
) -> &'a [String] {
    cache.entry(rel_path.to_owned()).or_insert_with(|| {
        fs::read_to_string(root.join(rel_path))
            .map(|s| s.lines().map(str::to_owned).collect())
            .unwrap_or_default()
    })
}

fn format_lines_range(
    lines: &[String],
    start_line: u32,
    end_line: u32,
    char_budget: usize,
) -> (String, u32, bool) {
    if lines.is_empty() {
        return (String::new(), start_line, false);
    }
    let start_idx = start_line.saturating_sub(1) as usize;
    let end_idx = (end_line as usize).min(lines.len());
    if start_idx >= end_idx {
        return (String::new(), start_line, false);
    }
    let mut out = String::new();
    let mut used = 0usize;
    let mut last_line = start_line.saturating_sub(1);
    let mut truncated = false;
    for (offset, line) in lines[start_idx..end_idx].iter().enumerate() {
        let ln = (start_idx + offset + 1) as u32;
        let formatted = format!("{ln:>4} | {line}\n");
        let fc = formatted.chars().count();
        if used > 0 && used + fc > char_budget {
            truncated = true;
            break;
        }
        out.push_str(&formatted);
        used += fc;
        last_line = ln;
    }
    if last_line < start_line {
        last_line = start_line;
    }
    (out, last_line, truncated)
}

/// Estimates formatted char length for `[start_line..=end_line]` (`"{ln:>4} | {line}\n"`).
fn estimate_formatted_chars(lines: &[String], start_line: u32, end_line: u32) -> usize {
    if lines.is_empty() {
        return 0;
    }
    let start_idx = start_line.saturating_sub(1) as usize;
    let end_idx = (end_line as usize).min(lines.len());
    if start_idx >= end_idx {
        return 0;
    }
    lines[start_idx..end_idx]
        .iter()
        .map(|line| line.chars().count() + 8)
        .sum()
}

/// Water-filling budget allocator: small items take only what they need and return
/// surplus budget to larger items so no character budget is stranded on short symbols.
fn water_fill_budgets(needs: &[usize], total_budget: usize, min_floor: usize) -> Vec<usize> {
    let n = needs.len();
    if n == 0 {
        return Vec::new();
    }
    let mut alloc = vec![0usize; n];
    let mut active: Vec<usize> = (0..n).collect();
    let mut remaining = total_budget;

    while !active.is_empty() && remaining > 0 {
        let share = (remaining / active.len()).max(1);
        let mut next_active = Vec::with_capacity(active.len());
        let mut progressed = false;
        for &idx in &active {
            if needs[idx] <= share {
                let take = needs[idx].min(remaining);
                alloc[idx] = take;
                remaining = remaining.saturating_sub(take);
                progressed = true;
            } else {
                next_active.push(idx);
            }
        }
        if !progressed {
            let count = next_active.len();
            let base = (remaining / count).max(min_floor.min(remaining));
            let mut rem = remaining.saturating_sub(base * count);
            for &idx in &next_active {
                let extra = if rem > 0 {
                    rem -= 1;
                    1
                } else {
                    0
                };
                alloc[idx] = (base + extra).min(needs[idx]);
            }
            break;
        }
        active = next_active;
    }
    alloc
}

/// Renders either the full symbol (if <= `max_intact_lines`) or a smart stitched slice around
/// `focus_lines` (header + merged +-12-line windows around hit/call lines) within `char_budget`.
fn render_smart_symbol_slice(
    lines: &[String],
    start_line: u32,
    end_line: u32,
    focus_lines: &[u32],
    char_budget: usize,
    max_intact_lines: u32,
) -> (String, u32, u32, bool) {
    if lines.is_empty() {
        return (String::new(), start_line, end_line, false);
    }
    let clamped_end = (end_line as usize).min(lines.len()) as u32;
    let span = clamped_end.saturating_sub(start_line).saturating_add(1);

    if span <= max_intact_lines {
        let (code, last_ln, trunc) = format_lines_range(lines, start_line, clamped_end, char_budget);
        return (code, start_line, last_ln, trunc);
    }

    let mut windows: Vec<(u32, u32)> = Vec::new();
    let header_end = (start_line + 7).min(clamped_end);
    windows.push((start_line, header_end));

    let valid_focus: Vec<u32> = focus_lines
        .iter()
        .copied()
        .filter(|&l| l >= start_line && l <= clamped_end)
        .collect();

    if valid_focus.is_empty() {
        let body_end = (start_line + 34).min(clamped_end);
        windows.push((start_line, body_end));
    } else {
        for &fl in valid_focus.iter().take(4) {
            let ws = fl.saturating_sub(10).max(start_line);
            let we = (fl + 12).min(clamped_end);
            windows.push((ws, we));
        }
    }

    windows.sort_by_key(|w| w.0);
    let mut merged: Vec<(u32, u32)> = Vec::new();
    for (ws, we) in windows {
        if let Some(last) = merged.last_mut()
            && ws <= last.1.saturating_add(2) {
                last.1 = last.1.max(we);
                continue;
            }
        merged.push((ws, we));
    }

    let mut code = String::new();
    let mut used = 0usize;
    let mut prev_end = 0u32;
    let mut shown_end = start_line;
    let mut sliced = false;

    for (ws, we) in merged {
        if prev_end > 0 && ws > prev_end + 1 {
            let sep = format!("     | ... (L{}-L{} omitted) ...\n", prev_end + 1, ws - 1);
            let sc = sep.chars().count();
            if used + sc > char_budget {
                sliced = true;
                break;
            }
            code.push_str(&sep);
            used += sc;
            sliced = true;
        }
        let start_idx = ws.saturating_sub(1) as usize;
        let end_idx = (we as usize).min(lines.len());
        for (offset, line) in lines[start_idx..end_idx].iter().enumerate() {
            let ln = (start_idx + offset + 1) as u32;
            let formatted = format!("{ln:>4} | {line}\n");
            let fc = formatted.chars().count();
            if used > 0 && used + fc > char_budget {
                sliced = true;
                break;
            }
            code.push_str(&formatted);
            used += fc;
            shown_end = ln;
        }
        prev_end = we;
        if sliced && used >= char_budget {
            break;
        }
    }

    if shown_end < clamped_end {
        sliced = true;
    }
    (code, start_line, shown_end, sliced)
}

// ---------------------------------------------------------------------------
// 1. AST-Attributed Indexed Grep (`action="grep"`)
// ---------------------------------------------------------------------------

pub struct GrepParams<'a> {
    pub pattern: &'a str,
    pub is_regex: bool,
    pub case_sensitive: bool,
    pub language: Option<&'a str>,
    pub path_prefix: Option<&'a str>,
    pub limit: usize,
}

pub fn query_grep(
    root: &Path,
    db_path: &Path,
    params_in: GrepParams<'_>,
) -> Result<IndexedGrepResult, String> {
    let conn = require_db(db_path)?;
    let pattern = params_in.pattern.trim();
    if pattern.is_empty() {
        return Err("grep 的 pattern / query 不能为空。".into());
    }
    let limit = params_in.limit.clamp(1, 100);
    let lang_filter = params_in.language.map(str::trim).filter(|s| !s.is_empty());
    let path_filter = params_in
        .path_prefix
        .map(|s| s.trim().trim_start_matches("./").replace('\\', "/"))
        .filter(|s| !s.is_empty());
    let path_like = path_filter.as_ref().map(|p| format!("{p}%"));
    let is_single_file = path_filter.as_deref().is_some_and(|p| {
        p.rsplit('/').next().is_some_and(|tail| tail.contains('.'))
    });

    let compiled_re = if params_in.is_regex {
        Some(
            RegexBuilder::new(pattern)
                .case_insensitive(!params_in.case_sensitive)
                .build()
                .map_err(|e| format!("无效正则表达式 `{pattern}`：{e}"))?,
        )
    } else {
        None
    };
    let pat_lower = pattern.to_lowercase();
    let wants_tests = pat_lower.contains("test")
        || path_filter
            .as_deref()
            .is_some_and(|p| p.to_lowercase().contains("test"));

    let mut files = Vec::<(i64, String, String)>::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, rel_path, language
                 FROM files
                 WHERE (?1 IS NULL OR language = ?1)
                   AND (?2 IS NULL OR rel_path LIKE ?2)
                 ORDER BY rel_path ASC",
            )
            .map_err(|e| format!("查询索引文件列表失败：{e}"))?;
        let rows = stmt
            .query_map(params![lang_filter, path_like], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("读取索引文件列表失败：{e}"))?;
        for row in rows {
            files.push(row.map_err(|e| format!("解析索引文件列表失败：{e}"))?);
        }
    }

    if !wants_tests {
        files.sort_by_key(|(_, path, lang)| {
            let test_bucket = if is_test_path(path) { 2 } else { 0 };
            let non_code_bucket = if matches!(lang.as_str(), "json" | "yaml" | "toml") {
                1
            } else {
                0
            };
            (test_bucket + non_code_bucket, path.clone())
        });
    }

    let scanned_files = files.len() as u64;

    let mut sym_lookup = conn
        .prepare(
            "SELECT id, qualified_name, kind
             FROM symbols
             WHERE file_id = ?1 AND start_line <= ?2 AND end_line >= ?2
             ORDER BY (end_line - start_line) ASC, start_line DESC
             LIMIT 1",
        )
        .map_err(|e| format!("准备符号归属查询失败：{e}"))?;

    let mut caller_cnt_stmt = conn
        .prepare("SELECT COUNT(*) FROM edges WHERE dst_symbol_id = ?1 AND src_symbol_id != ?1")
        .map_err(|e| format!("准备调用方计数查询失败：{e}"))?;

    // First pass: scan all matching lines per file (preserving priority order) so we know
    // exact per-file totals and never drop hits via a hardcoded 6-per-file cap when `limit`
    // has room; when total matches exceed `limit`, allocate per-file quotas fairly via
    // water-filling so every matched file gets coverage and hidden counts are reported accurately.
    struct FileMatches {
        file_id: i64,
        rel_path: String,
        language: String,
        lines: Vec<(u32, String)>,
        total_in_file: u64,
    }

    let mut per_file_matches = Vec::<FileMatches>::new();
    let mut per_file_totals = BTreeMap::<String, u64>::new();
    let mut total_matches = 0u64;

    for (file_id, rel_path, language) in files {
        let Ok(content) = fs::read_to_string(root.join(&rel_path)) else {
            continue;
        };
        let mut matched_lines = Vec::<(u32, String)>::new();
        let mut file_total = 0u64;
        for (idx, line) in content.lines().enumerate() {
            let matched = if let Some(ref re) = compiled_re {
                re.is_match(line)
            } else if params_in.case_sensitive {
                line.contains(pattern)
            } else {
                line.to_lowercase().contains(&pat_lower)
            };
            if !matched {
                continue;
            }
            file_total += 1;
            total_matches += 1;
            if matched_lines.len() < limit {
                matched_lines.push(((idx + 1) as u32, line.to_owned()));
            }
        }
        if file_total > 0 {
            per_file_totals.insert(rel_path.clone(), file_total);
            per_file_matches.push(FileMatches {
                file_id,
                rel_path,
                language,
                lines: matched_lines,
                total_in_file: file_total,
            });
        }
    }

    let matched_files = per_file_matches.len() as u64;
    let quotas: Vec<usize> = if is_single_file || total_matches <= limit as u64 {
        per_file_matches
            .iter()
            .map(|fm| fm.lines.len())
            .collect()
    } else {
        let needs: Vec<usize> = per_file_matches
            .iter()
            .map(|fm| fm.lines.len())
            .collect();
        water_fill_budgets(&needs, limit, 1)
    };

    let mut caller_cache = HashMap::<i64, u64>::new();
    let mut hits = Vec::<IndexedGrepHit>::new();

    for (fm, quota) in per_file_matches.into_iter().zip(quotas) {
        if hits.len() >= limit {
            break;
        }
        let take = quota.min(limit.saturating_sub(hits.len()));
        if take == 0 {
            continue;
        }
        let _ = fm.total_in_file;
        for (line_no, line) in fm.lines.into_iter().take(take) {
            let sym_info: Option<(i64, String, String)> = sym_lookup
                .query_row(params![fm.file_id, line_no as i64], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
                .unwrap_or(None);

            let (sym_id, sym_name, sym_kind, caller_count) = match sym_info {
                Some((sid, qn, k)) => {
                    let cnt = *caller_cache.entry(sid).or_insert_with(|| {
                        caller_cnt_stmt
                            .query_row([sid], |r| r.get::<_, i64>(0))
                            .unwrap_or(0)
                            .max(0) as u64
                    });
                    (Some(sid), qn, k, cnt)
                }
                None => (None, String::new(), "file".to_owned(), 0),
            };

            let trimmed = line.trim();
            let preview = if trimmed.chars().count() > 160 {
                let cut: String = trimmed.chars().take(160).collect();
                format!("{cut}…")
            } else {
                trimmed.to_owned()
            };

            hits.push(IndexedGrepHit {
                path: fm.rel_path.clone(),
                language: fm.language.clone(),
                line: line_no,
                text: preview,
                symbol_id: sym_id,
                symbol_name: sym_name,
                symbol_kind: sym_kind,
                caller_count,
            });
        }
    }

    let truncated = (hits.len() as u64) < total_matches;
    Ok(IndexedGrepResult {
        pattern: pattern.to_owned(),
        is_regex: params_in.is_regex,
        scanned_files,
        matched_files,
        total_matches,
        truncated,
        per_file_totals,
        hits,
    })
}

pub fn format_grep_compact(result: &IndexedGrepResult, max_chars: usize) -> String {
    if result.hits.is_empty() {
        return format!(
            "No indexed grep matches for \"{}\" (scanned {} indexed files).",
            result.pattern, result.scanned_files
        );
    }
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 140usize;
    let estimated_chars: usize = result
        .hits
        .iter()
        .map(|h| h.text.chars().count() + h.symbol_name.len() + 36)
        .sum::<usize>()
        + result.per_file_totals.len() * 48;
    let compact_text_limit: Option<usize> = if result.hits.len() > 25
        && estimated_chars + reserve + 120 > max_chars
    {
        Some(80)
    } else {
        None
    };
    let mode_tag = if result.is_regex { "regex " } else { "" };
    let mut out = format!(
        "Indexed Grep {mode_tag}\"{}\" ({} shown / {} total matches in {} files, scanned {} indexed files):\n",
        result.pattern,
        result.hits.len(),
        result.total_matches,
        result.matched_files,
        result.scanned_files
    );
    let mut out_chars = out.chars().count();
    let mut current_file = String::new();
    let mut shown_in_current_file = 0u64;
    let mut stopped_early = false;

    let flush_file_more = |out: &mut String,
                           out_chars: &mut usize,
                           file: &str,
                           shown_in_file: u64,
                           max_chars: usize,
                           reserve: usize| {
        if file.is_empty() {
            return;
        }
        if let Some(&total_in_file) = result.per_file_totals.get(file)
            && total_in_file > shown_in_file {
                let more = total_in_file - shown_in_file;
                let note = format!(
                    "  ... (+{more} more matches in this file; pass pathPrefix=\"{file}\" or raise limit)\n"
                );
                let nc = note.chars().count();
                if *out_chars + nc + reserve <= max_chars {
                    out.push_str(&note);
                    *out_chars += nc;
                }
            }
    };

    for (shown, hit) in result.hits.iter().enumerate() {
        let switching_file = hit.path != current_file;
        if switching_file && !current_file.is_empty() {
            flush_file_more(
                &mut out,
                &mut out_chars,
                &current_file,
                shown_in_current_file,
                max_chars,
                reserve,
            );
            shown_in_current_file = 0;
        }
        let mut block = String::new();
        if switching_file {
            let file_total = result.per_file_totals.get(&hit.path).copied().unwrap_or(0);
            if file_total > 0 {
                block.push_str(&format!(
                    "\n### {} [{}] ({file_total} matches)\n",
                    hit.path, hit.language
                ));
            } else {
                block.push_str(&format!("\n### {} [{}]\n", hit.path, hit.language));
            }
        }
        let sym_tag = match hit.symbol_id {
            Some(id) if !hit.symbol_name.is_empty() => {
                if hit.caller_count > 0 {
                    format!(
                        "#{id} {} ({}, {} callers)",
                        hit.symbol_name, hit.symbol_kind, hit.caller_count
                    )
                } else {
                    format!("#{id} {} ({})", hit.symbol_name, hit.symbol_kind)
                }
            }
            _ => "(file-level)".into(),
        };
        let line_text = match compact_text_limit {
            Some(limit) if hit.text.chars().count() > limit => {
                let mut truncated: String = hit.text.chars().take(limit.saturating_sub(1)).collect();
                truncated.push('…');
                truncated
            }
            _ => hit.text.clone(),
        };
        block.push_str(&format!("  L{} | {} | {}\n", hit.line, sym_tag, line_text));
        let bc = block.chars().count();
        if shown > 0 && out_chars + bc + reserve > max_chars {
            let omitted = result.hits.len().saturating_sub(shown);
            out.push_str(&format!(
                "…({omitted} more grep hits omitted due to maxChars={max_chars}; add pathPrefix or increase maxChars)\n"
            ));
            stopped_early = true;
            break;
        }
        out.push_str(&block);
        out_chars += bc;
        current_file = hit.path.clone();
        shown_in_current_file += 1;
    }

    if !stopped_early && !current_file.is_empty() {
        flush_file_more(
            &mut out,
            &mut out_chars,
            &current_file,
            shown_in_current_file,
            max_chars,
            reserve,
        );
    }

    let hidden_files = result
        .per_file_totals
        .len()
        .saturating_sub(
            result
                .hits
                .iter()
                .map(|h| h.path.as_str())
                .collect::<HashSet<_>>()
                .len(),
        );
    if !stopped_early && hidden_files > 0 && out_chars + 100 <= max_chars {
        out.push_str(&format!(
            "\n…({hidden_files} additional matched files not shown within limit; raise limit or add pathPrefix)\n"
        ));
    }
    out
}

// ---------------------------------------------------------------------------
// 2. Batch Symbol & File-Range Read (`action="batch_symbols"`)
// ---------------------------------------------------------------------------

pub fn query_batch_symbols(
    root: &Path,
    db_path: &Path,
    symbol_ids: &[i64],
    names: &[String],
    ranges: &[FileLineRange],
    max_chars: usize,
) -> Result<BatchSymbolsResult, String> {
    let conn = require_db(db_path)?;
    let total_budget = max_chars.clamp(800, 32_000);

    let requested = symbol_ids.len() + names.len() + ranges.len();
    if requested == 0 {
        return Err("batch_symbols 需要至少提供 symbolIds、names 或 ranges 之一。".into());
    }

    enum PendingItem {
        Resolved {
            label: String,
            symbol_id: Option<i64>,
            path: String,
            language: String,
            kind: String,
            qualified_name: String,
            start_line: u32,
            end_line: u32,
            other_candidates: Vec<SymbolCandidate>,
            need_chars: usize,
        },
        Error(BatchSymbolEntry),
    }

    let mut pending = Vec::<PendingItem>::new();
    let mut seen_spans = HashSet::<(String, u32, u32)>::new();
    let mut file_cache = HashMap::<String, Vec<String>>::new();

    // Pass 1: resolve all requested targets and measure exact formatted char needs.
    for &sid in symbol_ids.iter().take(16) {
        match load_symbol_by_id(&conn, sid)? {
            Some(sym) => {
                if !seen_spans.insert((sym.path.clone(), sym.start_line, sym.end_line)) {
                    continue;
                }
                let lines = read_file_lines_cached(root, &sym.path, &mut file_cache);
                let need_chars = estimate_formatted_chars(lines, sym.start_line, sym.end_line);
                pending.push(PendingItem::Resolved {
                    label: format!("#{sid}"),
                    symbol_id: Some(sym.id),
                    path: sym.path,
                    language: sym.language,
                    kind: sym.kind,
                    qualified_name: sym.qualified_name,
                    start_line: sym.start_line,
                    end_line: sym.end_line,
                    other_candidates: Vec::new(),
                    need_chars,
                });
            }
            None => pending.push(PendingItem::Error(BatchSymbolEntry {
                label: format!("#{sid}"),
                symbol_id: Some(sid),
                path: String::new(),
                language: String::new(),
                kind: String::new(),
                qualified_name: String::new(),
                start_line: 0,
                end_line: 0,
                shown_start_line: 0,
                shown_end_line: 0,
                total_lines: 0,
                code: String::new(),
                truncated: false,
                other_candidates: Vec::new(),
                error: Some(format!("索引中未找到符号 ID #{sid}")),
            })),
        }
    }

    for raw_name in names.iter().take(16) {
        match resolve_symbol_with_candidates(&conn, None, Some(raw_name), None) {
            Ok((row, others)) => {
                let (id, path, language, _, qname, kind, _, _, start_line, end_line) = row;
                if !seen_spans.insert((path.clone(), start_line, end_line)) {
                    continue;
                }
                let lines = read_file_lines_cached(root, &path, &mut file_cache);
                let need_chars = estimate_formatted_chars(lines, start_line, end_line);
                pending.push(PendingItem::Resolved {
                    label: raw_name.clone(),
                    symbol_id: Some(id),
                    path,
                    language,
                    kind,
                    qualified_name: qname,
                    start_line,
                    end_line,
                    other_candidates: others,
                    need_chars,
                });
            }
            Err(err) => pending.push(PendingItem::Error(BatchSymbolEntry {
                label: raw_name.clone(),
                symbol_id: None,
                path: String::new(),
                language: String::new(),
                kind: String::new(),
                qualified_name: raw_name.clone(),
                start_line: 0,
                end_line: 0,
                shown_start_line: 0,
                shown_end_line: 0,
                total_lines: 0,
                code: String::new(),
                truncated: false,
                other_candidates: Vec::new(),
                error: Some(err),
            })),
        }
    }

    for range in ranges.iter().take(16) {
        let norm_path = range.path.trim().trim_start_matches("./").replace('\\', "/");
        if norm_path.is_empty() {
            continue;
        }
        let file_lang: String = conn
            .query_row(
                "SELECT language FROM files WHERE rel_path = ?1",
                [&norm_path],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or_else(|| "text".into());
        let lines = read_file_lines_cached(root, &norm_path, &mut file_cache);
        if lines.is_empty() {
            pending.push(PendingItem::Error(BatchSymbolEntry {
                label: norm_path.clone(),
                symbol_id: None,
                path: norm_path.clone(),
                language: file_lang,
                kind: "range".into(),
                qualified_name: norm_path,
                start_line: 0,
                end_line: 0,
                shown_start_line: 0,
                shown_end_line: 0,
                total_lines: 0,
                code: String::new(),
                truncated: false,
                other_candidates: Vec::new(),
                error: Some("无法读取该文件".into()),
            }));
            continue;
        }
        let max_ln = lines.len() as u32;
        let (start_line, end_line) = if let Some(around) = range.around_line {
            let rad = range.radius.unwrap_or(18).clamp(3, 80);
            (
                around.saturating_sub(rad).max(1),
                (around + rad).min(max_ln),
            )
        } else {
            let s = range.start_line.unwrap_or(1).max(1).min(max_ln);
            let e = range
                .end_line
                .unwrap_or((s + 45).min(max_ln))
                .max(s)
                .min(max_ln);
            (s, e)
        };
        if !seen_spans.insert((norm_path.clone(), start_line, end_line)) {
            continue;
        }
        let need_chars = estimate_formatted_chars(lines, start_line, end_line);
        pending.push(PendingItem::Resolved {
            label: format!("{norm_path}:L{start_line}-L{end_line}"),
            symbol_id: None,
            path: norm_path.clone(),
            language: file_lang,
            kind: "range".into(),
            qualified_name: norm_path,
            start_line,
            end_line,
            other_candidates: Vec::new(),
            need_chars,
        });
    }

    // Pass 2: water-filling budget allocation across all resolved items so small symbols
    // donate unused chars to larger symbols automatically.
    let resolved_needs: Vec<usize> = pending
        .iter()
        .filter_map(|item| match item {
            PendingItem::Resolved { need_chars, .. } => Some((*need_chars).max(120)),
            PendingItem::Error(_) => None,
        })
        .collect();
    let overhead = 240 + resolved_needs.len() * 140;
    let usable_budget = total_budget.saturating_sub(overhead).max(600);
    let budgets = water_fill_budgets(&resolved_needs, usable_budget, 320);

    let mut entries = Vec::<BatchSymbolEntry>::with_capacity(pending.len());
    let mut remaining_budget = usable_budget;
    let mut budget_idx = 0usize;
    let mut omitted = 0usize;

    for item in pending {
        match item {
            PendingItem::Error(err_entry) => entries.push(err_entry),
            PendingItem::Resolved {
                label,
                symbol_id,
                path,
                language,
                kind,
                qualified_name,
                start_line,
                end_line,
                other_candidates,
                ..
            } => {
                let target_budget = budgets.get(budget_idx).copied().unwrap_or(0);
                budget_idx += 1;
                if remaining_budget < 120 || target_budget == 0 {
                    omitted += 1;
                    continue;
                }
                let lines = read_file_lines_cached(root, &path, &mut file_cache);
                let budget = target_budget.min(remaining_budget);
                let total_lines = end_line.saturating_sub(start_line).saturating_add(1);
                let (code, last_ln, truncated) =
                    format_lines_range(lines, start_line, end_line, budget);
                let used = code.chars().count();
                remaining_budget = remaining_budget.saturating_sub(used);
                entries.push(BatchSymbolEntry {
                    label,
                    symbol_id,
                    path,
                    language,
                    kind,
                    qualified_name,
                    start_line,
                    end_line,
                    shown_start_line: start_line,
                    shown_end_line: last_ln,
                    total_lines,
                    code,
                    truncated,
                    other_candidates,
                    error: None,
                });
            }
        }
    }

    let returned = entries.iter().filter(|e| e.error.is_none()).count();
    Ok(BatchSymbolsResult {
        requested,
        returned,
        omitted,
        entries,
    })
}

pub fn format_batch_symbols_compact(result: &BatchSymbolsResult) -> String {
    let mut out = format!(
        "Batch Read ({} returned / {} requested{}):\n",
        result.returned,
        result.requested,
        if result.omitted > 0 {
            format!(", {} omitted due to maxChars", result.omitted)
        } else {
            String::new()
        }
    );
    for (idx, item) in result.entries.iter().enumerate() {
        if let Some(ref err) = item.error {
            out.push_str(&format!("\n### {}. {} — ERROR: {err}\n", idx + 1, item.label));
            continue;
        }
        let id_tag = item
            .symbol_id
            .map(|id| format!(" #{id}"))
            .unwrap_or_default();
        let full_span = format_line_span(item.start_line, item.end_line);
        let trunc_tag = if item.truncated {
            let left = item.end_line.saturating_sub(item.shown_end_line);
            format!(
                " [showing L{}-L{}, {left} lines left]",
                item.shown_start_line, item.shown_end_line
            )
        } else {
            String::new()
        };
        out.push_str(&format!(
            "\n### {}. [{}{}] {} ({}:{full_span}, {} loc){trunc_tag}\n",
            idx + 1,
            item.kind,
            id_tag,
            item.qualified_name,
            item.path,
            item.total_lines
        ));
        if !item.other_candidates.is_empty() {
            let preview: Vec<String> = item
                .other_candidates
                .iter()
                .take(3)
                .map(|c| {
                    format!(
                        "#{} [{}] {} ({}:L{})",
                        c.id, c.kind, c.qualified_name, c.path, c.start_line
                    )
                })
                .collect();
            out.push_str(&format!(
                "> Disambiguation: other matches exist ({}); pass symbolId for exact selection.\n",
                preview.join(", ")
            ));
        }
        let fence = if item.code.contains("```") {
            "````"
        } else {
            "```"
        };
        out.push_str(fence);
        out.push_str(&item.language);
        out.push('\n');
        out.push_str(&item.code);
        if !item.code.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(fence);
        out.push('\n');
        if item.truncated {
            let left = item.end_line.saturating_sub(item.shown_end_line);
            out.push_str(&format!(
                "… [truncated at L{} of L{}; {left} lines omitted — do NOT treat L{} as block end; raise maxChars or call action=\"symbol\" with symbolId for full body]\n",
                item.shown_end_line, item.end_line, item.shown_end_line
            ));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 3. Blast-Radius Impact Analysis (`action="impact"`)
// ---------------------------------------------------------------------------

fn confidence_rank(c: &str) -> u8 {
    match c {
        "high" => 0,
        "medium" => 1,
        _ => 2,
    }
}

fn languages_compatible(src_lang: &str, target_lang: &str) -> bool {
    if src_lang == target_lang {
        return true;
    }
    matches!(
        (src_lang, target_lang),
        ("typescript", "javascript") | ("javascript", "typescript")
    )
}

fn strip_code_ext(path: &str) -> &str {
    for ext in [
        ".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs", ".cts", ".cjs", ".rs", ".go", ".py",
    ] {
        if let Some(stripped) = path.strip_suffix(ext) {
            return stripped;
        }
    }
    path
}

fn normalize_rel_join(base_dir: &str, rel: &str) -> String {
    let mut parts: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in rel.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn rust_crate_name(rel_path: &str) -> String {
    let parts: Vec<&str> = rel_path.split('/').collect();
    if parts.len() >= 3 && matches!(parts[0], "crates" | "ext" | "packages") {
        parts[1].replace('-', "_")
    } else {
        String::new()
    }
}

fn rust_use_mentions_token(imp_target: &str, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    imp_target
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|part| part == token)
}

fn is_generic_stem(stem: &str) -> bool {
    matches!(
        stem,
        "mod" | "lib" | "main" | "index" | "types" | "utils" | "util" | "common" | "helpers"
            | "init" | "__init__" | "config" | "error" | "errors"
    )
}

fn import_matches_target_file(
    src_path: &str,
    src_lang: &str,
    imp_target: &str,
    imp_alias: &str,
    target_path: &str,
    target_lang: &str,
    target_name: &str,
) -> bool {
    if src_path == target_path || !languages_compatible(src_lang, target_lang) {
        return false;
    }
    let imp = imp_target.trim();
    if imp.is_empty() {
        return false;
    }
    let target_dir = target_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let target_no_ext = strip_code_ext(target_path);
    let target_no_index = target_no_ext.strip_suffix("/index").unwrap_or(target_no_ext);
    let target_stem = target_no_ext
        .rsplit('/')
        .next()
        .unwrap_or(target_no_ext);

    match target_lang {
        "typescript" | "javascript" => {
            let imp_clean = strip_code_ext(imp.trim_end_matches('/'));
            if imp_clean.starts_with("./") || imp_clean.starts_with("../") {
                let src_dir = src_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
                let resolved = normalize_rel_join(src_dir, imp_clean);
                let resolved_no_index = resolved.strip_suffix("/index").unwrap_or(&resolved);
                return resolved == target_no_ext
                    || resolved == target_no_index
                    || resolved_no_index == target_no_index;
            }
            if let Some(rest) = imp_clean
                .strip_prefix("@/")
                .or_else(|| imp_clean.strip_prefix("~/"))
            {
                let rest_no_index = rest.strip_suffix("/index").unwrap_or(rest);
                return target_no_ext == rest
                    || target_no_index == rest_no_index
                    || target_no_ext == format!("src/{rest}")
                    || target_no_index == format!("src/{rest_no_index}")
                    || target_no_ext.ends_with(&format!("/{rest}"))
                    || target_no_index.ends_with(&format!("/{rest_no_index}"));
            }
            false
        }
        "go" => {
            if target_dir.is_empty() {
                return false;
            }
            let imp_clean = imp.trim_matches('"').trim_end_matches('/');
            imp_clean == target_dir || imp_clean.ends_with(&format!("/{target_dir}"))
        }
        "rust" => {
            let src_crate = rust_crate_name(src_path);
            let target_crate = rust_crate_name(target_path);
            let first_seg = imp.split("::").next().unwrap_or("");
            let crate_ok = match first_seg {
                "crate" | "super" | "self" => src_crate == target_crate,
                other => !target_crate.is_empty() && other.replace('-', "_") == target_crate,
            };
            if !crate_ok {
                return false;
            }
            let stem_match = !is_generic_stem(target_stem)
                && rust_use_mentions_token(imp, target_stem);
            let sym_match = target_name.len() >= 3
                && (rust_use_mentions_token(imp, target_name) || imp_alias == target_name);
            let parent_mod = target_dir
                .rsplit('/')
                .next()
                .filter(|m| !m.is_empty() && *m != "src" && !is_generic_stem(m));
            let parent_match = target_stem == "mod"
                && parent_mod.is_some_and(|m| rust_use_mentions_token(imp, m));
            stem_match || sym_match || parent_match
        }
        "python" => {
            let target_mod = target_no_ext
                .strip_suffix("/__init__")
                .unwrap_or(target_no_ext)
                .replace('/', ".");
            if imp.starts_with('.') {
                let dots = imp.chars().take_while(|&c| c == '.').count();
                let tail = &imp[dots..];
                let mut parts: Vec<&str> = src_path
                    .rsplit_once('/')
                    .map(|(d, _)| d.split('/').collect())
                    .unwrap_or_default();
                for _ in 1..dots {
                    parts.pop();
                }
                if !tail.is_empty() {
                    parts.extend(tail.split('.'));
                }
                let resolved = parts.join(".");
                return resolved == target_mod || target_mod.ends_with(&format!(".{resolved}"));
            }
            imp == target_mod
                || target_mod.ends_with(&format!(".{imp}"))
                || imp.starts_with(&format!("{target_mod}."))
        }
        _ => {
            !is_generic_stem(target_stem)
                && target_stem.len() >= 4
                && imp
                    .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                    .any(|seg| seg.eq_ignore_ascii_case(target_stem))
        }
    }
}

pub fn query_impact(
    db_path: &Path,
    symbol_id: Option<i64>,
    name: Option<&str>,
    file_hint: Option<&str>,
    depth: usize,
    limit: usize,
) -> Result<ImpactResult, String> {
    let conn = require_db(db_path)?;
    let max_depth = depth.clamp(1, 3) as u32;
    let limit = limit.clamp(1, 80);

    let (row, _others) = resolve_symbol_with_candidates(&conn, symbol_id, name, file_hint)?;
    let (
        target_id,
        target_path,
        target_lang,
        target_name,
        target_qname,
        target_kind,
        _,
        _,
        target_start_line,
        target_end_line,
    ) = row;

    let mut incoming_stmt = conn
        .prepare(
            "SELECT s.id, s.qualified_name, s.kind, f.rel_path, e.line,
                    e.kind, e.confidence
             FROM edges e
             JOIN symbols s ON e.src_symbol_id = s.id
             JOIN files f ON e.src_file_id = f.id
             WHERE e.dst_symbol_id = ?1 AND e.src_symbol_id != ?1
             ORDER BY CASE e.confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                      CASE e.kind WHEN 'route' THEN 0 WHEN 'ffi' THEN 1 WHEN 'dispatch' THEN 1 WHEN 'calls' THEN 2 ELSE 3 END,
                      f.rel_path ASC, e.line ASC
             LIMIT 200",
        )
        .map_err(|e| format!("准备影响分析反向边查询失败：{e}"))?;

    let mut expanded = HashSet::<i64>::new();
    expanded.insert(target_id);
    let mut queue = VecDeque::<(i64, String, u32)>::new();
    queue.push_back((target_id, target_qname.clone(), 0));

    let mut confirmed = Vec::<ImpactEntry>::new();
    let mut entry_index = HashMap::<(u32, i64, String, String), usize>::new();
    let mut confirmed_files = HashSet::<String>::new();
    confirmed_files.insert(target_path.clone());

    while let Some((cur_id, cur_qname, cur_hop)) = queue.pop_front() {
        if cur_hop >= max_depth || confirmed.len() >= limit {
            break;
        }
        let rows = incoming_stmt
            .query_map([cur_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?.max(1) as u32,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .map_err(|e| format!("查询反向调用边失败：{e}"))?;

        let next_hop = cur_hop + 1;
        for r in rows.flatten() {
            let (sid, qname, kind, path, line, relation, confidence) = r;
            let key = (next_hop, sid, cur_qname.clone(), relation.clone());
            if let Some(&idx) = entry_index.get(&key) {
                let entry = &mut confirmed[idx];
                if !entry.lines.contains(&line) {
                    entry.lines.push(line);
                    entry.lines.sort_unstable();
                }
                if confidence_rank(&confidence) < confidence_rank(&entry.confidence) {
                    entry.confidence = confidence;
                }
                continue;
            }
            if confirmed.len() >= limit {
                continue;
            }
            // Don't re-add an already-seen caller from an earlier hop (except aggregating lines at the same hop).
            if expanded.contains(&sid) && next_hop > 1 {
                continue;
            }
            confirmed_files.insert(path.clone());
            let idx = confirmed.len();
            confirmed.push(ImpactEntry {
                hop: next_hop,
                relation,
                confidence,
                via_symbol: cur_qname.clone(),
                symbol_id: sid,
                qualified_name: qname.clone(),
                kind,
                path,
                line,
                lines: vec![line],
            });
            entry_index.insert(key, idx);
            if expanded.insert(sid) && next_hop < max_depth {
                queue.push_back((sid, qname, next_hop));
            }
        }
    }

    let mut potential_files = Vec::<String>::new();
    let mut potential_seen = HashSet::<String>::new();
    let mut imp_stmt = conn
        .prepare(
            "SELECT f.rel_path, f.language, i.target, i.alias
             FROM imports i
             JOIN files f ON i.file_id = f.id
             WHERE f.rel_path != ?1
             ORDER BY f.rel_path ASC",
        )
        .map_err(|e| format!("查询潜在导入文件失败：{e}"))?;
    if let Ok(rows) = imp_stmt.query_map([&target_path], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    }) {
        for (src_path, src_lang, imp_target, imp_alias) in rows.flatten() {
            if confirmed_files.contains(&src_path) || potential_seen.contains(&src_path) {
                continue;
            }
            if import_matches_target_file(
                &src_path,
                &src_lang,
                &imp_target,
                &imp_alias,
                &target_path,
                &target_lang,
                &target_name,
            ) {
                potential_seen.insert(src_path.clone());
                potential_files.push(src_path);
                if potential_files.len() >= 24 {
                    break;
                }
            }
        }
    }

    Ok(ImpactResult {
        target_symbol_id: target_id,
        target_qualified_name: target_qname,
        target_kind,
        target_path,
        target_start_line,
        target_end_line,
        depth: max_depth,
        confirmed,
        potential_files,
    })
}

pub fn format_impact_compact(impact: &ImpactResult, max_chars: usize) -> String {
    let max_chars = max_chars.clamp(500, 32_000);
    let reserve = 130usize;
    let span = format_line_span(impact.target_start_line, impact.target_end_line);
    let mut out = format!(
        "Impact Analysis for #{} [{}] {} ({}:{span}) [depth={}]:\n",
        impact.target_symbol_id,
        impact.target_kind,
        impact.target_qualified_name,
        impact.target_path,
        impact.depth
    );
    let mut out_chars = out.chars().count();

    if impact.confirmed.is_empty() {
        out.push_str("\nConfirmed dependents: (none indexed)\n");
        out_chars = out.chars().count();
    } else {
        let header = format!("\nConfirmed Dependents ({}):\n", impact.confirmed.len());
        out.push_str(&header);
        out_chars += header.chars().count();
        for (shown, item) in impact.confirmed.iter().enumerate() {
            let rel_tag = if item.relation != "calls" {
                format!("[{}]", item.relation)
            } else {
                String::new()
            };
            let line_str = format_line_list(&item.lines, item.line);
            let line = format!(
                "- [hop {}][{}]{rel_tag}[{} #{}] {} ({}:{line_str}) -> {}\n",
                item.hop,
                item.confidence,
                item.kind,
                item.symbol_id,
                item.qualified_name,
                item.path,
                item.via_symbol
            );
            let lc = line.chars().count();
            if shown > 0 && out_chars + lc + reserve > max_chars {
                let omitted = impact.confirmed.len().saturating_sub(shown);
                out.push_str(&format!(
                    "…({omitted} more dependents omitted; increase maxChars)\n"
                ));
                return out;
            }
            out.push_str(&line);
            out_chars += lc;
        }
    }

    if !impact.potential_files.is_empty() && out_chars + 80 + reserve <= max_chars {
        out.push_str("\nPotential Import Dependents (files importing module/symbol):\n");
        for p in impact.potential_files.iter().take(12) {
            let line = format!("- {p}\n");
            if out_chars + line.len() + reserve > max_chars {
                break;
            }
            out.push_str(&line);
            out_chars += line.len();
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 4. Hero One-Shot Exploration (`action="explore"`)
// ---------------------------------------------------------------------------

pub struct ExploreParams<'a> {
    pub query: &'a str,
    pub symbol_id: Option<i64>,
    pub name: Option<&'a str>,
    pub language: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub path_prefix: Option<&'a str>,
    pub depth: usize,
    pub max_chars: usize,
}

fn is_doc_or_config_lang(lang: &str) -> bool {
    matches!(lang, "json" | "yaml" | "toml" | "text")
}

fn is_pivot_stopword(token: &str) -> bool {
    matches!(
        token.to_lowercase().as_str(),
        "true"
            | "false"
            | "null"
            | "none"
            | "string"
            | "number"
            | "boolean"
            | "object"
            | "array"
            | "default"
            | "index"
            | "return"
            | "import"
            | "export"
            | "const"
            | "function"
            | "struct"
            | "class"
            | "title"
            | "description"
            | "label"
            | "value"
            | "error"
            | "status"
            | "items"
            | "config"
            | "options"
            | "action"
            | "actions"
            | "message"
            | "placeholder"
            | "tooltip"
            | "button"
            | "header"
            | "footer"
            | "empty"
            | "loading"
            | "enable"
            | "enabled"
            | "disable"
            | "disabled"
    )
}

/// Extracts high-signal code identifiers / locale keys from Markdown or JSON snippets
/// for Doc/JSON-to-Code 2nd-hop seed pivoting in `explore`.
fn extract_pivot_identifiers(snippet: &str) -> Vec<String> {
    let mut out = Vec::<String>::new();
    let mut seen = HashSet::<String>::new();
    let mut push = |tok: &str| {
        let trimmed = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '.');
        if trimmed.len() < 4 || trimmed.len() > 64 || is_pivot_stopword(trimmed) {
            return;
        }
        if !trimmed
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        {
            return;
        }
        if seen.insert(trimmed.to_owned()) {
            out.push(trimmed.to_owned());
        }
    };

    // 1. Backticked code tokens in Markdown (`foo_bar`, `FooBar`, `foo.bar`)
    let mut rest = snippet;
    while let Some(s) = rest.find('`') {
        let after = &rest[s + 1..];
        let Some(e) = after.find('`') else { break };
        let inside = after[..e].trim();
        if !inside.contains(' ') && !inside.contains('\n') {
            if let Some(tail) = inside.rsplit("::").next() {
                push(tail);
            }
            push(inside);
        }
        rest = &after[e + 1..];
    }

    // 2. JSON keys (`"keyName":` or `"ns.keyName":`)
    for line in snippet.lines() {
        let trimmed = line.trim();
        if let Some(after_q) = trimmed.strip_prefix('"')
            && let Some(end_q) = after_q.find('"') {
                let key = &after_q[..end_q];
                let after_key = after_q[end_q + 1..].trim_start();
                if after_key.starts_with(':') {
                    if key.contains('.') {
                        push(key);
                    }
                    if let Some(last) = key.rsplit('.').next()
                        && (last.chars().any(|c| c.is_ascii_uppercase()) || last.contains('_')) {
                            push(last);
                        }
                }
            }
    }

    // 3. CamelCase / snake_case identifiers in prose
    for raw in snippet.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        let has_snake = raw.contains('_') && raw.len() >= 5;
        let has_camel = raw.len() >= 5
            && raw.chars().any(|c| c.is_ascii_lowercase())
            && raw.chars().any(|c| c.is_ascii_uppercase());
        if has_snake || has_camel {
            push(raw);
        }
    }

    out.truncate(6);
    out
}

pub fn query_explore(
    root: &Path,
    db_path: &Path,
    params_in: ExploreParams<'_>,
) -> Result<ExploreResult, String> {
    let conn = require_db(db_path)?;
    let query = params_in.query.trim();
    if query.is_empty() && params_in.symbol_id.is_none() && params_in.name.is_none() {
        return Err("explore 需要提供 query、symbolId 或 name 之一。".into());
    }
    let max_depth = params_in.depth.clamp(1, 2);
    let total_budget = params_in.max_chars.clamp(1_500, 32_000);
    let query_lower = query.to_lowercase();
    let wants_tests = query_lower.contains("test")
        || query_lower.contains("spec")
        || params_in
            .path_prefix
            .is_some_and(|p| p.to_lowercase().contains("test"));

    let mut seed_ids = Vec::<i64>::new();
    let mut seed_set = HashSet::<i64>::new();
    let mut focus_lines_by_sym = HashMap::<i64, Vec<u32>>::new();
    let mut search_fallback_hits = Vec::<(String, u32, u32)>::new();
    let mut grep_hits = Vec::<IndexedGrepHit>::new();
    let mut doc_pivot_sources = Vec::<(String, u32, u32)>::new();

    if (params_in.symbol_id.is_some() || params_in.name.is_some())
        && let Ok((row, _)) = resolve_symbol_with_candidates(
            &conn,
            params_in.symbol_id,
            params_in.name,
            params_in.path_prefix,
        )
            && seed_set.insert(row.0) {
                seed_ids.push(row.0);
            }

    if !query.is_empty() {
        if let Ok(hits) = query_search_with_root(
            Some(root),
            db_path,
            SearchParams {
                query,
                language: params_in.language,
                kind: params_in.kind,
                path_prefix: params_in.path_prefix,
                limit: 10,
            },
        ) {
            for hit in hits {
                if is_doc_or_config_lang(&hit.language) && doc_pivot_sources.len() < 4 {
                    let center = hit
                        .hit_lines
                        .first()
                        .map(|h| h.line)
                        .unwrap_or(hit.start_line);
                    doc_pivot_sources.push((
                        hit.path.clone(),
                        center.saturating_sub(4).max(1),
                        center + 8,
                    ));
                }
                if let Some(sid) = hit.symbol_id {
                    for hl in &hit.hit_lines {
                        focus_lines_by_sym.entry(sid).or_default().push(hl.line);
                    }
                    if seed_ids.len() < 5
                        && (wants_tests || !is_test_symbol(&hit.path, &hit.qualified_name))
                        && seed_set.insert(sid)
                    {
                        seed_ids.push(sid);
                    }
                } else {
                    search_fallback_hits.push((hit.path, hit.start_line, hit.end_line));
                }
            }
        }

        let exact_idents = extract_exact_identifiers(query);
        let grep_pat = if query.contains('/') || contains_cjk(query) {
            Some(query)
        } else {
            exact_idents.first().map(String::as_str)
        };
        if let Some(pat) = grep_pat
            && pat.chars().count() >= 3
                && let Ok(grep_res) = query_grep(
                    root,
                    db_path,
                    GrepParams {
                        pattern: pat,
                        is_regex: false,
                        case_sensitive: false,
                        language: params_in.language,
                        path_prefix: params_in.path_prefix,
                        limit: 10,
                    },
                ) {
                    for gh in grep_res.hits {
                        if is_doc_or_config_lang(&gh.language) && doc_pivot_sources.len() < 4 {
                            doc_pivot_sources.push((
                                gh.path.clone(),
                                gh.line.saturating_sub(2).max(1),
                                gh.line + 4,
                            ));
                        }
                        if let Some(sid) = gh.symbol_id {
                            focus_lines_by_sym.entry(sid).or_default().push(gh.line);
                            if seed_ids.len() < 6
                                && (wants_tests || !is_test_symbol(&gh.path, &gh.symbol_name))
                                && seed_set.insert(sid)
                            {
                                seed_ids.push(sid);
                            }
                        }
                        if grep_hits.len() < 8 {
                            grep_hits.push(gh);
                        }
                    }
                }
    }

    let mut sym_cache = HashMap::<i64, LoadedSymbol>::new();
    for &sid in &seed_ids {
        if let Some(s) = load_symbol_by_id(&conn, sid)? {
            sym_cache.insert(sid, s);
        }
    }

    // P2-1: Config/JSON-to-Code 2nd-hop seed pivoting when initial retrieval yielded < 2 real code seeds
    // (e.g. CJK / UI copy queries matching `locales/*.json`).
    let code_seed_count = seed_ids
        .iter()
        .filter(|sid| {
            sym_cache
                .get(sid)
                .is_some_and(|s| !is_doc_or_config_lang(&s.language))
        })
        .count();
    if code_seed_count < 2 && !doc_pivot_sources.is_empty() {
        let mut pivot_tokens = Vec::<String>::new();
        let mut pivot_seen = HashSet::<String>::new();
        let mut pivot_file_cache = HashMap::<String, Vec<String>>::new();
        for (doc_path, s_ln, e_ln) in doc_pivot_sources.iter().take(4) {
            let lines = read_file_lines_cached(root, doc_path, &mut pivot_file_cache);
            if lines.is_empty() {
                continue;
            }
            let s_idx = s_ln.saturating_sub(1) as usize;
            let e_idx = (*e_ln as usize).min(lines.len());
            if s_idx >= e_idx {
                continue;
            }
            let snippet = lines[s_idx..e_idx].join("\n");
            for tok in extract_pivot_identifiers(&snippet) {
                if pivot_seen.insert(tok.clone()) {
                    pivot_tokens.push(tok);
                    if pivot_tokens.len() >= 4 {
                        break;
                    }
                }
            }
            if pivot_tokens.len() >= 4 {
                break;
            }
        }

        let mut promoted_code_seeds = Vec::<i64>::new();
        for ptok in pivot_tokens.iter().take(4) {
            if promoted_code_seeds.len() >= 4 {
                break;
            }
            if let Ok(gres) = query_grep(
                root,
                db_path,
                GrepParams {
                    pattern: ptok,
                    is_regex: false,
                    case_sensitive: false,
                    language: params_in.language,
                    path_prefix: params_in.path_prefix,
                    limit: 8,
                },
            ) {
                for gh in gres.hits {
                    if is_doc_or_config_lang(&gh.language) {
                        continue;
                    }
                    if let Some(sid) = gh.symbol_id {
                        if !wants_tests && is_test_symbol(&gh.path, &gh.symbol_name) {
                            continue;
                        }
                        focus_lines_by_sym.entry(sid).or_default().push(gh.line);
                        if seed_set.insert(sid)
                            && let Some(s) = load_symbol_by_id(&conn, sid)? {
                                sym_cache.insert(sid, s);
                                promoted_code_seeds.push(sid);
                            }
                    }
                    if grep_hits.len() < 10 {
                        grep_hits.push(gh);
                    }
                    if promoted_code_seeds.len() >= 4 {
                        break;
                    }
                }
            }
        }
        if !promoted_code_seeds.is_empty() {
            promoted_code_seeds.extend(seed_ids);
            seed_ids = promoted_code_seeds;
            seed_ids.truncate(7);
        }
    }

    // Bidirectional Graph Expansion
    let mut flow_steps = Vec::<ExploreFlowStep>::new();
    let mut seen_flow = HashSet::<(i64, i64, String)>::new();
    let mut neighbor_scores = HashMap::<i64, (f64, String)>::new();

    let mut out_stmt = conn
        .prepare(
            "SELECT e.dst_symbol_id, s2.qualified_name, f2.rel_path, e.line,
                    e.kind, e.confidence, e.dst_name, e.dst_qualifier, e.call_style, s2.pagerank
             FROM edges e
             JOIN symbols s2 ON e.dst_symbol_id = s2.id
             JOIN files f2 ON s2.file_id = f2.id
             WHERE e.src_symbol_id = ?1
               AND e.dst_symbol_id IS NOT NULL
               AND e.dst_symbol_id != ?1
               AND e.confidence IN ('high', 'medium')
             ORDER BY CASE e.kind WHEN 'route' THEN 0 WHEN 'ffi' THEN 1 WHEN 'dispatch' THEN 1 WHEN 'calls' THEN 2 WHEN 'callback' THEN 3 WHEN 'renders' THEN 4 ELSE 5 END,
                      CASE e.confidence WHEN 'high' THEN 0 ELSE 1 END,
                      e.line ASC
             LIMIT 10",
        )
        .map_err(|e| format!("准备探索出边查询失败：{e}"))?;

    let mut in_stmt = conn
        .prepare(
            "SELECT e.src_symbol_id, s1.qualified_name, f1.rel_path, e.line,
                    e.kind, e.confidence, e.dst_name, e.dst_qualifier, e.call_style, s1.pagerank
             FROM edges e
             JOIN symbols s1 ON e.src_symbol_id = s1.id
             JOIN files f1 ON s1.file_id = f1.id
             WHERE e.dst_symbol_id = ?1
               AND e.src_symbol_id != ?1
               AND e.confidence IN ('high', 'medium')
             ORDER BY CASE e.kind WHEN 'route' THEN 0 WHEN 'ffi' THEN 1 WHEN 'dispatch' THEN 1 WHEN 'calls' THEN 2 WHEN 'callback' THEN 3 WHEN 'renders' THEN 4 ELSE 5 END,
                      CASE e.confidence WHEN 'high' THEN 0 ELSE 1 END,
                      f1.rel_path ASC, e.line ASC
             LIMIT 10",
        )
        .map_err(|e| format!("准备探索入边查询失败：{e}"))?;

    let mut visited = HashSet::<i64>::new();
    let mut frontier = VecDeque::<(i64, usize)>::new();
    for &sid in &seed_ids {
        visited.insert(sid);
        frontier.push_back((sid, 0));
    }

    while let Some((cur_id, hop)) = frontier.pop_front() {
        if hop >= max_depth || flow_steps.len() >= 24 {
            break;
        }
        let Some(cur_sym) = sym_cache.get(&cur_id) else {
            continue;
        };
        let cur_qname = cur_sym.qualified_name.clone();
        let cur_path = cur_sym.path.clone();

        if let Ok(rows) = out_stmt.query_map([cur_id], |r| {
            let dst_name: String = r.get(6)?;
            let dst_qual: String = r.get(7)?;
            let style: String = r.get(8)?;
            let rel: String = r.get(4)?;
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?.max(1) as u32,
                rel.clone(),
                r.get::<_, String>(5)?,
                format_call_site(&dst_name, &dst_qual, &style, &rel),
                r.get::<_, f64>(9).unwrap_or(0.0),
            ))
        }) {
            for (dst_id, dst_qname, dst_path, line, rel, conf, site, pr) in rows.flatten() {
                if !wants_tests && is_test_symbol(&dst_path, &dst_qname) {
                    continue;
                }
                focus_lines_by_sym.entry(cur_id).or_default().push(line);
                if seen_flow.insert((cur_id, dst_id, rel.clone())) {
                    flow_steps.push(ExploreFlowStep {
                        src_id: cur_id,
                        src_label: cur_qname.clone(),
                        src_path: cur_path.clone(),
                        relation: rel.clone(),
                        confidence: conf.clone(),
                        dst_id,
                        dst_label: dst_qname.clone(),
                        dst_path: dst_path.clone(),
                        line,
                        detail: site,
                    });
                }
                if !seed_set.contains(&dst_id) {
                    let boost = if rel == "route" {
                        35.0
                    } else if matches!(rel.as_str(), "ffi" | "dispatch") {
                        28.0
                    } else if conf == "high" {
                        20.0
                    } else {
                        10.0
                    } + pr * 10.0
                        - (hop as f64 * 6.0);
                    neighbor_scores
                        .entry(dst_id)
                        .and_modify(|e| e.0 = e.0.max(boost))
                        .or_insert((boost, format!("{rel} target of {cur_qname}")));
                }
                if hop + 1 < max_depth && visited.insert(dst_id)
                    && let Some(s) = load_symbol_by_id(&conn, dst_id)? {
                        sym_cache.insert(dst_id, s);
                        frontier.push_back((dst_id, hop + 1));
                    }
            }
        }

        if let Ok(rows) = in_stmt.query_map([cur_id], |r| {
            let dst_name: String = r.get(6)?;
            let dst_qual: String = r.get(7)?;
            let style: String = r.get(8)?;
            let rel: String = r.get(4)?;
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?.max(1) as u32,
                rel.clone(),
                r.get::<_, String>(5)?,
                format_call_site(&dst_name, &dst_qual, &style, &rel),
                r.get::<_, f64>(9).unwrap_or(0.0),
            ))
        }) {
            for (src_id, src_qname, src_path, line, rel, conf, site, pr) in rows.flatten() {
                if !wants_tests && is_test_symbol(&src_path, &src_qname) {
                    continue;
                }
                focus_lines_by_sym.entry(src_id).or_default().push(line);
                if seen_flow.insert((src_id, cur_id, rel.clone())) {
                    flow_steps.push(ExploreFlowStep {
                        src_id,
                        src_label: src_qname.clone(),
                        src_path: src_path.clone(),
                        relation: rel.clone(),
                        confidence: conf.clone(),
                        dst_id: cur_id,
                        dst_label: cur_qname.clone(),
                        dst_path: cur_path.clone(),
                        line,
                        detail: site,
                    });
                }
                if !seed_set.contains(&src_id) {
                    let boost = if rel == "route" {
                        35.0
                    } else if matches!(rel.as_str(), "ffi" | "dispatch") {
                        28.0
                    } else if conf == "high" {
                        18.0
                    } else {
                        9.0
                    } + pr * 10.0
                        - (hop as f64 * 6.0);
                    neighbor_scores
                        .entry(src_id)
                        .and_modify(|e| e.0 = e.0.max(boost))
                        .or_insert((boost, format!("{rel} caller of {cur_qname}")));
                }
                if hop + 1 < max_depth && visited.insert(src_id)
                    && let Some(s) = load_symbol_by_id(&conn, src_id)? {
                        sym_cache.insert(src_id, s);
                        frontier.push_back((src_id, hop + 1));
                    }
            }
        }
    }

    let mut ranked_neighbors: Vec<(i64, f64, String)> = neighbor_scores
        .into_iter()
        .map(|(id, (score, role))| (id, score, role))
        .collect();
    ranked_neighbors.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    for &(nid, _, _) in ranked_neighbors.iter().take(18) {
        if !sym_cache.contains_key(&nid)
            && let Some(s) = load_symbol_by_id(&conn, nid)? {
                sym_cache.insert(nid, s);
            }
    }

    let flow_budget = (flow_steps.len().min(16) * 110).min(total_budget / 4);
    let code_budget_total = total_budget.saturating_sub(flow_budget + 800).max(900);

    // Prefer substantive callables/types & flow-graph hubs for full code slices;
    // keep trivial 1-line const/variable declarations in Related Signatures unless nothing else exists.
    let mut flow_degree = HashMap::<i64, usize>::new();
    for step in &flow_steps {
        *flow_degree.entry(step.src_id).or_default() += 1;
        *flow_degree.entry(step.dst_id).or_default() += 1;
    }
    let slice_priority = |sid: i64, base_rank: usize| -> i32 {
        let Some(sym) = sym_cache.get(&sid) else {
            return -100;
        };
        let loc = sym.end_line.saturating_sub(sym.start_line) + 1;
        let is_trivial_const = matches!(sym.kind.as_str(), "const" | "variable" | "property" | "field")
            && loc <= 2
            && *flow_degree.get(&sid).unwrap_or(&0) == 0;
        if is_trivial_const {
            return -50 - base_rank as i32;
        }
        let kind_bonus = match sym.kind.as_str() {
            "function" | "method" => 30,
            "struct" | "class" | "interface" | "trait" | "enum" => 18,
            _ => 8,
        };
        let deg_bonus = (*flow_degree.get(&sid).unwrap_or(&0)).min(8) as i32 * 5;
        let rank_bonus = (20i32).saturating_sub(base_rank as i32 * 3);
        kind_bonus + deg_bonus + rank_bonus
    };

    let mut ranked_seed_slices: Vec<(i32, i64)> = seed_ids
        .iter()
        .enumerate()
        .map(|(i, &sid)| (slice_priority(sid, i), sid))
        .collect();
    ranked_seed_slices.sort_by_key(|a| std::cmp::Reverse(a.0));

    let mut slice_queue: Vec<i64> = ranked_seed_slices
        .iter()
        .filter(|(prio, _)| *prio > 0)
        .take(4)
        .map(|(_, sid)| *sid)
        .collect();
    if slice_queue.is_empty() {
        slice_queue.extend(seed_ids.iter().take(4).copied());
    }
    for (nid, _, _) in ranked_neighbors.iter().take(6) {
        if slice_queue.len() >= 6 {
            break;
        }
        if slice_priority(*nid, 4) > 0 && !slice_queue.contains(nid) {
            slice_queue.push(*nid);
        }
    }

    let mut slices = Vec::<ExploreCodeSlice>::new();
    let mut sliced_ids = HashSet::<i64>::new();
    let mut covered_spans: Vec<(String, u32, u32)> = Vec::new();
    let mut file_cache = HashMap::<String, Vec<String>>::new();
    let query_tokens = extract_query_tokens(query);

    // Pre-estimate each queued slice's char requirement and distribute `code_budget_total`
    // via water-filling so small symbols never starve primary functions (up to 120 lines intact).
    let mut slice_needs = Vec::<usize>::with_capacity(slice_queue.len());
    for (idx, &sid) in slice_queue.iter().enumerate() {
        let cap = if idx < 2 { 6_400 } else { 3_600 };
        let need = if let Some(sym) = sym_cache.get(&sid) {
            let lines = read_file_lines_cached(root, &sym.path, &mut file_cache);
            estimate_formatted_chars(lines, sym.start_line, sym.end_line)
                .clamp(400, cap)
        } else {
            0
        };
        slice_needs.push(need);
    }
    let slice_budgets = water_fill_budgets(&slice_needs, code_budget_total, 700);
    let mut remaining_code_budget = code_budget_total;

    for (idx, sid) in slice_queue.into_iter().enumerate() {
        if remaining_code_budget < 260 {
            break;
        }
        let Some(sym) = sym_cache.get(&sid) else {
            continue;
        };
        if covered_spans.iter().any(|(p, cs, ce)| {
            p == &sym.path && sym.start_line >= *cs && sym.end_line <= *ce
        }) {
            sliced_ids.insert(sid);
            continue;
        }
        let lines = read_file_lines_cached(root, &sym.path, &mut file_cache);
        if lines.is_empty() {
            continue;
        }
        let mut focus = focus_lines_by_sym.get(&sid).cloned().unwrap_or_default();
        if focus.is_empty() && !query_tokens.is_empty() {
            let s_idx = sym.start_line.saturating_sub(1) as usize;
            let e_idx = (sym.end_line as usize).min(lines.len());
            for (off, l) in lines[s_idx..e_idx].iter().enumerate() {
                let low = l.to_lowercase();
                if (!query_lower.is_empty() && low.contains(&query_lower))
                    || query_tokens
                        .iter()
                        .any(|t| t.len() >= 4 && low.contains(t.as_str()))
                {
                    focus.push((s_idx + off + 1) as u32);
                    if focus.len() >= 3 {
                        break;
                    }
                }
            }
        }
        focus.sort_unstable();
        focus.dedup();
        let max_intact_lines = if slices.len() < 2 { 120 } else { 80 };
        let per_slice_budget = slice_budgets
            .get(idx)
            .copied()
            .unwrap_or(1_200)
            .max(700)
            .min(remaining_code_budget);
        let (code, s_start, s_end, sliced) = render_smart_symbol_slice(
            lines,
            sym.start_line,
            sym.end_line,
            &focus,
            per_slice_budget,
            max_intact_lines,
        );
        if code.is_empty() {
            continue;
        }
        let used = code.chars().count() + 140;
        remaining_code_budget = remaining_code_budget.saturating_sub(used);
        covered_spans.push((sym.path.clone(), s_start, s_end));
        sliced_ids.insert(sid);
        let total_sym_lines = sym.end_line.saturating_sub(sym.start_line).saturating_add(1);
        slices.push(ExploreCodeSlice {
            symbol_id: Some(sym.id),
            path: sym.path.clone(),
            language: sym.language.clone(),
            kind: sym.kind.clone(),
            qualified_name: sym.qualified_name.clone(),
            symbol_start_line: sym.start_line,
            symbol_end_line: sym.end_line,
            shown_start_line: s_start,
            shown_end_line: s_end,
            total_symbol_lines: total_sym_lines,
            sliced_around_hit: sliced,
            hit_lines: focus,
            code,
        });
    }

    if slices.is_empty() {
        for (path, s, e) in search_fallback_hits.into_iter().take(2) {
            let lines = read_file_lines_cached(root, &path, &mut file_cache);
            if lines.is_empty() {
                continue;
            }
            let (code, last_ln, truncated) = format_lines_range(lines, s, e.min(s + 50), 2_200);
            if !code.is_empty() {
                let total_sym_lines = last_ln.saturating_sub(s).saturating_add(1);
                slices.push(ExploreCodeSlice {
                    symbol_id: None,
                    path: path.clone(),
                    language: "text".into(),
                    kind: "file".into(),
                    qualified_name: path,
                    symbol_start_line: s,
                    symbol_end_line: last_ln,
                    shown_start_line: s,
                    shown_end_line: last_ln,
                    total_symbol_lines: total_sym_lines,
                    sliced_around_hit: truncated,
                    hit_lines: Vec::new(),
                    code,
                });
            }
        }
    }

    let mut related = Vec::<ExploreRelatedSymbol>::new();
    for &sid in &seed_ids {
        if sliced_ids.contains(&sid) {
            continue;
        }
        if let Some(sym) = sym_cache.get(&sid) {
            related.push(ExploreRelatedSymbol {
                symbol_id: sym.id,
                kind: sym.kind.clone(),
                qualified_name: sym.qualified_name.clone(),
                path: sym.path.clone(),
                start_line: sym.start_line,
                end_line: sym.end_line,
                signature: sym.signature.clone(),
                relation_hint: "seed".into(),
            });
        }
    }
    for (nid, _, role) in ranked_neighbors {
        if sliced_ids.contains(&nid) || related.len() >= 14 {
            continue;
        }
        if let Some(sym) = sym_cache.get(&nid) {
            related.push(ExploreRelatedSymbol {
                symbol_id: sym.id,
                kind: sym.kind.clone(),
                qualified_name: sym.qualified_name.clone(),
                path: sym.path.clone(),
                start_line: sym.start_line,
                end_line: sym.end_line,
                signature: sym.signature.clone(),
                relation_hint: role,
            });
        }
    }

    let label = if !query.is_empty() {
        query.to_owned()
    } else if let Some(n) = params_in.name {
        n.to_owned()
    } else {
        format!("#{}", params_in.symbol_id.unwrap_or(0))
    };

    Ok(ExploreResult {
        query: label,
        seed_count: seed_ids.len(),
        flow_steps,
        grep_hits,
        slices,
        related,
    })
}

pub fn format_explore_compact(res: &ExploreResult, max_chars: usize) -> String {
    if res.slices.is_empty()
        && res.flow_steps.is_empty()
        && res.related.is_empty()
        && res.grep_hits.is_empty()
    {
        return format!("No indexed context found for explore \"{}\".", res.query);
    }
    let max_chars = max_chars.clamp(1_000, 32_000);
    let reserve = 140usize;
    let mut out = format!(
        "=== Explore \"{}\" ({} seeds, {} flow edges, {} code slices, {} related) ===\n",
        res.query,
        res.seed_count,
        res.flow_steps.len(),
        res.slices.len(),
        res.related.len()
    );
    let mut out_chars = out.chars().count();

    if !res.flow_steps.is_empty() {
        let header = "\n## Flow Graph\n";
        out.push_str(header);
        out_chars += header.len();
        for step in res.flow_steps.iter().take(18) {
            let line = format!(
                "- [{}][{}] #{} {} ({}:L{}) --({})--> #{} {} ({})\n",
                step.confidence,
                step.relation,
                step.src_id,
                step.src_label,
                step.src_path,
                step.line,
                step.detail,
                step.dst_id,
                step.dst_label,
                step.dst_path
            );
            let lc = line.chars().count();
            if out_chars + lc + reserve > max_chars {
                break;
            }
            out.push_str(&line);
            out_chars += lc;
        }
    }

    if !res.grep_hits.is_empty() && out_chars + 160 + reserve <= max_chars {
        let header = "\n## Literal Hits\n";
        out.push_str(header);
        out_chars += header.len();
        for gh in res.grep_hits.iter().take(6) {
            let sym_tag = match gh.symbol_id {
                Some(id) if !gh.symbol_name.is_empty() => format!("#{id} {}", gh.symbol_name),
                _ => "(file)".into(),
            };
            let line = format!("- {}:L{} [{}] | {}\n", gh.path, gh.line, sym_tag, gh.text);
            let lc = line.chars().count();
            if out_chars + lc + reserve > max_chars {
                break;
            }
            out.push_str(&line);
            out_chars += lc;
        }
    }

    if !res.slices.is_empty() {
        let header = "\n## Key Code Slices\n";
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(header);
            out_chars += header.len();
            for (idx, slice) in res.slices.iter().enumerate() {
                let id_tag = slice
                    .symbol_id
                    .map(|id| format!(" #{id}"))
                    .unwrap_or_default();
                let span = format_line_span(slice.symbol_start_line, slice.symbol_end_line);
                let fence = if slice.code.contains("```") {
                    "````"
                } else {
                    "```"
                };
                let mut block = format!(
                    "\n### {}. [{}{}] {} ({}:{span})\n{}{}\n{}",
                    idx + 1,
                    slice.kind,
                    id_tag,
                    slice.qualified_name,
                    slice.path,
                    fence,
                    slice.language,
                    slice.code
                );
                if !block.ends_with('\n') {
                    block.push('\n');
                }
                block.push_str(fence);
                block.push('\n');
                if slice.sliced_around_hit {
                    let left = slice.symbol_end_line.saturating_sub(slice.shown_end_line);
                    if left > 0 {
                        block.push_str(&format!(
                            "… [sliced at L{} of L{}; {left} lines omitted — do NOT treat L{} as block end; call action=\"symbol\" with symbolId for full body]\n",
                            slice.shown_end_line, slice.symbol_end_line, slice.shown_end_line
                        ));
                    } else {
                        block.push_str(&format!(
                            "… [sliced to key lines L{}-L{} of L{}-L{}; call action=\"symbol\" with symbolId for full body]\n",
                            slice.shown_start_line,
                            slice.shown_end_line,
                            slice.symbol_start_line,
                            slice.symbol_end_line
                        ));
                    }
                }
                let bc = block.chars().count();
                if idx > 0 && out_chars + bc + reserve > max_chars {
                    let omitted = res.slices.len().saturating_sub(idx);
                    out.push_str(&format!(
                        "…({omitted} more code slices omitted due to maxChars={max_chars})\n"
                    ));
                    break;
                }
                out.push_str(&block);
                out_chars += bc;
            }
        }
    }

    if !res.related.is_empty() {
        let header = "\n## Related Signatures\n";
        if out_chars + header.len() + reserve <= max_chars {
            out.push_str(header);
            out_chars += header.len();
            for sym in &res.related {
                let span = format_line_span(sym.start_line, sym.end_line);
                let line = format!(
                    "- #{} [{}] {} ({}:{span}) [{}]: {}\n",
                    sym.symbol_id,
                    sym.kind,
                    sym.qualified_name,
                    sym.path,
                    sym.relation_hint,
                    sym.signature
                );
                let lc = line.chars().count();
                if out_chars + lc + reserve > max_chars {
                    break;
                }
                out.push_str(&line);
                out_chars += lc;
            }
        }
    }

    out
}
