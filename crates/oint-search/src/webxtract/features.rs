//! Feature extraction for all v10 GBDT forests (body, passage, root, page,
//! complete, intent, title, date, author).
//!
//! Ported from Webxtract v0.0.7 (`research/v10/features.js` & `research/v10/page.js`, MIT License).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::webxtract::author::{AuthorCandidate, bylines};
use crate::webxtract::dates::{DateMention, MONTH_YEAR_RE, parse_date_string};
use crate::webxtract::html_tree::{
    AtomicBlock, CHROME_COMMENT, CHROME_NEWSLETTER, CHROME_PROMO, CHROME_RECOMMEND, CHROME_RELATED,
    CHROME_SHARE, CHROME_SIDEBAR, CHROME_SOCIAL, Dateline, DomTree, EXT_ARTICLE_BODY, EXT_AUTHOR,
    EXT_BYLINE, EXT_ENTRY_CONTENT, EXT_POST_CONTENT, EXT_PUBLISH, EXT_TIME, EXT_TITLE, NodeId,
    extract_blocks, parse_html,
};
use crate::webxtract::metadata::{PageMetadata, extract_metadata};
use crate::webxtract::prune::trim_page;

#[derive(Clone, Debug)]
pub struct CandidateRow {
    pub value: String,
    pub raw: String,
    pub bits: [u8; 12],
    pub hits: usize,
    pub node: Option<NodeId>,
    pub x: Vec<f64>,
}

#[derive(Clone, Debug)]
pub struct BodyFeatureRow {
    pub x: Vec<f64>,
    pub value: String,
}

#[derive(Clone, Debug)]
pub struct RootCandidate {
    pub node: NodeId,
    pub x: Vec<f64>,
}

#[derive(Clone, Debug)]
struct ContainerStat {
    node: NodeId,
    first: usize,
    last: usize,
    density: f64,
    count: usize,
    words: usize,
    linked: usize,
    prose: usize,
    longest: usize,
    paras: usize,
    repeated_n: usize,
    ordinal: usize,
    repeated_words: usize,
    label: Option<String>,
    summary_vec: Option<[f64; 10]>,
}

pub struct PageFeaturesData {
    pub root: DomTree,
    pub meta: PageMetadata,
    pub blocks: Vec<AtomicBlock>,
    pub schema: Vec<Value>,
    pub body: Vec<BodyFeatureRow>,
    pub doc: [f64; 13],
    pub title: Vec<CandidateRow>,
    pub author: Vec<AuthorCandidate>,
    pub date: Vec<CandidateRow>,
    // Precomputed container state for lazy `roots()` evaluation
    stats: Vec<ContainerStat>,
    by_node: Vec<Option<usize>>,
    prose_before: Vec<usize>,
    prose_after: Vec<usize>,
    total_words: usize,
    total_free: usize,
    longest_idx: usize,
    heading_key: String,
    h1: Option<NodeId>,
    include_roots: bool,
}

static WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static NON_ASCII_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\x00-\x7f]").unwrap());
static URL_HOST_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:https?:)?//[^/]+").unwrap());
static TITLE_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+[|:•·»«‹›<>–—~\-]\s+|\s*[»«›‹|]\s*").unwrap());
static PATH_DATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|/)((?:19|20)\d\d)[/-](\d\d?)[/-](\d\d?)(?:[-/]|$)").unwrap()
});
static META_DATE_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:date|firstpublishedtime|publish(?:ed)?[-_]?time|pub[-_]?date|published|dc\.date\.published)$")
        .unwrap()
});
static BLOCK_DATE_HINT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{4}|\d/\d{1,2}/\d{2}").unwrap());
static HAS_DIGIT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d").unwrap());
static SPECIAL_PUNCT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[|@/:]").unwrap());
static STARTS_UPPER_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{Lu}").unwrap());
static TWO_CAP_WORDS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\p{Lu}[\p{L}’'-]+ \p{Lu}").unwrap());
static ALL_DIGITS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d+$").unwrap());

static DEPTH_COMMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)comment|repl(?:y|ies)|discussion|thread").unwrap());
static DEPTH_CHROME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)recommend|related|popular|trending|suggest|newsletter|widget|social|sidebar|promo|carousel|breadcrumb")
        .unwrap()
});
static DEPTH_META_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)byline|author|posted|dateline|meta[-_ ]|timestamp").unwrap());
static DEPTH_PROSE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)entry.?content|post.?body|post.?content|article.?body|article.?text|article.?content|prose|rich.?text")
        .unwrap()
});
static DEPTH_MEDIA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)figure|caption|photo|credit|image").unwrap());
static DEPTH_NAV_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)menu|nav|share|footer|banner|advert").unwrap());

static ROOT_CONTENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)content|body|text|prose|markdown").unwrap());
static ROOT_POST_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)post|article|story|entry|document|message").unwrap());
static ROOT_PERMALINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)permalink|primary|detail").unwrap());
static ROOT_CHROME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)related|comments|recommend|suggest|widget|promo|teaser|footer|header|menu")
        .unwrap()
});

static BOILERPLATE_TEXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:related|recommended|subscribe|you may|read (?:more|next)|more (?:from|like)|share|leave a|sign up)|\brepl(?:y|ies)\b")
        .unwrap()
});
static SENTENCE_END_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[.!?”’"。]$"#).unwrap());
static PRICE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\p{Sc}\s*\d|\d\s*\p{Sc}").unwrap());
static OG_PRODUCT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:og:)?product(?:\.|$)").unwrap());
static SCHEMA_PRODUCT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|/)Product(?:Group)?$").unwrap());
static SCHEMA_CATALOG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|/)(?:Offer|Service|ItemList|CollectionPage)$").unwrap());

