//! Structured page metadata extraction (`<title>`, OG, Twitter cards, `<meta>`,
//! JSON-LD with `@graph`/`@id` resolution, site-name stripping, and metadata refinement).
//!
//! Ported from Webxtract v0.0.7 (`src/metadata.js` & `research/v10/metadata.js`, MIT License).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use html5ever::tendril::StrTendril;
use html5ever::tokenizer::{
    BufferQueue, Token, TokenSink, TokenSinkResult, Tokenizer, TokenizerOpts,
};
use regex::Regex;
use serde_json::{Map, Value};
use url::Url;

use crate::webxtract::dates::parse_date_string;
use crate::webxtract::html_tree::{AtomicBlock, Child, DomTree, NodeId};

#[derive(Clone, Debug)]
pub struct JsonLdAuthor {
    pub name: String,
    pub entity_type: &'static str, // "Person" | "Organization" | "Unknown"
    pub url: Option<String>,
}

#[derive(Clone, Debug)]
pub struct JsonLdArticle {
    pub types: Vec<String>,
    pub in_head: bool,
    pub is_article_type: bool,
    pub structured_body: Option<String>,
    pub headline: Option<String>,
    pub name: Option<String>,
    pub url: Option<String>,
    pub authors: Vec<JsonLdAuthor>,
    pub date_published: Option<String>,
    pub date_modified: Option<String>,
    pub date_created: Option<String>,
}

#[derive(Clone, Debug)]
pub struct MetaAuthor {
    pub source_key: String,
    pub value: String,
    pub is_url: bool,
    pub in_head: bool,
}

#[derive(Clone, Debug)]
pub struct MetaDate {
    pub source_key: String,
    pub raw_value: String,
    pub is_modified_only: bool,
    pub in_head: bool,
}

#[derive(Clone, Debug, Default)]
pub struct PageMetadata {
    pub page_title: Option<String>,
    pub page_title_stripped: Option<String>,
    pub og_title: Option<String>,
    pub twitter_title: Option<String>,
    pub og_site_name: Option<String>,
    pub og_type: Option<String>,
    pub canonical_url: Option<String>,
    pub og_url: Option<String>,
    pub jsonld_articles: Vec<JsonLdArticle>,
    pub meta_authors: Vec<MetaAuthor>,
    pub meta_dates: Vec<MetaDate>,
}

#[derive(Clone, Debug, Default)]
pub struct MetadataOverrides {
    pub author: Option<String>,
    pub site: Option<String>,
    pub published: Option<String>,
}

#[derive(Clone, Debug)]
pub struct AuthorScore {
    pub value: String,
    pub p: f64,
}

#[derive(Clone, Debug, Default)]
pub struct ExtractionMetadata {
    pub title: Option<String>,
    pub title_confidence: f64,
    pub authors: Vec<String>,
    pub author_confidences: Vec<f64>,
    pub byline_confidence: f64,
    pub published_at: Option<String>,
    pub published_at_raw: Option<String>,
    pub published_at_confidence: f64,
}

static URL_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:https?://|//|/)").unwrap());
static HTML_COMMENT_WRAP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)^\s*<!--\s*(.*?)\s*-->\s*$").unwrap());
static CDATA_WRAP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)^\s*<!\[CDATA\[\s*(.*?)\s*\]\]>\s*$").unwrap());
static TRAILING_COMMA_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r",\s*([}\]])").unwrap());
static TWITTER_LABEL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^twitter:label(\d+)$").unwrap());
static TWITTER_DATA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^twitter:data(\d+)$").unwrap());
static TWITTER_AUTHOR_LABEL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:written\s+by|authors?|by)\s*:?$").unwrap());
static STRONG_SEP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+(?:\||::|»|·|•)\s+").unwrap());
static DASH_SEP_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+(?:—|–|-)\s+").unwrap());
static ANY_SEP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+(?:\||::|»|·|•|—|–|-)\s+").unwrap());
static SITE_INDICATOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:blog|engineering|developers?|tech(?:nical|nology)?|talks?|labs?|news|journal|insights|docs|documentation|magazine|press|dev|io)\b|\.(?:com|dev|io|org|net|ai|co)\b").unwrap()
});
static NOT_SITE_SUBTITLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:part\s+\d+|chapter\s+\d+|episode\s+\d+|vol\.?\s*\d+|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|q[1-4]\s+\d{4}|20\d{2}|19\d{2}|overview|introduction|intro|summary|conclusion|faq|guide|tutorial|update|updates|release\s+notes?|a\s+deep\s+dive|deep\s+dive|an\s+introduction|what'?s\s+new)\b").unwrap()
});

fn is_article_type(t: &str) -> bool {
    matches!(
        t,
        "Article"
            | "BlogPosting"
            | "NewsArticle"
            | "TechArticle"
            | "SocialMediaPosting"
            | "ScholarlyArticle"
            | "Report"
            | "OpinionNewsArticle"
            | "AnalysisNewsArticle"
            | "AdvertiserContentArticle"
            | "SatiricalArticle"
            | "AskPublicNewsArticle"
            | "BackgroundNewsArticle"
            | "ReportageNewsArticle"
            | "ReviewNewsArticle"
            | "LiveBlogPosting"
            | "DiscussionForumPosting"
            | "Posting"
    )
}

fn is_webpage_type(t: &str) -> bool {
    matches!(t, "WebPage" | "ItemPage" | "CollectionPage")
}

fn is_org_type(t: &str) -> bool {
    matches!(
        t,
        "Organization"
            | "NewsMediaOrganization"
            | "Corporation"
            | "EducationalOrganization"
            | "GovernmentOrganization"
            | "LocalBusiness"
            | "Brand"
            | "NGO"
            | "PerformingGroup"
            | "Project"
    )
}

fn is_meta_author_key(k: &str) -> bool {
    matches!(
        k,
        "author"
            | "authors"
            | "article:author"
            | "dc.creator"
            | "dcterms.creator"
            | "parsely-author"
            | "sailthru.author"
            | "citation_author"
            | "creator"
    )
}

fn is_meta_published_date_key(k: &str) -> bool {
    matches!(
        k,
        "article:published_time"
            | "article:published"
            | "og:published_time"
            | "datepublished"
            | "publishdate"
            | "publish_date"
            | "pubdate"
            | "firstpublishedtime"
            | "dc.date"
            | "dc.date.issued"
            | "dcterms.created"
            | "dcterms.issued"
            | "datecreated"
            | "published_at"
            | "parsely-pub-date"
            | "sailthru.date"
            | "citation_publication_date"
            | "citation_online_date"
    )
}

fn is_meta_modified_date_key(k: &str) -> bool {
    matches!(
        k,
        "article:modified_time"
            | "article:modified"
            | "datemodified"
            | "og:updated_time"
            | "og:modified_time"
            | "last-modified"
            | "lastmodifiedtime"
            | "dcterms.modified"
            | "revised"
    )
}

