//! Workbench adapter for the built-in `oint-search` crate.

use std::time::Duration;

use oint_search::{
    FetchFormat, FetchOptions, Language, SearchCredentials, SearchOptions, SearchSource,
    fetch_page as fetch_public_page, search as run_search,
};
use serde_json::{Value, json};

const MAX_QUERY_BYTES: usize = 2048;
const MAX_RESULTS: usize = 10;

#[derive(Clone)]
struct SearchConfig {
    sources: Vec<SearchSource>,
    timeout: Duration,
    language: Language,
}

impl SearchConfig {
    fn from_preferences(preferences: &[(String, String)]) -> Self {
        let value = |key: &str| {
            preferences
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.as_str())
        };
        let sources = value("builtinTool.oint_search.sources")
            .map(|value| {
                value
                    .split(',')
                    .filter_map(SearchSource::from_id)
                    .collect::<Vec<_>>()
            })
            .filter(|sources| !sources.is_empty());
        let sources = sources.unwrap_or_else(|| oint_search::FREE_SOURCES.to_vec());
        let seconds = value("builtinTool.oint_search.timeoutSeconds")
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|value| matches!(value, 5 | 10 | 15 | 20))
            .unwrap_or(10);
        let language = Language::from_id(value("builtinTool.oint_search.language").unwrap_or("en"));
        Self {
            sources,
            timeout: Duration::from_secs(seconds),
            language,
        }
    }
}

pub(super) fn start(input: Value, preferences: Vec<(String, String)>) -> Result<String, String> {
    let query = input
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|query| !query.is_empty() && query.len() <= MAX_QUERY_BYTES)
        .ok_or_else(|| "搜索词为空或超过 2048 字节。".to_owned())?
        .to_owned();
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(8)
        .clamp(1, MAX_RESULTS as u64) as usize;
    let config = SearchConfig::from_preferences(&preferences);
    let mut warnings = Vec::new();
    let mut sources = Vec::new();
    let mut credentials = SearchCredentials::default();
    for source in config.sources {
        if source.requires_key() {
            match crate::secrets::load(source.id()) {
                Ok(Some(key)) => match source {
                    SearchSource::AnySearch => credentials.anysearch = Some(key),
                    SearchSource::Tavily => credentials.tavily = Some(key),
                    _ => {}
                },
                Ok(None) => {}
                Err(error) => {
                    warnings.push(format!(
                        "{}: 凭据读取失败：{}",
                        source.id(),
                        truncate(&error, 200)
                    ));
                    continue;
                }
            }
        }
        sources.push(source);
    }
    if sources.is_empty() {
        let details = if warnings.is_empty() {
            String::new()
        } else {
            format!("（{}）", warnings.join("；"))
        };
        return Err(format!(
            "没有可用的网络搜索来源；请在设置中启用来源并配置所需 API Key。{details}"
        ));
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("无法初始化网络搜索运行时：{error}"))?;
    let options = SearchOptions {
        sources,
        timeout: config.timeout,
        language: config.language,
    };
    let outcome = runtime
        .block_on(run_search(&query, limit, &options, &credentials))
        .map_err(|error| error.to_string())?;
    let results = outcome
        .results
        .into_iter()
        .map(|result| {
            json!({
                "title": result.title,
                "url": result.url,
                "snippet": result.snippet,
                "sources": result.sources,
            })
        })
        .collect::<Vec<_>>();
    warnings.extend(outcome.warnings);
    serde_json::to_string(&json!({
        "query": query,
        "count": results.len(),
        "results": results,
        "warnings": warnings,
        "note": "结果来自 Oint 内置搜索来源；免费来源的可用性与限流由上游站点决定，API 来源的费用与配额以服务商为准。",
    }))
    .map_err(|error| format!("无法编码网络搜索结果：{error}"))
}

