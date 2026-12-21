//! API-key search providers: AnySearch (JSON-RPC MCP) and Tavily.

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use serde_json::{Value, json};
use url::Url;

use super::{EngineContext, RawResult, json_string, truncate, validate_result_url};

const ANYSEARCH_ENDPOINT: &str = "https://api.anysearch.com/mcp";
const TAVILY_ENDPOINT: &str = "https://api.tavily.com/search";
const CLIENT_VERSION_HEADER: &str = "x-anysearch-client";

pub(super) async fn tavily(
    context: &EngineContext<'_>,
    api_key: &str,
) -> Result<Vec<RawResult>, String> {
    let payload = json!({
        "query": context.query,
        "search_depth": "basic",
        "max_results": context.limit,
        "include_answer": false,
        "include_raw_content": false,
        "include_images": false,
    });
    let response = context
        .client
        .post(TAVILY_ENDPOINT)
        .bearer_auth(api_key.trim())
        .header(CONTENT_TYPE, "application/json")
        .header(ACCEPT, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|error| format!("Tavily 请求失败：{error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Tavily 读取响应失败：{error}"))?;
    if !status.is_success() {
        return Err(tavily_http_error(status.as_u16(), &body));
    }
    let value: Value =
        serde_json::from_str(&body).map_err(|error| format!("Tavily 响应解析失败：{error}"))?;
    if let Some(detail) = tavily_error_message(&value) {
        return Err(format!("Tavily 返回错误：{detail}"));
    }
    let rows = value
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut results = Vec::new();
    for row in rows {
        if results.len() >= context.limit.min(20) {
            break;
        }
        let Some(url) = json_string(&row, "url").and_then(validate_result_url) else {
            continue;
        };
        let title = json_string(&row, "title").unwrap_or_default();
        let snippet = json_string(&row, "content")
            .or_else(|| json_string(&row, "raw_content"))
            .unwrap_or_default();
        let title = if title.is_empty() {
            Url::parse(&url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned))
                .unwrap_or_else(|| url.clone())
        } else {
            title.to_owned()
        };
        results.push(RawResult {
            title: truncate(&title, 250),
            url,
            snippet: truncate(snippet, 1200),
        });
    }
    Ok(results)
}

pub(super) async fn anysearch(
    context: &EngineContext<'_>,
    api_key: &str,
) -> Result<Vec<RawResult>, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "search",
            "arguments": {
                "query": context.query,
                "max_results": context.limit,
            }
        }
    });
    let client_header = HeaderValue::from_static("oint/search");
    let response = context
        .client
        .post(ANYSEARCH_ENDPOINT)
        .header(AUTHORIZATION, format!("Bearer {}", api_key.trim()))
        .header(CLIENT_VERSION_HEADER, client_header)
        .header(CONTENT_TYPE, "application/json")
        .header(ACCEPT, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|error| format!("AnySearch 请求失败：{error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("AnySearch 读取响应失败：{error}"))?;
    if !status.is_success() {
        return Err(anysearch_http_error(status.as_u16(), &body));
    }
    let value: Value =
        serde_json::from_str(&body).map_err(|error| format!("AnySearch 响应解析失败：{error}"))?;
    parse_anysearch_response(&value, context.limit)
}

fn tavily_http_error(status: u16, body: &str) -> String {
    match status {
        401 | 403 => "Tavily API Key 无效或无权限".into(),
        429 => "Tavily 请求过于频繁或额度已用尽（HTTP 429）".into(),
        _ => format!("Tavily 返回 HTTP {status}{}", error_detail(body)),
    }
}

fn anysearch_http_error(status: u16, body: &str) -> String {
    match status {
        401 | 403 => "AnySearch API Key 无效或无权限".into(),
        429 => "AnySearch 请求过于频繁（HTTP 429）".into(),
        _ => format!("AnySearch 返回 HTTP {status}{}", error_detail(body)),
    }
}

fn error_detail(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed)
        && let Some(detail) = tavily_error_message(&value)
    {
        return format!("：{detail}");
    }
    format!("：{}", truncate(trimmed, 160))
}

