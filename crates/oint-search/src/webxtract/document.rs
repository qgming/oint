//! Rich document renderer (Markdown & plain text), table/equation/footnote/discussion
//! extractors, document metadata, and YAML frontmatter.
//!
//! Ported from Webxtract v0.0.7 (`src/document.js`, `src/document-utils.js`,
//! `src/document-table.js`, `src/document-cleanup.js`, `src/equations.js`,
//! `src/notes.js`, `src/document-metadata.js`, `src/document-byline.js`,
//! `src/document-data.js`, `src/discussions.js`, `src/frontmatter.js`; MIT License).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::webxtract::dates::parse_date_string;
use crate::webxtract::html_tree::{
    AtomicBlock, Child, DomNode, DomTree, NodeId, is_block_tag, is_heading_tag,
};
use crate::webxtract::metadata::decode_html_entities;

// ---------------------------------------------------------------------------
// Public rich output types
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImageItem {
    pub src: String,
    pub alt: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmbedItem {
    pub src: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EquationItem {
    pub latex: String,
    pub display: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChartItem {
    pub title: String,
    pub axes: Vec<String>,
    pub series: Vec<String>,
    pub points: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CodeBlockItem {
    pub language: String,
    pub code: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FootnoteItem {
    pub number: usize,
    pub text: String,
    pub markdown: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MetaTagItem {
    pub name: Option<String>,
    pub property: Option<String>,
    pub content: String,
}

#[derive(Clone, Debug, Default)]
pub struct DocumentFields {
    pub title: Option<String>,
    pub author: String,
    pub published: String,
    pub site: String,
    pub domain: String,
    pub description: String,
    pub language: String,
    pub favicon: String,
    pub image: Option<String>,
    pub schema_org_data: Vec<Value>,
    pub meta_tags: Vec<MetaTagItem>,
}

#[derive(Clone, Debug, Default)]
pub struct SpanRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, Default)]
pub struct ModelSnapshot {
    pub is_article: bool,
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub published_at: Option<String>,
    pub body_text: Option<String>,
    pub body_block_ids: Vec<usize>,
    pub blocks: Vec<AtomicBlock>,
    pub root: Option<NodeId>,
    pub span: Option<SpanRange>,
}

#[derive(Clone, Debug, Default)]
pub struct RenderedDocument {
    pub fields: DocumentFields,
    pub word_count: usize,
    pub extractor_type: String,
    pub body_text: String,
    pub markdown: String,
    pub image: Option<String>,
    pub images: Vec<ImageItem>,
    pub embeds: Vec<EmbedItem>,
    pub charts: Vec<ChartItem>,
    pub equations: Vec<EquationItem>,
    pub code_blocks: Vec<CodeBlockItem>,
    pub footnotes: Vec<FootnoteItem>,
}

// ---------------------------------------------------------------------------
// Utility helpers (src/document-utils.js & src/frontmatter.js)
// ---------------------------------------------------------------------------

static WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static MULTI_NL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());
static WORD_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
static CJK_CHAR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]").unwrap()
});
static LANG_CLASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|\s)(?:language-|lang-|brush:\s*|highlight-source-|sourceCode\s+)([a-z0-9_+#.-]+)").unwrap()
});
static CODE_LINE_NUM_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:lineno|line-number|line-num|hljs-ln-numbers|gutter)\b").unwrap()
});
static CONTROL_CLASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|\s|[-_])(?:share|social|bookmark|copy-button|copy-code|clipboard|toolbar|breadcrumb|pagination|pager|nav|menu|subscribe|newsletter|signup|login|cookie|consent|banner|modal|popup|dialog|toast|tooltip|dropdown|search-box|toc-toggle|edit-link|print-button|print-tools|skip-link|sr-only|visually-hidden|screen-reader)(?:\s|$|[-_])").unwrap()
});
static ZH_TRAILING_BOILERPLATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:(?:打印本页|关闭窗口|收藏本页|分享到|字号[：:]?)[\s|｜/·]*)+$|^(?:责任|值班|特约)?(?:责)?编(?:辑)?[：:]|^【?免责声明】?").unwrap()
});
static ZH_META_LI_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:发布日期|发布时间|信息来源|文章来源|稿件来源|来源|作者|日期|时间|字号|点击量|浏览次数)[：:]").unwrap()
});
static DECORATIVE_SRC_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^data:image/svg\+xml|spacer\.gif|pixel\.gif|1x1\.|blank\.gif|transparent\.png|tracking|beacon|/emoji/|twemoji)").unwrap()
});
static VIDEO_EMBED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:youtube\.com|youtu\.be|vimeo\.com|bilibili\.com/player|player\.bilibili|dailymotion\.com|twitch\.tv|soundcloud\.com|spotify\.com/embed|codepen\.io|codesandbox\.io|jsfiddle\.net|loom\.com|wistia\.|slideshare\.net|speakerdeck\.com|x\.com|twitter\.com|tiktok\.com|gist\.github\.com)").unwrap()
});
static ADMONITION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:admonition|callout|alert|notice)\b.*\b(note|tip|info|warning|caution|important|danger|attention|hint|abstract|summary|example|question|quote|todo|bug|success|failure)\b").unwrap()
});
static FOOTNOTE_ID_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:fn|fnref|footnote|endnote|cite_note|cite_ref|bib|ref|note)[-_:]?([a-z0-9._-]+)$",
    )
    .unwrap()
});
static FOOTNOTE_LABEL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\[\(]?(\d{1,3}|[*†‡§])[\]\)]?$").unwrap());
static DISPLAY_TEX_DOLLAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\$\$\s*(.+?)\s*\$\$").unwrap());
static DISPLAY_TEX_BRACKET_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\\\[\s*(.+?)\s*\\\]").unwrap());
static INLINE_TEX_PAREN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\\\(\s*(.+?)\s*\\\)").unwrap());
static IMAGE_URL_EXT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\.(?:png|jpe?g|gif|webp|avif|svg)(?:$|[?#])").unwrap());
static YAML_UNSAFE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"^[\s\-?:,\[\]{}#&*!|>'"%@`]|[\n\r:\t]|^\s*$|\s$"#).unwrap());

#[derive(Clone, Debug, Default)]
struct Pair {
    plain: String,
    md: String,
}

impl Pair {
    fn new(plain: impl Into<String>, md: impl Into<String>) -> Self {
        Self {
            plain: plain.into(),
            md: md.into(),
        }
    }

    fn empty() -> Self {
        Self::default()
    }
}

pub fn norm(s: &str) -> String {
    WS_RE.replace_all(s, " ").trim().to_string()
}

pub fn url_of(raw: &str, base: Option<&Url>) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("about:")
    {
        return None;
    }
    if let Ok(u) = Url::parse(trimmed) {
        if matches!(u.scheme(), "http" | "https" | "mailto") {
            return Some(u.to_string());
        }
        return None;
    }
    let joined = base?.join(trimmed).ok()?;
    matches!(joined.scheme(), "http" | "https" | "mailto").then(|| joined.to_string())
}

pub fn escape_md(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' | '[' | ']' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn escape_table_cell(s: &str) -> String {
    norm(s).replace('|', "\\|")
}

fn block(s: &str) -> String {
    let t = s.trim();
    if t.is_empty() {
        String::new()
    } else {
        format!("\n\n{t}\n\n")
    }
}

fn delimiter(code: &str) -> String {
    let mut max_run = 0usize;
    let mut cur = 0usize;
    for b in code.bytes() {
        if b == b'`' {
            cur += 1;
            max_run = max_run.max(cur);
        } else {
            cur = 0;
        }
    }
    "`".repeat((max_run + 1).max(3))
}

fn fenced(code: &str, language: &str) -> String {
    let delim = delimiter(code);
    let body = code.trim_matches('\n');
    if language.is_empty() {
        format!("{delim}\n{body}\n{delim}")
    } else {
        format!("{delim}{language}\n{body}\n{delim}")
    }
}

fn inline_code(code: &str) -> String {
    let mut max_run = 0usize;
    let mut cur = 0usize;
    for b in code.bytes() {
        if b == b'`' {
            cur += 1;
            max_run = max_run.max(cur);
        } else {
            cur = 0;
        }
    }
    let delim = "`".repeat(max_run + 1);
    if code.starts_with('`') || code.ends_with('`') || code.starts_with(' ') || code.ends_with(' ')
    {
        format!("{delim} {code} {delim}")
    } else {
        format!("{delim}{code}{delim}")
    }
}