fn clean(s: &str) -> String {
    WS_RE.replace_all(s, " ").trim().to_owned()
}

/// Lightweight NFKC-like compatibility mapping for fullwidth ASCII, spaces, and ligatures.
fn nfkc_compat_map(ch: char, out: &mut String) {
    let code = ch as u32;
    if (0xFF01..=0xFF5E).contains(&code)
        && let Some(mapped) = char::from_u32(code - 0xFEE0)
    {
        out.push(mapped);
        return;
    }
    match ch {
        '\u{3000}' | '\u{00A0}' | '\u{2002}'..='\u{200A}' | '\u{202F}' | '\u{205F}' => {
            out.push(' ')
        }
        'ﬀ' => out.push_str("ff"),
        'ﬁ' => out.push_str("fi"),
        'ﬂ' => out.push_str("fl"),
        'ﬃ' => out.push_str("ffi"),
        'ﬄ' => out.push_str("ffl"),
        '²' => out.push('2'),
        '³' => out.push('3'),
        '¹' => out.push('1'),
        _ => out.push(ch),
    }
}

pub fn key(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    if s.is_ascii() {
        let mut out = String::with_capacity(s.len());
        let mut space = false;
        for b in s.bytes() {
            let c = b.to_ascii_lowercase();
            if c.is_ascii_alphanumeric() {
                if space && !out.is_empty() {
                    out.push(' ');
                }
                out.push(c as char);
                space = false;
            } else if !out.is_empty() {
                space = true;
            }
        }
        return out;
    }
    let cleaned = clean(s);
    let mut compat = String::with_capacity(cleaned.len());
    for ch in cleaned.chars() {
        nfkc_compat_map(ch, &mut compat);
    }
    let mut out = String::with_capacity(compat.len());
    let mut space = false;
    for ch in compat.chars() {
        for lc in ch.to_lowercase() {
            if lc.is_alphanumeric() {
                if space && !out.is_empty() {
                    out.push(' ');
                }
                out.push(lc);
                space = false;
            } else if !out.is_empty() {
                space = true;
            }
        }
    }
    out
}

fn ratio(n: f64, d: f64) -> f64 {
    n / if d == 0.0 { 1.0 } else { d }
}

fn equal_key(s: &str, heading: &str) -> bool {
    let non_ascii = NON_ASCII_RE.find(s).map(|m| m.start());
    let end = match non_ascii {
        None => s.len(),
        Some(pos) => pos.saturating_sub(1),
    };
    let h_bytes = heading.as_bytes();
    let s_bytes = s.as_bytes();
    let mut pos = 0usize;
    let mut space = false;
    for &raw_c in &s_bytes[..end] {
        let folded = raw_c.to_ascii_lowercase();
        if folded.is_ascii_alphanumeric() {
            if space {
                if h_bytes.get(pos).copied() != Some(b' ') {
                    return false;
                }
                pos += 1;
            }
            if h_bytes.get(pos).copied() != Some(folded) {
                return false;
            }
            pos += 1;
            space = false;
        } else if pos > 0 {
            space = true;
        }
    }
    match non_ascii {
        None => pos == h_bytes.len(),
        Some(_) => key(s) == heading,
    }
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_owned())
}

fn structural(tree: &DomTree, nid: NodeId) -> [f64; 26] {
    let n = &tree.nodes[nid];
    let c = n.context;
    let b = |v: bool| if v { 1.0 } else { 0.0 };
    [
        n.depth as f64,
        b(c.in_main),
        b(c.in_article),
        b(c.in_aside),
        b(c.in_nav),
        b(c.in_header),
        b(c.in_footer),
        b(c.in_form),
        c.chrome_count() as f64,
        b(c.has_chrome(CHROME_COMMENT)),
        b(c.has_chrome(CHROME_RELATED)),
        b(c.has_chrome(CHROME_SIDEBAR)),
        b(c.has_chrome(CHROME_PROMO)),
        b(c.has_chrome(CHROME_SHARE)),
        b(c.has_chrome(CHROME_NEWSLETTER)),
        b(c.has_chrome(CHROME_SOCIAL)),
        b(c.has_chrome(CHROME_RECOMMEND)),
        b(c.is_hidden),
        b(c.is_sr_only),
        b(c.has_ext(EXT_AUTHOR)),
        b(c.has_ext(EXT_BYLINE)),
        b(c.has_ext(EXT_PUBLISH)),
        b(c.has_ext(EXT_TITLE)),
        b(c.has_ext(EXT_POST_CONTENT)),
        b(c.has_ext(EXT_ENTRY_CONTENT)),
        b(c.has_ext(EXT_ARTICLE_BODY)),
    ]
}

struct RawCand {
    value: String,
    raw: String,
    bits: [u8; 12],
    hits: usize,
    node: Option<NodeId>,
}

