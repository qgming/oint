use std::{
    net::{IpAddr, ToSocketAddrs},
    time::Duration,
};

use a3s_search::{
    Search, SearchQuery,
    engines::{Bing, DuckDuckGo, Wikipedia},
    providers::{
        BochaConfig, BochaProvider, CredentialSource, DeepSeekConfig, DeepSeekProvider,
        ProviderEngine, TavilyConfig, TavilyProvider,
    },
};
use reqwest::{Client, redirect::Policy};
use serde_json::{Value, json};
use url::Url;

const DEFAULT_SOURCES: [&str; 3] = ["ddg", "bing", "wiki"];
const ALL_SOURCES: [&str; 6] = ["ddg", "bing", "wiki", "tavily", "bocha", "deepseek"];
const MAX_QUERY_BYTES: usize = 2048;
const MAX_RESULTS: usize = 10;
const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct SearchConfig {
    sources: Vec<String>,
    timeout: Duration,
    language: String,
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
                ALL_SOURCES
                    .iter()
                    .filter(|source| value.split(',').any(|configured| configured == **source))
                    .map(|source| (*source).to_owned())
                    .collect::<Vec<_>>()
            })
            .filter(|sources| !sources.is_empty());
        let sources = sources.unwrap_or_else(|| {
            DEFAULT_SOURCES
                .iter()
                .map(|source| (*source).to_owned())
                .collect()
        });
        let seconds = value("builtinTool.oint_search.timeoutSeconds")
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|value| matches!(value, 5 | 10 | 15 | 20))
            .unwrap_or(10);
        let language = match value("builtinTool.oint_search.language") {
            Some("zh") => "zh",
            _ => "en",
        };
        Self {
            sources,
            timeout: Duration::from_secs(seconds),
            language: language.into(),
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
    run_search(query, limit, config)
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
        .ok_or_else(|| "网页地址为空或超出 4096 字节。".to_owned())?;
    let url = validate_public_url(url)?;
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
    let address = url.to_string();
    let host = url.host_str().ok_or("网页地址缺少主机名。")?.to_owned();
    let port = url.port_or_known_default().ok_or("网页端口无效。")?;
    let addresses = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|error| format!("无法解析网页主机：{error}"))?
        .collect::<Vec<_>>();
    if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
        return Err("已拒绝指向内网、回环或保留地址的网页。".into());
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("无法初始化网页读取运行时：{error}"))?;
    runtime.block_on(async move {
        let mut builder = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(timeout as u64))
            .timeout(Duration::from_secs(timeout as u64))
            .user_agent("Oint/1.0 (web content reader)");
        if matches!(url.host(), Some(url::Host::Domain(_))) {
            builder = builder.resolve_to_addrs(&host, &addresses);
        }
        let client = builder
            .build()
            .map_err(|error| format!("无法建立网页连接：{error}"))?;
        let mut response = client
            .get(&address)
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml,text/plain;q=0.8",
            )
            .send()
            .await
            .map_err(|error| format!("读取网页失败：{error}"))?;
        if response.status().is_redirection() {
            return Err(
                "网页服务器要求重定向；为防止跳转到本地或内网地址，Oint 不跟随重定向。".into(),
            );
        }
        if !response.status().is_success() {
            return Err(format!(
                "网页服务器返回 HTTP {}。",
                response.status().as_u16()
            ));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !(content_type.contains("text/html")
            || content_type.contains("application/xhtml+xml")
            || content_type.contains("text/plain"))
        {
            return Err("此工具只读取 HTML、XHTML 或纯文本网页。".into());
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_PAGE_BYTES as u64)
        {
            return Err("网页正文超过 2 MiB 读取上限。".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("读取网页正文失败：{error}"))?
        {
            if bytes.len().saturating_add(chunk.len()) > MAX_PAGE_BYTES {
                return Err("网页正文超过 2 MiB 读取上限。".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let html = String::from_utf8_lossy(&bytes);
        let content = if content_type.contains("text/plain") {
            html.chars().take(max_chars).collect()
        } else {
            a3s_search::extract_main_text(&html, &address)
                .filter(|text| !text.trim().is_empty())
                .ok_or("网页中没有可提取的正文内容。")?
        };
        let content = truncate(&content, max_chars);
        if content.trim().is_empty() {
            return Err("网页没有可读取的正文内容。".into());
        }
        serde_json::to_string(&json!({
            "url": address,
            "characters": content.chars().count(),
            "content": content
        }))
        .map_err(|error| format!("无法编码网页正文：{error}"))
    })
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

fn validate_public_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|error| format!("网页地址无效：{error}"))?;
    let authority = value
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
        .unwrap_or_default();
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || authority.rsplit_once('@').is_some()
        || url.host_str().is_none()
    {
        return Err("只允许不含凭据的公网 HTTP 或 HTTPS 网页地址。".into());
    }
    if let Some(url::Host::Ipv4(address)) = url.host() {
        if !is_public_ip(IpAddr::V4(address)) {
            return Err("已拒绝指向内网、回环或保留地址的网页。".into());
        }
    }
    if let Some(url::Host::Ipv6(address)) = url.host() {
        if !is_public_ip(IpAddr::V6(address)) {
            return Err("已拒绝指向内网、回环或保留地址的网页。".into());
        }
    }
    Ok(url)
}

fn is_public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            let [first, second, _, _] = address.octets();
            !(address.is_private()
                || address.is_loopback()
                || address.is_link_local()
                || address.is_broadcast()
                || address.is_documentation()
                || address.is_unspecified()
                || address.is_multicast()
                || first == 0
                || first >= 224
                || (first == 100 && (64..=127).contains(&second))
                || (first == 192 && second == 0)
                || (first == 192 && second == 88 && address.octets()[2] == 99)
                || (first == 198 && (second == 18 || second == 19))
                || (first == 198 && second == 51 && address.octets()[2] == 100)
                || (first == 203 && second == 0 && address.octets()[2] == 113))
        }
        IpAddr::V6(address) => {
            if let Some(mapped) = address.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(mapped));
            }
            let segments = address.segments();
            !(address.is_loopback()
                || address.is_unspecified()
                || (segments[0] & 0xfe00 == 0xfc00)
                || (segments[0] & 0xffc0 == 0xfe80)
                || (segments[0] & 0xff00 == 0xff00)
                || (segments[0] == 0x2001 && segments[1] == 0x0db8)
                || segments[0] & 0xe000 != 0x2000)
        }
    }
}