fn is_brand_noise_word(w: &str) -> bool {
    matches!(
        w,
        "the" | "blog" | "engineering" | "tech" | "technical" | "official"
    )
}

/// Decodes HTML entities via `html5ever`'s full WHATWG entity table when `&` is present.
pub fn decode_html_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    struct TextSink(RefCell<String>);
    impl TokenSink for TextSink {
        type Handle = ();
        fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
            if let Token::CharacterTokens(t) = token {
                self.0.borrow_mut().push_str(t.as_ref());
            }
            TokenSinkResult::Continue
        }
    }
    let safe = s.replace('<', "&lt;");
    let sink = TextSink(RefCell::new(String::with_capacity(safe.len())));
    let tok = Tokenizer::new(sink, TokenizerOpts::default());
    let buf = BufferQueue::default();
    buf.push_back(StrTendril::from(safe.as_str()));
    let _ = tok.feed(&buf);
    tok.end();
    tok.sink.0.into_inner()
}

pub fn norm_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_text(val: &str) -> Option<String> {
    if val.is_empty() {
        return None;
    }
    let decoded = decode_html_entities(val);
    let s = norm_ws(&decoded);
    (!s.is_empty()).then_some(s)
}

fn norm_compare(val: &str) -> String {
    let mut out = String::with_capacity(val.len());
    let mut prev_space = true;
    for ch in val.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim_end().to_owned()
}

fn matches_site_name(seg: &str, site_name: &str) -> bool {
    let sn = norm_compare(seg);
    let sit = norm_compare(site_name);
    if sn.is_empty() || sit.is_empty() {
        return false;
    }
    if sn == sit {
        return true;
    }
    let sc = sn
        .split(' ')
        .filter(|w| !is_brand_noise_word(w))
        .collect::<Vec<_>>()
        .join(" ");
    let stc = sit
        .split(' ')
        .filter(|w| !is_brand_noise_word(w))
        .collect::<Vec<_>>()
        .join(" ");
    if !sc.is_empty() && sc == stc {
        return true;
    }
    if sn.split(' ').count() <= 5 {
        let sn_pad = format!(" {sn} ");
        let sit_pad = format!(" {sit} ");
        if sn_pad.contains(&sit_pad) || sit_pad.contains(&sn_pad) {
            return true;
        }
    }
    false
}

fn looks_like_brand_token(segment: &str) -> bool {
    let seg = segment.trim();
    if seg.is_empty() || seg.chars().count() > 35 || NOT_SITE_SUBTITLE_RE.is_match(seg) {
        return false;
    }
    if SITE_INDICATOR_RE.is_match(seg) {
        return true;
    }
    let words: Vec<&str> = seg.split_whitespace().collect();
    (1..=2).contains(&words.len())
        && words.iter().all(|w| {
            w.chars()
                .next()
                .is_some_and(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                && !w.ends_with('?')
                && !w.ends_with('.')
        })
}

fn is_han(c: char) -> bool {
    let u = c as u32;
    (0x4E00..=0x9FFF).contains(&u) || (0x3400..=0x4DBF).contains(&u)
}

fn split_cjk_underscore(s: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let bytes = s.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'_'
            && let (Some(prev), Some(next)) =
                (s[..idx].chars().next_back(), s[idx + 1..].chars().next())
            && is_han(prev)
            && is_han(next)
        {
            parts.push(&s[start..idx]);
            start = idx + 1;
        }
    }
    parts.push(&s[start..]);
    parts
}

pub fn strip_site_name(title: &str, site_name: Option<&str>) -> String {
    let cleaned = norm_ws(title);
    if cleaned.is_empty() {
        return cleaned;
    }

    if let Some(sn) = site_name {
        let sc = norm_ws(sn);
        if !sc.is_empty() {
            let matches: Vec<_> = ANY_SEP_RE.find_iter(&cleaned).collect();
            if !matches.is_empty() {
                let last = matches[matches.len() - 1];
                let left = cleaned[..last.start()].trim();
                let right = cleaned[last.end()..].trim();
                if !left.is_empty()
                    && !right.is_empty()
                    && matches_site_name(right, &sc)
                    && left.chars().count() >= 2
                {
                    return left.to_owned();
                }
                let first = matches[0];
                let prefix = cleaned[..first.start()].trim();
                let rest = cleaned[first.end()..].trim();
                if !prefix.is_empty()
                    && !rest.is_empty()
                    && matches_site_name(prefix, &sc)
                    && rest.chars().count() >= prefix.chars().count()
                    && rest.split_whitespace().count() >= 2
                {
                    return rest.to_owned();
                }
            }
        }
    }

    let strong_matches: Vec<_> = STRONG_SEP_RE.find_iter(&cleaned).collect();
    if !strong_matches.is_empty() {
        let last = strong_matches[strong_matches.len() - 1];
        let left = cleaned[..last.start()].trim();
        let right = cleaned[last.end()..].trim();
        if !left.is_empty()
            && !right.is_empty()
            && !NOT_SITE_SUBTITLE_RE.is_match(right)
            && right.chars().count() <= 45
            && right.split_whitespace().count() <= 5
            && (left.split_whitespace().count() >= 2 || left.chars().count() >= 12)
        {
            return left.to_owned();
        }
        let first = strong_matches[0];
        let prefix = cleaned[..first.start()].trim();
        let rest = cleaned[first.end()..].trim();
        if !prefix.is_empty()
            && !rest.is_empty()
            && !NOT_SITE_SUBTITLE_RE.is_match(prefix)
            && prefix.chars().count() <= 25
            && prefix.split_whitespace().count() <= 3
            && rest.split_whitespace().count() >= 4
            && !matches!(prefix.chars().last(), Some('?' | '!' | ':'))
            && (SITE_INDICATOR_RE.is_match(prefix)
                || prefix.chars().count() * 2 <= rest.chars().count())
        {
            return rest.to_owned();
        }
    }

    let dash_matches: Vec<_> = DASH_SEP_RE.find_iter(&cleaned).collect();
    if !dash_matches.is_empty() {
        let last = dash_matches[dash_matches.len() - 1];
        let left = cleaned[..last.start()].trim();
        let right = cleaned[last.end()..].trim();
        if !left.is_empty()
            && !right.is_empty()
            && left.split_whitespace().count() >= 3
            && looks_like_brand_token(right)
        {
            return left.to_owned();
        }
    }

    let cjk_parts = split_cjk_underscore(&cleaned);
    if cjk_parts.len() >= 2 {
        let first = cjk_parts[0].trim();
        if first.chars().count() >= 6
            && cjk_parts[1..].iter().all(|p| {
                let len = p.trim().chars().count();
                len > 0 && len <= 16
            })
        {
            return first.to_owned();
        }
    }

    cleaned
}