fn sources(
    meta: &PageMetadata,
    tree: &DomTree,
    blocks: &[AtomicBlock],
    url: Option<&str>,
    datelines: &[Dateline],
) -> (Vec<CandidateRow>, Vec<AuthorCandidate>, Vec<CandidateRow>) {
    let address = meta
        .canonical_url
        .as_deref()
        .or(meta.og_url.as_deref())
        .or(url)
        .unwrap_or("");
    let raw_path = address.split(['?', '#']).next().unwrap_or("");
    let stripped_path = URL_HOST_RE.replace(raw_path, "");
    let path = percent_decode_lossy(&stripped_path);
    let slug_key = key(&path);
    let slug: HashSet<&str> = slug_key.split(' ').collect();
    let heading = tree
        .find(0, "h1")
        .map(|hid| key(&tree.readable_text(hid, false)))
        .unwrap_or_default();

    let mut t_order: Vec<String> = Vec::new();
    let mut t_map: HashMap<String, RawCand> = HashMap::new();
    let mut d_order: Vec<String> = Vec::new();
    let mut d_map: HashMap<String, RawCand> = HashMap::new();
    let mut m_order: Vec<String> = Vec::new();
    let mut m_map: HashMap<String, RawCand> = HashMap::new();

    fn add_cand(
        order: &mut Vec<String>,
        map: &mut HashMap<String, RawCand>,
        value: Option<&str>,
        col: usize,
        n: Option<NodeId>,
        raw: Option<&str>,
    ) {
        let Some(val) = value else { return };
        let v = clean(val);
        if v.is_empty() || v.encode_utf16().count() > 500 {
            return;
        }
        let k = key(&v);
        if k.is_empty() {
            return;
        }
        if !map.contains_key(&k) {
            order.push(k.clone());
            map.insert(
                k.clone(),
                RawCand {
                    raw: raw.filter(|r| !r.is_empty()).unwrap_or(&v).to_owned(),
                    value: v,
                    bits: [0; 12],
                    hits: 0,
                    node: None,
                },
            );
        }
        let z = map.get_mut(&k).unwrap();
        z.bits[col] = 1;
        z.hits += 1;
        if n.is_some() && z.node.is_none() {
            z.node = n;
        }
    }

    let mut parsed_dates: HashMap<String, Option<DateMention>> = HashMap::new();
    let mut add_date = |raw: Option<&str>, col: usize, n: Option<NodeId>, linked: bool| {
        let Some(raw_str) = raw.filter(|s| !s.is_empty()) else {
            return;
        };
        if col == 2 || col == 3 {
            return;
        }
        if let Some(nid) = n
            && (tree.nodes[nid].context.in_code
                || tree
                    .ancestors(nid)
                    .into_iter()
                    .any(|ancestor| tree.nodes[ancestor].tag == "blockquote"))
        {
            return;
        }
        let parsed = parsed_dates
            .entry(raw_str.to_owned())
            .or_insert_with(|| parse_date_string(raw_str, false))
            .clone();
        let Some(r) = parsed else { return };
        if r.format_kind == "month_year" {
            if linked
                || n.is_some_and(|nid| {
                    let node = &tree.nodes[nid];
                    node.tag == "a" || node.context.in_nav || node.context.in_footer
                })
            {
                return;
            }
            add_cand(
                &mut m_order,
                &mut m_map,
                Some(&r.iso),
                col,
                n,
                Some(&r.raw_match),
            );
        } else {
            add_cand(
                &mut d_order,
                &mut d_map,
                Some(&r.iso),
                col,
                n,
                Some(&r.raw_match),
            );
        }
    };

    add_cand(
        &mut t_order,
        &mut t_map,
        meta.og_title.as_deref(),
        0,
        None,
        None,
    );
    add_cand(
        &mut t_order,
        &mut t_map,
        meta.page_title_stripped.as_deref(),
        1,
        None,
        None,
    );
    add_cand(
        &mut t_order,
        &mut t_map,
        meta.page_title.as_deref(),
        2,
        None,
        None,
    );
    add_cand(
        &mut t_order,
        &mut t_map,
        meta.twitter_title.as_deref(),
        3,
        None,
        None,
    );
    if let Some(ref pt) = meta.page_title {
        let parts: Vec<&str> = TITLE_SPLIT_RE.split(pt).collect();
        if parts.len() > 1 {
            add_cand(&mut t_order, &mut t_map, Some(parts[0]), 8, None, None);
            add_cand(
                &mut t_order,
                &mut t_map,
                parts.last().copied(),
                9,
                None,
                None,
            );
        }
    }
    for x in &meta.jsonld_articles {
        add_cand(
            &mut t_order,
            &mut t_map,
            x.headline.as_deref(),
            4,
            None,
            None,
        );
        add_cand(&mut t_order, &mut t_map, x.name.as_deref(), 5, None, None);
        add_date(x.date_published.as_deref(), 0, None, false);
        add_date(x.date_created.as_deref(), 1, None, false);
        add_date(x.date_modified.as_deref(), 2, None, false);
    }
    for x in &meta.meta_dates {
        add_date(
            Some(&x.raw_value),
            if x.is_modified_only { 3 } else { 4 },
            None,
            false,
        );
    }
    let has_path_date = if let Some(caps) = PATH_DATE_RE.captures(&path) {
        let joined = format!("{}-{}-{}", &caps[1], &caps[2], &caps[3]);
        add_date(Some(&joined), 9, None, false);
        true
    } else {
        false
    };

    for nid in 1..tree.nodes.len() {
        let n = &tree.nodes[nid];
        let tag = n.tag.as_str();
        let itemprop = n.attr("itemprop");
        let name_attr = n.attr("name").unwrap_or("");
        if itemprop == Some("datePublished")
            || itemprop == Some("dateCreated")
            || (tag == "meta" && META_DATE_NAME_RE.is_match(name_attr))
        {
            let val = n
                .attr("content")
                .filter(|s| !s.is_empty())
                .or_else(|| n.attr("datetime").filter(|s| !s.is_empty()));
            if let Some(v) = val {
                add_date(Some(v), 10, Some(nid), false);
            } else {
                let rt = tree.readable_text(nid, false);
                add_date(Some(&rt), 10, Some(nid), false);
            }
        }
        if itemprop == Some("headline") {
            if let Some(c) = n.attr("content").filter(|s| !s.is_empty()) {
                add_cand(&mut t_order, &mut t_map, Some(c), 10, Some(nid), None);
            } else {
                let rt = tree.readable_text(nid, false);
                add_cand(&mut t_order, &mut t_map, Some(&rt), 10, Some(nid), None);
            }
        }
        if tag == "h3" {
            let rt = tree.readable_text(nid, false);
            add_cand(&mut t_order, &mut t_map, Some(&rt), 11, Some(nid), None);
        }
        if tag == "time" || n.attr("datetime").is_some_and(|s| !s.is_empty()) {
            if let Some(dt) = n.attr("datetime").filter(|s| !s.is_empty()) {
                add_date(Some(dt), 5, Some(nid), false);
            } else {
                let rt = tree.readable_text(nid, false);
                add_date(Some(&rt), 5, Some(nid), false);
            }
        }
        if tag == "h1" || tag == "h2" {
            let rt = tree.readable_text(nid, false);
            add_cand(
                &mut t_order,
                &mut t_map,
                Some(&rt),
                if tag == "h1" { 6 } else { 7 },
                Some(nid),
                None,
            );
        }
    }

    for b in blocks {
        if let Some(end) = b.text.find('\n') {
            let prefix_len = b.text[..end].encode_utf16().count();
            if prefix_len > 0 && prefix_len < 180 && MONTH_YEAR_RE.is_match(&b.text[..end]) {
                add_date(Some(&b.text[..end]), 8, Some(b.element), false);
            }
        }
        if b.text.encode_utf16().count() > 180 {
            continue;
        }
        let v = b.text.as_str();
        if BLOCK_DATE_HINT_RE.is_match(v) {
            let col = if b.context.has_ext(EXT_PUBLISH) {
                6
            } else if b.context.has_ext(EXT_TIME) {
                7
            } else {
                8
            };
            add_date(Some(v), col, Some(b.element), b.link_word_count > 0);
        }
    }
    for dl in datelines {
        add_date(Some(&dl.text), 8, Some(dl.element), false);
    }

    let h = tree.find(0, "h1").unwrap_or(0) as isize;
    let last = blocks.last().map(|b| b.element).unwrap_or(1) as f64;
    let brand = meta.og_site_name.as_deref().map(key).unwrap_or_default();
    let page = meta.page_title.as_deref().map(key).unwrap_or_default();
    let social = meta.og_title.as_deref().map(key).unwrap_or_default();
    let page_utf16_len = page.encode_utf16().count().max(1) as f64;

    let pack = |order: &[String], map: &HashMap<String, RawCand>, is_primary_date: bool| {
        let map_len = map.len() as f64;
        order
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let v = &map[id];
                let s = v.value.as_str();
                let terms: Vec<&str> = id.split(' ').collect();
                let words_in_path = terms.iter().filter(|&&tok| slug.contains(tok)).count();
                let n = v.node.map(|nid| &tree.nodes[nid]);
                let b = |flag: bool| if flag { 1.0 } else { 0.0 };
                let mut x = Vec::with_capacity(48);
                for &bit in &v.bits {
                    x.push(bit as f64);
                }
                x.push(v.hits as f64);
                x.push(v.bits.iter().map(|&bit| bit as usize).sum::<usize>() as f64);
                x.push(i as f64);
                x.push(map_len);
                x.push(s.encode_utf16().count() as f64);
                x.push(s.split(' ').count() as f64);
                x.push(b(HAS_DIGIT_RE.is_match(s)));
                x.push(b(SPECIAL_PUNCT_RE.is_match(s)));
                x.push(b(STARTS_UPPER_RE.is_match(s)));
                x.push(b(TWO_CAP_WORDS_RE.is_match(s)));
                x.push(b(id == &brand));
                x.push(b(id == &page));
                x.push(b(page.contains(id.as_str())));
                x.push(b(id == &social));
                x.push(b(ALL_DIGITS_RE.is_match(s)));
                x.push(b(n.is_some_and(|nd| nd.tag == "a")));
                x.push(b(n.is_some()));
                x.push(n.map(|nd| ratio(nd.node_id as f64, last)).unwrap_or(-1.0));
                x.push(
                    n.map(|nd| (nd.node_id as isize - h).unsigned_abs() as f64)
                        .unwrap_or(-1.0),
                );
                x.push(n.map(|nd| b(nd.context.is_hidden)).unwrap_or(0.0));
                x.push(n.map(|nd| nd.context.chrome_count() as f64).unwrap_or(0.0));
                x.push(b(id == &heading));
                x.push(words_in_path as f64 / terms.len() as f64);
                x.push(words_in_path as f64);
                x.push(b(!brand.is_empty() && id.contains(brand.as_str())));
                x.push(b(n.is_some_and(|nd| nd.context.in_article)));
                x.push(b(n.is_some_and(|nd| nd.context.in_header)));
                x.push(b(n.is_some_and(|nd| nd.context.in_main)));
                x.push(b(n.is_some_and(|nd| nd.context.in_footer)));
                x.push(b(n.is_some_and(|nd| nd.context.has_chrome(CHROME_COMMENT))));
                x.push(b(v.bits[5] != 0 && n.is_some_and(|nd| nd.tag == "time")));
                x.push(b(n.is_some_and(|nd| {
                    nd.attr("itemprop") == Some("datePublished")
                })));
                x.push(b(
                    n.is_some_and(|nd| nd.attr("itemprop") == Some("headline"))
                ));
                x.push(b(is_primary_date && has_path_date && v.bits[9] == 1));
                x.push(b(!id.is_empty() && social.contains(id.as_str())));
                x.push(terms.len() as f64 / page_utf16_len);
                debug_assert_eq!(x.len(), 48);
                CandidateRow {
                    value: v.value.clone(),
                    raw: v.raw.clone(),
                    bits: v.bits,
                    hits: v.hits,
                    node: v.node,
                    x,
                }
            })
            .collect()
    };

    let title_rows = pack(&t_order, &t_map, false);
    let author_rows = bylines(meta, tree, blocks, key);
    let date_rows = if !d_map.is_empty() {
        pack(&d_order, &d_map, true)
    } else {
        pack(&m_order, &m_map, false)
    };
    (title_rows, author_rows, date_rows)
}

