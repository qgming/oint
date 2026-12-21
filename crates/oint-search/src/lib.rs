//! Self-contained web search and webpage text extraction for Oint.
//!
//! Free sources: Bing, Baidu, Sogou and 360 Search.
//! API-key sources: AnySearch and Tavily.

mod extract;
mod fetch;
mod search;

pub use extract::{extract_main_text, extract_title};
pub use fetch::{FetchOptions, FetchedPage, fetch_page, is_public_ip, validate_public_url};
pub use search::{
    FREE_SOURCES, Language, PAID_SOURCES, SearchCredentials, SearchOptions, SearchOutcome,
    SearchSource, WebSearchResult, search,
};
