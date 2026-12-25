//! Public webpage fetching with SSRF protection and text extraction.

use std::{
    net::{IpAddr, ToSocketAddrs},
    time::Duration,
};

use encoding_rs::Encoding;
use reqwest::{
    Client,
    header::{ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, LOCATION},
    redirect::Policy,
};
use serde::Serialize;
use url::Url;

use crate::extract::{ExtractedPage, extract_structured_page};

const MAX_PAGE_BYTES: usize = 5 * 1024 * 1024;
const MAX_URL_BYTES: usize = 4096;
const MAX_REDIRECTS: usize = 5;
const USER_AGENT_VALUE: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Oint/1.0";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FetchFormat {
    #[default]
    Markdown,
    Text,
}

impl FetchFormat {
    pub fn from_id(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "markdown" | "md" => Some(Self::Markdown),
            "text" | "plain" | "txt" => Some(Self::Text),
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct FetchOptions {
    pub timeout: Duration,
    pub max_chars: usize,
    pub format: FetchFormat,
    pub frontmatter: bool,
}

impl Default for FetchOptions {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(10),
            max_chars: 8000,
            format: FetchFormat::default(),
            frontmatter: false,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedPage {
    pub url: String,
    pub title: String,
    pub format: FetchFormat,
    pub characters: usize,
    pub content: String,
    pub is_article: bool,
    pub extractor_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub word_count: usize,
    pub parse_time_ms: u64,
}

/// Fetches a public HTTP/HTTPS webpage (following up to 5 SSRF-validated
/// public redirects) and extracts clean Markdown or plain text + structured metadata
/// via the built-in pure-Rust Webxtract ML engine.
pub async fn fetch_page(raw_url: &str, options: FetchOptions) -> Result<FetchedPage, String> {
    let mut current_url = validate_public_url(raw_url)?;
    let mut redirects = 0;

    let mut response = loop {
        let host = current_url
            .host_str()
            .ok_or("网页地址缺少主机名。")?
            .to_owned();
        let port = current_url
            .port_or_known_default()
            .ok_or("网页端口无效。")?;
        let lookup_host = host.clone();
        let addresses = tokio::task::spawn_blocking(move || {
            (lookup_host.as_str(), port)
                .to_socket_addrs()
                .map(|addresses| addresses.collect::<Vec<_>>())
        })
        .await
        .map_err(|error| format!("无法解析网页主机：{error}"))?
        .map_err(|error| format!("无法解析网页主机：{error}"))?;
        if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
            return Err("已拒绝指向内网、回环或保留地址的网页。".into());
        }

        let mut builder = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(options.timeout)
            .timeout(options.timeout)
            .user_agent(USER_AGENT_VALUE);
        if matches!(current_url.host(), Some(url::Host::Domain(_))) {
            builder = builder.resolve_to_addrs(&host, &addresses);
        }
        let client = builder
            .build()
            .map_err(|error| format!("无法建立网页连接：{error}"))?;
        let response = client
            .get(current_url.clone())
            .header(
                ACCEPT,
                "text/html,application/xhtml+xml,text/markdown;q=0.9,text/plain;q=0.8",
            )
            .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
            .send()
            .await
            .map_err(|error| format!("读取网页失败：{error}"))?;

        if !response.status().is_redirection() {
            break response;
        }
        if redirects >= MAX_REDIRECTS {
            return Err(format!(
                "网页重定向次数过多（超过 {MAX_REDIRECTS} 次上限）。"
            ));
        }
        let location = response
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or("网页返回重定向但缺少 Location 响应头。")?;
        current_url = redirect_target(&current_url, location)?;
        redirects += 1;
    };

    let address = current_url.to_string();
    if !response.status().is_success() {
        return Err(format!(
            "网页服务器返回 HTTP {}。",
            response.status().as_u16()
        ));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_html = match content_type.split(';').next().unwrap_or_default().trim() {
        "text/html" | "application/xhtml+xml" => true,
        "text/plain" | "text/markdown" => false,
        _ => return Err("此工具只读取 HTML、XHTML、Markdown 或纯文本网页。".into()),
    };
    if response
        .content_length()
        .is_some_and(|length| length > MAX_PAGE_BYTES as u64)
    {
        return Err("网页正文超过 5 MiB 读取上限。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取网页正文失败：{error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_PAGE_BYTES {
            return Err("网页正文超过 5 MiB 读取上限。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let decoded = decode_body(&bytes, &content_type);
    let page = if is_html {
        extract_structured_page(
            &decoded,
            Some(&address),
            options.format,
            options.frontmatter,
        )
    } else {
        ExtractedPage {
            word_count: crate::webxtract::document::count_words(&decoded),
            content: decoded,
            extractor_type: "plain".to_string(),
            site: current_url
                .host_str()
                .map(|host| host.strip_prefix("www.").unwrap_or(host).to_owned()),
            ..Default::default()
        }
    };
    finish_page(address, page, &options)
}

fn redirect_target(current_url: &Url, location: &str) -> Result<Url, String> {
    let target = current_url
        .join(location)
        .map_err(|error| format!("重定向地址无效：{error}"))?;
    validate_public_url(target.as_str())
}

fn finish_page(
    address: String,
    page: ExtractedPage,
    options: &FetchOptions,
) -> Result<FetchedPage, String> {
    let mut content = page.content;
    if content.len() > options.max_chars
        && let Some((end, _)) = content.char_indices().nth(options.max_chars)
    {
        content.truncate(end);
        if content.pop().is_some() {
            content.push('…');
        }
    }
    if content.trim().is_empty() {
        return Err("网页没有可读取的正文内容。".into());
    }
    Ok(FetchedPage {
        url: address,
        title: page.title,
        format: options.format,
        characters: content.chars().count(),
        content,
        is_article: page.is_article,
        extractor_type: page.extractor_type,
        author: page.author,
        authors: page.authors,
        published_at: page.published_at,
        site: page.site,
        description: page.description,
        language: page.language,
        image: page.image,
        word_count: page.word_count,
        parse_time_ms: page.parse_time_ms,
    })
}

pub fn validate_public_url(value: &str) -> Result<Url, String> {
    if value.trim().is_empty() || value.len() > MAX_URL_BYTES {
        return Err("网页地址为空或超出 4096 字节。".into());
    }
    let url = Url::parse(value.trim()).map_err(|error| format!("网页地址无效：{error}"))?;
    let authority = value
        .trim()
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
        .unwrap_or_default();
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || authority.rsplit_once('@').is_some()
        || url.host_str().is_none()
    {
        return Err("只允许不含凭据的公网 HTTP 或 HTTPS 网页地址。".into());
    }
    if let Some(url::Host::Ipv4(address)) = url.host()
        && !is_public_ip(IpAddr::V4(address))
    {
        return Err("已拒绝指向内网、回环或保留地址的网页。".into());
    }
    if let Some(url::Host::Ipv6(address)) = url.host()
        && !is_public_ip(IpAddr::V6(address))
    {
        return Err("已拒绝指向内网、回环或保留地址的网页。".into());
    }
    Ok(url)
}

pub fn is_public_ip(address: IpAddr) -> bool {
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

/// Decodes a response body using the HTTP charset, a UTF BOM, or an HTML meta
/// charset declaration, falling back to UTF-8.
pub(crate) fn decode_body(bytes: &[u8], content_type: &str) -> String {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        return Encoding::for_label(b"utf-16le")
            .map(|encoding| encoding.decode(&bytes[2..]).0.into_owned())
            .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned());
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        return Encoding::for_label(b"utf-16be")
            .map(|encoding| encoding.decode(&bytes[2..]).0.into_owned())
            .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned());
    }
    if let Some(label) =
        charset_from_content_type(content_type).or_else(|| sniff_meta_charset(bytes))
        && let Some(encoding) = Encoding::for_label(label.as_bytes())
    {
        let (decoded, _, _) = encoding.decode(bytes);
        return decoded.into_owned();
    }
    let (decoded, _, _) = encoding_rs::UTF_8.decode(bytes);
    decoded.into_owned()
}

fn charset_from_content_type(content_type: &str) -> Option<String> {
    let lower = content_type.to_ascii_lowercase();
    let start = lower.find("charset=")? + "charset=".len();
    let rest = content_type[start..].trim_start();
    let value = rest
        .split([';', ' ', '\t', '\r', '\n'])
        .next()
        .unwrap_or_default()
        .trim_matches(['"', '\''])
        .trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn sniff_meta_charset(bytes: &[u8]) -> Option<String> {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_lowercase();
    if let Some(index) = head.find("charset=") {
        let rest = head[index + "charset=".len()..]
            .trim_start()
            .trim_start_matches(['"', '\'']);
        let value = rest
            .split(['"', '\'', ';', ' ', '>', '/'])
            .next()
            .unwrap_or_default()
            .trim();
        if !value.is_empty() {
            return Some(value.to_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_public_and_credential_urls() {
        for value in [
            "file:///etc/passwd",
            "http://127.0.0.1/",
            "http://192.168.1.1/",
            "http://user@example.com/",
            "http://[::1]/",
            "",
        ] {
            assert!(validate_public_url(value).is_err(), "{value}");
        }
        assert!(validate_public_url("https://example.com/article").is_ok());
        assert!(is_public_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_public_ip("100.64.1.1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:127.0.0.1".parse().unwrap()));
    }

    #[test]
    fn validates_each_redirect_target() {
        let base = Url::parse("https://example.com/news/story").unwrap();
        assert_eq!(
            redirect_target(&base, "../article").unwrap().as_str(),
            "https://example.com/article"
        );
        for invalid in [
            "//127.0.0.1/",
            "http://[::1]/",
            "//user@example.org/",
            "file:///tmp/",
        ] {
            assert!(redirect_target(&base, invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn serializes_reader_output_within_the_character_limit() {
        let url = "https://example.com/test";
        let options = FetchOptions {
            max_chars: 3,
            ..Default::default()
        };
        let page = ExtractedPage {
            content: "中😀文档".to_owned(),
            published_at: Some("2026-01-02".to_owned()),
            extractor_type: "document".to_owned(),
            ..Default::default()
        };
        let result = finish_page(url.to_owned(), page, &options).unwrap();
        let payload = serde_json::to_value(&result).unwrap();
        assert_eq!(payload["content"], "中😀…");
        assert_eq!(payload["characters"], 3);
        assert_eq!(payload["format"], "markdown");
        assert_eq!(payload["publishedAt"], "2026-01-02");
        assert_eq!(payload["extractorType"], "document");
        assert!(payload.get("author").is_none());
        assert!(payload.get("authors").is_none());
        assert!(finish_page(url.to_owned(), ExtractedPage::default(), &options).is_err());
    }

    #[test]
    fn decodes_common_chinese_encodings() {
        let gbk = b"<html><head><meta charset=\"gbk\"></head><body>\xd6\xd0\xce\xc4</body></html>";
        let decoded = decode_body(gbk, "text/html");
        assert!(decoded.contains("中文"));
        let header = decode_body("中文".as_bytes(), "text/html; charset=utf-8");
        assert_eq!(header, "中文");
    }
}