fn compute_summary(
    z: &mut ContainerStat,
    total_free: usize,
    n: usize,
    longest: usize,
) -> [f64; 10] {
    if let Some(v) = z.summary_vec {
        return v;
    }
    let v = [
        z.count as f64,
        z.words as f64,
        ratio(z.linked as f64, z.words as f64),
        ratio(z.prose as f64, total_free as f64),
        z.longest as f64,
        z.paras as f64,
        ratio(z.words as f64, z.count as f64),
        ratio(z.first as f64, n as f64),
        ratio((z.last + 1) as f64, n as f64),
        if z.first <= longest && z.last >= longest {
            1.0
        } else {
            0.0
        },
    ];
    z.summary_vec = Some(v);
    v
}

fn repeats_vec(z: Option<&ContainerStat>) -> [f64; 3] {
    match z {
        None => [0.0, 0.0, 0.0],
        Some(s) => [
            s.repeated_n as f64,
            s.ordinal as f64,
            ratio(s.words as f64, s.repeated_words as f64),
        ],
    }
}

pub fn extract_features(html: &str, include_roots: bool, url: Option<&str>) -> PageFeaturesData {
    let trimmed = trim_page(html, true);
    let mut root = parse_html(&trimmed);
    let mut datelines = Vec::new();
    let mut blocks = extract_blocks(&mut root, &mut datelines);
    let mut schema = Vec::new();
    let meta = extract_metadata(&root, &mut schema);

    let mut by_node: Vec<Option<usize>> = vec![None; root.nodes.len()];
    let mut stats: Vec<ContainerStat> = Vec::new();
    let mut paths: Vec<Vec<usize>> = Vec::with_capacity(blocks.len());
    let mut counts: HashMap<String, usize> = HashMap::new();

    let stop_at_root = root.find(0, "body").is_some();
    let h1 = root.find(0, "h1");
    let n = blocks.len();
    let heading_key = meta
        .og_title
        .as_deref()
        .or(meta.page_title_stripped.as_deref())
        .map(key)
        .unwrap_or_default();

    let mut total = 0usize;
    let mut headings = 0usize;
    let mut paragraphs = 0usize;
    let mut prose_before = Vec::with_capacity(n + 1);
    let mut prose_after = Vec::with_capacity(n + 1);
    let mut prefix = Vec::with_capacity(n + 1);
    prose_before.push(0usize);
    prose_after.push(0usize);
    prefix.push(0usize);

    for i in 0..n {
        let b = &blocks[i];
        let last_b = &blocks[n - 1 - i];
        total += b.word_count;
        if b.tag == "h1" {
            headings += 1;
        }
        if b.tag == "p" {
            paragraphs += 1;
        }
        let len = b.word_count.saturating_sub(b.link_word_count);
        prefix.push(prefix[i] + len);
        prose_before.push(prose_before[i].max(len));
        prose_after
            .push(prose_after[i].max(last_b.word_count.saturating_sub(last_b.link_word_count)));
    }

    let mut longest = 0usize;
    let mut links = 0usize;
    for i in 0..n {
        let b = &blocks[i];
        *counts.entry(b.text.clone()).or_insert(0) += 1;
        links += b.link_word_count;
        if b.word_count > blocks[longest].word_count {
            longest = i;
        }
        let c = b.context;
        let evidence = if b.is_hidden
            || c.in_nav
            || c.in_footer
            || c.in_aside
            || c.chrome_flags != 0
            || b.word_count == 0
        {
            0.0
        } else {
            let free = (b.word_count as f64) - (b.link_word_count as f64);
            (free * free) / (b.word_count as f64)
        };

        let mut path = Vec::new();
        let mut cur = Some(b.element);
        while let Some(pid) = cur {
            if stop_at_root && pid == 0 {
                break;
            }
            let stat_idx = match by_node[pid] {
                Some(idx) => idx,
                None => {
                    let idx = stats.len();
                    by_node[pid] = Some(idx);
                    stats.push(ContainerStat {
                        node: pid,
                        first: i,
                        last: i,
                        density: 0.0,
                        count: 0,
                        words: 0,
                        linked: 0,
                        prose: 0,
                        longest: 0,
                        paras: 0,
                        repeated_n: 0,
                        ordinal: 0,
                        repeated_words: 0,
                        label: None,
                        summary_vec: None,
                    });
                    idx
                }
            };
            let z = &mut stats[stat_idx];
            if !path.is_empty() && path.len() <= 5 {
                z.density += evidence / (path.len() as f64);
            }
            path.push(stat_idx);
            z.last = i;
            z.count += 1;
            z.words += b.word_count;
            z.linked += b.link_word_count;
            z.prose += b.word_count.saturating_sub(b.link_word_count);
            if b.word_count > z.longest {
                z.longest = b.word_count;
            }
            if b.tag == "p" {
                z.paras += 1;
            }
            cur = root.nodes[pid].parent;
        }
        paths.push(path);
    }

    let total_free = total.saturating_sub(links);

    // Adjacent repeated sibling elements
    let mut path_info: HashMap<(NodeId, String), (usize, usize, Vec<usize>)> = HashMap::new();
    for (idx, z) in stats.iter().enumerate() {
        let Some(parent_id) = root.nodes[z.node].parent else {
            continue;
        };
        let p = &root.nodes[z.node];
        let sig = format!("{} {}", p.tag, p.attr("class").unwrap_or(""));
        let entry = path_info
            .entry((parent_id, sig))
            .or_insert_with(|| (0, 0, Vec::new()));
        let ord = entry.0;
        entry.0 += 1;
        entry.1 += z.words;
        entry.2.push(idx);
        let _ = ord;
    }
    for (count, total_w, members) in path_info.into_values() {
        for (ord, idx) in members.into_iter().enumerate() {
            stats[idx].repeated_n = count;
            stats[idx].ordinal = ord;
            stats[idx].repeated_words = total_w;
        }
    }

    let doc: [f64; 13] = [
        n as f64,
        total as f64,
        ratio(links as f64, total as f64),
        blocks.get(longest).map(|b| b.word_count).unwrap_or(0) as f64,
        headings as f64,
        paragraphs as f64,
        root.find_all(0, "article").len() as f64,
        meta.jsonld_articles.len() as f64,
        if meta.og_type.as_deref() == Some("article") {
            1.0
        } else {
            0.0
        },
        meta.meta_dates.len() as f64,
        meta.meta_authors.len() as f64,
        if meta.og_title.as_deref().is_some_and(|s| !s.is_empty()) {
            1.0
        } else {
            0.0
        },
        ratio(total as f64, n as f64),
    ];

    // Precompute summary_vec for all stats
    for z in &mut stats {
        let _ = compute_summary(z, total_free, n, longest);
    }

    // Downweight containers dominated by navigation
    let mut peak = 0.0f64;
    let mut winner: Option<usize> = None;
    for (idx, z) in stats.iter_mut().enumerate() {
        if z.words > 0 {
            z.density *= 1.0 - (z.linked as f64 / z.words as f64);
        }
        if z.density > peak {
            peak = z.density;
            winner = Some(idx);
        }
    }
    if peak == 0.0 {
        peak = 1.0;
    }

    // Cache depth label regexes
    let mut label_cache: HashMap<String, [f64; 6]> = HashMap::new();
    for z in &mut stats {
        let p = &root.nodes[z.node];
        z.label = Some(format!(
            "{} {} {}",
            p.attr("class").unwrap_or(""),
            p.attr("id").unwrap_or(""),
            p.attr("role").unwrap_or(""),
        ));
    }

    // Mark block uniqueness
    for b in &mut blocks {
        b.unique = counts.get(&b.text).copied().unwrap_or(0) == 1;
    }

    let body: Vec<BodyFeatureRow> = (0..n)
        .map(|i| {
            let b = &blocks[i];
            let p_id = b.element;
            let p = &root.nodes[p_id];
            let c = b.context;
            let path = &paths[i];

            let mut rel = 0.0f64;
            for &sidx in path.iter().skip(1).take(5) {
                rel = rel.max(stats[sidx].density);
            }
            let free = (b.word_count as f64) - (b.link_word_count as f64);
            let win_dist = winner
                .and_then(|w| path.iter().skip(1).position(|&idx| idx == w))
                .map(|pos| pos as f64)
                .unwrap_or(-1.0);
            let p1_density = path.get(1).map(|&idx| stats[idx].density).unwrap_or(0.0);
            let p2_density = path.get(2).map(|&idx| stats[idx].density).unwrap_or(0.0);
            let section = [
                free,
                if b.word_count == 0 {
                    f64::NAN
                } else {
                    b.text.encode_utf16().count() as f64 / b.word_count as f64
                },
                free / peak,
                win_dist,
                rel / peak,
                p1_density / peak,
                p2_density / peak,
                peak,
            ];

            // depthStats
            let mut sig = String::new();
            for (j, &sidx) in path.iter().take(5).enumerate() {
                if j > 0 {
                    sig.push(' ');
                }
                if let Some(ref lbl) = stats[sidx].label {
                    sig.push_str(lbl);
                }
            }
            let depth_vec = *label_cache.entry(sig).or_insert_with_key(|s| {
                let bf = |v: bool| if v { 1.0 } else { 0.0 };
                [
                    bf(DEPTH_COMMENT_RE.is_match(s)),
                    bf(DEPTH_CHROME_RE.is_match(s)),
                    bf(DEPTH_META_RE.is_match(s)),
                    bf(DEPTH_PROSE_RE.is_match(s)),
                    bf(DEPTH_MEDIA_RE.is_match(s)),
                    bf(DEPTH_NAV_RE.is_match(s)),
                ]
            });

            let bf = |v: bool| if v { 1.0 } else { 0.0 };
            let mut f = Vec::with_capacity(137);
            f.extend_from_slice(&structural(&root, p_id));
            f.extend_from_slice(&depth_vec);
            f.extend_from_slice(&repeats_vec(path.get(1).map(|&idx| &stats[idx])));
            f.extend_from_slice(&repeats_vec(path.get(2).map(|&idx| &stats[idx])));
            f.push(bf(b.tag == "blockquote"));
            f.push(bf(p.attr("itemprop") == Some("text")));
            f.push(bf(BOILERPLATE_TEXT_RE.is_match(&b.text)));
            f.push(bf(SENTENCE_END_RE.is_match(&b.text)));
            f.push(i as f64);
            f.push((n - 1 - i) as f64);
            f.push(ratio(i as f64, n as f64));
            f.push(b.word_count as f64);
            f.push(b.link_word_count as f64);
            f.push(b.link_count as f64);
            f.push(ratio(b.link_word_count as f64, b.word_count as f64));
            f.push(bf(b.tag == "p"));
            f.push(bf(b.tag == "h1"));
            f.push(bf(matches!(
                b.tag.as_str(),
                "h2" | "h3" | "h4" | "h5" | "h6"
            )));
            f.push(bf(b.tag == "li"));
            f.push(bf(b.tag == "table"));
            f.push(bf(b.tag == "pre"));
            f.push(bf(b.tag == "div"));
            f.push(bf(b.tag == "a"));
            f.push(bf(c.in_code));
            f.push(counts.get(&b.text).copied().unwrap_or(0) as f64);
            f.push(ratio(prefix[i] as f64, total_free as f64));
            f.push(ratio(prefix[i + 1] as f64, total_free as f64));
            f.push((p_id as isize - h1.unwrap_or(0) as isize) as f64);
            let punct_count = b
                .text
                .bytes()
                .filter(|ch| matches!(ch, b',' | b'.' | b':' | b';' | b'?' | b'!'))
                .count();
            f.push(punct_count as f64);
            f.push(bf(equal_key(&b.text, &heading_key)));
            f.push(path.len() as f64);
            f.push(prose_before[i] as f64);
            f.push(prose_after[n - i - 1] as f64);
            f.push(bf(p
                .parent
                .is_some_and(|pid| root.nodes[pid].tag == "article")));
            f.push(bf(p
                .parent
                .is_some_and(|pid| root.nodes[pid].tag == "main")));
            f.push(bf(b.tag == "figcaption"));
            f.push(bf(c.in_button));
            f.push(bf(c.in_form));
            f.push(b.text.encode_utf16().count() as f64);
            f.push(bf(b.text.ends_with('.')));
            f.push(bf(p.attr("role") == Some("heading")));
            f.push(bf(p.attr("itemprop") == Some("articleBody")));

            for j in [-2isize, -1, 1, 2] {
                let qi = i as isize + j;
                if qi >= 0 && (qi as usize) < n {
                    let q = &blocks[qi as usize];
                    f.push(q.word_count as f64);
                    f.push(q.link_word_count as f64);
                    f.push(bf(root.nodes[q.element].parent == p.parent));
                    f.push(bf(q.tag == "p"));
                } else {
                    f.push(-1.0);
                    f.push(-1.0);
                    f.push(0.0);
                    f.push(0.0);
                }
            }
            for w in [3usize, 10] {
                f.push((prefix[i] - prefix[i.saturating_sub(w)]) as f64);
                f.push((prefix[(i + w + 1).min(n)] - prefix[i + 1]) as f64);
            }
            for pos in [1usize, 2] {
                if path.is_empty() {
                    f.extend_from_slice(&[0.0; 10]);
                } else {
                    let idx = path[pos.min(path.len() - 1)];
                    f.extend_from_slice(&stats[idx].summary_vec.unwrap_or([0.0; 10]));
                }
            }
            f.extend_from_slice(&doc);
            f.extend_from_slice(&section);
            debug_assert_eq!(f.len(), 137);
            BodyFeatureRow {
                x: f,
                value: b.text.clone(),
            }
        })
        .collect();

    let (title, author, date) = sources(&meta, &root, &blocks, url, &datelines);

    PageFeaturesData {
        root,
        meta,
        blocks,
        schema,
        body,
        doc,
        title,
        author,
        date,
        stats,
        by_node,
        prose_before,
        prose_after,
        total_words: total,
        total_free,
        longest_idx: longest,
        heading_key,
        h1,
        include_roots,
    }
}

