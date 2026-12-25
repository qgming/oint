//! HTML5-aware DOM tree builder, soft NodeContext annotator, and lossless
//! AtomicBlock partitioner built on `html5ever::tokenizer`.
//!
//! Ported from Webxtract v0.0.7 (`src/html-tree.js`, MIT License).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use html5ever::tendril::StrTendril;
use html5ever::tokenizer::{
    BufferQueue, Tag, TagKind, Token, TokenSink, TokenSinkResult, Tokenizer, TokenizerOpts,
    states::RawKind,
};
use regex::Regex;

use crate::webxtract::dates::MONTH_YEAR_RE;

pub type NodeId = usize;

pub fn is_void_element(tag: &str) -> bool {
    matches!(
        tag,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

pub fn is_raw_text_tag(tag: &str) -> bool {
    matches!(tag, "script" | "style")
}

pub fn is_non_visible_tag(tag: &str) -> bool {
    matches!(
        tag,
        "head"
            | "script"
            | "style"
            | "noscript"
            | "template"
            | "svg"
            | "canvas"
            | "iframe"
            | "marquee"
            | "select"
            | "textarea"
    )
}

pub fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "address"
            | "article"
            | "aside"
            | "blockquote"
            | "body"
            | "caption"
            | "dd"
            | "details"
            | "dialog"
            | "div"
            | "dl"
            | "dt"
            | "fieldset"
            | "figcaption"
            | "figure"
            | "footer"
            | "form"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "header"
            | "hgroup"
            | "hr"
            | "li"
            | "main"
            | "nav"
            | "ol"
            | "p"
            | "pre"
            | "section"
            | "summary"
            | "table"
            | "tbody"
            | "td"
            | "tfoot"
            | "th"
            | "thead"
            | "tr"
            | "ul"
    )
}

pub fn is_atomic_stop_tag(tag: &str) -> bool {
    matches!(
        tag,
        "pre" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "figcaption"
    )
}

pub fn is_layout_table_marker(tag: &str) -> bool {
    matches!(tag, "article" | "main" | "h1" | "nav")
}

pub fn is_heading_tag(tag: &str) -> bool {
    matches!(tag, "h1" | "h2" | "h3" | "h4" | "h5" | "h6")
}

pub fn is_code_tag(tag: &str) -> bool {
    matches!(tag, "code" | "pre" | "kbd" | "samp")
}

fn is_readable_para_block(tag: &str) -> bool {
    matches!(
        tag,
        "address"
            | "article"
            | "aside"
            | "blockquote"
            | "caption"
            | "dd"
            | "details"
            | "dialog"
            | "div"
            | "dl"
            | "dt"
            | "fieldset"
            | "figcaption"
            | "figure"
            | "footer"
            | "form"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "header"
            | "hgroup"
            | "hr"
            | "main"
            | "nav"
            | "ol"
            | "p"
            | "pre"
            | "section"
            | "summary"
            | "table"
            | "ul"
    )
}

fn is_p_closing_tag(tag: &str) -> bool {
    matches!(
        tag,
        "address"
            | "article"
            | "aside"
            | "blockquote"
            | "details"
            | "dialog"
            | "dd"
            | "div"
            | "dl"
            | "dt"
            | "fieldset"
            | "figcaption"
            | "figure"
            | "footer"
            | "form"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "header"
            | "hgroup"
            | "hr"
            | "li"
            | "main"
            | "nav"
            | "ol"
            | "p"
            | "pre"
            | "section"
            | "table"
            | "ul"
    )
}

fn is_p_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document"
            | "html"
            | "body"
            | "table"
            | "thead"
            | "tbody"
            | "tfoot"
            | "tr"
            | "td"
            | "th"
            | "caption"
            | "template"
            | "button"
            | "article"
            | "section"
            | "div"
            | "li"
            | "blockquote"
            | "aside"
            | "nav"
            | "header"
            | "footer"
            | "main"
            | "form"
            | "figure"
            | "figcaption"
            | "details"
            | "dialog"
            | "fieldset"
            | "dd"
            | "dt"
            | "dl"
            | "ol"
            | "ul"
            | "pre"
            | "address"
            | "hgroup"
    )
}

fn is_li_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document"
            | "html"
            | "body"
            | "ul"
            | "ol"
            | "menu"
            | "dir"
            | "table"
            | "td"
            | "th"
            | "template"
    )
}

fn is_dl_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document" | "html" | "body" | "dl" | "table" | "td" | "th" | "template"
    )
}

fn is_tr_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document" | "html" | "body" | "table" | "thead" | "tbody" | "tfoot" | "template"
    )
}

fn is_cell_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document" | "html" | "body" | "tr" | "table" | "thead" | "tbody" | "tfoot" | "template"
    )
}

fn is_tsection_scope_barrier(tag: &str) -> bool {
    matches!(tag, "#document" | "html" | "body" | "table" | "template")
}

fn is_option_scope_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document" | "html" | "body" | "select" | "optgroup" | "datalist" | "template"
    )
}

fn is_optgroup_scope_barrier(tag: &str) -> bool {
    matches!(tag, "#document" | "html" | "body" | "select" | "template")
}

fn is_endtag_barrier(tag: &str) -> bool {
    matches!(
        tag,
        "#document"
            | "html"
            | "body"
            | "table"
            | "thead"
            | "tbody"
            | "tfoot"
            | "tr"
            | "td"
            | "th"
            | "template"
    )
}

fn is_table_structure_tag(tag: &str) -> bool {
    matches!(
        tag,
        "table" | "thead" | "tbody" | "tfoot" | "tr" | "td" | "th" | "caption" | "colgroup"
    )
}

fn is_index_tag(tag: &str) -> bool {
    matches!(
        tag,
        "link"
            | "script"
            | "meta"
            | "article"
            | "body"
            | "title"
            | "time"
            | "main"
            | "h1"
            | "svg"
            | "button"
            | "select"
            | "input"
    )
}

fn is_cjk_char(ch: char) -> bool {
    let c = ch as u32;
    (0x2E80..=0x9FFF).contains(&c)
        || (0xF900..=0xFAFF).contains(&c)
        || (0xFE30..=0xFE4F).contains(&c)
        || (0xFF00..=0xFFEF).contains(&c)
}

fn needs_inline_space(prev: char, next: char) -> bool {
    !matches!(next, ',' | '.' | ';' | ':' | '!' | '?' | ')' | ']' | '}')
        && !matches!(prev, '(' | '[' | '{')
        && !is_cjk_char(prev)
        && !is_cjk_char(next)
}

/// Counts words without allocating; approximates Han prose as `ceil(han / 2)`.
pub fn word_count(s: &str) -> usize {
    let mut total = 0usize;
    let mut in_word = false;
    let mut han = 0usize;
    for ch in s.chars() {
        let c = ch as u32;
        if (0x3400..=0x9FFF).contains(&c) {
            han += 1;
            in_word = false;
            continue;
        }
        let space = ch.is_whitespace();
        if !in_word && !space {
            total += 1;
        }
        in_word = !space;
    }
    total + han.div_ceil(2)
}

// Chrome class flags as a compact u32 bitmask.
pub const CHROME_BACKDROP: u32 = 1 << 0;
pub const CHROME_BREADCRUMB: u32 = 1 << 1;
pub const CHROME_COMMENT: u32 = 1 << 2;
pub const CHROME_CONSENT: u32 = 1 << 3;
pub const CHROME_COOKIE: u32 = 1 << 4;
pub const CHROME_DRAWER: u32 = 1 << 5;
pub const CHROME_FOOTER: u32 = 1 << 6;
pub const CHROME_LIGHTBOX: u32 = 1 << 7;
pub const CHROME_MENU: u32 = 1 << 8;
pub const CHROME_MODAL: u32 = 1 << 9;
pub const CHROME_NEWSLETTER: u32 = 1 << 10;
pub const CHROME_OVERLAY: u32 = 1 << 11;
pub const CHROME_PAGINATION: u32 = 1 << 12;
pub const CHROME_POPUP: u32 = 1 << 13;
pub const CHROME_PROMO: u32 = 1 << 14;
pub const CHROME_RECOMMEND: u32 = 1 << 15;
pub const CHROME_RELATED: u32 = 1 << 16;
pub const CHROME_SHARE: u32 = 1 << 17;
pub const CHROME_SIDEBAR: u32 = 1 << 18;
pub const CHROME_SOCIAL: u32 = 1 << 19;
pub const CHROME_SUBSCRIBE: u32 = 1 << 20;
pub const CHROME_TOAST: u32 = 1 << 21;

// Extraction class flags as a compact u16 bitmask.
pub const EXT_AUTHOR: u16 = 1 << 0;
pub const EXT_BYLINE: u16 = 1 << 1;
pub const EXT_DATE: u16 = 1 << 2;
pub const EXT_PUBLISH: u16 = 1 << 3;
pub const EXT_TIME: u16 = 1 << 4;
pub const EXT_HEADLINE: u16 = 1 << 5;
pub const EXT_TITLE: u16 = 1 << 6;
pub const EXT_ENTRY_CONTENT: u16 = 1 << 7;
pub const EXT_POST_CONTENT: u16 = 1 << 8;
pub const EXT_ARTICLE_BODY: u16 = 1 << 9;

