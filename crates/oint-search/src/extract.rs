//! Lightweight HTML text extraction used by the built-in webpage reader.
//!
//! The extractor removes non-content elements, scores the remaining content
//! containers and formats paragraphs as readable plain text.

use scraper::{ElementRef, Html, Selector};

const REMOVE_TAGS: [&str; 16] = [
    "script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed",
    "form", "button", "select", "textarea", "nav", "header", "footer",
];

/// Extracts the main readable text from an HTML document.
///
/// Returns `None` when the document has no meaningful text content.
pub fn extract_main_text(html: &str, _url: &str) -> Option<String> {
    let cleaned = strip_noise(html);
    let document = Html::parse_document(&cleaned);
    let body_text = normalized_text(&document);

    let candidates = [
        "article",
        "main",
        "[role=\"main\"]",
        "[role='main']",
        "[itemprop=\"articleBody\"]",
        ".post-content",
        ".entry-content",
        ".article-content",
        ".markdown-body",
        ".rich_media_content",
        "#js_content",
        ".content",
        "#content",
        "div",
        "section",
        "td",
    ];

    let Some(selector) = Selector::parse(&candidates.join(", ")).ok() else {
        return (!body_text.is_empty()).then_some(body_text);
    };
    let paragraph_selector = Selector::parse("p").ok();
    let link_selector = Selector::parse("a").ok();

    let mut best: Option<(f64, String)> = None;
    for (evaluated, element) in document.select(&selector).enumerate() {
        if evaluated >= 400 {
            break;
        }
        let raw = element.text().collect::<String>();
        let text_chars = raw
            .chars()
            .filter(|character| !character.is_whitespace())
            .count();
        if text_chars < 60 {
            continue;
        }
        let tag = element.value().name();
        let semantic_bonus = match tag {
            "article" => 320.0,
            "main" => 220.0,
            _ => 0.0,
        };
        let class = element
            .value()
            .attr("class")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let id = element
            .value()
            .attr("id")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let attribute_bonus = if class.contains("article")
            || class.contains("content")
            || class.contains("post")
            || class.contains("entry")
            || class.contains("markdown")
            || id == "content"
            || id == "js_content"
        {
            120.0
        } else {
            0.0
        };
        let link_chars = link_selector
            .as_ref()
            .map(|selector| {
                element
                    .select(selector)
                    .map(|anchor| {
                        anchor
                            .text()
                            .collect::<String>()
                            .chars()
                            .filter(|c| !c.is_whitespace())
                            .count()
                    })
                    .sum::<usize>()
            })
            .unwrap_or(0);
        let link_ratio = (link_chars as f64 / text_chars.max(1) as f64).clamp(0.0, 1.0);
        let paragraphs = paragraph_selector
            .as_ref()
            .map(|selector| element.select(selector).count())
            .unwrap_or(0);
        let score = text_chars as f64 * (1.0 - link_ratio * 0.9)
            + semantic_bonus
            + attribute_bonus
            + paragraphs.min(24) as f64 * 18.0;
        if best.as_ref().is_none_or(|(current, _)| score > *current) {
            best = Some((score, format_element(element)));
        }
    }

    let chosen = best
        .map(|(_, text)| text)
        .filter(|text| !text.trim().is_empty());
    chosen.or_else(|| {
        let fallback = extract_body_blocks(&document);
        if fallback.trim().is_empty() {
            (!body_text.trim().is_empty()).then_some(body_text)
        } else {
            Some(fallback)
        }
    })
}

/// Extracts the document title, preferring `<title>` and falling back to the
/// first top-level heading.
pub fn extract_title(html: &str) -> String {
    let document = Html::parse_document(html);
    if let Ok(selector) = Selector::parse("title")
        && let Some(text) = document
            .select(&selector)
            .next()
            .map(|element| normalize_inline(&element.text().collect::<String>()))
        && !text.is_empty()
    {
        return text.chars().take(240).collect();
    }
    if let Ok(selector) = Selector::parse("h1")
        && let Some(text) = document
            .select(&selector)
            .next()
            .map(|element| normalize_inline(&element.text().collect::<String>()))
        && !text.is_empty()
    {
        return text.chars().take(240).collect();
    }
    String::new()
}

/// Converts a short HTML fragment (such as an RSS description) to plain text.
pub(crate) fn fragment_text(fragment: &str) -> String {
    if !fragment.contains('<') {
        return normalize_inline(&decode_entities(fragment));
    }
    let cleaned = strip_noise(fragment);
    let document = Html::parse_fragment(&cleaned);
    normalize_inline(&document.root_element().text().collect::<String>())
}

fn format_element(element: ElementRef<'_>) -> String {
    let block_selector =
        match Selector::parse("p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, td") {
            Ok(selector) => selector,
            Err(_) => return normalize_text(&element.text().collect::<String>()),
        };
    let raw = element.text().collect::<String>();
    let raw_chars = raw
        .chars()
        .filter(|character| !character.is_whitespace())
        .count();
    let mut blocks: Vec<(bool, String)> = Vec::new();
    let mut current_len = 0usize;
    for block in element.select(&block_selector) {
        let text = normalize_inline(&block.text().collect::<String>());
        if text.is_empty() {
            continue;
        }
        if blocks
            .last()
            .is_some_and(|(_, previous)| previous == &text || previous.contains(&text))
        {
            continue;
        }
        let inline = matches!(block.value().name(), "li" | "td");
        current_len += text
            .chars()
            .filter(|character| !character.is_whitespace())
            .count();
        blocks.push((inline, text));
    }
    if blocks.is_empty() || current_len * 3 < raw_chars {
        return normalize_text(&raw);
    }
    let mut output = String::new();
    for (index, (inline, text)) in blocks.iter().enumerate() {
        if index > 0 {
            if *inline {
                output.push('\n');
            } else {
                output.push_str("\n\n");
            }
        }
        output.push_str(text);
    }
    output
}