pub fn normalize_markdown(md: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut in_fence = false;
    let mut fence_marker = String::new();

    for raw_line in md.replace("\r\n", "\n").replace('\r', "\n").lines() {
        let trimmed = raw_line.trim_start();
        if !in_fence && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            let ch = trimmed.chars().next().unwrap();
            let count = trimmed.chars().take_while(|&c| c == ch).count();
            in_fence = true;
            fence_marker = ch.to_string().repeat(count);
            lines.push(raw_line.trim_end().to_string());
            continue;
        }
        if in_fence {
            if trimmed.starts_with(&fence_marker) && trimmed[fence_marker.len()..].trim().is_empty()
            {
                in_fence = false;
                fence_marker.clear();
            }
            lines.push(raw_line.to_string());
            continue;
        }
        // Preserve trailing double-space hard line break
        if raw_line.ends_with("  ") {
            lines.push(format!("{}  ", raw_line.trim_end()));
        } else {
            lines.push(raw_line.trim_end().to_string());
        }
    }

    let joined = lines.join("\n");
    MULTI_NL_RE.replace_all(joined.trim(), "\n\n").to_string()
}

fn cleaned(p: Pair) -> Pair {
    let plain = MULTI_NL_RE
        .replace_all(
            p.plain
                .replace("\r\n", "\n")
                .lines()
                .map(|l| WS_RE.replace_all(l.trim(), " ").into_owned())
                .collect::<Vec<_>>()
                .join("\n")
                .trim(),
            "\n\n",
        )
        .to_string();
    let md = normalize_markdown(&p.md);
    Pair { plain, md }
}

pub fn count_words(text: &str) -> usize {
    if text.trim().is_empty() {
        return 0;
    }
    let cjk = CJK_CHAR_RE.find_iter(text).count();
    let non_cjk = CJK_CHAR_RE.replace_all(text, " ");
    let latin = WORD_TOKEN_RE.find_iter(&non_cjk).count();
    cjk + latin
}

fn quote_yaml(value: &str) -> String {
    let clean = value.replace('\r', "").replace('\n', " ");
    let trimmed = clean.trim();
    if trimmed.is_empty()
        || YAML_UNSAFE_RE.is_match(trimmed)
        || matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "true" | "false" | "null" | "yes" | "no" | "~"
        )
        || trimmed.parse::<f64>().is_ok()
    {
        let escaped = trimmed.replace('\\', "\\\\").replace('"', "\\\"");
        format!("\"{escaped}\"")
    } else {
        trimmed.to_string()
    }
}

pub fn with_frontmatter(
    markdown: &str,
    fields: &DocumentFields,
    url: Option<&str>,
    word_count: usize,
) -> String {
    let mut lines = Vec::new();
    lines.push("---".to_string());
    if let Some(title) = fields
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        lines.push(format!("title: {}", quote_yaml(title)));
    }
    if !fields.author.trim().is_empty() {
        lines.push(format!("author: {}", quote_yaml(&fields.author)));
    }
    if !fields.published.trim().is_empty() {
        lines.push(format!("published: {}", quote_yaml(&fields.published)));
    }
    if !fields.site.trim().is_empty() {
        lines.push(format!("site: {}", quote_yaml(&fields.site)));
    }
    if let Some(u) = url.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("url: {}", quote_yaml(u)));
    }
    if !fields.description.trim().is_empty() {
        lines.push(format!("description: {}", quote_yaml(&fields.description)));
    }
    if !fields.language.trim().is_empty() {
        lines.push(format!("language: {}", quote_yaml(&fields.language)));
    }
    if word_count > 0 {
        lines.push(format!("word_count: {word_count}"));
    }
    lines.push("---".to_string());
    if markdown.trim().is_empty() {
        lines.join("\n")
    } else {
        format!("{}\n\n{}", lines.join("\n"), markdown.trim_start())
    }
}

// ---------------------------------------------------------------------------
// DOM traversal helpers
// ---------------------------------------------------------------------------

fn attr<'a>(node: &'a DomNode, name: &str) -> &'a str {
    node.attrs.get(name).map(|s| s.as_str()).unwrap_or("")
}

fn cls(node: &DomNode) -> &str {
    attr(node, "class")
}

fn has_class(node: &DomNode, needle: &str) -> bool {
    cls(node).split_whitespace().any(|c| c == needle)
}

fn kids(tree: &DomTree, nid: NodeId) -> Vec<NodeId> {
    tree.nodes[nid]
        .children
        .iter()
        .filter_map(|c| match c {
            Child::Element(id) => Some(*id),
            Child::Text(_) => None,
        })
        .collect()
}

fn find_descendant<F>(tree: &DomTree, root: NodeId, mut pred: F) -> Option<NodeId>
where
    F: FnMut(&DomNode) -> bool,
{
    let stop = tree.nodes[root].stop;
    ((root + 1)..=stop).find(|&nid| pred(&tree.nodes[nid]))
}

fn subtree_text(tree: &DomTree, nid: NodeId) -> String {
    tree.spaced_text(nid)
}

fn raw_subtree_text(tree: &DomTree, nid: NodeId) -> String {
    let mut out = String::new();
    collect_raw_text(tree, nid, &mut out);
    out
}