pub(super) fn fetch_page(
    input: Value,
    preferences: Vec<(String, String)>,
) -> Result<String, String> {
    let url = input
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 4096)
        .ok_or_else(|| "网页地址为空或超出 4096 字节。".to_owned())?
        .to_owned();
    let timeout = preference_number(
        &preferences,
        "builtinTool.oint_fetch.timeoutSeconds",
        &[5, 10, 15, 20],
        10,
    );
    let configured_max_chars = preference_number(
        &preferences,
        "builtinTool.oint_fetch.maxChars",
        &[4000, 8000, 12000, 20000],
        8000,
    );
    let max_chars = input
        .get("maxChars")
        .and_then(Value::as_u64)
        .map(|value| value as usize)
        .filter(|value| *value >= 1000)
        .map(|requested| requested.min(configured_max_chars))
        .unwrap_or(configured_max_chars);
    let format = input
        .get("format")
        .and_then(Value::as_str)
        .and_then(FetchFormat::from_id)
        .unwrap_or_default();
    let frontmatter = input
        .get("frontmatter")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("无法初始化网页读取运行时：{error}"))?;
    let page = runtime.block_on(fetch_public_page(
        &url,
        FetchOptions {
            timeout: Duration::from_secs(timeout as u64),
            max_chars,
            format,
            frontmatter,
        },
    ))?;
    serde_json::to_string(&page).map_err(|error| format!("无法编码网页正文：{error}"))
}

fn preference_number(
    preferences: &[(String, String)],
    key: &str,
    allowed: &[usize],
    default: usize,
) -> usize {
    preferences
        .iter()
        .find(|(name, _)| name == key)
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .filter(|value| allowed.contains(value))
        .unwrap_or(default)
}

fn truncate(value: &str, max_chars: usize) -> String {
    let mut chars = value.chars();
    let text = chars.by_ref().take(max_chars).collect::<String>();
    if chars.next().is_some() {
        format!("{text}…")
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_preferences_are_bounded_and_default_to_free_sources() {
        let default = SearchConfig::from_preferences(&[]);
        assert_eq!(
            default.sources,
            vec![
                SearchSource::Bing,
                SearchSource::Baidu,
                SearchSource::Sogou,
                SearchSource::So360
            ]
        );
        assert_eq!(default.timeout, Duration::from_secs(10));
        assert_eq!(default.language, Language::En);

        let configured = SearchConfig::from_preferences(&[
            (
                "builtinTool.oint_search.sources".into(),
                "sogou,bing,unknown".into(),
            ),
            ("builtinTool.oint_search.timeoutSeconds".into(), "20".into()),
            ("builtinTool.oint_search.language".into(), "zh".into()),
        ]);
        assert_eq!(
            configured.sources,
            vec![SearchSource::Sogou, SearchSource::Bing]
        );
        let paid = SearchConfig::from_preferences(&[(
            "builtinTool.oint_search.sources".into(),
            "tavily,anysearch".into(),
        )]);
        assert_eq!(
            paid.sources,
            vec![SearchSource::Tavily, SearchSource::AnySearch]
        );
        assert_eq!(configured.timeout, Duration::from_secs(20));
        assert_eq!(configured.language, Language::Zh);
    }

    #[test]
    fn rejects_empty_and_oversized_queries() {
        assert!(start(json!({"query": " "}), vec![]).is_err());
        assert!(start(json!({"query": "x".repeat(MAX_QUERY_BYTES + 1)}), vec![]).is_err());
    }

    #[test]
    fn page_fetch_rejects_non_public_and_credential_urls() {
        for value in [
            "file:///etc/passwd",
            "http://127.0.0.1/",
            "http://192.168.1.1/",
            "http://user@example.com/",
            "http://[::1]/",
        ] {
            assert!(oint_search::validate_public_url(value).is_err(), "{value}");
        }
        assert!(oint_search::validate_public_url("https://example.com/article").is_ok());
        assert!(oint_search::is_public_ip("8.8.8.8".parse().unwrap()));
        assert!(!oint_search::is_public_ip("100.64.1.1".parse().unwrap()));
        assert!(!oint_search::is_public_ip(
            "::ffff:127.0.0.1".parse().unwrap()
        ));
    }
}