fn extract_body_blocks(document: &Html) -> String {
    let Ok(selector) = Selector::parse("body") else {
        return String::new();
    };
    let Some(body) = document.select(&selector).next() else {
        return String::new();
    };
    let text = format_element(body);
    if text.trim().is_empty() {
        normalize_text(&body.text().collect::<String>())
    } else {
        text
    }
}

fn normalized_text(document: &Html) -> String {
    normalize_text(&document.root_element().text().collect::<String>())
}

fn normalize_inline(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_text(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Removes comments and noisy blocks from HTML before parsing.
fn strip_noise(html: &str) -> String {
    let mut output = String::with_capacity(html.len());
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            let next = lower[index..]
                .find('<')
                .map(|offset| index + offset)
                .unwrap_or(bytes.len());
            output.push_str(&html[index..next]);
            index = next;
            continue;
        }
        if lower[index..].starts_with("<!--") {
            index = lower[index + 4..]
                .find("-->")
                .map(|offset| index + 4 + offset + 3)
                .unwrap_or(bytes.len());
            continue;
        }
        let mut name_end = index + 1;
        if name_end < bytes.len()
            && (bytes[name_end] == b'/' || bytes[name_end] == b'!' || bytes[name_end] == b'?')
        {
            if bytes[name_end] == b'/' {
                name_end += 1;
            } else {
                let close = lower[index..]
                    .find('>')
                    .map(|offset| index + offset + 1)
                    .unwrap_or(bytes.len());
                index = close;
                continue;
            }
        }
        let name_start = name_end;
        while name_end < bytes.len()
            && (bytes[name_end].is_ascii_alphanumeric() || bytes[name_end] == b'-')
        {
            name_end += 1;
        }
        let name = &lower[name_start..name_end];
        if let Some(tag) = REMOVE_TAGS.iter().find(|tag| **tag == name) {
            let open_end = lower[index..]
                .find('>')
                .map(|offset| index + offset + 1)
                .unwrap_or(bytes.len());
            if open_end > 1 && bytes.get(open_end - 2) == Some(&b'/') {
                index = open_end;
                continue;
            }
            let closing = format!("</{tag}");
            let close_start = lower[open_end..]
                .find(&closing)
                .map(|offset| open_end + offset)
                .unwrap_or(bytes.len());
            let close_end = lower[close_start..]
                .find('>')
                .map(|offset| close_start + offset + 1)
                .unwrap_or(bytes.len());
            index = close_end;
            continue;
        }
        let tag_end = lower[index..]
            .find('>')
            .map(|offset| index + offset + 1)
            .unwrap_or(bytes.len());
        output.push_str(&html[index..tag_end]);
        index = tag_end;
    }
    output
}

fn decode_entities(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('&') {
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end) = rest.find(';').filter(|end| *end <= 12) else {
            output.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" => Some('\''),
            "nbsp" => Some(' '),
            value if value.starts_with("#x") || value.starts_with("#X") => {
                u32::from_str_radix(&value[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
            }
            value if value.starts_with('#') => {
                value[1..].parse::<u32>().ok().and_then(char::from_u32)
            }
            _ => None,
        };
        if let Some(character) = decoded {
            output.push(character);
        } else {
            output.push_str(&rest[..=end]);
        }
        rest = &rest[end + 1..];
    }
    output.push_str(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_article_and_drops_chrome() {
        let html = r#"<html><head><title>测试文章</title><style>.x{color:red}</style></head><body>
            <nav>首页 关于 联系 UNIQUE_NAV</nav>
            <article>
              <h1>文章标题</h1>
              <p>UNIQUE_BODY 这是文章的第一段正文，包含足够多的文字，用于验证正文提取。</p>
              <p>第二段正文继续补充内容，确保提取器能够将其识别为页面的主要内容。</p>
              <p>第三段正文进一步增加文字密度，避免被当成页面噪音丢弃。</p>
            </article>
            <footer>UNIQUE_FOOTER 版权所有</footer>
            <script>var secret = "UNIQUE_SCRIPT";</script>
        </body></html>"#;
        let text = extract_main_text(html, "https://example.com/a").unwrap();
        assert!(text.contains("UNIQUE_BODY"));
        assert!(!text.contains("UNIQUE_NAV"));
        assert!(!text.contains("UNIQUE_FOOTER"));
        assert!(!text.contains("UNIQUE_SCRIPT"));
        assert!(!text.contains("color:red"));
        assert!(text.contains("文章标题"));
        assert_eq!(extract_title(html), "测试文章");
    }

    #[test]
    fn extracts_generic_content_container() {
        let html = r#"<html><body>
            <div class="sidebar"><a href="/a">菜单一</a><a href="/b">菜单二</a></div>
            <div class="content">
                <p>GENERIC_BODY 第一段较长的内容，包含完整句子和足够多的文字用于评分。</p>
                <p>第二段内容同样提供正文信息，进一步提升当前容器的文本密度与得分。</p>
            </div>
        </body></html>"#;
        let text = extract_main_text(html, "https://example.com").unwrap();
        assert!(text.contains("GENERIC_BODY"));
    }

    #[test]
    fn handles_empty_and_malformed_html() {
        assert!(extract_main_text("", "https://example.com").is_none());
        let _ = extract_main_text("<html><body><p>oops<div><span>", "https://example.com");
        assert_eq!(
            fragment_text("<b>Hello</b> &amp; welcome"),
            "Hello & welcome"
        );
        assert_eq!(normalize_inline("  a \n b  "), "a b");
    }
}