impl PageFeaturesData {
    pub fn roots(&self) -> Vec<RootCandidate> {
        if !self.include_roots {
            return Vec::new();
        }
        let n = self.blocks.len();
        let mut intros: HashMap<usize, String> = HashMap::new();
        let mut rows = Vec::new();
        let bf = |v: bool| if v { 1.0 } else { 0.0 };

        for z in &self.stats {
            let p = &self.root.nodes[z.node];
            if !matches!(
                p.tag.as_str(),
                "#document"
                    | "main"
                    | "body"
                    | "div"
                    | "article"
                    | "section"
                    | "form"
                    | "td"
                    | "blockquote"
            ) {
                continue;
            }
            let signature = format!(
                "{} {} {}",
                p.attr("class").unwrap_or(""),
                p.attr("id").unwrap_or(""),
                p.attr("data-testid").unwrap_or(""),
            );
            let parent_stat = p
                .parent
                .and_then(|pid| self.by_node.get(pid).copied().flatten())
                .map(|idx| &self.stats[idx]);
            let parent_cls = p
                .parent
                .and_then(|pid| self.root.nodes[pid].attr("class"))
                .unwrap_or("");
            let sig_with_parent = format!("{signature} {parent_cls}");

            let first_text = &self.blocks[z.first].text;
            let intro_match = if !self.heading_key.is_empty() {
                let intro = intros.entry(z.first).or_insert_with(|| {
                    let prefix48: String = first_text.chars().take(48).collect();
                    key(&prefix48)
                });
                self.heading_key.contains(intro.as_str())
            } else {
                false
            };
            let exact_match =
                !self.heading_key.is_empty() && equal_key(first_text, &self.heading_key);

            let mut x = Vec::with_capacity(53);
            x.extend_from_slice(&z.summary_vec.unwrap_or([0.0; 10]));
            x.extend_from_slice(&repeats_vec(Some(z)));
            x.extend_from_slice(&repeats_vec(parent_stat));
            x.push(bf(p.has_attr("hidden")));
            x.push(bf(p.tag == "article"));
            x.push(bf(p.tag == "main" || p.attr("role") == Some("main")));
            x.push(bf(p.tag == "body" || z.node == 0));
            x.push(bf(p.tag == "div"));
            x.push(bf(matches!(
                p.attr("itemprop"),
                Some("articleBody") | Some("text")
            )));
            x.push(bf(ROOT_CONTENT_RE.is_match(&signature)));
            x.push(bf(ROOT_POST_RE.is_match(&signature)));
            x.push(bf(ROOT_PERMALINK_RE.is_match(&sig_with_parent)));
            x.push(bf(ROOT_CHROME_RE.is_match(&signature)));
            x.push(p.context.chrome_count() as f64);
            x.push(bf(p.context.in_aside));
            x.push(bf(p.context.in_nav));
            x.push(bf(p.context.in_header));
            x.push(bf(p.context.in_article));
            x.push(bf(self.h1.is_some_and(|h| p.node_id < h && p.stop >= h)));
            x.push(ratio(
                z.words as f64,
                parent_stat.map(|ps| ps.words as f64).unwrap_or(0.0),
            ));
            x.push(ratio(z.count as f64, n as f64));
            x.push(ratio(z.words as f64, self.total_words as f64));
            x.push(self.prose_before[z.first] as f64);
            x.push(self.prose_after[n - 1 - z.last] as f64);
            x.push(bf(intro_match));
            x.push(bf(exact_match));
            x.push(bf(parent_stat.is_some_and(|ps| ps.count == z.count)));
            x.extend_from_slice(&self.doc);
            debug_assert_eq!(x.len(), 53);
            rows.push(RootCandidate { node: z.node, x });
        }
        let _ = (self.total_free, self.longest_idx);
        rows
    }