fn escape_raw_controls_in_json_strings(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_str = false;
    let mut esc = false;
    for ch in text.chars() {
        if in_str {
            if esc {
                out.push(ch);
                esc = false;
            } else if ch == '\\' {
                out.push(ch);
                esc = true;
            } else if ch == '"' {
                out.push(ch);
                in_str = false;
            } else if ch == '\n' {
                out.push_str("\\n");
            } else if ch == '\r' {
                out.push_str("\\r");
            } else if ch == '\t' {
                out.push_str("\\t");
            } else if (ch as u32) < 0x20 {
                out.push(' ');
            } else {
                out.push(ch);
            }
        } else {
            if ch == '"' {
                in_str = true;
            }
            out.push(ch);
        }
    }
    out
}

fn strip_control_chars(text: &str) -> String {
    text.chars()
        .map(|c| {
            let u = c as u32;
            if (u <= 0x08) || u == 0x0b || u == 0x0c || (0x0e..=0x1f).contains(&u) {
                ' '
            } else {
                c
            }
        })
        .collect()
}

fn parse_json_relaxed(raw: &str) -> Option<Value> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        return Some(v);
    }
    let escaped = escape_raw_controls_in_json_strings(text);
    if let Ok(v) = serde_json::from_str::<Value>(&escaped) {
        return Some(v);
    }
    let mut cleaned = text.to_owned();
    if let Some(c) = HTML_COMMENT_WRAP_RE.captures(&cleaned) {
        cleaned = c[1].to_owned();
    }
    if let Some(c) = CDATA_WRAP_RE.captures(&cleaned) {
        cleaned = c[1].to_owned();
    }
    let cleaned = escape_raw_controls_in_json_strings(&cleaned);
    let cleaned = strip_control_chars(&cleaned);
    let cleaned = TRAILING_COMMA_RE.replace_all(&cleaned, "$1").into_owned();
    if let Ok(v) = serde_json::from_str::<Value>(&cleaned) {
        return Some(v);
    }
    if cleaned.contains("&quot;") || cleaned.contains("&#34;") {
        let dec = escape_raw_controls_in_json_strings(&decode_html_entities(&cleaned));
        if let Ok(v) = serde_json::from_str::<Value>(&dec) {
            return Some(v);
        }
    }
    None
}

fn is_in_head(tree: &DomTree, nid: NodeId, body_id: Option<NodeId>) -> bool {
    for anc in tree.ancestors(nid) {
        let t = tree.nodes[anc].tag.as_str();
        if t == "head" {
            return true;
        }
        if t == "body" {
            return false;
        }
    }
    body_id.is_some_and(|bid| nid < bid)
}

fn normalize_types(raw: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_one = |s: &str| {
        let mut t = s.trim();
        if let Some(pos) = t.rfind('/') {
            t = &t[pos + 1..];
        }
        if !t.is_empty() && !out.iter().any(|x| x == t) {
            out.push(t.to_owned());
        }
    };
    match raw {
        Some(Value::String(s)) => push_one(s),
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Value::String(s) = item {
                    push_one(s);
                }
            }
        }
        _ => {}
    }
    out
}

fn is_empty_json_val(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Array(a)) => a.is_empty(),
        _ => false,
    }
}

fn index_ids(val: &Value, id_index: &mut HashMap<String, Map<String, Value>>, depth: usize) {
    if depth > 25 {
        return;
    }
    match val {
        Value::Array(arr) => {
            for item in arr {
                index_ids(item, id_index, depth + 1);
            }
        }
        Value::Object(map) => {
            if let Some(Value::String(raw_id)) = map.get("@id") {
                let k = raw_id.trim();
                if !k.is_empty() {
                    if let Some(ex) = id_index.get_mut(k) {
                        for (fk, fv) in map {
                            if !ex.contains_key(fk)
                                || (is_empty_json_val(ex.get(fk)) && !is_empty_json_val(Some(fv)))
                                || (fk == "@type" && !ex.contains_key("@type"))
                            {
                                ex.insert(fk.clone(), fv.clone());
                            }
                        }
                    } else {
                        id_index.insert(k.to_owned(), map.clone());
                    }
                }
            }
            for v in map.values() {
                if v.is_object() || v.is_array() {
                    index_ids(v, id_index, depth + 1);
                }
            }
        }
        _ => {}
    }
}

fn resolve_entity(
    obj: &Map<String, Value>,
    id_index: &HashMap<String, Map<String, Value>>,
) -> Map<String, Value> {
    let Some(Value::String(raw_id)) = obj.get("@id") else {
        return obj.clone();
    };
    let k = raw_id.trim();
    if k.is_empty() {
        return obj.clone();
    }
    let Some(target) = id_index.get(k) else {
        return obj.clone();
    };
    let mut merged = target.clone();
    for (fk, fv) in obj {
        if !is_empty_json_val(Some(fv)) || !merged.contains_key(fk) {
            merged.insert(fk.clone(), fv.clone());
        }
    }
    merged
}

fn extract_first_str(val: Option<&Value>) -> Option<String> {
    match val? {
        Value::String(s) => clean_text(s),
        Value::Array(arr) => arr.iter().find_map(|item| extract_first_str(Some(item))),
        Value::Object(map) => extract_first_str(
            map.get("@value")
                .or_else(|| map.get("name"))
                .or_else(|| map.get("text")),
        ),
        _ => None,
    }
}

fn extract_url_str(val: Option<&Value>) -> Option<String> {
    match val? {
        Value::String(s) => {
            let t = s.trim();
            (!t.is_empty()).then(|| t.to_owned())
        }
        Value::Array(arr) => arr.iter().find_map(|item| extract_url_str(Some(item))),
        Value::Object(map) => extract_url_str(map.get("url").or_else(|| map.get("@id"))),
        _ => None,
    }
}

