//! Free search engine adapters: Bing, Baidu, Sogou and 360 Search.

use std::time::Duration;

use base64::Engine as _;
use quick_xml::de::from_str as xml_from_str;
use reqwest::{
    Client,
    header::{ACCEPT, ACCEPT_LANGUAGE, LOCATION, USER_AGENT},
};
use scraper::{ElementRef, Html, Selector};
use serde::Deserialize;
use tokio::task::JoinSet;
use url::Url;

use super::{EngineContext, RawResult, USER_AGENT_VALUE, truncate, validate_result_url};
use crate::fetch::decode_body;

const MAX_SEARCH_BYTES: usize = 4 * 1024 * 1024;
const MAX_RAW_RESULTS: usize = 20;
const MOBILE_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0";

pub(super) async fn bing(context: &EngineContext<'_>) -> Result<Vec<RawResult>, String> {
    let mut url = Url::parse("https://www.bing.com/search").map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("q", context.query);
        query.append_pair("format", "rss");
        match context.language {
            super::Language::Zh => {
                query.append_pair("setlang", "zh-CN");
                query.append_pair("mkt", "zh-CN");
            }
            super::Language::En => {
                query.append_pair("setlang", "en-US");
                query.append_pair("mkt", "en-US");
            }
        }
        if context.limit > 10 {
            query.append_pair("count", &context.limit.min(20).to_string());
        }
    }
    let body = fetch_text(context, &url, "Bing", USER_AGENT_VALUE).await?;
    let trimmed = body.trim_start();
    if trimmed.starts_with("<?xml") || trimmed.starts_with("<rss") || body.contains("<rss") {
        match parse_bing_rss(&body, context.limit) {
            Ok(results) if !results.is_empty() => return Ok(cap(results, context.limit)),
            Ok(_) => {}
            Err(error) => {
                if !body.to_ascii_lowercase().contains("b_algo") {
                    return Err(error);
                }
            }
        }
    }
    let lower = body.to_ascii_lowercase();
    if lower.contains("b_captcha") || lower.contains("/captcha") {
        return Err("Bing 返回了验证码或反爬页面".into());
    }
    let results = parse_bing_html(&body, context.limit)?;
    if results.is_empty() && !lower.contains("b_results") && !lower.contains("b_algo") {
        return Err("Bing 返回了无法识别的页面".into());
    }
    Ok(cap(results, context.limit))
}

pub(super) async fn baidu(context: &EngineContext<'_>) -> Result<Vec<RawResult>, String> {
    let mut url = Url::parse("https://www.baidu.com/s").map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("ie", "utf-8");
        query.append_pair("wd", context.query);
        query.append_pair("rn", &context.limit.min(20).to_string());
    }
    let body = fetch_text(context, &url, "百度", USER_AGENT_VALUE).await?;
    let lower = body.to_ascii_lowercase();
    if lower.contains("wappass.baidu.com")
        || lower.contains("百度安全验证")
        || lower.contains("mkdjump")
        || lower.contains("/captcha/")
    {
        return Err("百度返回了安全验证或反爬页面".into());
    }
    let results = parse_baidu_html(&body, context.limit)?;
    if results.is_empty()
        && !lower.contains("content_left")
        && !lower.contains("c-container")
        && !lower.contains("class=\"result")
    {
        return Err("百度返回了无法识别的页面".into());
    }
    let results = resolve_redirects(context.resolve_client, results, &["baidu.com"]).await;
    Ok(cap(results, context.limit))
}

pub(super) async fn sogou(context: &EngineContext<'_>) -> Result<Vec<RawResult>, String> {
    let mut url =
        Url::parse("https://m.sogou.com/web/searchList.jsp").map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("keyword", context.query);
    }
    let body = fetch_text(context, &url, "搜狗", MOBILE_UA).await?;
    let lower = body.to_ascii_lowercase();
    if lower.contains("seccodeform")
        || lower.contains("antispider")
        || lower.contains("请输入验证码")
    {
        return Err("搜狗返回了验证码或反爬页面".into());
    }
    let results = parse_sogou_html(&body, context.limit)?;
    if results.is_empty()
        && !lower.contains("card_normal_result")
        && !lower.contains("vrwrap")
        && !lower.contains("js-page-results")
        && !lower.contains("class=\"rb")
        && !lower.contains("no-results")
    {
        return Err("搜狗返回了无法识别的页面".into());
    }
    let results = resolve_redirects(
        context.resolve_client,
        results,
        &["sogou.com", "sogoucdn.com"],
    )
    .await;
    Ok(cap(results, context.limit))
}