fn run_search(query: String, limit: usize, config: SearchConfig) -> Result<String, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("无法初始化网络搜索运行时：{error}"))?;
    runtime.block_on(async move {
        let mut search = Search::new();
        search.set_timeout(config.timeout);
        let mut active_sources = Vec::new();
        let mut source_warnings = Vec::new();
        for source in &config.sources {
            match source.as_str() {
                "ddg" => { search.add_engine(DuckDuckGo::new()); active_sources.push(source.clone()); },
                "bing" => { search.add_engine(Bing::new()); active_sources.push(source.clone()); },
                "wiki" => {
                    search.add_engine(Wikipedia::new().with_language(config.language.clone()));
                    active_sources.push(source.clone());
                }
                "tavily" => match crate::secrets::load(source) {
                    Ok(Some(key)) => match TavilyConfig::new().map(|config| config.with_api_key(CredentialSource::value(key))).and_then(TavilyProvider::new) {
                        Ok(provider) => { search.add_engine(ProviderEngine::new(provider)); active_sources.push(source.clone()); }
                        Err(error) => source_warnings.push(format!("tavily 配置失败：{}", truncate(&error.to_string(), 200))),
                    },
                    Ok(None) => source_warnings.push("tavily 未配置 API Key".into()),
                    Err(error) => source_warnings.push(format!("tavily 凭据读取失败：{}", truncate(&error, 200))),
                },
                "bocha" => match crate::secrets::load(source) {
                    Ok(Some(key)) => match BochaConfig::new().map(|config| config.with_api_key(CredentialSource::value(key))).and_then(BochaProvider::new) {
                        Ok(provider) => { search.add_engine(ProviderEngine::new(provider)); active_sources.push(source.clone()); }
                        Err(error) => source_warnings.push(format!("bocha 配置失败：{}", truncate(&error.to_string(), 200))),
                    },
                    Ok(None) => source_warnings.push("bocha 未配置 API Key".into()),
                    Err(error) => source_warnings.push(format!("bocha 凭据读取失败：{}", truncate(&error, 200))),
                },
                "deepseek" => match crate::secrets::load(source) {
                    Ok(Some(key)) => match DeepSeekConfig::new().map(|config| config.with_api_key(CredentialSource::value(key))).and_then(DeepSeekProvider::new) {
                        Ok(provider) => { search.add_engine(ProviderEngine::new(provider)); active_sources.push(source.clone()); }
                        Err(error) => source_warnings.push(format!("deepseek 配置失败：{}", truncate(&error.to_string(), 200))),
                    },
                    Ok(None) => source_warnings.push("deepseek 未配置 API Key".into()),
                    Err(error) => source_warnings.push(format!("deepseek 凭据读取失败：{}", truncate(&error, 200))),
                },
                _ => {}
            }
        }
        if active_sources.is_empty() {
            let details = if source_warnings.is_empty() { String::new() } else { format!("（{}）", source_warnings.join("；")) };
            return Err(format!("没有可用的网络搜索来源；请在设置中启用来源并配置所需 API Key。{details}"));
        }
        let language = if config.language == "zh" {
            "zh-CN"
        } else {
            "en-US"
        };
        let result = tokio::time::timeout(
            config.timeout + Duration::from_secs(2),
            search.search(
                SearchQuery::new(query.clone())
                    .with_language(language)
                    .with_engines(active_sources.clone()),
            ),
        )
        .await
        .map_err(|_| format!("网络搜索超过 {} 秒超时。", config.timeout.as_secs()))?
        .map_err(|error| format!("网络搜索失败：{error}"))?;

        let results = result
            .items()
            .iter()
            .take(limit)
            .map(|item| {
                let mut sources = item.engines.iter().cloned().collect::<Vec<_>>();
                sources.sort();
                json!({
                    "title": truncate(&item.title, 250),
                    "url": truncate(&item.url, 2048),
                    "snippet": truncate(&item.content, 1200),
                    "sources": sources,
                })
            })
            .collect::<Vec<_>>();
        if results.is_empty() {
            let details = result
                .errors()
                .iter()
                .map(|(source, error)| format!("{source}: {}", truncate(error, 200)))
                .collect::<Vec<_>>()
                .join("; ");
            return Err(if details.is_empty() {
                "网络搜索没有返回结果；上游服务可能暂时不可用或已限流。".into()
            } else {
                format!("网络搜索没有结果（{details}）。")
            });
        }
        let failures = result
            .errors()
            .iter()
            .map(|(source, error)| format!("{source}: {}", truncate(error, 200)))
            .collect::<Vec<_>>();
        let warnings = source_warnings.into_iter().chain(failures).collect::<Vec<_>>();
        serde_json::to_string(&json!({
            "query": query,
            "count": results.len(),
            "results": results,
            "warnings": warnings,
            "note": "结果来自用户启用的免费来源或已配置 API Key 的来源；服务费用、可用性、地区和限流策略由上游决定。",
        }))
        .map_err(|error| format!("无法编码网络搜索结果：{error}"))
    })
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
        assert_eq!(default.sources, ["ddg", "bing", "wiki"]);
        assert_eq!(default.timeout, Duration::from_secs(10));
        assert_eq!(default.language, "en");

        let configured = SearchConfig::from_preferences(&[
            ("builtinTool.oint_search.sources".into(), "wiki,ddg".into()),
            ("builtinTool.oint_search.timeoutSeconds".into(), "20".into()),
            ("builtinTool.oint_search.language".into(), "zh".into()),
        ]);
        assert_eq!(configured.sources, ["ddg", "wiki"]);
        let paid = SearchConfig::from_preferences(&[(
            "builtinTool.oint_search.sources".into(),
            "tavily,bocha".into(),
        )]);
        assert_eq!(paid.sources, ["tavily", "bocha"]);
        assert_eq!(configured.timeout, Duration::from_secs(20));
        assert_eq!(configured.language, "zh");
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
            assert!(validate_public_url(value).is_err(), "{value}");
        }
        assert!(validate_public_url("https://example.com/article").is_ok());
        assert!(is_public_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_public_ip("100.64.1.1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:127.0.0.1".parse().unwrap()));
    }
}