static DISPLAY_NONE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|;)\s*display\s*:\s*none\s*(?:!important)?\s*(?:;|$)").unwrap()
});
static VISIBILITY_HIDDEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|;)\s*visibility\s*:\s*hidden\s*(?:!important)?\s*(?:;|$)").unwrap()
});
static HIDDEN_STYLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)",
    )
    .unwrap()
});
static SR_ONLY_CLASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|\s)(?:sr[-_]?only|visually[-_]?hidden|screen[-_]?reader[-_]?(?:text|only)|a11y[-_]?hidden|u-visually-hidden|offscreen)(?:\s|$)").unwrap()
});
static CHROME_COMBINED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(backdrop|breadcrumbs?|comments?|consent|cookies?|cookiebanner|drawer|footer|lightbox|menu|modal|newsletter|overlay|pagination|popup|promo|recommend(?:ation|ations|ed)?|related|share|sidebar|social|subscribe|toast)\b").unwrap()
});
static HERO_OVERLAY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:image|hero)\s+overlay\b").unwrap());
static SIDEBAR_LAYOUT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:(?:with|has|and|no)\s+sidebar|sidebar\s+(?:enabled|layout|wrapper|grid))\b")
        .unwrap()
});

static EXT_AUTHOR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:authors?|contributors?|writer)\b").unwrap());
static EXT_BYLINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:byline|by\s+line)\b").unwrap());
static EXT_DATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:date|dateline|timestamp|posted\s+on|last\s+edited)\b").unwrap()
});
static EXT_PUBLISH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:publish(?:ed|ing)?|pub\s*date|date\s*published)\b").unwrap()
});
static EXT_TIME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:time|datetime)\b").unwrap());
static EXT_HEADLINE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bheadline\b").unwrap());
static EXT_TITLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\btitle\b").unwrap());
static EXT_ENTRY_CONTENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bentry\s+content\b").unwrap());
static EXT_POST_CONTENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:post\s+content|post\s+body|blog\s+content|blog\s+body)\b").unwrap()
});
static EXT_ARTICLE_BODY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:article\s+body|article\s+content|story\s+body|main\s+content|markdown\s+body|prose)\b").unwrap()
});
static BIO_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[^a-z])(?:bio|avatar|author[-_]?card|author[-_]?info|about[-_]?author)(?:[^a-z]|$)").unwrap()
});

fn is_slug_stopword(s: &str) -> bool {
    matches!(
        s,
        "a" | "an"
            | "and"
            | "are"
            | "as"
            | "at"
            | "be"
            | "by"
            | "for"
            | "from"
            | "how"
            | "in"
            | "into"
            | "is"
            | "it"
            | "of"
            | "on"
            | "or"
            | "our"
            | "that"
            | "the"
            | "this"
            | "to"
            | "we"
            | "what"
            | "when"
            | "where"
            | "who"
            | "why"
            | "with"
            | "you"
            | "your"
    )
}

/// Splits camelCase and non-alphanumeric separators into lowercase space-delimited tokens.
pub fn normalize_tokens(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len() + 8);
    let mut prev_space = true;
    for (i, &b) in bytes.iter().enumerate() {
        if !b.is_ascii_alphanumeric() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        let is_upper = b.is_ascii_uppercase();
        if is_upper && i > 0 && !prev_space {
            let prev = bytes[i - 1];
            let next_lower = bytes.get(i + 1).is_some_and(|nb| nb.is_ascii_lowercase());
            if prev.is_ascii_lowercase()
                || prev.is_ascii_digit()
                || (prev.is_ascii_uppercase() && next_lower)
            {
                out.push(' ');
            }
        }
        out.push(b.to_ascii_lowercase() as char);
        prev_space = false;
    }
    out.trim_end().to_owned()
}

fn should_use_id_for_chrome(tag: &str, raw_id: &str) -> bool {
    if raw_id.is_empty() || is_heading_tag(tag) || tag == "article" {
        return false;
    }
    if tag == "section" {
        let norm = normalize_tokens(raw_id);
        if norm.is_empty() {
            return false;
        }
        let toks: Vec<&str> = norm.split(' ').collect();
        if toks.len() >= 4 {
            return false;
        }
        if toks.len() >= 3 && toks.iter().any(|t| is_slug_stopword(t)) {
            return false;
        }
    }
    true
}

fn extract_chrome_flags(norm: &str, in_code: bool) -> u32 {
    let mut flags = 0u32;
    let mut skip_overlay: Option<bool> = None;
    let mut skip_sidebar: Option<bool> = None;
    for m in CHROME_COMBINED_RE.find_iter(norm) {
        let bit = match m.as_str() {
            "backdrop" => CHROME_BACKDROP,
            "breadcrumb" | "breadcrumbs" => CHROME_BREADCRUMB,
            "comment" | "comments" => {
                if in_code {
                    continue;
                }
                CHROME_COMMENT
            }
            "consent" => CHROME_CONSENT,
            "cookie" | "cookies" | "cookiebanner" => CHROME_COOKIE,
            "drawer" => CHROME_DRAWER,
            "footer" => CHROME_FOOTER,
            "lightbox" => CHROME_LIGHTBOX,
            "menu" => CHROME_MENU,
            "modal" => CHROME_MODAL,
            "newsletter" => CHROME_NEWSLETTER,
            "overlay" => {
                let skip = *skip_overlay.get_or_insert_with(|| HERO_OVERLAY_RE.is_match(norm));
                if skip {
                    continue;
                }
                CHROME_OVERLAY
            }
            "pagination" => CHROME_PAGINATION,
            "popup" => CHROME_POPUP,
            "promo" => CHROME_PROMO,
            "recommend" | "recommendation" | "recommendations" | "recommended" => CHROME_RECOMMEND,
            "related" => CHROME_RELATED,
            "share" => CHROME_SHARE,
            "sidebar" => {
                let skip = *skip_sidebar.get_or_insert_with(|| SIDEBAR_LAYOUT_RE.is_match(norm));
                if skip {
                    continue;
                }
                CHROME_SIDEBAR
            }
            "social" => CHROME_SOCIAL,
            "subscribe" => CHROME_SUBSCRIBE,
            "toast" => CHROME_TOAST,
            _ => continue,
        };
        flags |= bit;
    }
    flags
}

fn extract_extraction_flags(norm: &str) -> u16 {
    let mut flags = 0u16;
    if EXT_AUTHOR_RE.is_match(norm) {
        flags |= EXT_AUTHOR;
    }
    if EXT_BYLINE_RE.is_match(norm) {
        flags |= EXT_BYLINE;
    }
    if EXT_DATE_RE.is_match(norm) {
        flags |= EXT_DATE;
    }
    for m in EXT_PUBLISH_RE.find_iter(norm) {
        if !norm[..m.start()].ends_with("status ") {
            flags |= EXT_PUBLISH;
            break;
        }
    }
    for m in EXT_TIME_RE.find_iter(norm) {
        let before = &norm[..m.start()];
        if !before.ends_with("read ") && !before.ends_with("reading ") {
            flags |= EXT_TIME;
            break;
        }
    }
    if EXT_HEADLINE_RE.is_match(norm) {
        flags |= EXT_HEADLINE;
    }
    if EXT_TITLE_RE.is_match(norm) {
        flags |= EXT_TITLE;
    }
    if EXT_ENTRY_CONTENT_RE.is_match(norm) {
        flags |= EXT_ENTRY_CONTENT;
    }
    if EXT_POST_CONTENT_RE.is_match(norm) {
        flags |= EXT_POST_CONTENT;
    }
    if EXT_ARTICLE_BODY_RE.is_match(norm) {
        flags |= EXT_ARTICLE_BODY;
    }
    flags
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NodeContext {
    pub in_nav: bool,
    pub in_footer: bool,
    pub in_aside: bool,
    pub in_header: bool,
    pub in_main: bool,
    pub in_article: bool,
    pub in_form: bool,
    pub in_code: bool,
    pub in_button: bool,
    pub is_hidden: bool,
    pub is_sr_only: bool,
    pub chrome_flags: u32,
    pub ext_flags: u16,
}

impl NodeContext {
    pub fn has_chrome(&self, mask: u32) -> bool {
        (self.chrome_flags & mask) != 0
    }
    pub fn has_ext(&self, mask: u16) -> bool {
        (self.ext_flags & mask) != 0
    }
    pub fn chrome_count(&self) -> u32 {
        self.chrome_flags.count_ones()
    }
}

#[derive(Clone, Debug)]
pub enum Child {
    Element(NodeId),
    Text(String),
}

#[derive(Clone, Debug)]
pub struct DomNode {
    pub tag: String,
    pub attrs: HashMap<String, String>,
    pub children: Vec<Child>,
    pub parent: Option<NodeId>,
    pub depth: usize,
    pub node_id: NodeId,
    pub stop: NodeId,
    pub context: NodeContext,
    pub is_raw_text: bool,
    pub revealed: bool,
    pub prose_layout: bool,
    pub auxiliary: Option<bool>,
}

impl DomNode {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.get(name).map(String::as_str)
    }

    pub fn has_attr(&self, name: &str) -> bool {
        self.attrs.contains_key(name)
    }

    pub fn classes(&self) -> Vec<&str> {
        self.attr("class")
            .map(|c| c.split_whitespace().collect())
            .unwrap_or_default()
    }

    pub fn has_class(&self, cls: &str) -> bool {
        self.attr("class")
            .is_some_and(|c| c.split_whitespace().any(|t| t == cls))
    }
}