    /// 14-feature page-level intent vector (`research/v10/page.js`).
    pub fn page_intent_features(&self, scores: &[f64]) -> [f64; 14] {
        let mut peak = 0.0f64;
        let mut prices = 0usize;
        let mut selected = 0usize;
        for (i, b) in self.blocks.iter().enumerate() {
            let s = scores[i];
            if s > peak {
                peak = s;
            }
            let free = b.word_count.saturating_sub(b.link_word_count);
            if s >= 0.5 {
                selected += free;
            }
            if free < 10 && PRICE_RE.is_match(&b.text) {
                prices += 1;
            }
        }
        let words = if self.doc[1] == 0.0 { 1.0 } else { self.doc[1] };
        let mut product = self
            .meta
            .og_type
            .as_deref()
            .is_some_and(|t| OG_PRODUCT_RE.is_match(t));
        let mut catalog = false;
        for item in &self.schema {
            let Some(ty) = item.get("@type") else {
                continue;
            };
            let types: Vec<&str> = match ty {
                Value::String(s) => vec![s.as_str()],
                Value::Array(arr) => arr.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            };
            for t in types {
                if SCHEMA_PRODUCT_RE.is_match(t) {
                    product = true;
                }
                if SCHEMA_CATALOG_RE.is_match(t) {
                    catalog = true;
                }
            }
        }
        let order_len = self.root.nodes.len().saturating_sub(1) as f64;
        [
            self.date.len() as f64,
            if product { 1.0 } else { 0.0 },
            self.meta
                .jsonld_articles
                .iter()
                .filter(|a| a.is_article_type)
                .count() as f64,
            self.root.find_all(0, "button").len() as f64,
            prices as f64,
            if catalog { 1.0 } else { 0.0 },
            if self.meta.og_type.as_deref() == Some("website") {
                1.0
            } else {
                0.0
            },
            self.root.find_all(0, "select").len() as f64,
            self.meta
                .meta_dates
                .iter()
                .filter(|d| !d.is_modified_only)
                .count() as f64,
            peak,
            order_len / words,
            self.doc[8],
            selected as f64 / words,
            self.root.find_all(0, "input").len() as f64,
        ]
    }
}