fn collect_raw_text(tree: &DomTree, nid: NodeId, out: &mut String) {
    let node = &tree.nodes[nid];
    if matches!(
        node.tag.as_str(),
        "script" | "style" | "noscript" | "template" | "svg"
    ) {
        return;
    }
    for ch in &node.children {
        match ch {
            Child::Text(t) => out.push_str(t),
            Child::Element(cid) => {
                let ctag = tree.nodes[*cid].tag.as_str();
                if ctag == "br" {
                    out.push('\n');
                } else {
                    collect_raw_text(tree, *cid, out);
                    if matches!(ctag, "div" | "p" | "li" | "tr") && !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
            }
        }
    }
}

fn is_hidden_node(node: &DomNode) -> bool {
    if node.attrs.contains_key("hidden") {
        return true;
    }
    if attr(node, "aria-hidden").eq_ignore_ascii_case("true") {
        return true;
    }
    if !node.revealed {
        let style = attr(node, "style").to_ascii_lowercase();
        if style.contains("display:none")
            || style.contains("display: none")
            || style.contains("visibility:hidden")
            || style.contains("visibility: hidden")
        {
            return true;
        }
    }
    false
}

fn is_zh_boilerplate_node(tree: &DomTree, nid: NodeId) -> bool {
    let node = &tree.nodes[nid];
    if !matches!(node.tag.as_str(), "div" | "p" | "span") {
        return false;
    }
    let text = norm(&subtree_text(tree, nid));
    if text.is_empty() || text.chars().count() > 80 {
        return false;
    }
    ZH_TRAILING_BOILERPLATE_RE.is_match(&text)
}

fn is_control_node(tree: &DomTree, nid: NodeId) -> bool {
    let node = &tree.nodes[nid];
    let tag = node.tag.as_str();
    if matches!(
        tag,
        "button"
            | "input"
            | "select"
            | "textarea"
            | "form"
            | "nav"
            | "dialog"
            | "menu"
            | "menuitem"
    ) {
        return true;
    }
    let role = attr(node, "role").to_ascii_lowercase();
    if matches!(
        role.as_str(),
        "navigation"
            | "banner"
            | "contentinfo"
            | "search"
            | "menu"
            | "menubar"
            | "toolbar"
            | "dialog"
            | "alertdialog"
            | "button"
            | "tablist"
    ) {
        return true;
    }
    let c = cls(node);
    let id = attr(node, "id");
    if (!c.is_empty() && CONTROL_CLASS_RE.is_match(c))
        || (!id.is_empty() && CONTROL_CLASS_RE.is_match(id))
    {
        // Don't drop a large prose container just because of a noisy class token
        let words = count_words(&subtree_text(tree, nid));
        if words < 45 {
            return true;
        }
    }
    false
}

fn is_decorative_img(node: &DomNode, src: &str) -> bool {
    if DECORATIVE_SRC_RE.is_match(src) {
        return true;
    }
    if attr(node, "role").eq_ignore_ascii_case("presentation")
        || attr(node, "aria-hidden").eq_ignore_ascii_case("true")
    {
        return true;
    }
    let w = attr(node, "width").parse::<u32>().ok();
    let h = attr(node, "height").parse::<u32>().ok();
    if matches!((w, h), (Some(w), _) if w <= 16) || matches!((w, h), (_, Some(h)) if h <= 16) {
        return true;
    }
    let c = cls(node).to_ascii_lowercase();
    (c.contains("emoji") || c.contains("icon") || c.contains("avatar") || c.contains("badge"))
        && w.unwrap_or(100) <= 48
        && h.unwrap_or(100) <= 48
}

fn best_img_src(node: &DomNode, base: Option<&Url>) -> Option<String> {
    for key in [
        "data-src",
        "data-original",
        "data-actualsrc",
        "data-lazy-src",
        "data-url",
        "src",
    ] {
        if let Some(source) = url_of(attr(node, key), base) {
            return Some(source);
        }
    }
    for key in ["data-srcset", "srcset"] {
        let v = attr(node, key).trim();
        if !v.is_empty() {
            // Pick highest-width or first valid candidate
            let mut best: Option<(u32, String)> = None;
            for part in v.split(',') {
                let mut tokens = part.split_whitespace();
                let Some(candidate) = tokens.next() else {
                    continue;
                };
                let weight = tokens
                    .next()
                    .and_then(|d| {
                        d.strip_suffix('w')
                            .or_else(|| d.strip_suffix('x'))
                            .and_then(|n| n.parse::<f64>().ok())
                            .map(|n| n as u32)
                    })
                    .unwrap_or(1);
                if let Some(source) = url_of(candidate, base)
                    && best.as_ref().is_none_or(|(current, _)| weight > *current)
                {
                    best = Some((weight, source));
                }
            }
            if let Some((_, u)) = best {
                return Some(u);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Document metadata extraction (src/document-metadata.js)
// ---------------------------------------------------------------------------

pub fn document_metadata(
    tree: &DomTree,
    model_title: Option<&str>,
    model_authors: &[String],
    model_published: Option<&str>,
    page_url: Option<&str>,
) -> (DocumentFields, Option<Url>) {
    let mut meta_tags = Vec::new();
    let mut meta_map: HashMap<String, String> = HashMap::new();
    let mut schema_org_data = Vec::new();
    let mut base_href: Option<String> = None;
    let mut canonical: Option<String> = None;
    let mut favicon: Option<String> = None;
    let mut html_lang = String::new();

    for node in &tree.nodes {
        match node.tag.as_str() {
            "html" if html_lang.is_empty() => {
                let l = attr(node, "lang").trim();
                if !l.is_empty() {
                    html_lang = l.to_string();
                }
            }
            "base" if base_href.is_none() => {
                let h = attr(node, "href").trim();
                if !h.is_empty() {
                    base_href = Some(h.to_string());
                }
            }
            "link" => {
                let rel = attr(node, "rel").to_ascii_lowercase();
                let href = attr(node, "href").trim();
                if !href.is_empty() {
                    if canonical.is_none() && rel.split_whitespace().any(|r| r == "canonical") {
                        canonical = Some(href.to_string());
                    }
                    if favicon.is_none()
                        && rel
                            .split_whitespace()
                            .any(|r| r == "icon" || r == "shortcut" || r == "apple-touch-icon")
                    {
                        favicon = Some(href.to_string());
                    }
                }
            }
            "meta" => {
                let name = node
                    .attrs
                    .get("name")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let property = node
                    .attrs
                    .get("property")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let content = decode_html_entities(attr(node, "content"))
                    .trim()
                    .to_string();
                if (name.is_some() || property.is_some()) && !content.is_empty() {
                    if let Some(k) = &name {
                        meta_map
                            .entry(k.to_ascii_lowercase())
                            .or_insert_with(|| content.clone());
                    }
                    if let Some(k) = &property {
                        meta_map
                            .entry(k.to_ascii_lowercase())
                            .or_insert_with(|| content.clone());
                    }
                    meta_tags.push(MetaTagItem {
                        name,
                        property,
                        content,
                    });
                }
            }
            "script" if attr(node, "type").to_ascii_lowercase().contains("ld+json") => {
                let mut raw = String::new();
                for child in &node.children {
                    if let Child::Text(text) = child {
                        raw.push_str(text);
                    }
                }
                if let Ok(value) = serde_json::from_str::<Value>(raw.trim()) {
                    schema_org_data.push(value);
                }
            }
            _ => {}
        }
    }

    let base_url = page_url
        .and_then(|u| Url::parse(u).ok())
        .or_else(|| canonical.as_deref().and_then(|u| Url::parse(u).ok()))
        .or_else(|| meta_map.get("og:url").and_then(|u| Url::parse(u).ok()))
        .or_else(|| base_href.as_deref().and_then(|u| Url::parse(u).ok()));

    let base_url = match (base_url, base_href.as_deref()) {
        (Some(u), Some(bh)) => u.join(bh).ok().or(Some(u)),
        (u, _) => u,
    };

    let domain = base_url
        .as_ref()
        .and_then(|u| u.host_str())
        .map(|h| h.strip_prefix("www.").unwrap_or(h).to_string())
        .unwrap_or_default();

    let favicon_url = favicon
        .as_deref()
        .and_then(|f| url_of(f, base_url.as_ref()))
        .or_else(|| {
            base_url
                .as_ref()
                .and_then(|u| u.join("/favicon.ico").ok())
                .map(|u| u.to_string())
        })
        .unwrap_or_default();

    let image = [
        "og:image",
        "og:image:secure_url",
        "twitter:image",
        "twitter:image:src",
    ]
    .iter()
    .find_map(|k| meta_map.get(*k))
    .and_then(|v| url_of(v, base_url.as_ref()));

    let description = ["description", "og:description", "twitter:description"]
        .iter()
        .find_map(|k| meta_map.get(*k))
        .map(|s| norm(s))
        .unwrap_or_default();

    let site = ["og:site_name", "application-name", "twitter:site"]
        .iter()
        .find_map(|k| meta_map.get(*k))
        .map(|s| norm(s).trim_start_matches('@').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| domain.clone());

    let language = if !html_lang.is_empty() {
        html_lang
    } else {
        meta_map.get("og:locale").cloned().unwrap_or_default()
    };

    let author = model_authors
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ");

    let published = model_published
        .map(|s| s.to_string())
        .or_else(|| {
            [
                "article:published_time",
                "og:article:published_time",
                "pubdate",
                "publishdate",
                "dc.date.issued",
                "date",
            ]
            .iter()
            .find_map(|k| meta_map.get(*k))
            .and_then(|raw| parse_date_string(raw, false))
            .map(|d| d.iso)
        })
        .unwrap_or_default();

    let fields = DocumentFields {
        title: model_title.map(|s| s.to_string()),
        author,
        published,
        site,
        domain,
        description,
        language,
        favicon: favicon_url,
        image,
        schema_org_data,
        meta_tags,
    };
    (fields, base_url)
}

// ---------------------------------------------------------------------------
// Span range computation (src/document.js: spanRange)
// ---------------------------------------------------------------------------

pub fn span_range(tree: &DomTree, blocks: &[AtomicBlock], ids: &[usize]) -> Option<SpanRange> {
    if ids.is_empty() {
        return None;
    }
    let mut start = usize::MAX;
    let mut end = 0usize;
    for &idx in ids {
        if let Some(b) = blocks.get(idx) {
            let nid = b.element;
            let stop = tree.nodes[nid].stop;
            start = start.min(nid);
            end = end.max(stop);
        }
    }
    if start <= end && start != usize::MAX {
        Some(SpanRange { start, end })
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Equations (src/equations.js)
// ---------------------------------------------------------------------------

fn extract_equation(tree: &DomTree, nid: NodeId) -> Option<EquationItem> {
    let node = &tree.nodes[nid];
    let tag = node.tag.as_str();
    let c = cls(node);

    // 1. <math> element with <annotation encoding="application/x-tex"> or alttext
    if tag == "math" {
        let display = attr(node, "display").eq_ignore_ascii_case("block");
        if let Some(ann) = find_descendant(tree, nid, |q| {
            q.tag == "annotation" && attr(q, "encoding").to_ascii_lowercase().contains("tex")
        }) {
            let latex = norm(&raw_subtree_text(tree, ann));
            if !latex.is_empty() {
                return Some(EquationItem { latex, display });
            }
        }
        let alt = norm(attr(node, "alttext"));
        if !alt.is_empty() {
            return Some(EquationItem {
                latex: alt,
                display,
            });
        }
    }

    // 2. KaTeX / MathJax containers
    if c.contains("katex")
        || c.contains("MathJax")
        || c.contains("mjx-container")
        || c.contains("mwe-math-element")
    {
        let display = c.contains("katex-display")
            || c.contains("MathJax_Display")
            || attr(node, "display").eq_ignore_ascii_case("true")
            || tag == "div";
        if let Some(ann) = find_descendant(tree, nid, |q| {
            q.tag == "annotation" && attr(q, "encoding").to_ascii_lowercase().contains("tex")
        }) {
            let latex = norm(&raw_subtree_text(tree, ann));
            if !latex.is_empty() {
                return Some(EquationItem { latex, display });
            }
        }
        if let Some(img) =
            find_descendant(tree, nid, |q| q.tag == "img" && !attr(q, "alt").is_empty())
        {
            let alt = norm(attr(&tree.nodes[img], "alt"));
            if !alt.is_empty() {
                let cleaned_alt = alt
                    .trim_start_matches("{\\displaystyle ")
                    .trim_end_matches('}')
                    .trim()
                    .to_string();
                return Some(EquationItem {
                    latex: cleaned_alt,
                    display,
                });
            }
        }
    }

    // 3. <script type="math/tex">
    if tag == "script"
        && attr(node, "type")
            .to_ascii_lowercase()
            .starts_with("math/tex")
    {
        let display = attr(node, "type")
            .to_ascii_lowercase()
            .contains("mode=display");
        let mut raw = String::new();
        for ch in &node.children {
            if let Child::Text(t) = ch {
                raw.push_str(t);
            }
        }
        let latex = raw.trim().to_string();
        if !latex.is_empty() {
            return Some(EquationItem { latex, display });
        }
    }

    // 4. Tex-image (<img class="tex|math|latex" alt="...">)
    if tag == "img" {
        let cl = c.to_ascii_lowercase();
        let alt = attr(node, "alt").trim();
        if !alt.is_empty()
            && (cl.contains("mwe-math")
                || cl.contains("latex")
                || cl.contains("tex")
                || attr(node, "src").contains("/math/render/"))
        {
            let cleaned_alt = alt
                .trim_start_matches("{\\displaystyle ")
                .trim_end_matches('}')
                .trim()
                .to_string();
            return Some(EquationItem {
                latex: cleaned_alt,
                display: false,
            });
        }
    }

    None
}

fn format_math_md(eq: &EquationItem) -> String {
    if eq.display {
        block(&format!("$$\n{}\n$$", eq.latex.trim()))
    } else {
        format!("${}$", eq.latex.trim())
    }
}

// ---------------------------------------------------------------------------
// Footnotes (src/notes.js)
// ---------------------------------------------------------------------------

struct CollectedNotes {
    /// Reference node ID -> footnote number (1-based)
    refs: HashMap<NodeId, usize>,
    /// Definition node ID -> footnote number (1-based)
    defs: Vec<(NodeId, usize)>,
    def_set: HashSet<NodeId>,
}

fn collect_notes(tree: &DomTree, main_id: NodeId) -> CollectedNotes {
    let mut by_id: HashMap<String, NodeId> = HashMap::new();
    let stop = tree.nodes[main_id].stop;
    for (nid, node) in tree.nodes.iter().enumerate().take(stop + 1).skip(main_id) {
        let id = attr(node, "id").trim();
        if !id.is_empty() {
            by_id.entry(id.to_string()).or_insert(nid);
        }
    }

    let mut refs: HashMap<NodeId, usize> = HashMap::new();
    let mut def_to_num: HashMap<NodeId, usize> = HashMap::new();
    let mut defs: Vec<(NodeId, usize)> = Vec::new();
    let mut next_num = 1usize;

    for nid in main_id..=stop {
        let node = &tree.nodes[nid];
        if node.tag != "a" {
            continue;
        }
        let href = attr(node, "href").trim();
        let Some(target_id) = href.strip_prefix('#') else {
            continue;
        };
        if target_id.is_empty() || !FOOTNOTE_ID_RE.is_match(target_id) {
            continue;
        }
        let label = norm(&subtree_text(tree, nid));
        if label.is_empty() || label.len() > 12 {
            continue;
        }
        let in_sup = node
            .parent
            .map(|p| tree.nodes[p].tag == "sup")
            .unwrap_or(false);
        if !in_sup
            && !FOOTNOTE_LABEL_RE.is_match(&label)
            && !attr(node, "role").eq_ignore_ascii_case("doc-noteref")
        {
            continue;
        }
        if let Some(&def_id) = by_id.get(target_id) {
            if def_id == nid {
                continue;
            }
            let num = *def_to_num.entry(def_id).or_insert_with(|| {
                let n = next_num;
                next_num += 1;
                defs.push((def_id, n));
                n
            });
            // Mark the enclosing <sup> if this link is its only element child
            let mark_id = if in_sup {
                let p = node.parent.unwrap();
                if kids(tree, p).len() == 1 { p } else { nid }
            } else {
                nid
            };
            refs.insert(mark_id, num);
        }
    }

    let def_set = defs.iter().map(|(id, _)| *id).collect();
    CollectedNotes {
        refs,
        defs,
        def_set,
    }
}

// ---------------------------------------------------------------------------
// Tables (src/document-table.js)
// ---------------------------------------------------------------------------

fn render_table(
    tree: &DomTree,
    table_id: NodeId,
    render_inline: &mut dyn FnMut(NodeId) -> Pair,
) -> Option<Pair> {
    let mut rows: Vec<Vec<(String, String, bool)>> = Vec::new();
    collect_table_rows(tree, table_id, render_inline, &mut rows);

    // Strip completely empty rows
    rows.retain(|r| r.iter().any(|(p, m, _)| !p.is_empty() || !m.is_empty()));
    if rows.is_empty() {
        return None;
    }

    let col_count = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    if col_count == 0 {
        return None;
    }

    // Single-column layout table with long cells -> flatten as regular blocks instead of pipe table
    if col_count == 1 && rows.len() <= 2 {
        let mut plain_parts = Vec::new();
        let mut md_parts = Vec::new();
        for row in rows {
            for (p, m, _) in row {
                if !p.is_empty() {
                    plain_parts.push(p);
                }
                if !m.is_empty() {
                    md_parts.push(m);
                }
            }
        }
        return Some(Pair::new(
            block(&plain_parts.join("\n\n")),
            block(&md_parts.join("\n\n")),
        ));
    }

    let mut md_lines: Vec<String> = Vec::new();
    let mut plain_lines: Vec<String> = Vec::new();

    for (r_idx, row) in rows.iter().enumerate() {
        let mut md_cells = Vec::with_capacity(col_count);
        let mut plain_cells = Vec::with_capacity(col_count);
        for c_idx in 0..col_count {
            if let Some((p, m, _)) = row.get(c_idx) {
                md_cells.push(escape_table_cell(m));
                plain_cells.push(norm(p));
            } else {
                md_cells.push(String::new());
                plain_cells.push(String::new());
            }
        }
        md_lines.push(format!("| {} |", md_cells.join(" | ")));
        plain_lines.push(plain_cells.join("\t"));
        if r_idx == 0 {
            let sep = vec!["---"; col_count].join(" | ");
            md_lines.push(format!("| {sep} |"));
        }
    }

    Some(Pair::new(
        block(&plain_lines.join("\n")),
        block(&md_lines.join("\n")),
    ))
}

fn collect_table_rows(
    tree: &DomTree,
    nid: NodeId,
    render_inline: &mut dyn FnMut(NodeId) -> Pair,
    rows: &mut Vec<Vec<(String, String, bool)>>,
) {
    for cid in kids(tree, nid) {
        let cnode = &tree.nodes[cid];
        let tag = cnode.tag.as_str();
        let role = attr(cnode, "role");
        if tag == "tr" || role.eq_ignore_ascii_case("row") {
            let mut row = Vec::new();
            for cell_id in kids(tree, cid) {
                let cell = &tree.nodes[cell_id];
                let ctag = cell.tag.as_str();
                let crole = attr(cell, "role");
                if matches!(ctag, "td" | "th")
                    || crole.eq_ignore_ascii_case("cell")
                    || crole.eq_ignore_ascii_case("columnheader")
                    || crole.eq_ignore_ascii_case("rowheader")
                {
                    let rendered = render_inline(cell_id);
                    let is_header = ctag == "th"
                        || crole.eq_ignore_ascii_case("columnheader")
                        || crole.eq_ignore_ascii_case("rowheader");
                    let colspan = attr(cell, "colspan")
                        .parse::<usize>()
                        .unwrap_or(1)
                        .clamp(1, 16);
                    row.push((norm(&rendered.plain), norm(&rendered.md), is_header));
                    for _ in 1..colspan {
                        row.push((String::new(), String::new(), is_header));
                    }
                }
            }
            if !row.is_empty() {
                rows.push(row);
            }
        } else if matches!(tag, "thead" | "tbody" | "tfoot")
            || role.eq_ignore_ascii_case("rowgroup")
        {
            collect_table_rows(tree, cid, render_inline, rows);
        }
    }
}

// ---------------------------------------------------------------------------
// Code block extraction
// ---------------------------------------------------------------------------

fn detect_code_language(tree: &DomTree, nid: NodeId) -> String {
    let mut check_nodes = vec![nid];
    if let Some(p) = tree.nodes[nid].parent {
        check_nodes.push(p);
    }
    for cid in kids(tree, nid) {
        if tree.nodes[cid].tag == "code" {
            check_nodes.push(cid);
        }
    }
    for id in check_nodes {
        let node = &tree.nodes[id];
        for key in ["data-language", "data-lang", "lang"] {
            let v = attr(node, key).trim();
            if !v.is_empty() && v.len() <= 24 && !v.contains(' ') {
                return normalize_lang(v);
            }
        }
        let c = cls(node);
        if let Some(caps) = LANG_CLASS_RE.captures(c)
            && let Some(language) = caps.get(1)
        {
            return normalize_lang(language.as_str());
        }
    }
    String::new()
}

fn normalize_lang(raw: &str) -> String {
    let l = raw.trim().to_ascii_lowercase();
    match l.as_str() {
        "js" => "javascript".to_string(),
        "ts" => "typescript".to_string(),
        "py" => "python".to_string(),
        "rs" => "rust".to_string(),
        "rb" => "ruby".to_string(),
        "sh" | "zsh" | "shell" => "bash".to_string(),
        "yml" => "yaml".to_string(),
        "c++" => "cpp".to_string(),
        "c#" => "csharp".to_string(),
        "plaintext" | "plain" | "text" | "none" | "nohighlight" => String::new(),
        _ => l,
    }
}

fn extract_code_text(tree: &DomTree, nid: NodeId) -> String {
    let mut out = String::new();
    collect_code_text(tree, nid, &mut out);
    out.trim_matches('\n').to_string()
}

fn collect_code_text(tree: &DomTree, nid: NodeId, out: &mut String) {
    let node = &tree.nodes[nid];
    if matches!(node.tag.as_str(), "button" | "script" | "style" | "svg") {
        return;
    }
    if CODE_LINE_NUM_RE.is_match(cls(node)) || attr(node, "aria-hidden") == "true" {
        return;
    }
    for ch in &node.children {
        match ch {
            Child::Text(t) => out.push_str(t),
            Child::Element(cid) => {
                let ctag = tree.nodes[*cid].tag.as_str();
                if ctag == "br" {
                    out.push('\n');
                } else {
                    let before_len = out.len();
                    collect_code_text(tree, *cid, out);
                    if (ctag == "div"
                        || ctag == "p"
                        || ctag == "tr"
                        || has_class(&tree.nodes[*cid], "line"))
                        && out.len() > before_len
                        && !out.ends_with('\n')
                    {
                        out.push('\n');
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Discussion extractor (src/discussions.js)
// ---------------------------------------------------------------------------

fn render_discussion(
    tree: &DomTree,
    base: Option<&Url>,
    render_node: &mut dyn FnMut(NodeId) -> Pair,
) -> Option<Pair> {
    // 1. Hacker News (item.ycombinator / .fatitem + .athing.comtr)
    let is_hn = tree
        .nodes
        .iter()
        .any(|n| n.tag == "table" && has_class(n, "fatitem"));
    if is_hn {
        return render_hn_discussion(tree, base, render_node);
    }

    // 2. GitHub Issues / PRs (.js-comment-container / .comment-body)
    let gh_comments: Vec<NodeId> = tree
        .nodes
        .iter()
        .enumerate()
        .filter(|(_, n)| {
            has_class(n, "timeline-comment")
                || has_class(n, "review-comment")
                || (has_class(n, "comment-body") && has_class(n, "markdown-body"))
        })
        .map(|(id, _)| id)
        .collect();
    if (gh_comments.len() >= 2
        || tree
            .nodes
            .iter()
            .any(|node| has_class(node, "gh-header-title") || has_class(node, "js-issue-title")))
        && let Some(discussion) = render_github_discussion(tree, render_node)
    {
        return Some(discussion);
    }

    // 3. Reddit (shreddit-post / shreddit-comment)
    let has_shreddit = tree
        .nodes
        .iter()
        .any(|n| n.tag == "shreddit-post" || n.tag == "shreddit-comment");
    if has_shreddit {
        return render_reddit_discussion(tree, render_node);
    }

    None
}

fn render_hn_discussion(
    tree: &DomTree,
    base: Option<&Url>,
    render_node: &mut dyn FnMut(NodeId) -> Pair,
) -> Option<Pair> {
    let mut md_parts = Vec::new();
    let mut plain_parts = Vec::new();

    // Story header / self-text
    for (nid, node) in tree.nodes.iter().enumerate() {
        if has_class(node, "titleline") {
            if let Some(a) = find_descendant(tree, nid, |q| q.tag == "a") {
                let t = norm(&subtree_text(tree, a));
                let href = url_of(attr(&tree.nodes[a], "href"), base);
                if !t.is_empty() {
                    if let Some(u) = href {
                        md_parts.push(format!("# [{}]({})", escape_md(&t), u));
                    } else {
                        md_parts.push(format!("# {}", escape_md(&t)));
                    }
                    plain_parts.push(t);
                }
            }
        } else if has_class(node, "toptext") {
            let p = render_node(nid);
            if !p.md.trim().is_empty() {
                md_parts.push(p.md.trim().to_string());
                plain_parts.push(p.plain.trim().to_string());
            }
        }
    }

    // Comments
    for (nid, node) in tree.nodes.iter().enumerate() {
        if node.tag == "tr" && has_class(node, "comtr") {
            let author = find_descendant(tree, nid, |q| has_class(q, "hnuser"))
                .map(|id| norm(&subtree_text(tree, id)))
                .unwrap_or_default();
            let age = find_descendant(tree, nid, |q| has_class(q, "age"))
                .map(|id| norm(&subtree_text(tree, id)))
                .unwrap_or_default();
            let indent_px = find_descendant(tree, nid, |q| has_class(q, "ind"))
                .and_then(|id| {
                    attr(&tree.nodes[id], "indent")
                        .parse::<usize>()
                        .ok()
                        .or_else(|| {
                            find_descendant(tree, id, |img| img.tag == "img")
                                .and_then(|img| {
                                    attr(&tree.nodes[img], "width").parse::<usize>().ok()
                                })
                                .map(|w| w / 40)
                        })
                })
                .unwrap_or(0);
            if let Some(comm) = find_descendant(tree, nid, |q| has_class(q, "commtext")) {
                let p = render_node(comm);
                let body_md = p.md.trim();
                let body_plain = p.plain.trim();
                if body_md.is_empty() {
                    continue;
                }
                let header = match (author.is_empty(), age.is_empty()) {
                    (false, false) => format!("**{author}** ({age})"),
                    (false, true) => format!("**{author}**"),
                    _ => String::new(),
                };
                let prefix = "> ".repeat(indent_px.min(4));
                let entry_md = if header.is_empty() {
                    body_md.to_string()
                } else {
                    format!("{header}\n\n{body_md}")
                };
                let indented_md = if prefix.is_empty() {
                    entry_md
                } else {
                    entry_md
                        .lines()
                        .map(|l| format!("{prefix}{l}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                md_parts.push(indented_md);
                plain_parts.push(if author.is_empty() {
                    body_plain.to_string()
                } else {
                    format!("{author}: {body_plain}")
                });
            }
        }
    }

    if md_parts.is_empty() {
        return None;
    }
    Some(Pair::new(plain_parts.join("\n\n"), md_parts.join("\n\n")))
}

fn render_github_discussion(
    tree: &DomTree,
    render_node: &mut dyn FnMut(NodeId) -> Pair,
) -> Option<Pair> {
    let mut md_parts = Vec::new();
    let mut plain_parts = Vec::new();
    let mut seen_bodies: HashSet<NodeId> = HashSet::new();

    for (nid, node) in tree.nodes.iter().enumerate() {
        if has_class(node, "timeline-comment") || has_class(node, "review-comment") {
            let author = find_descendant(tree, nid, |q| has_class(q, "author"))
                .map(|id| norm(&subtree_text(tree, id)))
                .unwrap_or_default();
            let time = find_descendant(tree, nid, |q| q.tag == "relative-time" || q.tag == "time")
                .map(|id| {
                    let dt = attr(&tree.nodes[id], "datetime");
                    if !dt.is_empty() {
                        dt.to_string()
                    } else {
                        norm(&subtree_text(tree, id))
                    }
                })
                .unwrap_or_default();
            if let Some(body) = find_descendant(tree, nid, |q| has_class(q, "comment-body")) {
                if !seen_bodies.insert(body) {
                    continue;
                }
                let p = render_node(body);
                if p.md.trim().is_empty() {
                    continue;
                }
                if !author.is_empty() {
                    let meta = if time.is_empty() {
                        format!("### {author}")
                    } else {
                        format!("### {author} ({time})")
                    };
                    md_parts.push(format!("{meta}\n\n{}", p.md.trim()));
                    plain_parts.push(format!("{author}: {}", p.plain.trim()));
                } else {
                    md_parts.push(p.md.trim().to_string());
                    plain_parts.push(p.plain.trim().to_string());
                }
            }
        }
    }

    if md_parts.is_empty() {
        return None;
    }
    Some(Pair::new(
        plain_parts.join("\n\n"),
        md_parts.join("\n\n---\n\n"),
    ))
}

fn render_reddit_discussion(
    tree: &DomTree,
    render_node: &mut dyn FnMut(NodeId) -> Pair,
) -> Option<Pair> {
    let mut md_parts = Vec::new();
    let mut plain_parts = Vec::new();

    for (nid, node) in tree.nodes.iter().enumerate() {
        if node.tag == "shreddit-post" {
            let title = attr(node, "post-title").trim();
            let author = attr(node, "author").trim();
            if !title.is_empty() {
                md_parts.push(format!("# {}", escape_md(title)));
                plain_parts.push(title.to_string());
            }
            if !author.is_empty() {
                md_parts.push(format!("*Posted by u/{author}*"));
            }
            if let Some(body) = find_descendant(tree, nid, |q| attr(q, "slot") == "text-body") {
                let p = render_node(body);
                if !p.md.trim().is_empty() {
                    md_parts.push(p.md.trim().to_string());
                    plain_parts.push(p.plain.trim().to_string());
                }
            }
        } else if node.tag == "shreddit-comment" {
            let author = attr(node, "author").trim();
            let depth = attr(node, "depth").parse::<usize>().unwrap_or(0);
            if let Some(body) = find_descendant(tree, nid, |q| attr(q, "slot") == "comment") {
                let p = render_node(body);
                if p.md.trim().is_empty() {
                    continue;
                }
                let prefix = "> ".repeat(depth.min(4));
                let entry = if author.is_empty() {
                    p.md.trim().to_string()
                } else {
                    format!("**u/{author}**\n\n{}", p.md.trim())
                };
                let indented = if prefix.is_empty() {
                    entry
                } else {
                    entry
                        .lines()
                        .map(|l| format!("{prefix}{l}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                md_parts.push(indented);
                plain_parts.push(if author.is_empty() {
                    p.plain.trim().to_string()
                } else {
                    format!("u/{author}: {}", p.plain.trim())
                });
            }
        }
    }

    if md_parts.is_empty() {
        return None;
    }
    Some(Pair::new(plain_parts.join("\n\n"), md_parts.join("\n\n")))
}

// ---------------------------------------------------------------------------
// Core DOM -> Markdown / Plain renderer (src/document.js)
// ---------------------------------------------------------------------------

struct Renderer<'a> {
    tree: &'a DomTree,
    base: Option<&'a Url>,
    span: Option<SpanRange>,
    selected_nodes: HashSet<NodeId>,
    notes: CollectedNotes,
    used_notes: HashSet<usize>,
    images: Vec<ImageItem>,
    seen_images: HashSet<String>,
    embeds: Vec<EmbedItem>,
    seen_embeds: HashSet<String>,
    equations: Vec<EquationItem>,
    code_blocks: Vec<CodeBlockItem>,
    title_lower: String,
    dropped_title_heading: bool,
    in_table: bool,
    in_note: bool,
    in_discussion: bool,
}

impl<'a> Renderer<'a> {
    fn in_span(&self, nid: NodeId) -> bool {
        let Some(ref s) = self.span else {
            return true;
        };
        let node = &self.tree.nodes[nid];
        // True if node overlaps [s.start, s.end]
        !(node.stop < s.start || nid > s.end)
    }

    fn is_excluded_by_selection(&self, nid: NodeId) -> bool {
        if self.selected_nodes.is_empty() {
            return false;
        }
        let node = &self.tree.nodes[nid];
        // If this node is strictly outside span, exclude it
        if !self.in_span(nid) {
            return true;
        }
        // Keep headings, figures, tables, code blocks inside span even if not in selected_nodes
        if is_heading_tag(&node.tag)
            || matches!(
                node.tag.as_str(),
                "pre" | "table" | "figure" | "img" | "blockquote" | "hr"
            )
        {
            return false;
        }
        false
    }

    fn render_children(&mut self, nid: NodeId) -> Pair {
        let children = self.tree.nodes[nid].children.clone();
        let mut plain = String::new();
        let mut md = String::new();

        for ch in children {
            match ch {
                Child::Text(t) => {
                    let expanded = self.process_inline_tex(&t);
                    plain.push_str(&expanded.plain);
                    md.push_str(&expanded.md);
                }
                Child::Element(cid) => {
                    let part = self.render(cid, false);
                    append_inline(&mut plain, &part.plain);
                    append_inline(&mut md, &part.md);
                }
            }
        }
        Pair::new(plain, md)
    }

    fn process_inline_tex(&mut self, text: &str) -> Pair {
        if !text.contains('\\') && !text.contains("$$") {
            return Pair::new(text, text);
        }
        let mut md = text.to_string();
        let mut plain = text.to_string();

        if md.contains("$$") {
            let mut found = Vec::new();
            let replaced = DISPLAY_TEX_DOLLAR_RE.replace_all(&md, |caps: &regex::Captures| {
                let latex = caps[1].trim().to_string();
                found.push(EquationItem {
                    latex: latex.clone(),
                    display: true,
                });
                format!("\n\n$$\n{latex}\n$$\n\n")
            });
            if !found.is_empty() {
                md = replaced.into_owned();
                plain = DISPLAY_TEX_DOLLAR_RE
                    .replace_all(&plain, |caps: &regex::Captures| caps[1].trim().to_string())
                    .into_owned();
                self.equations.extend(found);
            }
        }
        if md.contains("\\[") {
            let mut found = Vec::new();
            let replaced = DISPLAY_TEX_BRACKET_RE.replace_all(&md, |caps: &regex::Captures| {
                let latex = caps[1].trim().to_string();
                found.push(EquationItem {
                    latex: latex.clone(),
                    display: true,
                });
                format!("\n\n$$\n{latex}\n$$\n\n")
            });
            if !found.is_empty() {
                md = replaced.into_owned();
                plain = DISPLAY_TEX_BRACKET_RE
                    .replace_all(&plain, |caps: &regex::Captures| caps[1].trim().to_string())
                    .into_owned();
                self.equations.extend(found);
            }
        }
        if md.contains("\\(") {
            let mut found = Vec::new();
            let replaced = INLINE_TEX_PAREN_RE.replace_all(&md, |caps: &regex::Captures| {
                let latex = caps[1].trim().to_string();
                found.push(EquationItem {
                    latex: latex.clone(),
                    display: false,
                });
                format!("${latex}$")
            });
            if !found.is_empty() {
                md = replaced.into_owned();
                plain = INLINE_TEX_PAREN_RE
                    .replace_all(&plain, |caps: &regex::Captures| caps[1].trim().to_string())
                    .into_owned();
                self.equations.extend(found);
            }
        }
        Pair::new(plain, md)
    }

    fn render(&mut self, nid: NodeId, force: bool) -> Pair {
        let node = &self.tree.nodes[nid];
        let tag = node.tag.as_str();

        if matches!(
            tag,
            "head"
                | "style"
                | "noscript"
                | "template"
                | "svg"
                | "canvas"
                | "meta"
                | "link"
                | "source"
                | "track"
                | "param"
                | "area"
                | "col"
                | "colgroup"
        ) {
            return Pair::empty();
        }

        // Script is only relevant if it's math/tex
        if tag == "script" {
            if let Some(eq) = extract_equation(self.tree, nid) {
                let md = format_math_md(&eq);
                let plain = eq.latex.clone();
                self.equations.push(eq);
                return Pair::new(plain, md);
            }
            return Pair::empty();
        }

        if is_hidden_node(node) {
            return Pair::empty();
        }

        if !force {
            if node.auxiliary == Some(true) && !self.in_note && !self.in_discussion {
                return Pair::empty();
            }
            if self.notes.def_set.contains(&nid) && !self.in_note {
                return Pair::empty();
            }
            if !self.in_note && !self.in_discussion && self.is_excluded_by_selection(nid) {
                return Pair::empty();
            }
            if is_control_node(self.tree, nid) {
                return Pair::empty();
            }
            if !self.in_note
                && !self.in_discussion
                && !self.in_table
                && is_zh_boilerplate_node(self.tree, nid)
            {
                return Pair::empty();
            }
        }

        // Footnote reference
        if !self.in_note
            && let Some(&num) = self.notes.refs.get(&nid)
        {
            self.used_notes.insert(num);
            return Pair::new(format!("[{num}]"), format!("[^{num}]"));
        }

        // Equations (MathML / KaTeX / MathJax / TeX img)
        if let Some(eq) = extract_equation(self.tree, nid) {
            let md = format_math_md(&eq);
            let plain = eq.latex.clone();
            self.equations.push(eq);
            return Pair::new(plain, md);
        }

        match tag {
            "br" => return Pair::new("\n", "  \n"),
            "hr" => return Pair::new("\n", block("---")),
            "img" => {
                let Some(src) = best_img_src(node, self.base) else {
                    return Pair::empty();
                };
                if is_decorative_img(node, &src) {
                    return Pair::empty();
                }
                let alt = norm(attr(node, "alt"));
                if self.seen_images.insert(src.clone()) {
                    self.images.push(ImageItem {
                        src: src.clone(),
                        alt: alt.clone(),
                    });
                }
                let md_img = format!("![{}]({})", escape_md(&alt), src);
                let md = if self.in_table {
                    md_img
                } else {
                    block(&md_img)
                };
                return Pair::new(alt, md);
            }
            "picture" => {
                if let Some(img) = find_descendant(self.tree, nid, |q| q.tag == "img") {
                    return self.render(img, force);
                }
                return Pair::empty();
            }
            "iframe" | "video" | "audio" => {
                let raw_src = attr(node, "src");
                let raw_src = if raw_src.is_empty() {
                    attr(node, "data-src")
                } else {
                    raw_src
                };
                let src = url_of(raw_src, self.base).or_else(|| {
                    find_descendant(self.tree, nid, |q| q.tag == "source")
                        .and_then(|s| url_of(attr(&self.tree.nodes[s], "src"), self.base))
                });
                if let Some(source) = src
                    && (tag != "iframe" || VIDEO_EMBED_RE.is_match(&source))
                {
                    if self.seen_embeds.insert(source.clone()) {
                        self.embeds.push(EmbedItem {
                            src: source.clone(),
                        });
                    }
                    let label = norm(attr(node, "title"));
                    let label = if label.is_empty() {
                        source.clone()
                    } else {
                        label
                    };
                    return Pair::new(
                        block(&label),
                        block(&format!("[{}]({})", escape_md(&label), source)),
                    );
                }
                return Pair::empty();
            }
            "pre" => {
                let code = extract_code_text(self.tree, nid);
                if code.trim().is_empty() {
                    return Pair::empty();
                }
                let language = detect_code_language(self.tree, nid);
                self.code_blocks.push(CodeBlockItem {
                    language: language.clone(),
                    code: code.clone(),
                });
                return Pair::new(block(&code), block(&fenced(&code, &language)));
            }
            "code" | "kbd" | "samp" => {
                let raw = raw_subtree_text(self.tree, nid);
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Pair::empty();
                }
                if trimmed.contains('\n') && trimmed.len() > 60 {
                    let language = detect_code_language(self.tree, nid);
                    self.code_blocks.push(CodeBlockItem {
                        language: language.clone(),
                        code: trimmed.to_string(),
                    });
                    return Pair::new(block(trimmed), block(&fenced(trimmed, &language)));
                }
                return Pair::new(trimmed, inline_code(trimmed));
            }
            "table" => {
                if !self.in_table {
                    self.in_table = true;
                    let tree = self.tree;
                    let mut render_cell = |cell_id: NodeId| self.render_children(cell_id);
                    let res = render_table(tree, nid, &mut render_cell);
                    self.in_table = false;
                    if let Some(pair) = res {
                        return pair;
                    }
                }
                return self.render_children(nid);
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let level = tag[1..].parse::<usize>().unwrap_or(2).clamp(1, 6);
                let inner = self.render_children(nid);
                let plain_text = norm(&inner.plain);
                let md_text = norm(&inner.md);
                if plain_text.is_empty() {
                    return Pair::empty();
                }
                // Drop duplicate top H1 if it matches the extracted document title
                if level == 1
                    && !self.dropped_title_heading
                    && !self.title_lower.is_empty()
                    && plain_text.to_lowercase() == self.title_lower
                {
                    self.dropped_title_heading = true;
                    return Pair::empty();
                }
                let hashes = "#".repeat(level);
                return Pair::new(block(&plain_text), block(&format!("{hashes} {md_text}")));
            }
            "a" => {
                let inner = self.render_children(nid);
                let href = url_of(attr(node, "href"), self.base);
                let md_inner = inner.md.trim();
                let plain_inner = inner.plain.trim();
                if md_inner.is_empty() && plain_inner.is_empty() {
                    return Pair::empty();
                }
                let Some(u) = href else {
                    return inner;
                };
                // Avoid wrapping an image or block heading inside redundant brackets
                if md_inner.starts_with("![") && !md_inner.contains('\n') {
                    return Pair::new(plain_inner, format!("[{md_inner}]({u})"));
                }
                if md_inner.contains('\n') {
                    return inner;
                }
                if IMAGE_URL_EXT_RE.is_match(&u) && plain_inner.is_empty() {
                    return inner;
                }
                return Pair::new(plain_inner, format!("[{md_inner}]({u})"));
            }
            "strong" | "b" => {
                let inner = self.render_children(nid);
                let t = inner.md.trim();
                if t.is_empty() || t.contains('\n') || t.starts_with("**") {
                    return inner;
                }
                return Pair::new(inner.plain, format!("**{t}**"));
            }
            "em" | "i" => {
                let inner = self.render_children(nid);
                let t = inner.md.trim();
                if t.is_empty() || t.contains('\n') || t.starts_with('*') {
                    return inner;
                }
                return Pair::new(inner.plain, format!("*{t}*"));
            }
            "del" | "s" | "strike" => {
                let inner = self.render_children(nid);
                let t = inner.md.trim();
                if t.is_empty() || t.contains('\n') {
                    return inner;
                }
                return Pair::new(inner.plain, format!("~~{t}~~"));
            }
            "sup" => {
                let inner = self.render_children(nid);
                return inner;
            }
            "sub" => {
                let inner = self.render_children(nid);
                return inner;
            }
            "ul" | "ol" => {
                return self.render_list(nid, tag == "ol", 0);
            }
            "dl" => {
                let mut md_lines = Vec::new();
                let mut plain_lines = Vec::new();
                for cid in kids(self.tree, nid) {
                    let ctag = self.tree.nodes[cid].tag.as_str();
                    let p = self.render_children(cid);
                    let m = norm(&p.md);
                    let pl = norm(&p.plain);
                    if m.is_empty() {
                        continue;
                    }
                    if ctag == "dt" {
                        md_lines.push(format!("**{m}**"));
                        plain_lines.push(pl);
                    } else if ctag == "dd" {
                        md_lines.push(format!(": {m}"));
                        plain_lines.push(pl);
                    }
                }
                return Pair::new(block(&plain_lines.join("\n")), block(&md_lines.join("\n")));
            }
            "blockquote" => {
                let inner = self.render_children(nid);
                let md_t = normalize_markdown(&inner.md);
                let plain_t = inner.plain.trim().to_string();
                if md_t.is_empty() {
                    return Pair::empty();
                }
                let quoted = md_t
                    .lines()
                    .map(|l| {
                        if l.is_empty() {
                            ">".to_string()
                        } else {
                            format!("> {l}")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                return Pair::new(block(&plain_t), block(&quoted));
            }
            "figure" => {
                let inner = self.render_children(nid);
                return Pair::new(block(inner.plain.trim()), block(inner.md.trim()));
            }
            "figcaption" => {
                let inner = self.render_children(nid);
                let t = norm(&inner.md);
                let p = norm(&inner.plain);
                if t.is_empty() {
                    return Pair::empty();
                }
                return Pair::new(block(&p), block(&format!("*{t}*")));
            }
            "details" => {
                let inner = self.render_children(nid);
                return Pair::new(block(inner.plain.trim()), block(inner.md.trim()));
            }
            "summary" => {
                let inner = self.render_children(nid);
                let t = norm(&inner.md);
                let p = norm(&inner.plain);
                if t.is_empty() {
                    return Pair::empty();
                }
                return Pair::new(block(&p), block(&format!("**{t}**")));
            }
            _ => {}
        }

        // Callout / admonition blocks (GitHub/MkDocs/Docusaurus/Obsidian)
        if matches!(tag, "div" | "aside" | "section") {
            let c = cls(node);
            if let Some(caps) = ADMONITION_RE.captures(c) {
                let kind = caps[1].to_ascii_uppercase();
                let inner = self.render_children(nid);
                let md_t = normalize_markdown(&inner.md);
                if !md_t.is_empty() {
                    let mut out = format!("> [!{kind}]\n");
                    for line in md_t.lines() {
                        if line.is_empty() {
                            out.push_str(">\n");
                        } else {
                            out.push_str(&format!("> {line}\n"));
                        }
                    }
                    return Pair::new(block(inner.plain.trim()), block(out.trim_end()));
                }
            }
            // ARIA role=table / grid
            let role = attr(node, "role");
            if !self.in_table
                && (role.eq_ignore_ascii_case("table") || role.eq_ignore_ascii_case("grid"))
            {
                self.in_table = true;
                let tree = self.tree;
                let mut render_cell = |cell_id: NodeId| self.render_children(cell_id);
                let res = render_table(tree, nid, &mut render_cell);
                self.in_table = false;
                if let Some(pair) = res {
                    return pair;
                }
            }
        }

        let inner = self.render_children(nid);
        if is_block_tag(tag) || attr(node, "data-as") == "p" {
            Pair::new(block(inner.plain.trim()), block(inner.md.trim()))
        } else {
            inner
        }
    }

    fn render_list(&mut self, list_id: NodeId, ordered: bool, depth: usize) -> Pair {
        let li_kids: Vec<NodeId> = kids(self.tree, list_id)
            .into_iter()
            .filter(|&cid| self.tree.nodes[cid].tag == "li")
            .collect();

        // Skip standalone metadata-only <ul> blocks (e.g. "发布日期：..." / "信息来源：...")
        if !ordered
            && depth == 0
            && !self.in_note
            && !self.in_discussion
            && !self.in_table
            && !li_kids.is_empty()
            && li_kids.len() <= 6
            && li_kids.iter().all(|&cid| {
                let t = norm(&subtree_text(self.tree, cid));
                !t.is_empty() && t.chars().count() <= 80 && ZH_META_LI_RE.is_match(&t)
            })
        {
            return Pair::empty();
        }

        let mut md_lines = Vec::new();
        let mut plain_lines = Vec::new();
        let indent = "  ".repeat(depth);
        let mut num = attr(&self.tree.nodes[list_id], "start")
            .parse::<usize>()
            .unwrap_or(1);

        for cid in li_kids {
            if is_hidden_node(&self.tree.nodes[cid])
                || is_control_node(self.tree, cid)
                || (!self.in_note && !self.in_discussion && self.is_excluded_by_selection(cid))
            {
                continue;
            }
            let mut item_plain = String::new();
            let mut item_md = String::new();
            let mut nested_md = Vec::new();
            let mut nested_plain = Vec::new();

            let children = self.tree.nodes[cid].children.clone();
            for ch in children {
                match ch {
                    Child::Text(t) => {
                        let expanded = self.process_inline_tex(&t);
                        append_inline(&mut item_plain, &expanded.plain);
                        append_inline(&mut item_md, &expanded.md);
                    }
                    Child::Element(sub_id) => {
                        let stag = self.tree.nodes[sub_id].tag.as_str();
                        if stag == "ul" || stag == "ol" {
                            let sub = self.render_list(sub_id, stag == "ol", depth + 1);
                            if !sub.md.trim().is_empty() {
                                nested_md.push(sub.md.trim_matches('\n').to_string());
                                nested_plain.push(sub.plain.trim_matches('\n').to_string());
                            }
                        } else {
                            let part = self.render(sub_id, false);
                            append_inline(&mut item_plain, &part.plain);
                            append_inline(&mut item_md, &part.md);
                        }
                    }
                }
            }

            let m = norm(&item_md);
            let p = norm(&item_plain);
            if m.is_empty() && nested_md.is_empty() {
                continue;
            }
            let marker = if ordered {
                let s = format!("{num}. ");
                num += 1;
                s
            } else {
                "- ".to_string()
            };
            if !m.is_empty() {
                md_lines.push(format!("{indent}{marker}{m}"));
                plain_lines.push(format!("{indent}{marker}{p}"));
            }
            for nm in nested_md {
                md_lines.push(nm);
            }
            for np in nested_plain {
                plain_lines.push(np);
            }
        }

        if md_lines.is_empty() {
            return Pair::empty();
        }
        if depth == 0 {
            Pair::new(block(&plain_lines.join("\n")), block(&md_lines.join("\n")))
        } else {
            Pair::new(plain_lines.join("\n"), md_lines.join("\n"))
        }
    }
}

fn append_inline(dst: &mut String, part: &str) {
    if part.is_empty() {
        return;
    }
    if dst.is_empty() {
        dst.push_str(part);
        return;
    }
    let last_ws = dst
        .chars()
        .last()
        .map(|c| c.is_whitespace())
        .unwrap_or(false);
    let first_ws = part
        .chars()
        .next()
        .map(|c| c.is_whitespace())
        .unwrap_or(false);
    let first_punct = part
        .chars()
        .next()
        .map(|c| {
            matches!(
                c,
                '.' | ','
                    | ';'
                    | ':'
                    | '!'
                    | '?'
                    | ')'
                    | ']'
                    | '，'
                    | '。'
                    | '；'
                    | '：'
                    | '！'
                    | '？'
                    | '、'
                    | '）'
                    | '】'
            )
        })
        .unwrap_or(false);
    if !last_ws && !first_ws && !first_punct {
        // Only insert space between ASCII/word boundaries, not mid-word
        let last_alnum = dst
            .chars()
            .last()
            .map(|c| c.is_alphanumeric() || c == ')' || c == ']' || c == '`' || c == '*')
            .unwrap_or(false);
        let first_alnum = part
            .chars()
            .next()
            .map(|c| c.is_alphanumeric() || c == '(' || c == '[' || c == '`' || c == '*')
            .unwrap_or(false);
        if last_alnum && first_alnum {
            // Avoid breaking CJK or inline bold/code tags unnecessarily when already separated
            let last_cjk = dst.chars().last().map(is_cjk).unwrap_or(false);
            let first_cjk = part.chars().next().map(is_cjk).unwrap_or(false);
            if !last_cjk || !first_cjk {
                dst.push(' ');
            }
        }
    }
    dst.push_str(part);
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

// ---------------------------------------------------------------------------
// Public entry point: build_document
// ---------------------------------------------------------------------------

pub fn build_document(
    tree: &DomTree,
    model: &ModelSnapshot,
    page_url: Option<&str>,
    include_frontmatter: bool,
) -> RenderedDocument {
    let (fields, base_url) = document_metadata(
        tree,
        model.title.as_deref(),
        &model.authors,
        model.published_at.as_deref(),
        page_url,
    );

    let main_id = model
        .root
        .filter(|&id| id < tree.nodes.len())
        .or_else(|| {
            tree.nodes
                .iter()
                .enumerate()
                .find(|(_, n)| n.tag == "body")
                .map(|(i, _)| i)
        })
        .unwrap_or(0);

    let selected_nodes: HashSet<NodeId> = model
        .body_block_ids
        .iter()
        .filter_map(|&idx| model.blocks.get(idx).map(|b| b.element))
        .collect();

    let notes = collect_notes(tree, main_id);

    let mut renderer = Renderer {
        tree,
        base: base_url.as_ref(),
        span: model.span.clone(),
        selected_nodes,
        notes,
        used_notes: HashSet::new(),
        images: Vec::new(),
        seen_images: HashSet::new(),
        embeds: Vec::new(),
        seen_embeds: HashSet::new(),
        equations: Vec::new(),
        code_blocks: Vec::new(),
        title_lower: fields.title.as_deref().unwrap_or("").trim().to_lowercase(),
        dropped_title_heading: false,
        in_table: false,
        in_note: false,
        in_discussion: true,
    };

    // Try structured discussion renderer first
    let thread = {
        let mut r = |id: NodeId| renderer.render(id, true);
        render_discussion(tree, base_url.as_ref(), &mut r)
    };
    renderer.in_discussion = false;
    let is_discussion = thread.is_some();

    let mut content = if let Some(t) = thread {
        t
    } else {
        renderer.render(main_id, false)
    };

    // Append used footnotes
    let mut footnotes = Vec::new();
    let defs_snapshot = renderer.notes.defs.clone();
    for (def_id, num) in defs_snapshot {
        if !renderer.used_notes.contains(&num) {
            continue;
        }
        renderer.in_note = true;
        let rendered = cleaned(renderer.render(def_id, true));
        renderer.in_note = false;
        if rendered.plain.is_empty() && rendered.md.is_empty() {
            continue;
        }
        content
            .plain
            .push_str(&block(&format!("[{num}] {}", rendered.plain)));
        content
            .md
            .push_str(&block(&format!("[^{num}]: {}", rendered.md)));
        footnotes.push(FootnoteItem {
            number: num,
            text: rendered.plain,
            markdown: rendered.md,
        });
    }

    let cleaned_pair = cleaned(content);

    // Choose the cleanest body_text: prefer model's ML-selected body_text when it's
    // fuller/cleaner on normal articles, and prefer the rendered text when we have
    // discussions, tables, equations, or footnotes (matching Webxtract's `project()`).
    let model_body = model.body_text.as_deref().unwrap_or("").trim();
    let rendered_plain = cleaned_pair.plain.trim();
    let body_text = if is_discussion
        || !renderer.equations.is_empty()
        || !renderer.code_blocks.is_empty()
        || !footnotes.is_empty()
        || model_body.is_empty()
    {
        if rendered_plain.is_empty() {
            model_body.to_string()
        } else {
            rendered_plain.to_string()
        }
    } else if rendered_plain.len() * 10 >= model_body.len() * 6
        && rendered_plain.len() <= model_body.len() * 2 + 400
    {
        rendered_plain.to_string()
    } else {
        model_body.to_string()
    };

    let mut markdown = if !cleaned_pair.md.trim().is_empty() {
        cleaned_pair.md
    } else {
        model_body.to_string()
    };

    // Fallback: if rendered markdown dropped most of the model's ML-selected prose,
    // fall back to model_body so we never lose extracted article content.
    let md_words = count_words(&markdown);
    let model_words = count_words(model_body);
    if model_words >= 40 && md_words * 3 < model_words {
        markdown = model_body.to_string();
    }

    let word_count = count_words(&body_text);
    if include_frontmatter && !markdown.trim().is_empty() {
        markdown = with_frontmatter(&markdown, &fields, page_url, word_count);
    }

    let image = fields
        .image
        .clone()
        .or_else(|| renderer.images.first().map(|i| i.src.clone()));

    let extractor_type = if is_discussion {
        "discussion"
    } else if model.is_article {
        "article"
    } else {
        "document"
    }
    .to_string();

    RenderedDocument {
        fields,
        word_count,
        extractor_type,
        body_text,
        markdown,
        image,
        images: renderer.images,
        embeds: renderer.embeds,
        charts: Vec::new(),
        equations: renderer.equations,
        code_blocks: renderer.code_blocks,
        footnotes,
    }
}