#[derive(Clone, Debug)]
pub struct DomTree {
    pub nodes: Vec<DomNode>,
    pub index: HashMap<String, Vec<NodeId>>,
}

impl DomTree {
    pub fn node(&self, id: NodeId) -> &DomNode {
        &self.nodes[id]
    }

    pub fn node_mut(&mut self, id: NodeId) -> &mut DomNode {
        &mut self.nodes[id]
    }

    pub fn ancestors(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut cur = self.nodes[id].parent;
        while let Some(p) = cur {
            if p == 0 {
                break;
            }
            out.push(p);
            cur = self.nodes[p].parent;
        }
        out
    }

    /// Iterates elements in subtree `id` (inclusive of `id` unless `id == 0`),
    /// skipping subtrees of tags matched by `skip`.
    pub fn iter_elements(&self, id: NodeId, skip_non_visible: bool) -> Vec<NodeId> {
        let mut out = Vec::new();
        let stop = self.nodes[id].stop;
        let mut i = if id == 0 { 1 } else { id };
        while i <= stop {
            let n = &self.nodes[i];
            if skip_non_visible && is_non_visible_tag(&n.tag) {
                i = n.stop + 1;
            } else {
                out.push(i);
                i += 1;
            }
        }
        out
    }

    pub fn descendants(&self, id: NodeId, skip_non_visible: bool) -> Vec<NodeId> {
        let mut out = Vec::new();
        let stop = self.nodes[id].stop;
        let mut i = id + 1;
        while i <= stop {
            let n = &self.nodes[i];
            if skip_non_visible && is_non_visible_tag(&n.tag) {
                i = n.stop + 1;
            } else {
                out.push(i);
                i += 1;
            }
        }
        out
    }

    pub fn find(&self, id: NodeId, tag: &str) -> Option<NodeId> {
        if id == 0 && is_index_tag(tag) {
            return self.index.get(tag).and_then(|v| v.first().copied());
        }
        let stop = self.nodes[id].stop;
        let start = if id == 0 { 1 } else { id };
        (start..=stop).find(|&index| self.nodes[index].tag == tag)
    }

    pub fn find_all(&self, id: NodeId, tag: &str) -> Vec<NodeId> {
        if id == 0 && is_index_tag(tag) {
            return self.index.get(tag).cloned().unwrap_or_default();
        }
        let stop = self.nodes[id].stop;
        let start = if id == 0 { 1 } else { id };
        (start..=stop)
            .filter(|&index| self.nodes[index].tag == tag)
            .collect()
    }

    pub fn raw_text(&self, id: NodeId) -> String {
        let mut out = String::new();
        self.walk_raw_text(id, &mut out);
        out
    }

    fn walk_raw_text(&self, id: NodeId, out: &mut String) {
        for ch in &self.nodes[id].children {
            match ch {
                Child::Text(t) => out.push_str(t),
                Child::Element(cid) => {
                    let ctag = self.nodes[*cid].tag.as_str();
                    if is_non_visible_tag(ctag) {
                        continue;
                    }
                    if ctag == "br" {
                        out.push('\n');
                    } else {
                        self.walk_raw_text(*cid, out);
                    }
                }
            }
        }
    }

    pub fn spaced_text(&self, id: NodeId) -> String {
        let node = &self.nodes[id];
        if node.is_raw_text {
            let mut out = String::new();
            for ch in &node.children {
                if let Child::Text(t) = ch {
                    out.push_str(t);
                }
            }
            return out.trim().to_owned();
        }
        let mut chunks: Vec<&str> = Vec::new();
        self.walk_spaced(id, &mut chunks);
        join_spaced_chunks(&chunks)
    }