pub(super) async fn so360(context: &EngineContext<'_>) -> Result<Vec<RawResult>, String> {
    let mut url = Url::parse("https://www.so.com/s").map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("q", context.query);
        query.append_pair("ie", "utf-8");
    }
    let body = fetch_text(context, &url, "360 搜索", USER_AGENT_VALUE).await?;
    let lower = body.to_ascii_lowercase();
    if lower.contains("请输入验证码")
        || lower.contains("verify.so.com")
        || lower.contains("captcha")
    {
        return Err("360 搜索返回了验证码或反爬页面".into());
    }
    let results = parse_so360_html(&body, context.limit)?;
    if results.is_empty()
        && !lower.contains("res-list")
        && !lower.contains("class=\"result")
        && !lower.contains("no-result")
    {
        return Err("360 搜索返回了无法识别的页面".into());
    }
    let results = resolve_redirects(context.resolve_client, results, &["so.com"]).await;
    Ok(cap(results, context.limit))
}

fn cap(mut results: Vec<RawResult>, limit: usize) -> Vec<RawResult> {
    results.truncate(limit.min(MAX_RAW_RESULTS));
    results
}

async fn fetch_text(
    context: &EngineContext<'_>,
    url: &Url,
    engine: &str,
    user_agent: &str,
) -> Result<String, String> {
    let response = context
        .client
        .get(url.as_str())
        .header(
            ACCEPT,
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header(
            ACCEPT_LANGUAGE,
            match context.language {
                super::Language::Zh => "zh-CN,zh;q=0.9,en;q=0.7",
                super::Language::En => "en-US,en;q=0.9,zh-CN;q=0.5",
            },
        )
        .header(USER_AGENT, user_agent)
        .send()
        .await
        .map_err(|error| format!("{engine} 请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        let message = match status.as_u16() {
            401 | 403 => format!("{engine} 拒绝访问（HTTP {}）", status.as_u16()),
            429 => format!("{engine} 请求过于频繁（HTTP 429）"),
            _ => format!("{engine} 返回 HTTP {}", status.as_u16()),
        };
        return Err(message);
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("{engine} 读取响应失败：{error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_SEARCH_BYTES {
            return Err(format!("{engine} 响应超过 4 MiB 上限"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(decode_body(&bytes, &content_type))
}

#[derive(Deserialize)]
struct BingRss {
    channel: BingRssChannel,
}

#[derive(Deserialize)]
struct BingRssChannel {
    #[serde(rename = "item", default)]
    items: Vec<BingRssItem>,
}

#[derive(Deserialize)]
struct BingRssItem {
    #[serde(default)]
    title: String,
    #[serde(default)]
    link: String,
    #[serde(default)]
    description: String,
}

fn rss_text(fragment: &str) -> String {
    if !fragment.contains(['<', '&']) {
        return clean_inline(fragment);
    }
    let tree = crate::webxtract::html_tree::parse_html(fragment);
    clean_inline(&tree.readable_text(0, false))
}

fn parse_bing_rss(xml: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    let feed: BingRss = xml_from_str(xml).map_err(|error| format!("Bing RSS 解析失败：{error}"))?;
    let mut results = Vec::new();
    for item in feed.channel.items {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let Some(url) = resolve_bing_url(item.link.trim()) else {
            continue;
        };
        let title = rss_text(&item.title);
        let snippet = rss_text(&item.description);
        if title.is_empty() {
            continue;
        }
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    Ok(results)
}

fn parse_bing_html(html: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    let document = Html::parse_document(html);
    let result_sel = selector("li.b_algo")?;
    let title_sel = selector("h2 a")?;
    let snippet_sel = selector("p, .b_caption p, .b_algoSlug")?;
    let mut results = Vec::new();
    for element in document.select(&result_sel) {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let Some(link) = element.select(&title_sel).next() else {
            continue;
        };
        let title = clean_inline(&link.text().collect::<String>());
        let href = link.value().attr("href").unwrap_or_default();
        let Some(url) = resolve_bing_url(href) else {
            continue;
        };
        if title.is_empty() {
            continue;
        }
        let snippet = snippet_or_element_text(&element, &title, &snippet_sel);
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    Ok(results)
}

fn resolve_bing_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let joined = Url::parse("https://www.bing.com/").ok()?.join(raw).ok()?;
    let joined_str = joined.to_string();
    let parsed = Url::parse(&joined_str).ok()?;
    let host = parsed.host_str().unwrap_or_default();
    if (host.eq_ignore_ascii_case("bing.com") || host.to_ascii_lowercase().ends_with(".bing.com"))
        && parsed.path().starts_with("/ck/")
        && let Some(target) = parsed
            .query_pairs()
            .find_map(|(key, value)| (key == "u").then_some(value.into_owned()))
    {
        let decoded = if let Some(encoded) = target.strip_prefix("a1") {
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(encoded)
                .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(encoded))
                .ok()
                .and_then(|bytes| String::from_utf8(bytes).ok())
        } else {
            Some(target)
        };
        if let Some(decoded) = decoded
            && let Some(valid) = validate_result_url(&decoded)
        {
            return Some(valid);
        }
    }
    validate_result_url(&joined_str)
}

fn parse_baidu_html(html: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    let document = Html::parse_document(html);
    let result_sel = selector("div.result, div.c-container")?;
    let title_sel = selector("h3 a, .t a")?;
    let snippet_sel =
        selector(".c-abstract, .c-span-last, .content-right_8Zs40, .c-color-text, .c-font-normal")?;
    let mut results = Vec::new();
    for element in document.select(&result_sel) {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let Some(link) = element.select(&title_sel).next() else {
            continue;
        };
        let title = clean_inline(&link.text().collect::<String>());
        if title.is_empty() {
            continue;
        }
        let mu = element
            .value()
            .attr("mu")
            .and_then(|value| absolute_result_url("https://www.baidu.com/", value));
        let href = link.value().attr("href").unwrap_or_default();
        let Some(url) = mu.or_else(|| absolute_result_url("https://www.baidu.com/", href)) else {
            continue;
        };
        if is_baidu_advertisement(&url) {
            continue;
        }
        let snippet = snippet_or_element_text(&element, &title, &snippet_sel);
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    Ok(results)
}

fn parse_sogou_html(html: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    let document = Html::parse_document(html);
    let mobile_sel = selector("[class*=\"card_normal_result__cardFrame\"]")?;
    let mobile_title = selector("[class*=\"title__titleText\"], h3")?;
    let mobile_snippet = selector(
        "[class*=\"card_normal_result__clamp2\"], [class*=\"card_normal_result__clamp3\"], .sa-color-text-summary",
    )?;
    let mut results = Vec::new();
    for element in document.select(&mobile_sel) {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let title = first_text(&element, &mobile_title);
        if title.is_empty() {
            continue;
        }
        let Some(link) = element.select(&selector("a[href]")?).next() else {
            continue;
        };
        let href = link.value().attr("href").unwrap_or_default();
        let Some(url) = sogou_mobile_result_url(href) else {
            continue;
        };
        let snippet = first_text(&element, &mobile_snippet);
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    if !results.is_empty() {
        return Ok(results);
    }
    parse_sogou_desktop_html(&document, limit)
}

fn sogou_mobile_result_url(href: &str) -> Option<String> {
    let joined = Url::parse("https://m.sogou.com/")
        .ok()?
        .join(href.trim())
        .ok()?;
    for (key, value) in joined.query_pairs() {
        if matches!(key.as_ref(), "url" | "pcurl" | "link")
            && let Some(valid) = validate_result_url(&value)
        {
            return Some(valid);
        }
    }
    validate_result_url(joined.as_str())
}

fn parse_sogou_desktop_html(document: &Html, limit: usize) -> Result<Vec<RawResult>, String> {
    let result_sel = selector("div.vrwrap, div.rb")?;
    let title_sel = selector("h3 a, .vr-title a")?;
    let snippet_sel =
        selector(".str-text, .str_info, .str-info, .space-txt, .fz-mid, .str_info_text")?;
    let mut results = Vec::new();
    for element in document.select(&result_sel) {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let Some(link) = element.select(&title_sel).next() else {
            continue;
        };
        let title = clean_inline(&link.text().collect::<String>());
        let href = link
            .value()
            .attr("data-url")
            .or_else(|| link.value().attr("href"))
            .unwrap_or_default();
        let Some(url) = absolute_result_url("https://www.sogou.com/", href) else {
            continue;
        };
        if title.is_empty() {
            continue;
        }
        let snippet = snippet_or_element_text(&element, &title, &snippet_sel);
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    Ok(results)
}

fn parse_so360_html(html: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    let document = Html::parse_document(html);
    let result_sel = selector("li.res-list")?;
    let title_sel = selector("h3 a")?;
    let snippet_sel = selector(".res-desc, .res-rich, .res-comm-con, .res-list-summary")?;
    let mut results = Vec::new();
    for element in document.select(&result_sel) {
        if results.len() >= limit.min(MAX_RAW_RESULTS) {
            break;
        }
        let Some(link) = element.select(&title_sel).next() else {
            continue;
        };
        let title = clean_inline(&link.text().collect::<String>());
        let href = link
            .value()
            .attr("data-mdurl")
            .or_else(|| link.value().attr("href"))
            .unwrap_or_default();
        let Some(url) = absolute_result_url("https://www.so.com/", href) else {
            continue;
        };
        if title.is_empty() {
            continue;
        }
        let snippet = snippet_or_element_text(&element, &title, &snippet_sel);
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    Ok(results)
}

fn selector(css: &str) -> Result<Selector, String> {
    Selector::parse(css).map_err(|error| format!("内置选择器无效：{error}"))
}

fn first_text(element: &ElementRef<'_>, selector: &Selector) -> String {
    for node in element.select(selector) {
        let text = clean_inline(&node.text().collect::<String>());
        if !text.is_empty() {
            return text;
        }
    }
    String::new()
}

fn snippet_or_element_text(element: &ElementRef<'_>, title: &str, selector: &Selector) -> String {
    let snippet = first_text(element, selector);
    if !snippet.is_empty() {
        return snippet;
    }
    let full = clean_inline(&element.text().collect::<String>());
    full.strip_prefix(title).unwrap_or(&full).trim().to_owned()
}

fn is_baidu_advertisement(url: &str) -> bool {
    Url::parse(url).ok().is_some_and(|parsed| {
        parsed
            .host_str()
            .is_some_and(|host| host.to_ascii_lowercase().ends_with("baidu.com"))
            && parsed.path().starts_with("/baidu.php")
    })
}

fn clean_inline(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn absolute_result_url(base: &str, raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty()
        || raw.starts_with("javascript:")
        || raw.starts_with('#')
        || raw.starts_with("mailto:")
    {
        return None;
    }
    let base = Url::parse(base).ok()?;
    let joined = base.join(raw).ok()?;
    validate_result_url(joined.as_str())
}

async fn resolve_redirects(
    client: &Client,
    results: Vec<RawResult>,
    redirect_hosts: &'static [&'static str],
) -> Vec<RawResult> {
    let mut set = JoinSet::new();
    let total = results.len();
    for (index, result) in results.into_iter().enumerate() {
        let client = client.clone();
        set.spawn(async move {
            let url = resolve_one(&client, &result.url, redirect_hosts).await;
            (index, RawResult { url, ..result })
        });
    }
    let mut resolved: Vec<Option<RawResult>> = (0..total).map(|_| None).collect();
    while let Some(joined) = set.join_next().await {
        if let Ok((index, result)) = joined
            && let Some(slot) = resolved.get_mut(index)
        {
            *slot = Some(result);
        }
    }
    resolved.into_iter().flatten().collect()
}

async fn resolve_one(client: &Client, initial: &str, redirect_hosts: &[&str]) -> String {
    let mut current = initial.to_owned();
    for _ in 0..3 {
        let Ok(url) = Url::parse(&current) else {
            return initial.to_owned();
        };
        if !is_redirect_host(url.host_str().unwrap_or_default(), redirect_hosts) {
            return current;
        }
        let request = tokio::time::timeout(
            Duration::from_secs(4),
            client
                .get(url.as_str())
                .header(USER_AGENT, USER_AGENT_VALUE)
                .send(),
        )
        .await;
        let Ok(Ok(response)) = request else {
            return initial.to_owned();
        };
        if !response.status().is_redirection() {
            return initial.to_owned();
        }
        let Some(location) = response
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
        else {
            return initial.to_owned();
        };
        let Ok(next) = url.join(location) else {
            return initial.to_owned();
        };
        let Some(next) = validate_result_url(next.as_str()) else {
            return initial.to_owned();
        };
        if !is_redirect_host(
            Url::parse(&next)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned))
                .as_deref()
                .unwrap_or(""),
            redirect_hosts,
        ) {
            return next;
        }
        current = next;
    }
    current
}

fn is_redirect_host(host: &str, hosts: &[&str]) -> bool {
    let host = host.to_ascii_lowercase();
    hosts
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_rss_fragments_without_running_article_extraction() {
        assert_eq!(rss_text("<b>Hello</b> &amp; welcome"), "Hello & welcome");
        assert_eq!(
            rss_text("<script>skip()</script>正文<style>.ad{}</style>"),
            "正文"
        );
        assert_eq!(rss_text("A &amp;lt; B"), "A &lt; B");
    }

    #[test]
    fn parses_bing_rss_and_html_urls() {
        let rss = r#"<?xml version="1.0" encoding="utf-8"?>
        <rss version="2.0"><channel>
          <item><title>Rust 语言</title><link>https://www.rust-lang.org/</link><description>一门编程语言</description></item>
        </channel></rss>"#;
        let results = parse_bing_rss(rss, 5).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Rust 语言");
        assert_eq!(results[0].url, "https://www.rust-lang.org/");

        let html = r#"<ol id="b_results"><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdl">Example</a></h2><p>示例摘要</p></li></ol>"#;
        let results = parse_bing_html(html, 5).unwrap();
        assert_eq!(results[0].url, "https://example.com/page");
        assert_eq!(results[0].snippet, "示例摘要");
    }

    #[test]
    fn parses_baidu_sogou_and_360_html() {
        let baidu = r#"<div id="content_left"><div class="result c-container"><h3 class="t"><a href="http://www.baidu.com/link?url=abc">百度结果</a></h3><div class="c-abstract">百度摘要</div></div></div>"#;
        let results = parse_baidu_html(baidu, 5).unwrap();
        assert_eq!(results[0].title, "百度结果");
        assert_eq!(results[0].snippet, "百度摘要");
        assert!(results[0].url.starts_with("http://www.baidu.com/link"));

        let sogou = r#"<div class="results"><div class="vrwrap"><h3><a href="/link?url=xyz">搜狗结果</a></h3><p class="str-info">搜狗摘要</p></div></div>"#;
        let results = parse_sogou_html(sogou, 5).unwrap();
        assert_eq!(results[0].title, "搜狗结果");
        assert_eq!(results[0].snippet, "搜狗摘要");
        assert!(results[0].url.starts_with("https://www.sogou.com/link"));

        let mobile_sogou = r#"<div class="reactResult"><div class="card_normal_result__cardFrame_a7e7"><a href="./id=abc/keyword=x?url=https%3A%2F%2Fexample.com%2Frust&pcurl=https%3A%2F%2Fexample.com%2Frust"><h3><span class="title__titleText_287f">Rust 编程语言</span></h3></a><div class="card_normal_result__clamp2_a7e7">移动端搜索摘要</div></div></div>"#;
        let results = parse_sogou_html(mobile_sogou, 5).unwrap();
        assert_eq!(results[0].title, "Rust 编程语言");
        assert_eq!(results[0].url, "https://example.com/rust");
        assert_eq!(results[0].snippet, "移动端搜索摘要");

        let so360 = r#"<ul class="result"><li class="res-list"><h3><a href="https://www.so.com/link?m=1" data-mdurl="https://example.org/a">360 结果</a></h3><div class="res-desc">360 摘要</div></li></ul>"#;
        let results = parse_so360_html(so360, 5).unwrap();
        assert_eq!(results[0].url, "https://example.org/a");
        assert_eq!(results[0].title, "360 结果");
        assert_eq!(results[0].snippet, "360 摘要");
    }

    #[test]
    fn identifies_redirect_hosts() {
        assert!(is_redirect_host("www.baidu.com", &["baidu.com"]));
        assert!(is_redirect_host("baidu.com", &["baidu.com"]));
        assert!(!is_redirect_host("evilbaidu.com", &["baidu.com"]));
    }
}
