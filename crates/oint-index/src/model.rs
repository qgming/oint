use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub const DEFAULT_MAX_FILE_BYTES: u64 = 512 * 1024;
pub const MIN_MAX_FILE_BYTES: u64 = 16 * 1024;
pub const MAX_MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectIndexConfig {
    pub enabled: bool,
    pub auto_sync: bool,
    pub extra_ignores: Vec<String>,
    pub max_file_bytes: u64,
}

impl Default for ProjectIndexConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            auto_sync: true,
            extra_ignores: Vec::new(),
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
        }
    }
}

impl ProjectIndexConfig {
    pub fn normalized(mut self) -> Self {
        self.max_file_bytes = self
            .max_file_bytes
            .clamp(MIN_MAX_FILE_BYTES, MAX_MAX_FILE_BYTES);
        self.extra_ignores = self
            .extra_ignores
            .into_iter()
            .map(|entry| entry.trim().to_owned())
            .filter(|entry| !entry.is_empty() && entry.len() <= 256)
            .take(64)
            .collect();
        self
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexProgress {
    pub phase: String,
    pub scanned_files: u64,
    pub total_files: u64,
    pub indexed_files: u64,
    pub skipped_files: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanguageStat {
    pub language: String,
    pub files: u64,
    pub symbols: u64,
    pub lines: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexSummary {
    pub indexed: bool,
    pub total_files: u64,
    pub total_symbols: u64,
    pub total_edges: u64,
    pub resolved_edges: u64,
    pub total_lines: u64,
    pub db_bytes: u64,
    pub last_indexed_at: Option<i64>,
    pub last_duration_ms: Option<u64>,
    pub languages: Vec<LanguageStat>,
    pub excluded_submodules: Vec<String>,
    pub excluded_dirs: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexRunReport {
    pub total_files: u64,
    pub indexed_files: u64,
    pub unchanged_files: u64,
    pub removed_files: u64,
    pub skipped_files: u64,
    pub total_symbols: u64,
    pub total_edges: u64,
    pub resolved_edges: u64,
    pub duration_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirectorySummary {
    pub path: String,
    pub files: u64,
    pub symbols: u64,
    pub lines: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubFileSummary {
    pub path: String,
    pub language: String,
    pub symbols: u64,
    pub importer_count: u64,
    pub incoming_refs: u64,
    pub lines: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OverviewResult {
    pub total_files: u64,
    pub total_symbols: u64,
    pub total_edges: u64,
    pub resolved_edges: u64,
    pub total_lines: u64,
    pub languages: Vec<LanguageStat>,
    pub directories: Vec<DirectorySummary>,
    pub key_files: Vec<HubFileSummary>,
    pub excluded_submodules: Vec<String>,
    pub excluded_dirs: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HitLine {
    pub line: u32,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub symbol_id: Option<i64>,
    pub path: String,
    pub language: String,
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub signature: String,
    pub start_line: u32,
    pub end_line: u32,
    pub snippet: String,
    pub hit_lines: Vec<HitLine>,
    pub score: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlineSymbol {
    pub id: i64,
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub signature: String,
    pub doc_summary: String,
    pub start_line: u32,
    pub end_line: u32,
    pub parent_name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlineResult {
    pub path: String,
    pub language: String,
    pub line_count: u32,
    pub total_symbols: u64,
    pub paginated: bool,
    pub imports: Vec<String>,
    pub symbols: Vec<OutlineSymbol>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SymbolCandidate {
    pub id: i64,
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub path: String,
    pub start_line: u32,
    pub end_line: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SymbolDetail {
    pub id: i64,
    pub path: String,
    pub language: String,
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub signature: String,
    pub doc_summary: String,
    pub start_line: u32,
    pub end_line: u32,
    pub shown_start_line: u32,
    pub shown_end_line: u32,
    pub total_lines: u32,
    pub remaining_lines: u32,
    pub code: String,
    pub truncated: bool,
    pub other_candidates: Vec<SymbolCandidate>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallEdgeView {
    pub direction: String,
    pub relation: String,
    pub confidence: String,
    pub call_site: String,
    pub symbol_id: Option<i64>,
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub path: String,
    pub line: u32,
    pub lines: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallGraphResult {
    pub target_symbol_id: i64,
    pub target_name: String,
    pub target_qualified_name: String,
    pub target_path: String,
    pub target_start_line: u32,
    pub target_end_line: u32,
    pub total_callers: u64,
    pub total_callees: u64,
    pub callers: Vec<CallEdgeView>,
    pub callees: Vec<CallEdgeView>,
    pub imports: Vec<String>,
    pub other_candidates: Vec<SymbolCandidate>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileLineRange {
    pub path: String,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub around_line: Option<u32>,
    pub radius: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchSymbolEntry {
    pub label: String,
    pub symbol_id: Option<i64>,
    pub path: String,
    pub language: String,
    pub kind: String,
    pub qualified_name: String,
    pub start_line: u32,
    pub end_line: u32,
    pub shown_start_line: u32,
    pub shown_end_line: u32,
    pub total_lines: u32,
    pub code: String,
    pub truncated: bool,
    pub error: Option<String>,
    pub other_candidates: Vec<SymbolCandidate>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchSymbolsResult {
    pub requested: usize,
    pub returned: usize,
    pub omitted: usize,
    pub entries: Vec<BatchSymbolEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexedGrepHit {
    pub path: String,
    pub language: String,
    pub line: u32,
    pub text: String,
    pub symbol_id: Option<i64>,
    pub symbol_name: String,
    pub symbol_kind: String,
    pub caller_count: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexedGrepResult {
    pub pattern: String,
    pub is_regex: bool,
    pub scanned_files: u64,
    pub matched_files: u64,
    pub total_matches: u64,
    pub truncated: bool,
    pub per_file_totals: BTreeMap<String, u64>,
    pub hits: Vec<IndexedGrepHit>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImpactEntry {
    pub hop: u32,
    pub relation: String,
    pub confidence: String,
    pub via_symbol: String,
    pub symbol_id: i64,
    pub qualified_name: String,
    pub kind: String,
    pub path: String,
    pub line: u32,
    pub lines: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImpactResult {
    pub target_symbol_id: i64,
    pub target_qualified_name: String,
    pub target_kind: String,
    pub target_path: String,
    pub target_start_line: u32,
    pub target_end_line: u32,
    pub depth: u32,
    pub confirmed: Vec<ImpactEntry>,
    pub potential_files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExploreFlowStep {
    pub src_id: i64,
    pub src_label: String,
    pub src_path: String,
    pub relation: String,
    pub confidence: String,
    pub dst_id: i64,
    pub dst_label: String,
    pub dst_path: String,
    pub line: u32,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExploreCodeSlice {
    pub symbol_id: Option<i64>,
    pub path: String,
    pub language: String,
    pub kind: String,
    pub qualified_name: String,
    pub symbol_start_line: u32,
    pub symbol_end_line: u32,
    pub shown_start_line: u32,
    pub shown_end_line: u32,
    pub total_symbol_lines: u32,
    pub sliced_around_hit: bool,
    pub hit_lines: Vec<u32>,
    pub code: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExploreRelatedSymbol {
    pub symbol_id: i64,
    pub kind: String,
    pub qualified_name: String,
    pub path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub signature: String,
    pub relation_hint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExploreResult {
    pub query: String,
    pub seed_count: usize,
    pub flow_steps: Vec<ExploreFlowStep>,
    pub grep_hits: Vec<IndexedGrepHit>,
    pub slices: Vec<ExploreCodeSlice>,
    pub related: Vec<ExploreRelatedSymbol>,
}