    fn walk_spaced<'a>(&'a self, id: NodeId, chunks: &mut Vec<&'a str>) {
        for ch in &self.nodes[id].children {
            match ch {
                Child::Text(t) => {
                    if !t.is_empty() {
                        chunks.push(t.as_str());
                    }
                }
                Child::Element(cid) => {
                    let ctag = self.nodes[*cid].tag.as_str();
                    if is_non_visible_tag(ctag) {
                        continue;
                    }
                    if ctag == "br" {
                        chunks.push(" ");
                    } else {
                        self.walk_spaced(*cid, chunks);
                    }
                }
            }
        }
    }

    pub fn readable_text(&self, id: NodeId, prose_only: bool) -> String {
        let tag = self.nodes[id].tag.as_str();
        if tag == "pre" {
            return self.extract_pre_text(id);
        }
        if tag == "table" {
            return self.format_table_readable(id);
        }

        let mut parts: Vec<String> = Vec::new();
        let mut placeholders: Vec<String> = Vec::new();

        self.walk_readable(
            id,
            is_code_tag(tag),
            false,
            prose_only,
            &mut parts,
            &mut placeholders,
        );

        let joined = parts.concat();
        let mut text = clean_newlines(&joined);
        if !placeholders.is_empty() {
            for (idx, val) in placeholders.iter().enumerate() {
                let token = format!("\x00{idx}\x00");
                text = text.replace(&token, val);
            }
        }
        text
    }

    fn walk_readable(
        &self,
        id: NodeId,
        in_code_inline: bool,
        in_katex_dedup: bool,
        prose_only: bool,
        parts: &mut Vec<String>,
        placeholders: &mut Vec<String>,
    ) {
        let cur = &self.nodes[id];
        let mut cur_katex = in_katex_dedup;
        if !cur_katex && cur.has_class("katex") {
            cur_katex = self.find(id, "math").is_some();
        }
        let mut prev_was_element = false;
        for child in &cur.children {
            match child {
                Child::Text(t) => {
                    if t.is_empty() {
                        continue;
                    }
                    if t.trim().is_empty() {
                        if let Some(last) = parts.last()
                            && !last.ends_with(' ')
                            && !last.ends_with('\n')
                        {
                            parts.push(" ".to_owned());
                        }
                        prev_was_element = false;
                        continue;
                    }
                    append_inline(parts, t, false);
                    prev_was_element = false;
                }
                Child::Element(cid) => {
                    let cnode = &self.nodes[*cid];
                    let ctag = cnode.tag.as_str();
                    if is_non_visible_tag(ctag) || (cur_katex && ctag == "annotation") {
                        continue;
                    }
                    if cur_katex
                        && (cnode.has_class("katex-html")
                            || cnode
                                .attr("aria-hidden")
                                .is_some_and(|v| v.eq_ignore_ascii_case("true")))
                    {
                        continue;
                    }
                    if ctag == "br" {
                        parts.push("\n".to_owned());
                        prev_was_element = false;
                        continue;
                    }
                    if prose_only && matches!(ctag, "pre" | "table") {
                        parts.push("\n\n".to_owned());
                        continue;
                    }
                    if ctag == "pre" {
                        let pre_txt = self.extract_pre_text(*cid);
                        if !pre_txt.is_empty() {
                            let idx = placeholders.len();
                            placeholders.push(pre_txt);
                            parts.push(format!("\n\n\x00{idx}\x00\n\n"));
                        }
                        prev_was_element = false;
                        continue;
                    }
                    if ctag == "table" {
                        let tbl_txt = self.format_table_readable(*cid);
                        if !tbl_txt.is_empty() {
                            let idx = placeholders.len();
                            placeholders.push(tbl_txt);
                            parts.push(format!("\n\n\x00{idx}\x00\n\n"));
                        }
                        prev_was_element = false;
                        continue;
                    }
                    if ctag == "li" {
                        if parts.last().is_some_and(|l| !l.ends_with('\n')) {
                            parts.push("\n".to_owned());
                        }
                        self.walk_readable(
                            *cid,
                            in_code_inline,
                            cur_katex,
                            prose_only,
                            parts,
                            placeholders,
                        );
                        if parts.last().is_some_and(|l| !l.ends_with('\n')) {
                            parts.push("\n".to_owned());
                        }
                        prev_was_element = false;
                        continue;
                    }
                    if is_readable_para_block(ctag) {
                        parts.push("\n\n".to_owned());
                        self.walk_readable(
                            *cid,
                            in_code_inline,
                            cur_katex,
                            prose_only,
                            parts,
                            placeholders,
                        );
                        parts.push("\n\n".to_owned());
                        prev_was_element = false;
                        continue;
                    }

                    let child_in_code = in_code_inline || is_code_tag(ctag);
                    let before_len = parts.len();
                    if prev_was_element
                        && !child_in_code
                        && let Some(last) = parts.last()
                        && !last.ends_with(' ')
                        && !last.ends_with('\n')
                        && let Some(ft) = self.first_visible_char(*cid)
                        && let Some(last_ch) = last.chars().next_back()
                        && needs_inline_space(last_ch, ft)
                    {
                        parts.push(" ".to_owned());
                    }
                    self.walk_readable(
                        *cid,
                        child_in_code,
                        cur_katex,
                        prose_only,
                        parts,
                        placeholders,
                    );
                    if parts.len() > before_len {
                        prev_was_element = true;
                    }
                }
            }
        }
    }

    fn first_visible_char(&self, id: NodeId) -> Option<char> {
        for ch in &self.nodes[id].children {
            match ch {
                Child::Text(t) => {
                    let s = t.trim_start();
                    if let Some(c) = s.chars().next() {
                        return Some(c);
                    }
                }
                Child::Element(cid) => {
                    let ctag = self.nodes[*cid].tag.as_str();
                    if is_non_visible_tag(ctag) || ctag == "br" {
                        continue;
                    }
                    if let Some(c) = self.first_visible_char(*cid) {
                        return Some(c);
                    }
                }
            }
        }
        None
    }

    pub fn extract_pre_text(&self, id: NodeId) -> String {
        let mut parts: Vec<String> = Vec::new();
        self.walk_pre(id, &mut parts);
        let text = parts.concat().replace("\r\n", "\n").replace('\r', "\n");
        let lines: Vec<&str> = text.split('\n').collect();
        let lo = lines
            .iter()
            .position(|l| !l.trim().is_empty())
            .unwrap_or(lines.len());
        let hi = lines
            .iter()
            .rposition(|l| !l.trim().is_empty())
            .map(|p| p + 1)
            .unwrap_or(lo);
        lines[lo..hi].join("\n")
    }

    fn walk_pre(&self, id: NodeId, parts: &mut Vec<String>) {
        for ch in &self.nodes[id].children {
            match ch {
                Child::Text(t) => parts.push(t.clone()),
                Child::Element(cid) => {
                    let ctag = self.nodes[*cid].tag.as_str();
                    if is_non_visible_tag(ctag) {
                        continue;
                    }
                    if ctag == "br" {
                        parts.push("\n".to_owned());
                        continue;
                    }
                    let is_line_block = matches!(ctag, "div" | "p" | "li" | "tr");
                    let before_len = parts.len();
                    self.walk_pre(*cid, parts);
                    if is_line_block
                        && parts.len() > before_len
                        && !parts.last().is_some_and(|s| s.ends_with('\n'))
                    {
                        parts.push("\n".to_owned());
                    }
                }
            }
        }
    }

    pub fn direct_table_rows(&self, table: NodeId) -> Vec<NodeId> {
        let mut rows = Vec::new();
        self.walk_table_rows(table, &mut rows);
        rows
    }

    fn walk_table_rows(&self, cur: NodeId, rows: &mut Vec<NodeId>) {
        for ch in &self.nodes[cur].children {
            if let Child::Element(cid) = *ch {
                match self.nodes[cid].tag.as_str() {
                    "table" => {}
                    "tr" => rows.push(cid),
                    "thead" | "tbody" | "tfoot" => self.walk_table_rows(cid, rows),
                    _ => {}
                }
            }
        }
    }

    pub fn direct_row_cells(&self, row: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        for ch in &self.nodes[row].children {
            if let Child::Element(cid) = *ch
                && matches!(self.nodes[cid].tag.as_str(), "th" | "td")
            {
                out.push(cid);
            }
        }
        out
    }

    pub fn has_table_semantics(&self, table: NodeId) -> bool {
        if self.nodes[table].attr("role").is_some_and(|r| {
            matches!(
                r.to_ascii_lowercase().as_str(),
                "table" | "grid" | "treegrid"
            )
        }) {
            return true;
        }
        self.find(table, "th").is_some()
            || self.find(table, "caption").is_some()
            || self.find(table, "thead").is_some()
    }

    fn cell_is_bold_only(&self, cell: NodeId) -> bool {
        let full = self.spaced_text(cell);
        if full.is_empty() {
            return false;
        }
        for cid in self.descendants(cell, true) {
            if matches!(self.nodes[cid].tag.as_str(), "b" | "strong")
                && self.spaced_text(cid) == full
            {
                return true;
            }
        }
        false
    }

    fn format_table_readable(&self, table: NodeId) -> String {
        let rows = self.direct_table_rows(table);
        if rows.is_empty() {
            return self.spaced_text(table);
        }
        let cell_rows: Vec<Vec<NodeId>> = rows
            .iter()
            .map(|&r| self.direct_row_cells(r))
            .filter(|r| !r.is_empty())
            .collect();
        if cell_rows.is_empty() {
            return self.spaced_text(table);
        }
        let caption_text = self.nodes[table]
            .children
            .iter()
            .find_map(|ch| {
                if let Child::Element(cid) = *ch
                    && self.nodes[cid].tag == "caption"
                {
                    Some(self.spaced_text(cid))
                } else {
                    None
                }
            })
            .unwrap_or_default();

        let first_cells = &cell_rows[0];
        let first_row = rows[0];
        let has_header = self.nodes[first_row]
            .parent
            .is_some_and(|p| self.nodes[p].tag == "thead")
            || first_cells.iter().any(|&c| self.nodes[c].tag == "th")
            || (first_cells.len() >= 2 && first_cells.iter().all(|&c| self.cell_is_bold_only(c)));
        let width = first_cells.len();
        let uniform_simple = has_header
            && cell_rows.len() >= 2
            && (2..=16).contains(&width)
            && cell_rows.iter().all(|r| {
                r.len() == width
                    && r.iter().all(|&c| {
                        self.nodes[c].attr("colspan").unwrap_or("1") == "1"
                            && self.nodes[c].attr("rowspan").unwrap_or("1") == "1"
                    })
            });

        if uniform_simple {
            let matrix: Vec<Vec<String>> = cell_rows
                .iter()
                .map(|r| r.iter().map(|&c| self.spaced_text(c)).collect())
                .collect();
            if matrix[0][1..].iter().all(|s| !s.is_empty())
                && matrix[1..].iter().all(|r| r.iter().all(|s| !s.is_empty()))
            {
                let headers = &matrix[0];
                let mut lines = Vec::new();
                for r in &matrix[1..] {
                    lines.push(format!("- {}", r[0]));
                    for idx in 1..width {
                        lines.push(format!("  - {}: {}", headers[idx], r[idx]));
                    }
                }
                let body = lines.join("\n");
                return if !caption_text.is_empty() {
                    format!("{caption_text}\n\n{body}")
                } else {
                    body
                };
            }
        }

        let mut row_lines = Vec::new();
        for r in &cell_rows {
            let vals: Vec<String> = r
                .iter()
                .map(|&c| self.spaced_text(c))
                .filter(|s| !s.is_empty())
                .collect();
            if !vals.is_empty() {
                row_lines.push(vals.join(" | "));
            }
        }
        let body = row_lines.join("\n");
        if !caption_text.is_empty() && !body.is_empty() {
            format!("{caption_text}\n\n{body}")
        } else if !caption_text.is_empty() {
            caption_text
        } else {
            body
        }
    }
}

fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out
}

fn join_spaced_chunks(chunks: &[&str]) -> String {
    let mut out: Vec<String> = Vec::new();
    for &raw in chunks {
        if raw.is_empty() {
            continue;
        }
        let mut collapsed = collapse_spaces(raw);
        if collapsed.is_empty() {
            continue;
        }
        if out.is_empty() {
            let stripped = collapsed.trim_start();
            if !stripped.is_empty() {
                out.push(stripped.to_owned());
            }
            continue;
        }
        let prev = out.last().unwrap();
        if prev.ends_with(' ') || collapsed.starts_with(' ') {
            if prev.ends_with(' ') && collapsed.starts_with(' ') {
                collapsed.remove(0);
            }
            if !collapsed.is_empty() {
                out.push(collapsed);
            }
        } else {
            let first_ch = collapsed.chars().next().unwrap();
            let last_ch = prev.chars().next_back().unwrap();
            if !needs_inline_space(last_ch, first_ch) {
                out.push(collapsed);
            } else {
                out.push(" ".to_owned());
                out.push(collapsed);
            }
        }
    }
    out.concat().trim().to_owned()
}

