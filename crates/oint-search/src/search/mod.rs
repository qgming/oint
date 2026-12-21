//! Built-in web search orchestration.

mod engines;
mod providers;

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use reqwest::{
    Client,
    header::{ACCEPT_LANGUAGE, USER_AGENT},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::task::JoinSet;
use url::Url;

const MAX_QUERY_BYTES: usize = 2048;
const MAX_RESULTS: usize = 10;
const USER_AGENT_VALUE: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Oint/1.0";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SearchSource {
    Bing,
    Baidu,
    Sogou,
    So360,
    AnySearch,
    Tavily,
}

impl SearchSource {
    pub const ALL: [Self; 6] = [
        Self::Bing,
        Self::Baidu,
        Self::Sogou,
        Self::So360,
        Self::AnySearch,
        Self::Tavily,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Bing => "bing",
            Self::Baidu => "baidu",
            Self::Sogou => "sogou",
            Self::So360 => "360",
            Self::AnySearch => "anysearch",
            Self::Tavily => "tavily",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Bing => "Bing",
            Self::Baidu => "百度",
            Self::Sogou => "搜狗",
            Self::So360 => "360 搜索",
            Self::AnySearch => "AnySearch",
            Self::Tavily => "Tavily",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|source| source.id() == id)
    }

    pub fn requires_key(self) -> bool {
        matches!(self, Self::AnySearch | Self::Tavily)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    En,
    Zh,
}

impl Language {
    pub fn from_id(id: &str) -> Self {
        if id == "zh" { Self::Zh } else { Self::En }
    }

    fn accept_language(self) -> &'static str {
        match self {
            Self::Zh => "zh-CN,zh;q=0.9,en;q=0.7",
            Self::En => "en-US,en;q=0.9,zh-CN;q=0.5",
        }
    }
}

#[derive(Clone, Debug)]
pub struct SearchOptions {
    pub sources: Vec<SearchSource>,
    pub timeout: Duration,
    pub language: Language,
}

impl Default for SearchOptions {
    fn default() -> Self {
        Self {
            sources: FREE_SOURCES.to_vec(),
            timeout: Duration::from_secs(10),
            language: Language::En,
        }
    }
}

pub const FREE_SOURCES: [SearchSource; 4] = [
    SearchSource::Bing,
    SearchSource::Baidu,
    SearchSource::Sogou,
    SearchSource::So360,
];

pub const PAID_SOURCES: [SearchSource; 2] = [SearchSource::AnySearch, SearchSource::Tavily];

#[derive(Clone, Debug, Default)]
pub struct SearchCredentials {
    pub anysearch: Option<String>,
    pub tavily: Option<String>,
}

