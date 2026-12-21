//! Public webpage fetching with SSRF protection and text extraction.

use std::{
    net::{IpAddr, ToSocketAddrs},
    time::Duration,
};

use encoding_rs::Encoding;
use reqwest::{
    Client,
    header::{ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, USER_AGENT},
    redirect::Policy,
};
use url::Url;

use crate::extract::{extract_main_text, extract_title};

const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_URL_BYTES: usize = 4096;
const USER_AGENT_VALUE: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Oint/1.0";

#[derive(Clone, Debug)]
pub struct FetchOptions {
    pub timeout: Duration,
    pub max_chars: usize,
}

impl Default for FetchOptions {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(10),
            max_chars: 8000,
        }
    }
}

#[derive(Clone, Debug)]
pub struct FetchedPage {
    pub url: String,
    pub title: String,
    pub characters: usize,
    pub content: String,
}

/// Fetches a public HTTP/HTTPS webpage and extracts readable plain text.
pub async fn fetch_page(raw_url: &str, options: FetchOptions) -> Result<FetchedPage, String> {
    let url = validate_public_url(raw_url)?;
    let address = url.to_string();
    let host = url.host_str().ok_or("网页地址缺少主机名。")?.to_owned();
    let port = url.port_or_known_default().ok_or("网页端口无效。")?;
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
    if matches!(url.host(), Some(url::Host::Domain(_))) {
        builder = builder.resolve_to_addrs(&host, &addresses);
    }
    let client = builder
        .build()
        .map_err(|error| format!("无法建立网页连接：{error}"))?;
    let response = client
        .get(&address)
        .header(
            ACCEPT,
            "text/html,application/xhtml+xml,text/plain;q=0.8,application/xml;q=0.6",
        )
        .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
        .header(USER_AGENT, USER_AGENT_VALUE)
        .send()
        .await
        .map_err(|error| format!("读取网页失败：{error}"))?;
    if response.status().is_redirection() {
        return Err("网页服务器要求重定向；为防止跳转到本地或内网地址，Oint 不跟随重定向。".into());
    }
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
    let mut response = response;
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
    let is_plain = content_type.contains("text/plain");
    let decoded = decode_body(&bytes, &content_type);
    let (title, content) = if is_plain {
        (String::new(), decoded)
    } else {
        let title = extract_title(&decoded);
        let text = extract_main_text(&decoded, &address)
            .filter(|text| !text.trim().is_empty())
            .unwrap_or_else(|| {
                // Fall back to a conservative visible-text pass for pages the
                // scoring extractor cannot identify a single content container for.
                crate::extract::fragment_text(&decoded)
            });
        (title, text)
    };
    let mut chars = content.chars();
    let mut content: String = chars.by_ref().take(options.max_chars).collect();
    if chars.next().is_some() {
        content.push('…');
    }
    if content.trim().is_empty() {
        return Err("网页没有可读取的正文内容。".into());
    }
    Ok(FetchedPage {
        url: address,
        title,
        characters: content.chars().count(),
        content,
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
    fn decodes_common_chinese_encodings() {
        let gbk = b"<html><head><meta charset=\"gbk\"></head><body>\xd6\xd0\xce\xc4</body></html>";
        let decoded = decode_body(gbk, "text/html");
        assert!(decoded.contains("中文"));
        let header = decode_body("中文".as_bytes(), "text/html; charset=utf-8");
        assert_eq!(header, "中文");
    }
}