fn append_inline(parts: &mut Vec<String>, value: &str, after_element: bool) {
    let mut collapsed = collapse_spaces(value);
    if collapsed.is_empty() {
        return;
    }
    if parts.is_empty() {
        let stripped = collapsed.trim_start();
        if !stripped.is_empty() {
            parts.push(stripped.to_owned());
        }
        return;
    }
    let prev = parts.last().unwrap();
    if prev.ends_with('\n') || prev.ends_with(' ') {
        if collapsed.starts_with(' ') {
            collapsed.remove(0);
        }
        if !collapsed.is_empty() {
            parts.push(collapsed);
        }
        return;
    }
    if collapsed.starts_with(' ') {
        parts.push(collapsed);
        return;
    }
    if after_element
        && let (Some(last_ch), Some(first_ch)) =
            (prev.chars().next_back(), collapsed.chars().next())
        && needs_inline_space(last_ch, first_ch)
    {
        parts.push(" ".to_owned());
    }
    parts.push(collapsed);
}

fn clean_newlines(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut newline_run = 0usize;
    for line in s.split('\n') {
        let trimmed = line.trim_matches(|c| c == ' ' || c == '\t');
        if trimmed.is_empty() {
            if !out.is_empty() {
                newline_run += 1;
            }
        } else {
            if !out.is_empty() {
                let n = (newline_run + 1).min(2);
                for _ in 0..n {
                    out.push('\n');
                }
            }
            out.push_str(trimmed);
            newline_run = 0;
        }
    }
    out.trim().to_owned()
}

fn compute_element_context(
    tag: &str,
    attrs: &HashMap<String, String>,
    parent_ctx: NodeContext,
    class_cache: &mut HashMap<(String, bool), (u32, u16, bool)>,
) -> NodeContext {
    let role = attrs
        .get("role")
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let in_nav = parent_ctx.in_nav || tag == "nav" || role == "navigation";
    let in_footer = parent_ctx.in_footer || tag == "footer" || role == "contentinfo";
    let in_aside = parent_ctx.in_aside || tag == "aside" || role == "complementary";
    let in_header = parent_ctx.in_header || tag == "header" || role == "banner";
    let in_main = parent_ctx.in_main || tag == "main" || role == "main";
    let in_article = parent_ctx.in_article || tag == "article" || role == "article";
    let in_form = parent_ctx.in_form || tag == "form" || role == "search";
    let in_code = parent_ctx.in_code || is_code_tag(tag);
    let in_button = parent_ctx.in_button || tag == "button" || role == "button";

    let cls = attrs.get("class").map(String::as_str).unwrap_or("");
    let (class_chrome, class_ext, class_sr) =
        if !cls.is_empty() && !matches!(tag, "#document" | "html" | "body") {
            let key = (cls.to_owned(), in_code);
            if let Some(&cached) = class_cache.get(&key) {
                cached
            } else {
                let sr = SR_ONLY_CLASS_RE.is_match(cls);
                let norm = normalize_tokens(cls);
                let val = if norm.is_empty() {
                    (0u32, 0u16, sr)
                } else {
                    (
                        extract_chrome_flags(&norm, in_code),
                        extract_extraction_flags(&norm),
                        sr,
                    )
                };
                class_cache.insert(key, val);
                val
            }
        } else if !cls.is_empty() {
            (0u32, 0u16, SR_ONLY_CLASS_RE.is_match(cls))
        } else {
            (0u32, 0u16, false)
        };

    let is_sr_only = parent_ctx.is_sr_only || class_sr;
    let is_hidden = parent_ctx.is_hidden
        || attrs.contains_key("hidden")
        || attrs
            .get("aria-hidden")
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("true"))
        || attrs
            .get("style")
            .is_some_and(|style| HIDDEN_STYLE_RE.is_match(style));

    let mut chrome_flags = parent_ctx.chrome_flags;
    let mut ext_flags = parent_ctx.ext_flags;
    if !matches!(tag, "#document" | "html" | "body") {
        chrome_flags |= class_chrome;
        ext_flags |= class_ext;
        let raw_id = attrs.get("id").map(String::as_str).unwrap_or("");
        let testid = attrs.get("data-testid").map(String::as_str).unwrap_or("");
        if !raw_id.is_empty() || !role.is_empty() || !testid.is_empty() {
            let mut parts = Vec::new();
            if !raw_id.is_empty() && should_use_id_for_chrome(tag, raw_id) {
                parts.push(raw_id);
            }
            if !role.is_empty() {
                parts.push(role.as_str());
            }
            if !testid.is_empty() {
                parts.push(testid);
            }
            if !parts.is_empty() {
                let nc = normalize_tokens(&parts.join(" "));
                if !nc.is_empty() {
                    chrome_flags |= extract_chrome_flags(&nc, in_code);
                }
            }
        }
        let itemprop = attrs.get("itemprop").map(String::as_str).unwrap_or("");
        let rel = attrs.get("rel").map(String::as_str).unwrap_or("");
        let aria = attrs.get("aria-label").map(String::as_str).unwrap_or("");
        if !raw_id.is_empty()
            || !itemprop.is_empty()
            || !rel.is_empty()
            || !testid.is_empty()
            || !aria.is_empty()
        {
            let mut parts = Vec::new();
            if !raw_id.is_empty() && !is_heading_tag(tag) && tag != "article" {
                parts.push(raw_id);
            }
            if !itemprop.is_empty() {
                parts.push(itemprop);
            }
            if !rel.is_empty() {
                parts.push(rel);
            }
            if !testid.is_empty() {
                parts.push(testid);
            }
            if !aria.is_empty() {
                parts.push(aria);
            }
            if !parts.is_empty() {
                let ne = normalize_tokens(&parts.join(" "));
                if !ne.is_empty() {
                    ext_flags |= extract_extraction_flags(&ne);
                }
            }
        }
    }
    if tag == "time" {
        ext_flags |= EXT_TIME;
    }

    NodeContext {
        in_nav,
        in_footer,
        in_aside,
        in_header,
        in_main,
        in_article,
        in_form,
        in_code,
        in_button,
        is_hidden,
        is_sr_only,
        chrome_flags,
        ext_flags,
    }
}

struct TreeBuilderState {
    nodes: Vec<DomNode>,
    index: HashMap<String, Vec<NodeId>>,
    stack: Vec<NodeId>,
    class_cache: HashMap<(String, bool), (u32, u16, bool)>,
    vis_hidden: Vec<NodeId>,
}

impl TreeBuilderState {
    fn new() -> Self {
        let root = DomNode {
            tag: "#document".to_owned(),
            attrs: HashMap::new(),
            children: Vec::new(),
            parent: None,
            depth: 0,
            node_id: 0,
            stop: 0,
            context: NodeContext::default(),
            is_raw_text: false,
            revealed: false,
            prose_layout: false,
            auxiliary: None,
        };
        Self {
            nodes: vec![root],
            index: HashMap::new(),
            stack: vec![0],
            class_cache: HashMap::new(),
            vis_hidden: Vec::new(),
        }
    }

    fn close_tag_in_scope(
        &mut self,
        is_target: impl Fn(&str) -> bool,
        is_barrier: impl Fn(&str) -> bool,
    ) {
        for i in (1..self.stack.len()).rev() {
            let t = self.nodes[self.stack[i]].tag.as_str();
            if is_target(t) {
                self.stack.truncate(i);
                return;
            }
            if is_barrier(t) {
                return;
            }
        }
    }

    fn on_open_tag(&mut self, tag: &str, attrs: HashMap<String, String>) -> TokenSinkResult<()> {
        if let Some(&top) = self.stack.last()
            && self.nodes[top].tag == "head"
            && (is_block_tag(tag) || matches!(tag, "a" | "img" | "br" | "center"))
        {
            self.stack.pop();
        }
        if is_p_closing_tag(tag) {
            self.close_tag_in_scope(|t| t == "p", is_p_scope_barrier);
        }
        match tag {
            "li" => self.close_tag_in_scope(|t| t == "li", is_li_scope_barrier),
            "dt" | "dd" => {
                self.close_tag_in_scope(|t| matches!(t, "dt" | "dd"), is_dl_scope_barrier)
            }
            "tr" => self.close_tag_in_scope(|t| t == "tr", is_tr_scope_barrier),
            "td" | "th" => {
                self.close_tag_in_scope(|t| matches!(t, "td" | "th"), is_cell_scope_barrier)
            }
            "thead" | "tbody" | "tfoot" => self.close_tag_in_scope(
                |t| matches!(t, "thead" | "tbody" | "tfoot"),
                is_tsection_scope_barrier,
            ),
            "option" => self.close_tag_in_scope(|t| t == "option", is_option_scope_barrier),
            "optgroup" => self.close_tag_in_scope(
                |t| matches!(t, "option" | "optgroup"),
                is_optgroup_scope_barrier,
            ),
            "body" => {
                self.close_tag_in_scope(|t| t == "head", |t| matches!(t, "#document" | "html"))
            }
            _ => {}
        }

        let parent_id = *self.stack.last().unwrap();
        let parent_ctx = self.nodes[parent_id].context;
        let parent_depth = self.nodes[parent_id].depth;
        let ctx = compute_element_context(tag, &attrs, parent_ctx, &mut self.class_cache);
        let node_id = self.nodes.len();

        let is_vis_hidden = !parent_ctx.is_hidden
            && ctx.is_hidden
            && !attrs.contains_key("hidden")
            && !attrs
                .get("aria-hidden")
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("true"))
            && attrs
                .get("style")
                .is_some_and(|s| VISIBILITY_HIDDEN_RE.is_match(s) && !DISPLAY_NONE_RE.is_match(s))
            && !attrs.get("role").is_some_and(|r| {
                matches!(
                    r.trim().to_ascii_lowercase().as_str(),
                    "tabpanel" | "dialog" | "menu" | "tooltip"
                )
            });