fn tavily_error_message(value: &Value) -> Option<String> {
    for key in ["detail", "error", "message"] {
        match value.get(key) {
            Some(Value::String(text)) if !text.trim().is_empty() => {
                return Some(truncate(text.trim(), 240));
            }
            Some(Value::Object(fields)) => {
                for nested in ["message", "error", "detail"] {
                    if let Some(text) = fields.get(nested).and_then(Value::as_str)
                        && !text.trim().is_empty()
                    {
                        return Some(truncate(text.trim(), 240));
                    }
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_anysearch_response(value: &Value, limit: usize) -> Result<Vec<RawResult>, String> {
    if let Some(error) = value.get("error").filter(|error| !error.is_null()) {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| error.as_str())
            .unwrap_or("未知错误");
        return Err(format!("AnySearch 返回错误：{}", truncate(message, 240)));
    }
    let result = value.get("result").unwrap_or(value);
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        let message = anysearch_content_text(result).unwrap_or_else(|| "工具调用失败".into());
        return Err(format!("AnySearch 返回错误：{}", truncate(&message, 240)));
    }
    if let Some(structured) = result
        .get("structuredContent")
        .filter(|value| !value.is_null())
        && let Some(results) = parse_structured_results(structured, limit)
    {
        return Ok(results);
    }
    if let Some(text) = anysearch_content_text(result) {
        if let Ok(parsed) = serde_json::from_str::<Value>(&text)
            && let Some(results) = parse_structured_results(&parsed, limit)
        {
            return Ok(results);
        }
        return parse_markdown_results(&text, limit);
    }
    Err("AnySearch 响应中没有可解析的搜索结果".into())
}

fn anysearch_content_text(result: &Value) -> Option<String> {
    let content = result.get("content")?.as_array()?;
    content.iter().find_map(|item| {
        let kind = item.get("type").and_then(Value::as_str);
        if kind.is_none() || kind == Some("text") {
            item.get("text").and_then(Value::as_str).map(str::to_owned)
        } else {
            None
        }
    })
}

fn parse_structured_results(value: &Value, limit: usize) -> Option<Vec<RawResult>> {
    let candidate = value.get("data").unwrap_or(value);
    let rows = candidate
        .get("results")
        .or_else(|| value.get("results"))?
        .as_array()?;
    let mut results = Vec::new();
    for row in rows {
        if results.len() >= limit.min(20) {
            break;
        }
        let Some(url) = json_string(row, "url").and_then(validate_result_url) else {
            continue;
        };
        let title = json_string(row, "title").unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let snippet = json_string(row, "snippet")
            .or_else(|| json_string(row, "content"))
            .or_else(|| json_string(row, "full_text"))
            .unwrap_or_default();
        results.push(RawResult {
            title: truncate(title, 250),
            url,
            snippet: truncate(snippet, 1200),
        });
    }
    Some(results)
}

fn parse_markdown_results(markdown: &str, limit: usize) -> Result<Vec<RawResult>, String> {
    struct Current {
        title: String,
        url: Option<String>,
        content: Vec<String>,
    }
    let mut current: Option<Current> = None;
    let mut raw: Vec<Current> = Vec::new();
    for line in markdown.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("### ")
            && let Some((number, title)) = rest.split_once(". ")
            && !number.is_empty()
            && number.chars().all(|character| character.is_ascii_digit())
        {
            if let Some(item) = current.take() {
                raw.push(item);
            }
            current = Some(Current {
                title: title.trim().to_owned(),
                url: None,
                content: Vec::new(),
            });
            continue;
        }
        let Some(item) = current.as_mut() else {
            continue;
        };
        if let Some(url) = line.strip_prefix("- **URL**:") {
            item.url = Some(url.trim().to_owned());
        } else if let Some(content) = line.strip_prefix("- ")
            && !content.trim().is_empty()
        {
            item.content.push(content.trim().to_owned());
        }
    }
    if let Some(item) = current {
        raw.push(item);
    }
    let mut results = Vec::new();
    for item in raw {
        if results.len() >= limit.min(20) {
            break;
        }
        let Some(url) = item.url.as_deref().and_then(validate_result_url) else {
            continue;
        };
        if item.title.is_empty() {
            continue;
        }
        let snippet = item.content.join("\n");
        results.push(RawResult {
            title: truncate(&item.title, 250),
            url,
            snippet: truncate(&snippet, 1200),
        });
    }
    if results.is_empty() && !markdown.trim().is_empty() {
        return Err("AnySearch 文本结果中没有可解析的网站条目".into());
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_anysearch_structured_and_markdown_results() {
        let structured = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": {
                "structuredContent": {
                    "data": {
                        "results": [
                            {"title": "First", "url": "https://example.com/a", "snippet": "摘要", "content": "更多内容"}
                        ]
                    }
                }
            }
        });
        let results = parse_anysearch_response(&structured, 5).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "First");
        assert_eq!(results[0].snippet, "摘要");

        let markdown = "## Search Results (1 results)\n### 1. 标题\n- **URL**: https://example.org/b\n- 正文摘要\n";
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": {"content": [{"type": "text", "text": markdown}]}
        });
        let results = parse_anysearch_response(&payload, 5).unwrap();
        assert_eq!(results[0].title, "标题");
        assert_eq!(results[0].url, "https://example.org/b");
        assert_eq!(results[0].snippet, "正文摘要");
    }

    #[test]
    fn reports_anysearch_rpc_errors() {
        let payload = json!({"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "rate limited"}});
        let error = parse_anysearch_response(&payload, 5).unwrap_err();
        assert!(error.contains("rate limited"));
    }
}
