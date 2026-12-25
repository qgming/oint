use crate::fetch::FetchFormat;
use crate::webxtract::{self, ExtractOptions, html_tree::parse_html};

#[derive(Clone, Debug, Default)]
pub struct ExtractedPage {
    pub title: String,
    pub content: String,
    pub is_article: bool,
    pub extractor_type: String,
    pub author: Option<String>,
    pub authors: Vec<String>,
    pub published_at: Option<String>,
    pub site: Option<String>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub image: Option<String>,
    pub word_count: usize,
    pub parse_time_ms: u64,
}

pub fn extract_structured_page(
    html: &str,
    url: Option<&str>,
    format: FetchFormat,
    frontmatter: bool,
) -> ExtractedPage {
    let options = ExtractOptions {
        url: url
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned),
        frontmatter: frontmatter && format == FetchFormat::Markdown,
        ..ExtractOptions::default()
    };
    let Ok(doc) = webxtract::extract(html, &options) else {
        return ExtractedPage::default();
    };
    let content = match format {
        FetchFormat::Markdown => doc.markdown,
        FetchFormat::Text => doc.body_text,
    };
    ExtractedPage {
        title: doc.title.unwrap_or_default(),
        content: content.unwrap_or_default(),
        is_article: doc.is_article,
        extractor_type: doc.extractor_type,
        author: nonempty(doc.author),
        authors: doc.authors,
        published_at: doc
            .published_at
            .and_then(nonempty)
            .or_else(|| nonempty(doc.published)),
        site: nonempty(doc.site),
        description: nonempty(doc.description),
        language: nonempty(doc.language),
        image: doc.image,
        word_count: doc.word_count,
        parse_time_ms: doc.parse_time_ms,
    }
}

fn nonempty(value: String) -> Option<String> {
    (!value.trim().is_empty()).then_some(value)
}

pub fn extract_main_text(html: &str, url: &str) -> Option<String> {
    let page = extract_structured_page(html, Some(url), FetchFormat::Text, false);
    let body = nonempty(page.content)?;
    let title = page.title.trim();
    if !title.is_empty() && !body.contains(title) {
        return Some(format!("{title}\n\n{body}"));
    }
    Some(body)
}

pub fn extract_title(html: &str) -> String {
    let tree = parse_html(html);
    ["title", "h1"]
        .into_iter()
        .filter_map(|tag| tree.find(0, tag))
        .map(|node| tree.spaced_text(node))
        .find(|text| !text.is_empty())
        .map(|text| text.chars().take(240).collect())
        .unwrap_or_default()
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
        assert!(extract_main_text("not HTML", "https://example.com").is_none());
        let text = extract_main_text("<html><body><p>oops<div><span>", "https://example.com");
        assert_eq!(text.as_deref(), Some("oops"));
    }

    #[test]
    fn rejects_pages_without_readable_content() {
        let html = "<html><head><title>Title only</title></head><body><script>ignored()</script></body></html>";
        for format in [FetchFormat::Markdown, FetchFormat::Text] {
            let page = extract_structured_page(html, None, format, true);
            assert!(page.content.is_empty(), "{}", page.content);
        }
    }
}