        let node = DomNode {
            tag: tag.to_owned(),
            attrs,
            children: Vec::new(),
            parent: Some(parent_id),
            depth: parent_depth + 1,
            node_id,
            stop: node_id,
            context: ctx,
            is_raw_text: is_raw_text_tag(tag),
            revealed: false,
            prose_layout: false,
            auxiliary: None,
        };
        self.nodes.push(node);
        if is_vis_hidden {
            self.vis_hidden.push(node_id);
        }
        self.nodes[parent_id].children.push(Child::Element(node_id));
        if is_index_tag(tag) {
            self.index.entry(tag.to_owned()).or_default().push(node_id);
        }
        if !is_void_element(tag) {
            self.stack.push(node_id);
        }

        match tag {
            "script" => TokenSinkResult::RawData(RawKind::ScriptData),
            "style" | "xmp" | "iframe" | "noembed" | "noframes" => {
                TokenSinkResult::RawData(RawKind::Rawtext)
            }
            "textarea" | "title" => TokenSinkResult::RawData(RawKind::Rcdata),
            _ => TokenSinkResult::Continue,
        }
    }

    fn on_text(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        let parent_id = *self.stack.last().unwrap();
        let kids = &mut self.nodes[parent_id].children;
        if let Some(Child::Text(last)) = kids.last_mut() {
            last.push_str(data);
        } else {
            kids.push(Child::Text(data.to_owned()));
        }
    }

    fn on_close_tag(&mut self, tag: &str) {
        if is_void_element(tag) || matches!(tag, "body" | "html") {
            return;
        }
        let is_root_or_table = is_endtag_barrier(tag) || is_table_structure_tag(tag);
        for i in (1..self.stack.len()).rev() {
            let cur_tag = self.nodes[self.stack[i]].tag.as_str();
            if cur_tag == tag {
                self.stack.truncate(i);
                return;
            }
            if !is_root_or_table && is_endtag_barrier(cur_tag) {
                return;
            }
            if matches!(cur_tag, "html" | "body") && !matches!(tag, "html" | "body") {
                return;
            }
        }
    }
}

struct HtmlSink {
    state: RefCell<TreeBuilderState>,
}

impl TokenSink for HtmlSink {
    type Handle = ();

    fn process_token(&self, token: Token, _line_number: u64) -> TokenSinkResult<()> {
        let mut st = self.state.borrow_mut();
        match token {
            Token::TagToken(Tag {
                kind: TagKind::StartTag,
                name,
                attrs,
                ..
            }) => {
                let tag = name.as_ref().to_ascii_lowercase();
                let mut map = HashMap::with_capacity(attrs.len());
                for a in attrs {
                    let k = a.name.local.as_ref().to_ascii_lowercase();
                    map.entry(k).or_insert_with(|| a.value.to_string());
                }
                st.on_open_tag(&tag, map)
            }
            Token::TagToken(Tag {
                kind: TagKind::EndTag,
                name,
                ..
            }) => {
                let tag = name.as_ref().to_ascii_lowercase();
                st.on_close_tag(&tag);
                TokenSinkResult::Continue
            }
            Token::CharacterTokens(s) => {
                st.on_text(s.as_ref());
                TokenSinkResult::Continue
            }
            _ => TokenSinkResult::Continue,
        }
    }
}

fn has_own_hiding(node: &DomNode) -> bool {
    if node.attrs.contains_key("hidden") {
        return true;
    }
    if node
        .attrs
        .get("aria-hidden")
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("true"))
    {
        return true;
    }
    if node
        .attrs
        .get("style")
        .is_some_and(|s| HIDDEN_STYLE_RE.is_match(s))
    {
        return true;
    }
    false
}

fn visible_text_length(tree: &DomTree, id: NodeId) -> usize {
    let mut total = 0usize;
    for ch in &tree.nodes[id].children {
        match ch {
            Child::Text(t) => {
                let s = t.trim();
                if !s.is_empty() {
                    total += s.chars().count();
                }
            }
            Child::Element(cid) => {
                let cnode = &tree.nodes[*cid];
                if !is_non_visible_tag(&cnode.tag) && !cnode.context.is_hidden {
                    total += visible_text_length(tree, *cid);
                }
            }
        }
    }
    total
}

fn reveal_anti_fouc(tree: &mut DomTree, vis_hidden: &[NodeId]) {
    let mut best: Option<NodeId> = None;
    let mut best_len = 0usize;
    for &nid in vis_hidden {
        if tree.nodes[nid].context.is_sr_only
            || (tree.find(nid, "p").is_none() && tree.find(nid, "section").is_none())
        {
            continue;
        }
        let len = tree.readable_text(nid, false).chars().count();
        if len > best_len {
            best_len = len;
            best = Some(nid);
        }
    }
    let Some(best_id) = best else { return };
    if best_len < 200 {
        return;
    }
    let scope = tree.find(0, "body").unwrap_or(0);
    let visible_len = visible_text_length(tree, scope);
    if visible_len * 4 >= best_len {
        return;
    }
    tree.nodes[best_id].revealed = true;
    fn unhide(tree: &mut DomTree, nid: NodeId, is_root: bool) {
        if !is_root && has_own_hiding(&tree.nodes[nid]) {
            return;
        }
        tree.nodes[nid].context.is_hidden = false;
        let child_ids: Vec<NodeId> = tree.nodes[nid]
            .children
            .iter()
            .filter_map(|c| match *c {
                Child::Element(cid) => Some(cid),
                Child::Text(_) => None,
            })
            .collect();
        for cid in child_ids {
            unhide(tree, cid, false);
        }
    }
    unhide(tree, best_id, true);
}

/// Parses HTML into an arena-backed `DomTree` with dense 1-based preorder IDs,
/// `stop` ranges, soft `NodeContext`, and anti-FOUC visibility reveal.
pub fn parse_html(html: &str) -> DomTree {
    let sink = HtmlSink {
        state: RefCell::new(TreeBuilderState::new()),
    };
    let tok = Tokenizer::new(sink, TokenizerOpts::default());
    let buf = BufferQueue::default();
    buf.push_back(StrTendril::from(html));
    let _ = tok.feed(&buf);
    tok.end();

    let state = tok.sink.state.into_inner();
    let mut tree = DomTree {
        nodes: state.nodes,
        index: state.index,
    };
    for i in (1..tree.nodes.len()).rev() {
        let stop = tree.nodes[i].stop;
        if let Some(pid) = tree.nodes[i].parent
            && stop > tree.nodes[pid].stop
        {
            tree.nodes[pid].stop = stop;
        }
    }
    if !state.vis_hidden.is_empty() {
        reveal_anti_fouc(&mut tree, &state.vis_hidden);
    }
    tree
}

#[derive(Clone, Debug)]
pub struct Dateline {
    pub text: String,
    pub element: NodeId,
}

#[derive(Clone, Debug)]
pub enum BlockItem {
    Element(NodeId),
    Text(String),
}

#[derive(Clone, Debug)]
pub struct AtomicBlock {
    pub block_id: usize,
    pub element: NodeId,
    pub nodes: Vec<BlockItem>,
    pub tag: String,
    pub text: String,
    pub word_count: usize,
    pub char_count: usize,
    pub link_count: usize,
    pub link_word_count: usize,
    pub context: NodeContext,
    pub bio: bool,
    pub dom_depth: usize,
    pub is_hidden: bool,
    pub unique: bool,
}

fn collect_ancestor_info(
    tree: &DomTree,
    nid: NodeId,
    cache: &mut HashMap<NodeId, (bool, bool)>,
) -> (bool, bool) {
    if let Some(&v) = cache.get(&nid) {
        return v;
    }
    let mut in_link = false;
    let mut bio = false;
    let mut cur = Some(nid);
    while let Some(el) = cur {
        let node = &tree.nodes[el];
        if matches!(node.tag.as_str(), "body" | "html" | "#document") {
            break;
        }
        if let Some(&(cl, cb)) = cache.get(&el) {
            in_link |= cl;
            bio |= cb;
            break;
        }
        in_link |= node.tag == "a";
        if !bio && let Some(cls) = node.attr("class") {
            bio = BIO_RE.is_match(cls);
        }
        cur = node.parent;
    }
    cache.insert(nid, (in_link, bio));
    (in_link, bio)
}