impl SearchCredentials {
    fn key(&self, source: SearchSource) -> Option<&str> {
        match source {
            SearchSource::AnySearch => self.anysearch.as_deref(),
            SearchSource::Tavily => self.tavily.as_deref(),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct SearchOutcome {
    pub results: Vec<WebSearchResult>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct RawResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

struct EngineContext<'a> {
    client: &'a Client,
    resolve_client: &'a Client,
    query: &'a str,
    limit: usize,
    language: Language,
}

/// Runs the enabled search sources concurrently, merges duplicate URLs and
/// interleaves results from each source.
pub async fn search(
    query: &str,
    limit: usize,
    options: &SearchOptions,
    credentials: &SearchCredentials,
) -> Result<SearchOutcome, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > MAX_QUERY_BYTES {
        return Err("搜索词为空或超过 2048 字节。".into());
    }
    let limit = limit.clamp(1, MAX_RESULTS);
    let mut seen = HashSet::new();
    let sources: Vec<SearchSource> = options
        .sources
        .iter()
        .copied()
        .filter(|source| seen.insert(*source))
        .collect();
    if sources.is_empty() {
        return Err("没有可用的网络搜索来源；请在设置中启用来源并配置所需 API Key。".into());
    }
    let timeout = options
        .timeout
        .clamp(Duration::from_secs(3), Duration::from_secs(25));
    let client = build_client(timeout, options.language, Policy::limited(5))?;
    let resolve_client = build_client(
        timeout.min(Duration::from_secs(5)),
        options.language,
        Policy::none(),
    )?;

    let mut slots: Vec<Option<Result<Vec<RawResult>, String>>> =
        (0..sources.len()).map(|_| None).collect();
    let mut notes: Vec<Option<String>> = (0..sources.len()).map(|_| None).collect();
    let mut pending = JoinSet::new();
    for (index, source) in sources.iter().copied().enumerate() {
        let key = if source.requires_key() {
            match credentials.key(source) {
                Some(key) if !key.trim().is_empty() => Some(key.trim().to_owned()),
                _ => {
                    notes[index] = Some(format!("{}: 未配置 API Key", source.id()));
                    continue;
                }
            }
        } else {
            None
        };
        let client = client.clone();
        let resolve_client = resolve_client.clone();
        let query = query.to_owned();
        let language = options.language;
        pending.spawn(async move {
            let context = EngineContext {
                client: &client,
                resolve_client: &resolve_client,
                query: &query,
                limit,
                language,
            };
            let future = async {
                match source {
                    SearchSource::Bing => engines::bing(&context).await,
                    SearchSource::Baidu => engines::baidu(&context).await,
                    SearchSource::Sogou => engines::sogou(&context).await,
                    SearchSource::So360 => engines::so360(&context).await,
                    SearchSource::AnySearch => {
                        providers::anysearch(&context, key.as_deref().unwrap_or_default()).await
                    }
                    SearchSource::Tavily => {
                        providers::tavily(&context, key.as_deref().unwrap_or_default()).await
                    }
                }
            };
            let outcome = tokio::time::timeout(
                timeout
                    .checked_add(Duration::from_secs(1))
                    .unwrap_or(timeout),
                future,
            )
            .await
            .unwrap_or_else(|_| Err(format!("请求超过 {} 秒超时", timeout.as_secs())));
            (index, source, outcome)
        });
    }
    if pending.is_empty() {
        let details = notes.into_iter().flatten().collect::<Vec<_>>().join("；");
        return Err(format!(
            "没有可用的网络搜索来源；请在设置中启用来源并配置所需 API Key。{}",
            if details.is_empty() {
                String::new()
            } else {
                format!("（{details}）")
            }
        ));
    }
    let collect = async {
        while let Some(joined) = pending.join_next().await {
            match joined {
                Ok((index, _source, outcome)) => slots[index] = Some(outcome),
                Err(error) => {
                    if let Some(slot) = slots.iter_mut().find(|slot| slot.is_none()) {
                        *slot = Some(Err(format!("搜索任务异常：{error}")));
                    }
                }
            }
        }
    };
    if tokio::time::timeout(
        timeout
            .checked_add(Duration::from_secs(2))
            .unwrap_or(timeout),
        collect,
    )
    .await
    .is_err()
    {
        pending.abort_all();
        return Err(format!("网络搜索超过 {} 秒超时。", timeout.as_secs()));
    }

    let mut warnings = Vec::new();
    let mut per_source: Vec<Vec<RawResult>> = Vec::new();
    for (index, source) in sources.iter().copied().enumerate() {
        if let Some(note) = notes[index].take() {
            warnings.push(note);
            per_source.push(Vec::new());
            continue;
        }
        match slots[index].take() {
            Some(Ok(results)) => per_source.push(results),
            Some(Err(error)) => {
                warnings.push(format!("{}: {}", source.id(), truncate(&error, 240)));
                per_source.push(Vec::new());
            }
            None => {
                warnings.push(format!("{}: 搜索任务未返回结果", source.id()));
                per_source.push(Vec::new());
            }
        }
    }

    let merged = merge_results(query, &sources, per_source, limit);
    if merged.is_empty() {
        let details = if warnings.is_empty() {
            String::new()
        } else {
            format!("（{}）", warnings.join("；"))
        };
        return Err(format!(
            "网络搜索没有结果；上游服务可能暂时不可用或已限流。{details}"
        ));
    }
    Ok(SearchOutcome {
        results: merged,
        warnings,
    })
}

fn build_client(timeout: Duration, language: Language, policy: Policy) -> Result<Client, String> {
    Client::builder()
        .timeout(timeout)
        .connect_timeout(timeout.min(Duration::from_secs(5)))
        .redirect(policy)
        .user_agent(USER_AGENT_VALUE)
        .default_headers({
            let mut headers = reqwest::header::HeaderMap::new();
            if let Ok(value) = reqwest::header::HeaderValue::from_str(language.accept_language()) {
                headers.insert(ACCEPT_LANGUAGE, value);
            }
            headers.insert(
                USER_AGENT,
                reqwest::header::HeaderValue::from_static(USER_AGENT_VALUE),
            );
            headers
        })
        .build()
        .map_err(|error| format!("无法初始化网络搜索客户端：{error}"))
}

struct RankedResult {
    result: WebSearchResult,
    source_scores: Vec<(&'static str, f64)>,
    order: usize,
}

fn source_weight(source: SearchSource) -> f64 {
    match source {
        SearchSource::Tavily => 1.12,
        SearchSource::AnySearch => 1.08,
        SearchSource::Bing => 1.0,
        SearchSource::Baidu => 1.0,
        SearchSource::Sogou => 0.92,
        SearchSource::So360 => 0.88,
    }
}

fn rank_score(source: SearchSource, rank: usize) -> f64 {
    source_weight(source) / (1.0 + 0.18 * rank as f64)
}

fn query_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = query
        .to_lowercase()
        .split(|character: char| {
            character.is_whitespace() || matches!(character, ',' | '，' | '、' | '|' | ';' | '；')
        })
        .filter(|term| !term.is_empty())
        .map(str::to_owned)
        .collect();
    terms.sort();
    terms.dedup();
    terms.truncate(8);
    terms
}

fn keyword_bonus(result: &WebSearchResult, terms: &[String]) -> f64 {
    if terms.is_empty() {
        return 0.0;
    }
    let title = result.title.to_lowercase();
    let snippet = result.snippet.to_lowercase();
    let bonus: f64 = terms
        .iter()
        .map(|term| {
            if title.contains(term) {
                0.35
            } else if snippet.contains(term) {
                0.12
            } else {
                0.0
            }
        })
        .sum();
    bonus.min(1.8)
}

fn merge_results(
    query: &str,
    sources: &[SearchSource],
    per_source: Vec<Vec<RawResult>>,
    limit: usize,
) -> Vec<WebSearchResult> {
    let mut ranked: Vec<RankedResult> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    let mut order = 0usize;
    for (source_index, results) in per_source.iter().enumerate() {
        let source = sources[source_index];
        for (rank, raw) in results.iter().enumerate() {
            let Some(url) = validate_result_url(&raw.url) else {
                continue;
            };
            let key = url_key(&url);
            let score = rank_score(source, rank);
            if let Some(existing) = index_by_key
                .get(&key)
                .and_then(|index| ranked.get_mut(*index))
            {
                let source_id = source.id();
                if let Some((_, current)) = existing
                    .source_scores
                    .iter_mut()
                    .find(|(id, _)| *id == source_id)
                {
                    if score > *current {
                        *current = score;
                    }
                } else {
                    existing.source_scores.push((source_id, score));
                    existing.result.sources.push(source_id.to_owned());
                }
                if existing.result.snippet.is_empty() && !raw.snippet.trim().is_empty() {
                    existing.result.snippet = truncate(raw.snippet.trim(), 1200);
                }
                continue;
            }
            let title = truncate(raw.title.trim(), 250);
            let title = if title.is_empty() {
                Url::parse(&url)
                    .ok()
                    .and_then(|parsed| parsed.host_str().map(str::to_owned))
                    .unwrap_or_else(|| url.clone())
            } else {
                title
            };
            index_by_key.insert(key, ranked.len());
            ranked.push(RankedResult {
                result: WebSearchResult {
                    title,
                    url: truncate(&url, 2048),
                    snippet: truncate(raw.snippet.trim(), 1200),
                    sources: vec![source.id().to_owned()],
                },
                source_scores: vec![(source.id(), score)],
                order,
            });
            order += 1;
        }
    }

    let terms = query_terms(query);
    let mut scored: Vec<(f64, RankedResult)> = ranked
        .into_iter()
        .map(|item| {
            let source_total: f64 = item.source_scores.iter().map(|(_, score)| score).sum();
            let coverage = item.source_scores.len().saturating_sub(1) as f64 * 1.8;
            let keyword = keyword_bonus(&item.result, &terms);
            let snippet = if item.result.snippet.is_empty() {
                0.0
            } else {
                0.08
            };
            (source_total + coverage + keyword + snippet, item)
        })
        .collect();
    scored.sort_by(|(left_score, left), (right_score, right)| {
        right_score
            .total_cmp(left_score)
            .then_with(|| left.order.cmp(&right.order))
    });
    scored
        .into_iter()
        .take(limit)
        .map(|(_, item)| item.result)
        .collect()
}

pub(super) fn validate_result_url(value: &str) -> Option<String> {
    if value.is_empty() || value.len() > 4096 {
        return None;
    }
    let url = Url::parse(value.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
    {
        return None;
    }
    Some(url.to_string())
}

fn url_key(url: &str) -> String {
    let Ok(parsed) = Url::parse(url) else {
        return url.to_owned();
    };
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    let path = parsed.path().trim_end_matches('/');
    let mut params: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| {
            let key = key.to_ascii_lowercase();
            !(key.starts_with("utm_")
                || matches!(
                    key.as_str(),
                    "fbclid"
                        | "gclid"
                        | "msclkid"
                        | "yclid"
                        | "igshid"
                        | "spm"
                        | "from"
                        | "source"
                        | "ref"
                        | "mc_cid"
                        | "mc_eid"
                ))
        })
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    params.sort();
    let query = params
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("&");
    if query.is_empty() {
        format!("{host}{path}")
    } else {
        format!("{host}{path}?{query}")
    }
}

pub(super) fn truncate(value: &str, max_chars: usize) -> String {
    let mut chars = value.chars();
    let text = chars.by_ref().take(max_chars).collect::<String>();
    if chars.next().is_some() {
        format!("{text}…")
    } else {
        text
    }
}

pub(super) fn json_string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_ids_round_trip_and_keep_only_supported_sources() {
        for source in SearchSource::ALL {
            assert_eq!(SearchSource::from_id(source.id()), Some(source));
        }
        assert_eq!(SearchSource::from_id("ddg"), None);
        assert_eq!(
            FREE_SOURCES.map(SearchSource::id),
            ["bing", "baidu", "sogou", "360"]
        );
        assert_eq!(PAID_SOURCES.map(SearchSource::id), ["anysearch", "tavily"]);
    }

    #[test]
    fn merges_duplicate_urls_across_sources_and_interleaves_rounds() {
        let raw = |title: &str, url: &str| RawResult {
            title: title.into(),
            url: url.into(),
            snippet: String::new(),
        };
        let results = merge_results(
            "",
            &[SearchSource::Bing, SearchSource::Baidu],
            vec![
                vec![
                    raw("A", "https://example.com/a?utm_source=x"),
                    raw("B", "https://example.com/b"),
                ],
                vec![
                    raw("A again", "https://www.example.com/a/"),
                    raw("C", "https://example.com/c"),
                ],
            ],
            10,
        );
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].url, "https://example.com/a?utm_source=x");
        assert_eq!(results[0].sources, ["bing", "baidu"]);
        assert_eq!(results[1].title, "B");
        assert_eq!(results[2].title, "C");
    }

    #[test]
    fn ranks_multi_source_matches_and_keyword_hits_higher() {
        let raw = |title: &str, url: &str, snippet: &str| RawResult {
            title: title.into(),
            url: url.into(),
            snippet: snippet.into(),
        };
        let results = merge_results(
            "rust guide",
            &[SearchSource::Bing, SearchSource::Baidu],
            vec![
                vec![
                    raw("B only", "https://b.example/", ""),
                    raw("Shared result", "https://shared.example/", ""),
                ],
                vec![
                    raw("Shared result", "https://www.shared.example/", ""),
                    raw("A only", "https://a.example/", ""),
                ],
            ],
            10,
        );
        assert_eq!(results[0].title, "Shared result");
        assert_eq!(results[0].sources, ["bing", "baidu"]);
        assert_eq!(results[1].title, "B only");
        assert_eq!(results[2].title, "A only");

        let keyword = merge_results(
            "rust guide",
            &[SearchSource::Bing],
            vec![vec![
                raw("Unrelated", "https://unrelated.example/", ""),
                raw("Rust Guide", "https://guide.example/", ""),
            ]],
            10,
        );
        assert_eq!(keyword[0].title, "Rust Guide");
    }

    #[test]
    fn rejects_queries_that_are_empty_or_too_large() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let options = SearchOptions::default();
        let credentials = SearchCredentials::default();
        assert!(
            runtime
                .block_on(search(" ", 5, &options, &credentials))
                .is_err()
        );
        assert!(
            runtime
                .block_on(search(
                    &"x".repeat(MAX_QUERY_BYTES + 1),
                    5,
                    &options,
                    &credentials
                ))
                .is_err()
        );
    }
}
