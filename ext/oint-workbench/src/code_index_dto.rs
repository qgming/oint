use nsh_core::prelude::*;

#[derive(Clone, Debug, JsObject)]
pub struct IndexLanguageStatView {
    pub language: String,
    pub files: u64,
    pub symbols: u64,
    pub lines: u64,
}

#[derive(Clone, Debug, JsObject)]
pub struct IndexProgressView {
    #[prop(ts = "\"scanning\" | \"indexing\" | \"linking\" | \"finalizing\" | \"done\"")]
    pub phase: String,
    pub scanned_files: u64,
    pub total_files: u64,
    pub indexed_files: u64,
    pub skipped_files: u64,
}

#[derive(Clone, Debug, JsObject)]
pub struct ProjectIndexStatusView {
    pub project_id: String,
    #[prop(ts = "\"idle\" | \"unindexed\" | \"indexing\" | \"ready\" | \"stale\" | \"error\"")]
    pub state: String,
    pub indexed: bool,
    pub total_files: u64,
    pub total_symbols: u64,
    pub total_edges: u64,
    pub total_lines: u64,
    pub db_bytes: u64,
    pub stale_files: u64,
    pub last_indexed_at: u64,
    pub last_duration_ms: u64,
    pub error: String,
    #[prop(nullable)]
    pub progress: Option<IndexProgressView>,
    pub languages: Vec<IndexLanguageStatView>,
}