fn count_links_in_items(
    tree: &DomTree,
    items: &[BlockItem],
    in_link_ancestor: bool,
    total_words: usize,
) -> (usize, usize) {
    let mut link_count = 0usize;
    let mut link_word_count = 0usize;

    fn walk(
        tree: &DomTree,
        nid: NodeId,
        inside_a: bool,
        link_count: &mut usize,
        link_word_count: &mut usize,
    ) {
        let node = &tree.nodes[nid];
        if is_non_visible_tag(&node.tag) {
            return;
        }
        if node.tag == "a" {
            *link_count += 1;
            if !inside_a {
                let t = tree.spaced_text(nid);
                if !t.is_empty() {
                    *link_word_count += word_count(&t);
                }
            }
            for ch in &node.children {
                if let Child::Element(cid) = *ch {
                    walk(tree, cid, true, link_count, link_word_count);
                }
            }
            return;
        }
        for ch in &node.children {
            if let Child::Element(cid) = *ch {
                walk(tree, cid, inside_a, link_count, link_word_count);
            }
        }
    }

    for item in items {
        if let BlockItem::Element(cid) = *item {
            walk(
                tree,
                cid,
                in_link_ancestor,
                &mut link_count,
                &mut link_word_count,
            );
        }
    }
    if in_link_ancestor {
        link_count = link_count.max(1);
        link_word_count = total_words;
    } else if link_word_count > total_words {
        link_word_count = total_words;
    }
    (link_count, link_word_count)
}

fn effective_block_context(tree: &DomTree, primary: NodeId, items: &[BlockItem]) -> NodeContext {
    let base_ctx = tree.nodes[primary].context;
    let mut leaves: Vec<NodeContext> = Vec::new();

    fn collect(tree: &DomTree, nid: NodeId, leaves: &mut Vec<NodeContext>) {
        let node = &tree.nodes[nid];
        for ch in &node.children {
            match ch {
                Child::Text(t) => {
                    if !t.trim().is_empty() {
                        leaves.push(node.context);
                    }
                }
                Child::Element(cid) => {
                    if !is_non_visible_tag(&tree.nodes[*cid].tag) {
                        collect(tree, *cid, leaves);
                    }
                }
            }
        }
    }

    for item in items {
        match item {
            BlockItem::Text(t) => {
                if !t.trim().is_empty() {
                    leaves.push(base_ctx);
                }
            }
            BlockItem::Element(cid) => {
                if !is_non_visible_tag(&tree.nodes[*cid].tag) {
                    collect(tree, *cid, &mut leaves);
                }
            }
        }
    }

    if leaves.is_empty() {
        return base_ctx;
    }
    let first = leaves[0];
    if leaves.len() == 1 || leaves.iter().all(|&c| c == first) {
        return first;
    }
    let mut chrome = first.chrome_flags;
    let mut ext = first.ext_flags;
    for c in &leaves[1..] {
        chrome &= c.chrome_flags;
        ext &= c.ext_flags;
    }
    NodeContext {
        in_nav: leaves.iter().all(|c| c.in_nav),
        in_footer: leaves.iter().all(|c| c.in_footer),
        in_aside: leaves.iter().all(|c| c.in_aside),
        in_header: leaves.iter().all(|c| c.in_header),
        in_main: leaves.iter().all(|c| c.in_main),
        in_article: leaves.iter().all(|c| c.in_article),
        in_form: leaves.iter().all(|c| c.in_form),
        in_code: leaves.iter().all(|c| c.in_code),
        in_button: leaves.iter().all(|c| c.in_button),
        is_hidden: leaves.iter().all(|c| c.is_hidden),
        is_sr_only: leaves.iter().all(|c| c.is_sr_only),
        chrome_flags: chrome,
        ext_flags: ext,
    }
}

fn format_inline_run(tree: &DomTree, items: &[BlockItem]) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut prev_was_element = false;
    for item in items {
        match item {
            BlockItem::Text(t) => {
                if t.trim().is_empty() {
                    if let Some(last) = parts.last()
                        && !last.ends_with(' ')
                        && !last.ends_with('\n')
                    {
                        parts.push(" ".to_owned());
                    }
                    prev_was_element = false;
                    continue;
                }
                append_inline(&mut parts, t, false);
                prev_was_element = false;
            }
            BlockItem::Element(cid) => {
                let ctag = tree.nodes[*cid].tag.as_str();
                if is_non_visible_tag(ctag) {
                    continue;
                }
                if ctag == "br" {
                    parts.push("\n".to_owned());
                    prev_was_element = false;
                    continue;
                }
                let sub = tree.readable_text(*cid, false);
                if sub.is_empty() {
                    continue;
                }
                if prev_was_element
                    && let Some(prev) = parts.last()
                    && !prev.ends_with(' ')
                    && !prev.ends_with('\n')
                    && let (Some(last_ch), Some(first_ch)) =
                        (prev.chars().next_back(), sub.chars().next())
                    && needs_inline_space(last_ch, first_ch)
                {
                    parts.push(" ".to_owned());
                }
                parts.push(sub);
                prev_was_element = true;
            }
        }
    }
    clean_newlines(&parts.concat())
}

fn prose_column(tree: &DomTree, table: NodeId) -> Option<NodeId> {
    let mut parent: Option<NodeId> = None;
    let mut column: Option<NodeId> = None;
    let mut count = 0usize;
    let mut chars = 0usize;
    for nid in tree.iter_elements(table, true) {
        let n = &tree.nodes[nid];
        if matches!(n.tag.as_str(), "th" | "thead" | "caption")
            || (n.tag == "table"
                && n.attr("role").is_some_and(|r| {
                    matches!(
                        r.to_ascii_lowercase().as_str(),
                        "table" | "grid" | "treegrid"
                    )
                }))
        {
            return None;
        }
        if n.tag != "p" || n.context.is_hidden {
            continue;
        }
        let length = tree.readable_text(nid, false).chars().count();
        if n.parent != parent || (length == 0 && tree.find(nid, "img").is_some()) {
            count = 0;
            chars = 0;
        }
        parent = n.parent;
        if length == 0 {
            continue;
        }
        count += 1;
        chars += length;
        if count >= 3 && chars >= 300 {
            if column.is_some() && column != parent {
                return None;
            }
            column = parent;
        }
    }
    column
}