fn extract_authors(
    raw: Option<&Value>,
    id_index: &HashMap<String, Map<String, Value>>,
    depth: usize,
) -> Vec<JsonLdAuthor> {
    if depth > 8 {
        return Vec::new();
    }
    let Some(val) = raw else { return Vec::new() };
    match val {
        Value::String(s) => clean_text(s)
            .map(|name| {
                vec![JsonLdAuthor {
                    name,
                    entity_type: "Unknown",
                    url: None,
                }]
            })
            .unwrap_or_default(),
        Value::Array(arr) => arr
            .iter()
            .flat_map(|item| extract_authors(Some(item), id_index, depth + 1))
            .collect(),
        Value::Object(map) => {
            let resolved = resolve_entity(map, id_index);
            let types = normalize_types(resolved.get("@type"));
            let entity_type = if types.iter().any(|t| t == "Person") {
                "Person"
            } else if types.iter().any(|t| is_org_type(t)) {
                "Organization"
            } else {
                "Unknown"
            };
            let mut url = extract_url_str(resolved.get("url"));
            if url.is_none()
                && let Some(Value::String(cid)) = resolved.get("@id")
            {
                let cid = cid.trim();
                if (cid.starts_with("http://") || cid.starts_with("https://")) && !cid.contains('#')
                {
                    url = Some(cid.to_owned());
                }
            }
            if let Some(Value::Array(raw_names)) = resolved.get("name") {
                return raw_names
                    .iter()
                    .filter_map(|item| {
                        extract_first_str(Some(item)).map(|name| JsonLdAuthor {
                            name,
                            entity_type,
                            url: url.clone(),
                        })
                    })
                    .collect();
            }
            let mut name = extract_first_str(resolved.get("name"));
            if name.is_none() {
                let gn = extract_first_str(resolved.get("givenName"));
                let fn_ = extract_first_str(resolved.get("familyName"));
                let parts: Vec<String> = [gn, fn_].into_iter().flatten().collect();
                if !parts.is_empty() {
                    name = Some(parts.join(" "));
                }
            }
            if name.is_none() {
                name = extract_first_str(resolved.get("alternateName"));
            }
            name.map(|name| {
                vec![JsonLdAuthor {
                    name,
                    entity_type,
                    url,
                }]
            })
            .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

pub fn extract_json_ld(tree: &DomTree, schema: &mut Vec<Value>) -> Vec<JsonLdArticle> {
    let mut parsed_blocks: Vec<(bool, Value)> = Vec::new();
    let mut id_index: HashMap<String, Map<String, Value>> = HashMap::new();
    let body_id = tree.find(0, "body");

    for script_id in tree.find_all(0, "script") {
        let script = &tree.nodes[script_id];
        let t = script
            .attr("type")
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if t != "application/ld+json" {
            continue;
        }
        let mut raw_text = String::new();
        for ch in &script.children {
            if let Child::Text(s) = ch {
                raw_text.push_str(s);
            }
        }
        if raw_text.trim().is_empty() {
            continue;
        }
        let Some(data) = parse_json_relaxed(&raw_text) else {
            continue;
        };
        let in_h = is_in_head(tree, script_id, body_id);
        match &data {
            Value::Array(arr) => {
                for item in arr {
                    if let Some(Value::Array(graph)) = item.get("@graph") {
                        for entry in graph {
                            schema.push(entry.clone());
                        }
                    } else if item.is_object() {
                        schema.push(item.clone());
                    }
                }
            }
            Value::Object(map) => {
                if let Some(Value::Array(graph)) = map.get("@graph") {
                    for entry in graph {
                        schema.push(entry.clone());
                    }
                } else {
                    schema.push(data.clone());
                }
            }
            _ => {}
        }
        index_ids(&data, &mut id_index, 0);
        parsed_blocks.push((in_h, data));
    }

    let mut articles = Vec::new();
    fn walk(
        val: &Value,
        in_h: bool,
        id_index: &HashMap<String, Map<String, Value>>,
        articles: &mut Vec<JsonLdArticle>,
        depth: usize,
    ) {
        if depth > 25 {
            return;
        }
        match val {
            Value::Array(arr) => {
                for item in arr {
                    walk(item, in_h, id_index, articles, depth + 1);
                }
            }
            Value::Object(map) => {
                let types = normalize_types(map.get("@type"));
                let is_art = types.iter().any(|t| is_article_type(t));
                let is_wp = types.iter().any(|t| is_webpage_type(t));
                if is_art || is_wp {
                    let headline = extract_first_str(map.get("headline"));
                    let name = extract_first_str(map.get("name"));
                    let date_published = extract_first_str(map.get("datePublished"));
                    let date_modified = extract_first_str(map.get("dateModified"));
                    let date_created = extract_first_str(map.get("dateCreated"));
                    let mut authors = extract_authors(map.get("author"), id_index, 0);
                    if authors.is_empty() && map.contains_key("creator") {
                        authors = extract_authors(map.get("creator"), id_index, 0);
                    }
                    let mut seen_a = HashSet::new();
                    authors.retain(|a| {
                        let k = format!(
                            "{}\x00{}\x00{}",
                            a.name,
                            a.entity_type,
                            a.url.as_deref().unwrap_or("")
                        );
                        seen_a.insert(k)
                    });
                    let url = extract_url_str(map.get("url"))
                        .or_else(|| extract_url_str(map.get("mainEntityOfPage")));
                    let structured_body = map
                        .get("articleBody")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    if is_art
                        || headline.is_some()
                        || date_published.is_some()
                        || date_modified.is_some()
                        || date_created.is_some()
                        || !authors.is_empty()
                    {
                        articles.push(JsonLdArticle {
                            types,
                            in_head: in_h,
                            is_article_type: is_art,
                            structured_body,
                            headline,
                            name,
                            url,
                            authors,
                            date_published,
                            date_modified,
                            date_created,
                        });
                    }
                }
                for (k, v) in map {
                    if matches!(
                        k.as_str(),
                        "author" | "creator" | "publisher" | "image" | "logo"
                    ) {
                        continue;
                    }
                    if v.is_object() || v.is_array() {
                        walk(v, in_h, id_index, articles, depth + 1);
                    }
                }
            }
            _ => {}
        }
    }

    for (in_h, data) in &parsed_blocks {
        walk(data, *in_h, &id_index, &mut articles, 0);
    }
    articles
}

pub fn extract_metadata(tree: &DomTree, schema: &mut Vec<Value>) -> PageMetadata {
    let body_id = tree.find(0, "body");

    let mut head_title: Option<String> = None;
    let mut fallback_title: Option<String> = None;
    for tn in tree.find_all(0, "title") {
        // Skip titles inside <svg> or <math>
        if tree
            .ancestors(tn)
            .into_iter()
            .any(|a| matches!(tree.nodes[a].tag.as_str(), "svg" | "math"))
        {
            continue;
        }
        let Some(t) = clean_text(&tree.raw_text(tn)) else {
            continue;
        };
        if is_in_head(tree, tn, body_id) {
            if head_title.is_none() {
                head_title = Some(t);
            }
        } else if fallback_title.is_none() {
            fallback_title = Some(t);
        }
    }
    let page_title = head_title.or(fallback_title);

    let mut canon_head: Option<String> = None;
    let mut canon_body: Option<String> = None;
    for ln in tree.find_all(0, "link") {
        let rel = tree.nodes[ln]
            .attr("rel")
            .unwrap_or("")
            .to_ascii_lowercase();
        if rel.split_whitespace().any(|r| r == "canonical")
            && let Some(href) = tree.nodes[ln]
                .attr("href")
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            if is_in_head(tree, ln, body_id) {
                if canon_head.is_none() {
                    canon_head = Some(href.to_owned());
                }
            } else if canon_body.is_none() {
                canon_body = Some(href.to_owned());
            }
        }
    }

    let mut og_head: HashMap<String, String> = HashMap::new();
    let mut og_body: HashMap<String, String> = HashMap::new();
    let mut tw_labels: HashMap<String, String> = HashMap::new();
    let mut tw_labels_any: HashMap<String, String> = HashMap::new();
    let mut tw_data_order: Vec<(String, String, bool)> = Vec::new();
    let mut meta_authors: Vec<MetaAuthor> = Vec::new();
    let mut meta_dates: Vec<MetaDate> = Vec::new();

    for mn in tree.find_all(0, "meta") {
        let Some(content) = tree.nodes[mn].attr("content").and_then(clean_text) else {
            continue;
        };
        let in_h = is_in_head(tree, mn, body_id);
        let mut keys: Vec<String> = Vec::new();
        for attr in ["name", "property", "itemprop", "http-equiv"] {
            if let Some(raw) = tree.nodes[mn].attr(attr) {
                let k = raw.trim().to_ascii_lowercase();
                if !k.is_empty() && !keys.contains(&k) {
                    keys.push(k);
                }
            }
        }
        for key in keys {
            if matches!(
                key.as_str(),
                "og:title" | "twitter:title" | "og:site_name" | "og:type" | "og:url"
            ) {
                let bkt = if in_h { &mut og_head } else { &mut og_body };
                bkt.entry(key.clone()).or_insert_with(|| content.clone());
            }
            if is_meta_author_key(&key) {
                meta_authors.push(MetaAuthor {
                    source_key: key.clone(),
                    value: content.clone(),
                    is_url: URL_PREFIX_RE.is_match(&content),
                    in_head: in_h,
                });
            }
            if is_meta_published_date_key(&key) {
                meta_dates.push(MetaDate {
                    source_key: key.clone(),
                    raw_value: content.clone(),
                    is_modified_only: false,
                    in_head: in_h,
                });
            } else if is_meta_modified_date_key(&key) {
                meta_dates.push(MetaDate {
                    source_key: key.clone(),
                    raw_value: content.clone(),
                    is_modified_only: true,
                    in_head: in_h,
                });
            }
            if let Some(ml) = TWITTER_LABEL_RE.captures(&key) {
                let idx = ml[1].to_owned();
                tw_labels.insert(
                    format!("{idx}:{}", if in_h { 1 } else { 0 }),
                    content.clone(),
                );
                tw_labels_any.entry(idx).or_insert_with(|| content.clone());
            } else if let Some(md) = TWITTER_DATA_RE.captures(&key) {
                tw_data_order.push((md[1].to_owned(), content.clone(), in_h));
            }
        }
    }

    let mut seen_tw = HashSet::new();
    for (idx, val, in_h) in tw_data_order {
        let lbl = tw_labels
            .get(&format!("{idx}:{}", if in_h { 1 } else { 0 }))
            .or_else(|| tw_labels_any.get(&idx));
        let Some(lbl) = lbl else { continue };
        if !TWITTER_AUTHOR_LABEL_RE.is_match(lbl.trim()) {
            continue;
        }
        let dk = format!("{idx}\x00{val}");
        if !seen_tw.insert(dk) {
            continue;
        }
        meta_authors.push(MetaAuthor {
            source_key: format!("twitter:data{idx}"),
            is_url: URL_PREFIX_RE.is_match(&val),
            value: val,
            in_head: in_h,
        });
    }

    let pick = |k: &str| og_head.get(k).or_else(|| og_body.get(k)).cloned();
    let og_site_name = pick("og:site_name");
    let page_title_stripped = page_title
        .as_deref()
        .map(|pt| strip_site_name(pt, og_site_name.as_deref()));

    PageMetadata {
        page_title,
        page_title_stripped,
        og_title: pick("og:title"),
        twitter_title: pick("twitter:title"),
        og_site_name,
        og_type: pick("og:type"),
        canonical_url: canon_head.or(canon_body),
        og_url: pick("og:url"),
        jsonld_articles: extract_json_ld(tree, schema),
        meta_authors,
        meta_dates,
    }
}

// ---------- research/v10/metadata.js ----------

static RE_META_AUTHOR_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:(?:og:)?article:)?author$").unwrap());
static RE_BAD_AUTHOR_VAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^#\w+\.\w+|^(published|updated)\s+\w+\s+\d").unwrap());
static RE_BY_INLINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bby:?\s").unwrap());
static RE_FOOTER_COMMENT_CLS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[\s_-])(?:footer|reply|comments?)(?:[\s_-]|$)").unwrap()
});
static RE_CREDIT_URL_META: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:by )?([\p{L} .'’-]+?)\s+[-|]\s+https?://").unwrap());
static RE_BY_TWO_CAPS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[Bb]y [\p{Lu}][\p{L}'’.-]+ [\p{Lu}][\p{L}'’.-]+$").unwrap());
static RE_BAD_PAGE_TITLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:home|untitled|index)\b|https?:|[{}]|^\S+-\S+ \S+-\S+$").unwrap()
});
static RE_PIPE_SPLIT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.+?)\s+\|\s+([^|]+)$").unwrap());
static RE_UPDATED_YEAR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:updated|revised)\s+\d{4}$").unwrap());
static RE_DASH_PIPE_SEP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s[-|]\s").unwrap());
static RE_TITLE_DASH_COLON: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s[-·–—]\s|: ").unwrap());
static RE_PERSON_ROLE_ITEM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\p{Lu}[\p{L}'’.-]+(?: \p{Lu}[\p{L}'’.-]+){1,3}, \p{Lu}").unwrap()
});
static RE_META_BYLINE_DATE_CLS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:meta|byline|date)").unwrap());
static RE_FEED_COMMENT_BODY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bfeedCommentBody-").unwrap());
static RE_DISCUSS_CLASSES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"fatitem|detailed-status|\bhP\b|timeline-comment-group|js-comment-body|\bgD\b|hnname|\blink\b").unwrap()
});
static RE_CHATGPT_URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^https?://(?:www\.)?chatgpt\.com/").unwrap());
static RE_GH_ISSUE_SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"( · Issue #\d+) · [\w.-]+/[\w.-]+$").unwrap());
static RE_X_PROFILE_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^https?://(?:www\.)?(?:x|twitter)\.com/(\w+)/(?:status|article)/\d+").unwrap()
});
static RE_GH_PR_ISSUE_TITLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r" · (?:Issue|Pull Request) #\d+").unwrap());
static RE_GH_PROJECT_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^https://github\.com/([\w.-]+/[\w.-]+)/(?:pull|issues)/").unwrap()
});
static RE_X_SITE_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^X (?:\(|$)").unwrap());
static RE_HANDLE_PARENS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s*\(@[\w.-]+\)$").unwrap());

fn node_cls(tree: &DomTree, nid: NodeId) -> &str {
    tree.nodes[nid].attr("class").unwrap_or("")
}

fn find_pred(tree: &DomTree, scope: NodeId, pred: impl Fn(NodeId) -> bool) -> Option<NodeId> {
    let stop = tree.nodes[scope].stop;
    let start = if scope == 0 { 1 } else { scope };
    (start..=stop).find(|&nid| pred(nid))
}

/// Reconciles machine-readable metadata labels and DOM structure (`research/v10/metadata.js`).
pub fn refine_metadata(
    tree: &DomTree,
    meta: &PageMetadata,
    schema: &[Value],
    blocks: &[AtomicBlock],
    result: &mut ExtractionMetadata,
    names: &[AuthorScore],
    url: &str,
) -> MetadataOverrides {
    let page = meta.page_title.as_deref();
    let article: Option<&Value> = schema.iter().find(|v| {
        v.get("@type")
            .and_then(Value::as_str)
            .is_some_and(|t| t.contains("Article") || t.contains("Posting"))
    });
    let tags = tree.find_all(0, "meta");
    let mut explicit: Vec<String> = Vec::new();
    let mut explicit_set: HashSet<String> = HashSet::new();
    for &nid in &tags {
        let key = tree.nodes[nid]
            .attr("name")
            .or_else(|| tree.nodes[nid].attr("property"))
            .unwrap_or("");
        if RE_META_AUTHOR_NAME.is_match(key) {
            let val = norm_ws(tree.nodes[nid].attr("content").unwrap_or(""));
            if explicit_set.insert(val.clone()) {
                explicit.push(val);
            }
        }
    }
    let first_explicit_author = explicit.first().cloned();
    let mut overrides = MetadataOverrides::default();
    let schema_author_name = article
        .and_then(|a| a.get("author"))
        .and_then(|a| a.get("name"))
        .and_then(Value::as_str);
    let schema_author_is_person = article
        .and_then(|a| a.get("author"))
        .and_then(|a| a.get("@type"))
        .and_then(Value::as_str)
        == Some("Person");

    let h1 = tree.find_all(0, "h1");
    let headings: HashSet<String> = h1.iter().map(|&h| norm_ws(&tree.raw_text(h))).collect();
    let orig_title = result.title.clone();
    let og = meta.og_title.as_deref();
    let articles = tree.find_all(0, "article");
    let post = (articles.len() == 1).then(|| articles[0]);

    let keep: Vec<&AuthorScore> = names
        .iter()
        .filter(|a| {
            let v = a.value.as_str();
            if a.p < 0.5 || RE_BAD_AUTHOR_VAL.is_match(v) {
                return false;
            }
            if explicit_set.contains(v)
                || schema_author_name == Some(v)
                || blocks.iter().any(|b| {
                    b.text.chars().count() < 140
                        && RE_BY_INLINE.is_match(&b.text)
                        && b.text.contains(v)
                })
            {
                return true;
            }
            if a.p >= 0.95 {
                return true;
            }
            let prefix = format!("{v} ");
            let evidence: Vec<&AtomicBlock> = blocks
                .iter()
                .filter(|b| b.text == v || b.text.starts_with(&prefix))
                .collect();
            if !evidence.is_empty()
                && evidence.iter().all(|b| {
                    let mut chain = tree.ancestors(b.element);
                    chain.push(b.element);
                    chain.into_iter().any(|nid| {
                        let combined = format!(
                            "{} {}",
                            node_cls(tree, nid),
                            tree.nodes[nid].attr("id").unwrap_or("")
                        );
                        RE_FOOTER_COMMENT_CLS.is_match(&combined) || tree.nodes[nid].tag == "footer"
                    })
                })
            {
                return false;
            }
            if headings.contains(v) {
                return false;
            }
            let suffix = format!(" {v}");
            if evidence.is_empty()
                && blocks.iter().any(|b| {
                    b.text.ends_with(&suffix)
                        && tree
                            .ancestors(b.element)
                            .into_iter()
                            .any(|nid| node_cls(tree, nid).contains("author-bio"))
                })
            {
                return false;
            }
            if orig_title.as_deref() == Some(v)
                || page == Some(v)
                || meta.og_site_name.as_deref() == Some(v)
                || og == Some(v)
            {
                return false;
            }
            true
        })
        .collect();

    let mut credit: Option<String> = None;
    if let Some(sname) = schema_author_name
        && schema_author_is_person
        && keep.len() == 1
        && sname.chars().next().is_some_and(char::is_alphabetic)
        && sname.ends_with(&format!(" {}", keep[0].value))
    {
        credit = Some(sname.to_owned());
    }
    if keep.is_empty() {
        if let Some(ref auth) = first_explicit_author
            && let Some(c) = RE_CREDIT_URL_META.captures(auth)
        {
            credit = Some(c[1].to_owned());
        }
        if let Some(by) = blocks
            .iter()
            .take(12)
            .find(|b| RE_BY_TWO_CAPS.is_match(&b.text))
        {
            credit = Some(by.text[3..].to_owned());
        }
        if credit.is_none()
            && let Some(ref pub_raw) = result.published_at_raw
        {
            for img_id in tree.find_all(0, "img") {
                let Some(parent_id) = tree.nodes[img_id].parent else {
                    continue;
                };
                let Some(gp_id) = tree.nodes[parent_id].parent else {
                    continue;
                };
                if tree.nodes[parent_id].tag != "a" {
                    continue;
                }
                let Some(alt) = tree.nodes[img_id].attr("alt").filter(|s| !s.is_empty()) else {
                    continue;
                };
                let width: f64 = tree.nodes[img_id]
                    .attr("width")
                    .and_then(|w| w.parse().ok())
                    .unwrap_or(999.0);
                if width <= 64.0 && norm_ws(&tree.raw_text(parent_id)) == alt {
                    let gp_text = norm_ws(&tree.raw_text(gp_id));
                    if gp_text.chars().count() < 120 && gp_text.contains(pub_raw.as_str()) {
                        credit = Some(alt.to_owned());
                        break;
                    }
                }
            }
        }
    }

    if let Some(page_str) = page
        && orig_title.as_deref() != Some(page_str)
        && og.is_none()
        && article.is_none()
        && meta.og_site_name.is_none()
        && page_str.chars().count() <= 160
        && page_str.chars().any(char::is_whitespace)
        && !RE_BAD_PAGE_TITLE.is_match(page_str)
    {
        if let Some(split) = RE_PIPE_SPLIT.captures(page_str) {
            if RE_UPDATED_YEAR.is_match(&split[2]) {
                result.title = Some(page_str.to_owned());
            } else if RE_DASH_PIPE_SEP.is_match(&split[1])
                && (orig_title.as_deref().is_some_and(|t| split[1].contains(t))
                    || split[1].contains('|'))
            {
                result.title = Some(split[1].to_owned());
            }
        } else if !RE_TITLE_DASH_COLON.is_match(page_str)
            && !(orig_title.as_deref().is_some_and(|t| t.contains(": "))
                && page_str.chars().count()
                    < orig_title.as_deref().map_or(0, |t| t.chars().count())
                && result.title_confidence > 0.9)
            && (!orig_title.as_deref().is_some_and(|t| headings.contains(t))
                || result.published_at.is_none()
                || orig_title
                    .as_deref()
                    .is_some_and(|t| page_str.starts_with(&format!("{t},")))
                || result.title_confidence < 0.5)
        {
            result.title = Some(page_str.to_owned());
        } else if result.title_confidence < 0.5
            && let Some(ref t) = orig_title
            && (articles.len() > 1
                || (page_str.starts_with(&format!("{t} - "))
                    && !h1
                        .iter()
                        .any(|&n| norm_ws(&tree.raw_text(n)).eq_ignore_ascii_case(t))))
        {
            result.title = Some(page_str.to_owned());
        }
    }

    if let Some(og_str) = og
        && ((page.is_some_and(|p| p.ends_with(&format!(": {og_str}")))
            && orig_title.as_deref() == page)
            || (page == Some(og_str)
                && orig_title
                    .as_deref()
                    .is_some_and(|t| t.starts_with(&format!("{og_str}: ")))))
    {
        result.title = Some(og_str.to_owned());
    }

    let mut contributors: Option<Vec<String>> = None;
    if keep.is_empty()
        && credit.is_none()
        && let Some(ref pub_raw) = result.published_at_raw
        && h1.len() == 1
    {
        let heading = h1[0];
        if let Some(parent_id) = tree.nodes[heading].parent {
            let siblings: Vec<NodeId> = tree.nodes[parent_id]
                .children
                .iter()
                .filter_map(|c| match *c {
                    Child::Element(cid) => Some(cid),
                    Child::Text(_) => None,
                })
                .collect();
            if let Some(pos) = siblings.iter().position(|&s| s == heading)
                && let Some(&group) = siblings.get(pos + 1)
                && tree.nodes[group].tag == "div"
                && tree.nodes[group].children.len() < 8
            {
                let g_elems: Vec<NodeId> = tree.nodes[group]
                    .children
                    .iter()
                    .filter_map(|c| match *c {
                        Child::Element(cid) => Some(cid),
                        Child::Text(_) => None,
                    })
                    .collect();
                if g_elems.len() == 2
                    && tree.nodes[g_elems[0]].tag == "p"
                    && tree.nodes[g_elems[1]].tag == "p"
                    && norm_ws(&tree.raw_text(g_elems[0])) == *pub_raw
                {
                    let label = norm_ws(&tree.raw_text(g_elems[1]));
                    let parts: Vec<&str> = label.split(", and ").collect();
                    if label.chars().count() < 200
                        && parts.len() >= 2
                        && parts.iter().all(|s| RE_PERSON_ROLE_ITEM.is_match(s))
                    {
                        overrides.author = Some(label.clone());
                        contributors = Some(
                            parts
                                .iter()
                                .map(|s| s.split(',').next().unwrap_or("").to_owned())
                                .collect(),
                        );
                    }
                }
            }
        }
    }

    if let (Some(post_id), Some(raw)) = (post, result.published_at_raw.clone())
        && tree.find_all(0, "time").into_iter().any(|n| {
            tree.nodes[n].attr("datetime") == Some(raw.as_str())
                && tree
                    .ancestors(n)
                    .into_iter()
                    .any(|a| tree.nodes[a].tag == "aside")
        })
        && !tags
            .iter()
            .any(|&n| tree.nodes[n].attr("content") == Some(raw.as_str()))
        && article.and_then(|a| a.get("datePublished")).is_none()
        && let Some(h) = tree.find(post_id, "h1")
        && let Some(line) = find_pred(tree, post_id, |n| {
            tree.nodes[n].tag == "p"
                && h.abs_diff(n) <= 3
                && RE_META_BYLINE_DATE_CLS.is_match(node_cls(tree, n))
                && tree.raw_text(n).chars().count() < 64
        })
        && let Some(d) = parse_date_string(&norm_ws(&tree.raw_text(line)), true)
        && !d.is_ambiguous
    {
        result.published_at = Some(d.iso);
        result.published_at_raw = Some(d.raw_match);
        result.published_at_confidence = 0.0;
    }

    if let Some(dc) = discussion_metadata(
        tree,
        meta,
        result,
        url,
        article,
        &tags,
        page,
        og,
        &keep,
        &mut overrides,
    ) {
        credit = Some(dc);
    }

    if result.title != orig_title {
        result.title_confidence = 0.0;
    }
    if let Some(ref c) = credit
        && !c.trim().is_empty()
        && c.chars().count() < 120
    {
        overrides.author = None;
        contributors = Some(vec![norm_ws(c)]);
    }
    let kept_count = keep.len();
    let passed_count = names.iter().filter(|n| n.p >= 0.5).count();
    if let Some(contribs) = contributors {
        result.author_confidences = contribs
            .iter()
            .map(|val| names.iter().find(|n| n.value == *val).map_or(0.0, |n| n.p))
            .collect();
        result.authors = contribs;
        result.byline_confidence = result
            .author_confidences
            .iter()
            .copied()
            .fold(0.0f64, f64::max);
    } else {
        result.authors = keep.iter().map(|n| n.value.clone()).collect();
        result.author_confidences = keep.iter().map(|n| n.p).collect();
        if kept_count != passed_count {
            result.byline_confidence = result
                .author_confidences
                .iter()
                .copied()
                .fold(0.0f64, f64::max);
        }
    }

    overrides
}

#[allow(clippy::too_many_arguments)]
fn discussion_metadata(
    tree: &DomTree,
    meta: &PageMetadata,
    result: &mut ExtractionMetadata,
    url: &str,
    article: Option<&Value>,
    tags: &[NodeId],
    page: Option<&str>,
    og: Option<&str>,
    keep: &[&AuthorScore],
    overrides: &mut MetadataOverrides,
) -> Option<String> {
    let orig_title = result.title.clone();
    let mut credit: Option<String> = None;
    let mut elements: HashMap<String, NodeId> = HashMap::new();
    let mut longform: Option<NodeId> = None;
    let mut tweet = false;
    let mut hn: Option<NodeId> = None;
    let mut event_node: Option<NodeId> = None;
    let mut note = false;
    let mut chat = false;

    for (nid, node) in tree.nodes.iter().enumerate().skip(1) {
        if node.attr("id") == Some("hnmain") {
            hn = Some(nid);
        }
        if node.attr("data-testid") == Some("twitter-article-title")
            && !node.context.is_hidden
            && longform.is_none()
        {
            longform = Some(nid);
        }
        if node.attr("data-testid") == Some("tweet") {
            tweet = true;
        }
        if node.has_attr("data-message-author-role") {
            chat = true;
        }
        if node.has_attr("data-partnereventstore") && event_node.is_none() {
            event_node = Some(nid);
        }
        if let Some(cls) = node.attr("class") {
            if RE_FEED_COMMENT_BODY.is_match(cls) {
                note = true;
            }
            if RE_DISCUSS_CLASSES.is_match(cls) {
                for c in cls.split_whitespace() {
                    elements.entry(c.to_owned()).or_insert(nid);
                }
            }
        }
    }

    let by_class = |c: &str| elements.get(c).copied();
    let thread = by_class("fatitem");
    let link = by_class("link");
    let status = by_class("detailed-status");
    let subject = by_class("hP");
    let timeline = by_class("timeline-comment-group");

    if let Some(ev_nid) = event_node
        && longform.is_none()
        && let Some(raw_ev) = tree.nodes[ev_nid].attr("data-partnereventstore")
        && let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(raw_ev)
        && let Some(headline) = arr
            .first()
            .and_then(|e| e.get("announcement_body"))
            .and_then(|b| b.get("headline"))
            .and_then(Value::as_str)
        && let Some(p) = page
        && p.contains(&format!(" - {headline} - "))
    {
        result.title = Some(headline.to_owned());
        if let Some(raw_grp) = tree.nodes[ev_nid].attr("data-groupvanityinfo")
            && let Ok(Value::Array(garr)) = serde_json::from_str::<Value>(raw_grp)
            && let Some(group) = garr
                .first()
                .and_then(|g| g.get("group_name"))
                .and_then(Value::as_str)
            && p.starts_with(&format!("{group} - "))
        {
            credit = Some(group.to_owned());
        }
        if let Ok(parsed) = Url::parse(url)
            && let Some(host) = parsed.host_str()
        {
            overrides.site = Some(host.to_owned());
        }
    }

    if chat && RE_CHATGPT_URL.is_match(url) {
        overrides.site = Some("ChatGPT".to_owned());
    }
    if hn.is_some() && (by_class("hnname").is_some() || (thread.is_none() && page.is_some())) {
        let s = by_class("hnname")
            .map(|n| norm_ws(&tree.raw_text(n)))
            .filter(|s| !s.is_empty())
            .or_else(|| page.map(str::to_owned));
        if s.is_some() {
            overrides.site = s;
        }
    }
    if article.and_then(|a| a.get("@type")).and_then(Value::as_str)
        == Some("DiscussionForumPosting")
        && let Some(og_str) = og
        && page.is_some_and(|p| p.starts_with(og_str))
    {
        result.title = Some(RE_GH_ISSUE_SUFFIX.replace(og_str, "$1").into_owned());
    }

    let profile = RE_X_PROFILE_URL.captures(url);
    if let (Some(th), Some(_)) = (thread, hn) {
        credit = find_pred(tree, th, |n| {
            tree.nodes[n]
                .attr("href")
                .is_some_and(|h| h.starts_with("user?id="))
        })
        .map(|n| tree.raw_text(n));
        if let Some(age) = find_pred(tree, th, |n| tree.nodes[n].has_class("age"))
            && let Some(t) = tree.nodes[age].attr("title")
            && t.len() >= 10
        {
            let day = &t[..10];
            if parse_date_string(day, true).is_some_and(|d| d.iso == day) {
                result.published_at = Some(day.to_owned());
                result.published_at_raw = Some(day.to_owned());
                result.published_at_confidence = 0.0;
            }
        }
    } else if let Some(lk) = link
        && let (Some(sub), Some(auth)) = (
            tree.nodes[lk].attr("data-subreddit"),
            tree.nodes[lk].attr("data-author"),
        )
    {
        credit = Some(auth.to_owned());
        overrides.site = Some(format!("r/{sub}"));
        let t = find_pred(tree, lk, |n| tree.nodes[n].has_class("title"))
            .map(|n| norm_ws(&tree.raw_text(n)))
            .filter(|s| !s.is_empty());
        result.title = t.or(orig_title);
    } else if let Some(subj) = subject
        && tree.nodes[subj].has_attr("data-legacy-thread-id")
    {
        credit = by_class("gD").and_then(|n| tree.nodes[n].attr("name").map(str::to_owned));
        overrides.site = Some(
            page.and_then(|p| p.rsplit(" - ").next())
                .filter(|s| !s.is_empty())
                .unwrap_or("Gmail")
                .to_owned(),
        );
        if result.published_at.is_some() {
            overrides.published = result.published_at.clone();
        }
        let s = norm_ws(&tree.raw_text(subj));
        result.title = if !s.is_empty() { Some(s) } else { orig_title };
    } else if let Some(st) = status {
        credit = find_pred(tree, st, |n| tree.nodes[n].has_class("display-name__html"))
            .map(|n| tree.raw_text(n));
        if let (Some(c), Some(site)) = (&credit, &meta.og_site_name)
            && !c.is_empty()
            && og.is_some_and(|o| o.contains("(@"))
        {
            result.title = Some(format!("Post by {c} on {site}"));
        }
    } else if let Some(tl) = timeline
        && by_class("js-comment-body").is_some()
    {
        if let Some(p) = page
            && RE_GH_PR_ISSUE_TITLE.is_match(p)
        {
            result.title = Some(p.to_owned());
            if let Some(proj) = RE_GH_PROJECT_URL.captures(url)
                && p.ends_with(&format!(" · {}", &proj[1]))
            {
                overrides.site = Some(format!("GitHub - {}", &proj[1]));
            }
        }
        credit = find_pred(tree, tl, |n| {
            tree.nodes[n].tag == "a" && tree.nodes[n].has_class("author")
        })
        .map(|n| tree.raw_text(n));
    } else if longform.is_some()
        || (profile.is_some()
            && (tweet
                || meta
                    .og_site_name
                    .as_deref()
                    .is_some_and(|s| RE_X_SITE_NAME.is_match(s))))
    {
        let handle = tags
            .iter()
            .find(|&&n| tree.nodes[n].attr("itemprop") == Some("additionalName"))
            .and_then(|&n| tree.nodes[n].attr("content"));
        if let Some(h) = handle
            && keep.len() == 1
        {
            credit = Some(format!(
                "{} (@{})",
                keep[0].value,
                h.trim_start_matches('@')
            ));
        } else if let Some(ref prof) = profile {
            credit = Some(format!("@{}", &prof[1]));
        }
        if let Some(lf) = longform {
            let s = norm_ws(&tree.raw_text(lf));
            result.title = if !s.is_empty() { Some(s) } else { orig_title };
        } else if let Some(ref prof) = profile {
            result.title = Some(format!("Post by @{} on X", &prof[1]));
        }
        if meta.og_site_name.is_none() {
            overrides.site = Some("X".to_owned());
        }
    } else if let Some(og_str) = og
        && page.is_some_and(|p| p.starts_with(&format!("{og_str}:")))
        && RE_HANDLE_PARENS.is_match(og_str)
        && note
    {
        result.title = Some(og_str.to_owned());
        credit = Some(RE_HANDLE_PARENS.replace(og_str, "").into_owned());
    }

    credit
}