/// Losslessly partitions the DOM body into `AtomicBlock`s, unwrapping layout tables
/// while keeping semantic data grids atomic.
pub fn extract_blocks(tree: &mut DomTree, datelines: &mut Vec<Dateline>) -> Vec<AtomicBlock> {
    let mut bodies = Vec::new();
    for el in tree.find_all(0, "body") {
        if !tree
            .ancestors(el)
            .into_iter()
            .any(|a| tree.nodes[a].tag == "body" || is_non_visible_tag(&tree.nodes[a].tag))
        {
            bodies.push(el);
        }
    }
    let roots = if bodies.is_empty() { vec![0] } else { bodies };

    let mut has_block_desc: HashSet<NodeId> = HashSet::new();
    let mut layout_tables: HashSet<NodeId> = HashSet::new();
    let mut prose_rows: HashSet<NodeId> = HashSet::new();
    let mut prose_layout_nodes: Vec<NodeId> = Vec::new();

    for &start in &roots {
        let mut post = Vec::new();
        let mut stack = vec![start];
        while let Some(cur) = stack.pop() {
            if cur != 0 && is_non_visible_tag(&tree.nodes[cur].tag) {
                continue;
            }
            post.push(cur);
            for ch in &tree.nodes[cur].children {
                if let Child::Element(cid) = *ch {
                    stack.push(cid);
                }
            }
        }
        let mut has_layout: HashSet<NodeId> = HashSet::new();
        for &cur in post.iter().rev() {
            let mut cb = false;
            let mut cl = false;
            for ch in &tree.nodes[cur].children {
                let Child::Element(cid) = *ch else { continue };
                let ctag = tree.nodes[cid].tag.as_str();
                if is_non_visible_tag(ctag) {
                    continue;
                }
                if is_block_tag(ctag) || has_block_desc.contains(&cid) {
                    cb = true;
                }
                if is_layout_table_marker(ctag) || has_layout.contains(&cid) {
                    cl = true;
                }
            }
            if tree.nodes[cur].tag == "table"
                && tree.nodes[cur].children.iter().any(|c| {
                    if let Child::Element(cid) = *c {
                        matches!(tree.nodes[cid].tag.as_str(), "div" | "section" | "center")
                            && has_block_desc.contains(&cid)
                    } else {
                        false
                    }
                })
            {
                cl = true;
            }
            if tree.nodes[cur].tag == "table" && !cl {
                let rows = tree.direct_table_rows(cur);
                if rows.len() == 1 && !tree.has_table_semantics(cur) {
                    for cell in tree.direct_row_cells(rows[0]) {
                        let long_paras = tree
                            .readable_text(cell, true)
                            .split("\n\n")
                            .filter(|p| p.chars().count() >= 100)
                            .count();
                        if long_paras >= 3 {
                            prose_rows.insert(rows[0]);
                            cl = true;
                            break;
                        }
                    }
                }
                if !cl
                    && (tree.nodes[cur].attr("role") == Some("presentation")
                        || ((tree.find(cur, "textarea").is_some()
                            || ((rows.len() > 1 || tree.find(cur, "br").is_none())
                                && tree.find_all(cur, "table").len() > 1))
                            && !tree.has_table_semantics(cur)))
                {
                    cl = true;
                    prose_layout_nodes.push(cur);
                }
            }
            if cb {
                has_block_desc.insert(cur);
            }
            if cl {
                has_layout.insert(cur);
                if tree.nodes[cur].tag == "table" {
                    layout_tables.insert(cur);
                }
            }
        }
    }

    for nid in prose_layout_nodes {
        tree.nodes[nid].prose_layout = true;
    }

    let mut blocks: Vec<AtomicBlock> = Vec::new();
    let mut anc_cache: HashMap<NodeId, (bool, bool)> = HashMap::new();

    #[allow(clippy::too_many_arguments)]
    fn emit_element(
        tree: &DomTree,
        blocks: &mut Vec<AtomicBlock>,
        anc_cache: &mut HashMap<NodeId, (bool, bool)>,
        node: NodeId,
        items: Vec<BlockItem>,
        tag: String,
        clean: String,
    ) {
        if clean.is_empty() {
            return;
        }
        let words = word_count(&clean);
        let (in_link, bio) = collect_ancestor_info(tree, node, anc_cache);
        let (link_count, link_word_count) = count_links_in_items(tree, &items, in_link, words);
        let ctx = effective_block_context(tree, node, &items);
        let char_count = clean.chars().count();
        let dom_depth = tree.nodes[node].depth;
        blocks.push(AtomicBlock {
            block_id: blocks.len(),
            element: node,
            nodes: items,
            tag,
            text: clean,
            word_count: words,
            char_count,
            link_count,
            link_word_count,
            context: ctx,
            bio,
            dom_depth,
            is_hidden: ctx.is_hidden,
            unique: false,
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn flush_inline(
        tree: &DomTree,
        blocks: &mut Vec<AtomicBlock>,
        datelines: &mut Vec<Dateline>,
        anc_cache: &mut HashMap<NodeId, (bool, bool)>,
        container: NodeId,
        pending: &mut Vec<BlockItem>,
        prose: bool,
    ) {
        if pending.is_empty() {
            return;
        }
        let filtered: Vec<BlockItem> = pending
            .drain(..)
            .filter(|item| match item {
                BlockItem::Element(cid) => !is_non_visible_tag(&tree.nodes[*cid].tag),
                BlockItem::Text(_) => true,
            })
            .collect();
        let mut lo = 0;
        let mut hi = filtered.len();
        while lo < hi && matches!(&filtered[lo], BlockItem::Text(t) if t.trim().is_empty()) {
            lo += 1;
        }
        while hi > lo && matches!(&filtered[hi - 1], BlockItem::Text(t) if t.trim().is_empty()) {
            hi -= 1;
        }
        let trimmed: Vec<BlockItem> = filtered[lo..hi].to_vec();
        if trimmed.is_empty() {
            return;
        }
        let clean = format_inline_run(tree, &trimmed);
        if clean.is_empty() {
            return;
        }
        let primary = if trimmed.len() == 1
            && let BlockItem::Element(cid) = trimmed[0]
        {
            cid
        } else {
            container
        };
        if prose && MONTH_YEAR_RE.is_match(&clean) {
            datelines.push(Dateline {
                text: clean,
                element: primary,
            });
            return;
        }
        let tag = if prose { "p" } else { "#inline" }.to_owned();
        emit_element(tree, blocks, anc_cache, primary, trimmed, tag, clean);
    }

    #[allow(clippy::too_many_arguments)]
    fn walk(
        tree: &DomTree,
        has_block_desc: &HashSet<NodeId>,
        layout_tables: &HashSet<NodeId>,
        prose_rows: &HashSet<NodeId>,
        blocks: &mut Vec<AtomicBlock>,
        datelines: &mut Vec<Dateline>,
        anc_cache: &mut HashMap<NodeId, (bool, bool)>,
        nid: NodeId,
        mut prose: bool,
    ) {
        let tag = tree.nodes[nid].tag.as_str();
        if tag == "td"
            && let Some(p) = tree.nodes[nid].parent
            && prose_rows.contains(&p)
        {
            let words = word_count(&tree.spaced_text(nid));
            if words > 0
                && count_links_in_items(tree, &[BlockItem::Element(nid)], false, words).1 >= words
            {
                return;
            }
            prose = true;
        }
        if nid != 0 && is_non_visible_tag(tag) {
            return;
        }
        if is_atomic_stop_tag(tag) {
            let clean = tree.readable_text(nid, false);
            emit_element(
                tree,
                blocks,
                anc_cache,
                nid,
                vec![BlockItem::Element(nid)],
                tag.to_owned(),
                clean,
            );
            return;
        }
        if tag == "table" && !layout_tables.contains(&nid) {
            if prose
                && tree.find(nid, "a").is_some()
                && tree.find(nid, "img").is_some()
                && tree.direct_table_rows(nid).len() == 1
                && tree.spaced_text(nid).chars().count() < 100
            {
                return;
            }
            let clean = tree.readable_text(nid, false);
            emit_element(
                tree,
                blocks,
                anc_cache,
                nid,
                vec![BlockItem::Element(nid)],
                tag.to_owned(),
                clean,
            );
            return;
        }
        if !prose && is_block_tag(tag) && tag != "body" && !has_block_desc.contains(&nid) {
            let clean = tree.readable_text(nid, false);
            emit_element(
                tree,
                blocks,
                anc_cache,
                nid,
                vec![BlockItem::Element(nid)],
                tag.to_owned(),
                clean,
            );
            return;
        }

        let mut pending: Vec<BlockItem> = Vec::new();
        let mut br = false;
        for ch in &tree.nodes[nid].children {
            if prose {
                if br && matches!(ch, Child::Text(t) if t.trim().is_empty()) {
                    continue;
                }
                if let Child::Element(cid) = *ch
                    && tree.nodes[cid].tag == "br"
                    && br
                {
                    flush_inline(tree, blocks, datelines, anc_cache, nid, &mut pending, true);
                    br = false;
                    continue;
                }
                br = matches!(ch, Child::Element(cid) if tree.nodes[*cid].tag == "br");
            }
            match ch {
                Child::Text(t) => pending.push(BlockItem::Text(t.clone())),
                Child::Element(cid) => {
                    let ctag = tree.nodes[*cid].tag.as_str();
                    if is_non_visible_tag(ctag) {
                        continue;
                    }
                    if is_block_tag(ctag)
                        || has_block_desc.contains(cid)
                        || (prose && ctag == "font" && tree.find(*cid, "br").is_some())
                    {
                        flush_inline(tree, blocks, datelines, anc_cache, nid, &mut pending, prose);
                        walk(
                            tree,
                            has_block_desc,
                            layout_tables,
                            prose_rows,
                            blocks,
                            datelines,
                            anc_cache,
                            *cid,
                            prose,
                        );
                    } else {
                        pending.push(BlockItem::Element(*cid));
                    }
                }
            }
        }
        flush_inline(tree, blocks, datelines, anc_cache, nid, &mut pending, prose);
    }

    for &start in &roots {
        walk(
            tree,
            &has_block_desc,
            &layout_tables,
            &prose_rows,
            &mut blocks,
            datelines,
            &mut anc_cache,
            start,
            false,
        );
    }

    if blocks.iter().any(|b| b.tag == "table") {
        let total: usize = blocks.iter().map(|b| b.word_count).sum();
        if let Some(cand_idx) = blocks
            .iter()
            .position(|b| b.tag == "table" && b.word_count * 2 > total)
        {
            let cand = &blocks[cand_idx];
            let has_han = cand
                .text
                .chars()
                .any(|c| (0x3400..=0x9FFF).contains(&(c as u32)));
            if (cand.link_count > 0 || has_han) && cand.link_word_count * 2 < cand.word_count {
                let table_id = cand.element;
                if let Some(col_id) = prose_column(tree, table_id) {
                    let table_parent = tree.nodes[table_id].parent;
                    let mut n = Some(col_id);
                    while let Some(cur) = n {
                        if Some(cur) == table_parent {
                            break;
                        }
                        if tree.nodes[cur].tag == "table" {
                            layout_tables.insert(cur);
                        }
                        n = tree.nodes[cur].parent;
                    }
                    tree.nodes[table_id].prose_layout = true;
                    let tail: Vec<AtomicBlock> = blocks.drain(cand_idx..).collect();
                    walk(
                        tree,
                        &has_block_desc,
                        &layout_tables,
                        &prose_rows,
                        &mut blocks,
                        datelines,
                        &mut anc_cache,
                        table_id,
                        false,
                    );
                    for mut b in tail.into_iter().skip(1) {
                        b.block_id = blocks.len();
                        blocks.push(b);
                    }
                }
            }
        }
    }

    blocks
}
