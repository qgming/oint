//! Author / byline candidate aggregation and 70-feature vector extraction.
//!
//! Ported from Webxtract v0.0.7 (`research/v10/author.js`, MIT License).

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;

use crate::webxtract::html_tree::{
    AtomicBlock, CHROME_COMMENT, Child, DomTree, EXT_AUTHOR, EXT_BYLINE, NodeId,
};
use crate::webxtract::metadata::PageMetadata;

#[derive(Clone, Debug)]
pub struct AuthorCandidate {
    pub value: String,
    pub x: Vec<f64>,
}

static SPLIT_NAMES_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(?:and|&)\s+|\s*[,;|·•]\s*").unwrap());
static CUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:(?:written|posted|published|created|edited|contributed)\s+by|authors?|by)\s*:?\s+")
        .unwrap()
});
static LEADING_CUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:(?:written|posted|created|published|contributed)\s+by|authors?|by)\b\s*[:\-]?\s*",
    )
    .unwrap()
});
static PROFILE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)/(?:authors?|people|contributors?|profile|writers?|users?)/|/@[^/]+").unwrap()
});
static CALENDAR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:19|20)\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d")
        .unwrap()
});
static URL_START_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(?:https?:|/)").unwrap());
static LEADING_AND_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(?:and |& )").unwrap());
static ON_AT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s+(?:on|at)\s+").unwrap());
static DATE_AFTER_ON_AT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:\d|[a-z]{2,}\s+\d)").unwrap());
static TRIM_EDGE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\s:·\[\(]+|[\s\]\)]+$").unwrap());
static WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static HAS_LETTER_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{L}").unwrap());
static PREV_BY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bby\s*$").unwrap());
static META_AUTHOR_KEY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:^|\s|:)author(?:\s|$)|^creator\b").unwrap());
static META_CREATOR_EXTRA_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:fediverse:creator|twitter:site|byl|byline|dc\.creator\.name)$").unwrap()
});
static REL_ME_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bme\b").unwrap());
static AVATAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)avatar|author|profile").unwrap());
static AVATAR_ALT_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:avatar|photo|portrait)(?: of| for)?\s+").unwrap());
static TITLE_BY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:posts|articles|more)\s+by\s").unwrap());
static STRIP_TITLE_BY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^.*?\bby\s+").unwrap());
static COPY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:©|copyright)\s*(?:\(c\)\s*)?(?:\d{4}(?:\s*[-–]\s*\d{2,4})?\s*)?([\p{L}][\p{L}\p{M}'’ -]{1,70}?)(?:[.,|•]|\s+all rights|$)",
    )
    .unwrap()
});
static BEFORE_CUE_SEP_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[|•·:—–-]\s*$").unwrap());
static PURE_NAME_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{L}\p{M} .’'-]+$").unwrap());
static DATE_TRAILING_NAME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:\d{4}\s*[-–—·|,]?\s*)([^\d]+)$").unwrap());
static HAS_DIGIT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d").unwrap());
static SPECIAL_PUNCT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[|@/:]").unwrap());
static STARTS_UPPER_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{Lu}").unwrap());
static TWO_CAP_WORDS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\p{Lu}[\p{L}’'-]+ \p{Lu}").unwrap());
static ORG_WORD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:team|staff|editorial|editors?|news|blog|support)\b").unwrap()
});
static ENDS_SENTENCE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.!?]$").unwrap());
static NAME_CHARS_ONLY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{L}\p{M}\s.'’-]+$").unwrap());

fn strip_on_at_date(s: &str) -> &str {
    for m in ON_AT_RE.find_iter(s) {
        let rest = &s[m.end()..];
        if DATE_AFTER_ON_AT_RE.is_match(rest) {
            return &s[..m.start()];
        }
    }
    s
}

struct PersonAgg {
    value: String,
    bits: [u8; 23],
    hits: usize,
    visible: usize,
    clean: usize,
    credit: usize,
    first: f64,
    near: f64,
    time: f64,
    prior: usize,
    comment: usize,
    by: usize,
    link: usize,
    linked_name: usize,
    sig: usize,
}

impl PersonAgg {
    fn new(value: String) -> Self {
        Self {
            value,
            bits: [0; 23],
            hits: 0,
            visible: 0,
            clean: 0,
            credit: 0,
            first: f64::INFINITY,
            near: f64::INFINITY,
            time: f64::INFINITY,
            prior: 0,
            comment: 0,
            by: 0,
            link: 0,
            linked_name: 0,
            sig: 0,
        }
    }
}

pub fn bylines(
    meta: &PageMetadata,
    tree: &DomTree,
    blocks: &[AtomicBlock],
    key_fn: impl Fn(&str) -> String,
) -> Vec<AuthorCandidate> {
    let heading = tree.find(0, "h1");
    let lead = blocks
        .iter()
        .find(|b| b.tag == "p" && b.word_count > 12 && !b.context.is_hidden && !b.context.in_nav)
        .map(|b| b.element);
    let end = blocks.last().map(|b| b.element).unwrap_or(1) as f64;
    let dates: Vec<NodeId> = tree.find_all(0, "time");

    let mut order: Vec<String> = Vec::new();
    let mut people: HashMap<String, PersonAgg> = HashMap::new();

    let mut add = |s: &str, source: usize, n: Option<NodeId>| {
        let utf16_len = s.encode_utf16().count();
        if s.is_empty() || utf16_len > 400 || URL_START_RE.is_match(s) {
            return;
        }
        let trimmed = s.trim();
        let raw = LEADING_CUE_RE.replace(trimmed, "");
        for part in SPLIT_NAMES_RE.split(&raw) {
            let v0 = LEADING_AND_RE.replace(part, "");
            let v1 = strip_on_at_date(&v0);
            let v2 = TRIM_EDGE_RE.replace_all(v1, "");
            let v3 = WS_RE.replace_all(&v2, " ");
            let v = v3.trim();
            if v.encode_utf16().count() > 110 || !HAS_LETTER_RE.is_match(v) {
                continue;
            }
            let k = key_fn(v);
            if !people.contains_key(&k) {
                order.push(k.clone());
                people.insert(k.clone(), PersonAgg::new(v.to_owned()));
            }
            let z = people.get_mut(&k).unwrap();
            z.bits[source] = 1;
            z.hits += 1;

            let Some(nid) = n else {
                continue;
            };
            let node = &tree.nodes[nid];
            let context = node.context;
            let id_f = nid as f64;
            z.first = z.first.min(id_f);
            if let Some(h) = heading {
                z.near = z
                    .near
                    .min((nid as isize - h as isize).unsigned_abs() as f64);
            }
            if let Some(l) = lead
                && nid < l
            {
                z.prior += 1;
            }
            for &dt in dates.iter().take(12) {
                z.time = z
                    .time
                    .min((nid as isize - dt as isize).unsigned_abs() as f64);
            }
            if !context.is_hidden {
                z.visible += 1;
            }
            if context.chrome_flags == 0 && !context.in_nav && !context.in_footer {
                z.clean += 1;
            }
            if context.has_chrome(CHROME_COMMENT) {
                z.comment += 1;
            }
            if node.tag == "a" {
                z.link += 1;
            }
            let prev_is_by = node.parent.is_some_and(|pid| {
                let kids = &tree.nodes[pid].children;
                if let Some(pos) = kids
                    .iter()
                    .position(|c| matches!(*c, Child::Element(cid) if cid == nid))
                    && pos > 0
                    && let Child::Text(prev_txt) = &kids[pos - 1]
                {
                    PREV_BY_RE.is_match(prev_txt)
                } else {
                    false
                }
            });
            if CUE_RE.is_match(s) || prev_is_by {
                z.by += 1;
            }
            if let Some(href) = node.attr("href")
                && PROFILE_RE.is_match(href)
            {
                z.linked_name += 1;
            }
            if context.has_ext(EXT_BYLINE) || context.has_ext(EXT_AUTHOR) {
                z.credit += 1;
            }
            if node.attr("rel") == Some("author") || node.attr("itemprop") == Some("author") {
                z.sig += 1;
            }
        }
    };

    for r in &meta.jsonld_articles {
        for v in &r.authors {
            let src = match v.entity_type {
                "Person" => 0,
                "Organization" => 1,
                _ => 2,
            };
            add(&v.name, src, None);
        }
    }
    for a in &meta.meta_authors {
        if !a.is_url {
            add(&a.value, 3, None);
        }
    }
    if let Some(ref site) = meta.og_site_name {
        add(site, 18, None);
    }

    for nid in 1..tree.nodes.len() {
        let n = &tree.nodes[nid];
        let tag = n.tag.as_str();
        if tag == "meta" {
            let key_attr = n
                .attr("itemprop")
                .or_else(|| n.attr("property"))
                .or_else(|| n.attr("name"))
                .unwrap_or("");
            if META_AUTHOR_KEY_RE.is_match(key_attr)
                && let Some(content) = n.attr("content")
            {
                add(content, 9, None);
            }
            let np = n.attr("name").or_else(|| n.attr("property")).unwrap_or("");
            if META_CREATOR_EXTRA_RE.is_match(np)
                && let Some(content) = n.attr("content")
            {
                add(content, 20, None);
            }
            if n.attr("name") == Some("twitter:creator")
                && let Some(content) = n.attr("content")
            {
                add(content, 10, None);
            }
        }
        if tag == "a" {
            if let Some(href) = n.attr("href") {
                if href.len() >= 7 && href[..7].eq_ignore_ascii_case("mailto:") {
                    let rt = tree.readable_text(nid, false);
                    add(&rt, 19, Some(nid));
                }
                if (href == "/" || href == "./") && n.context.in_header {
                    let rt = tree.readable_text(nid, false);
                    add(&rt, 21, Some(nid));
                }
                if PROFILE_RE.is_match(href) {
                    let rt = tree.readable_text(nid, false);
                    add(&rt, 5, Some(nid));
                }
            }
            if let Some(rel) = n.attr("rel")
                && REL_ME_RE.is_match(rel)
            {
                let rt = tree.readable_text(nid, false);
                add(&rt, 14, Some(nid));
            }
            if let Some(title_attr) = n.attr("title")
                && TITLE_BY_RE.is_match(title_attr)
            {
                let stripped = STRIP_TITLE_BY_RE.replace(title_attr, "");
                add(&stripped, 11, Some(nid));
            }
        }
        if n.attr("itemprop") == Some("name")
            && tree.ancestors(nid).into_iter().any(|aid| {
                matches!(
                    tree.nodes[aid].attr("itemprop"),
                    Some("author") | Some("creator")
                )
            })
        {
            if let Some(c) = n.attr("content").filter(|s| !s.is_empty()) {
                add(c, 15, Some(nid));
            } else {
                let rt = tree.readable_text(nid, false);
                add(&rt, 15, Some(nid));
            }
        }
        if tag == "img"
            && let Some(alt) = n.attr("alt").filter(|s| !s.is_empty())
        {
            let cls_or_src = n
                .attr("class")
                .filter(|s| !s.is_empty())
                .or_else(|| n.attr("src"))
                .unwrap_or("");
            if AVATAR_RE.is_match(cls_or_src) {
                let cleaned = AVATAR_ALT_PREFIX_RE.replace(alt, "");
                add(&cleaned, 16, Some(nid));
            }
        }
        if n.attr("rel") == Some("author") || n.attr("itemprop") == Some("author") {
            if let Some(c) = n.attr("content").filter(|s| !s.is_empty()) {
                add(c, 4, Some(nid));
            } else {
                let rt = tree.readable_text(nid, false);
                add(&rt, 4, Some(nid));
            }
        }
        if matches!(
            tag,
            "a" | "span" | "b" | "strong" | "small" | "address" | "em" | "i"
        ) && (n.context.has_ext(EXT_AUTHOR) || n.context.has_ext(EXT_BYLINE))
        {
            let rt = tree.readable_text(nid, false);
            add(&rt, 6, Some(nid));
        }
    }

    for b in blocks {
        if b.text.encode_utf16().count() > 220 {
            continue;
        }
        let s = b.text.as_str();
        let nid = b.element;
        let has_author_or_byline = b.context.has_ext(EXT_AUTHOR) || b.context.has_ext(EXT_BYLINE);
        if has_author_or_byline {
            add(s, 7, Some(nid));
        }
        if let Some(caps) = COPY_RE.captures(s)
            && let Some(m1) = caps.get(1)
        {
            add(m1.as_str(), 22, Some(nid));
        }
        let has_cal = CALENDAR_RE.is_match(s);
        let m = CUE_RE.find(s).filter(|mat| {
            mat.start() == 0
                || has_author_or_byline
                || has_cal
                || BEFORE_CUE_SEP_RE.is_match(&s[..mat.start()])
        });
        if let Some(mat) = m {
            add(&s[mat.end()..], 8, Some(nid));
        }
        if b.word_count <= 5 && b.word_count > 1 && PURE_NAME_BLOCK_RE.is_match(s) {
            add(s, 12, Some(nid));
        }
        if m.is_some() || has_author_or_byline || has_cal {
            for ch in &tree.nodes[nid].children {
                if let Child::Text(txt) = ch {
                    let tr = txt.trim();
                    if !tr.is_empty() && tr != s {
                        add(txt, 17, Some(nid));
                    }
                }
            }
        }
        if (m.is_some() || has_author_or_byline)
            && has_cal
            && let Some(caps) = DATE_TRAILING_NAME_RE.captures(s)
            && let Some(m1) = caps.get(1)
        {
            add(m1.as_str(), 13, Some(nid));
        }
    }

    let all: Vec<&PersonAgg> = order.iter().map(|k| &people[k]).collect();
    let max_hits = all.iter().map(|v| v.hits).max().unwrap_or(1).max(1) as f64;
    let brand = meta
        .og_site_name
        .as_deref()
        .map(&key_fn)
        .unwrap_or_default();
    let title = meta.page_title.as_deref().map(&key_fn).unwrap_or_default();
    let levels: Vec<i32> = all
        .iter()
        .map(|z| z.bits.iter().map(|&b| b as i32).sum())
        .collect();
    let max_levels = levels.iter().copied().max().unwrap_or(0);
    let leads: Vec<f64> = all.iter().map(|z| z.near.min(z.time)).collect();
    let closest = leads.iter().copied().fold(f64::INFINITY, f64::min);
    let earliest = all
        .iter()
        .position(|z| z.credit > 0 || z.by > 0 || z.sig > 0 || z.linked_name > 0);
    let count = |j: usize| -> f64 { all.iter().map(|z| z.bits[j] as usize).sum::<usize>() as f64 };
    let (c0, c3, c5, c6, c8) = (count(0), count(3), count(5), count(6), count(8));
    let named = all
        .iter()
        .filter(|z| z.bits[..5].iter().any(|&b| b != 0))
        .count() as f64;

    all.iter()
        .enumerate()
        .map(|(i, z)| {
            let s = z.value.as_str();
            let k = key_fn(s);
            let dist = |x: f64| if x.is_finite() { x } else { -1.0 };
            let mut x = Vec::with_capacity(70);
            for &b in &z.bits {
                x.push(b as f64);
            }
            x.push(if leads[i] == closest { 1.0 } else { 0.0 });
            x.push(if earliest == Some(i) { 1.0 } else { 0.0 });
            x.push(c0);
            x.push(c3);
            x.push(c5);
            x.push(c6);
            x.push(c8);
            x.push(z.hits as f64);
            x.push(levels[i] as f64);
            x.push(i as f64);
            x.push(all.len() as f64);
            x.push(s.encode_utf16().count() as f64);
            x.push(s.split(' ').count() as f64);
            x.push(if HAS_DIGIT_RE.is_match(s) { 1.0 } else { 0.0 });
            x.push(if SPECIAL_PUNCT_RE.is_match(s) {
                1.0
            } else {
                0.0
            });
            x.push(if STARTS_UPPER_RE.is_match(s) {
                1.0
            } else {
                0.0
            });
            x.push(if TWO_CAP_WORDS_RE.is_match(s) {
                1.0
            } else {
                0.0
            });
            x.push(if CALENDAR_RE.is_match(s) { 1.0 } else { 0.0 });
            x.push(if k == brand { 1.0 } else { 0.0 });
            x.push(if title.contains(&k) { 1.0 } else { 0.0 });
            x.push(z.hits as f64 / max_hits);
            x.push((levels[i] - max_levels) as f64);
            x.push(named);
            x.push(if !brand.is_empty() && brand.contains(&k) {
                1.0
            } else {
                0.0
            });
            x.push(if !brand.is_empty() && k.contains(&brand) {
                1.0
            } else {
                0.0
            });
            x.push(if s.starts_with('@') { 1.0 } else { 0.0 });
            x.push(if z.bits[18] != 0 && z.visible > 0 {
                1.0
            } else {
                0.0
            });
            x.push(z.visible as f64);
            x.push(z.clean as f64);
            x.push(z.credit as f64);
            x.push(z.comment as f64);
            x.push(z.by as f64);
            x.push(z.prior as f64);
            x.push(z.link as f64);
            x.push(z.linked_name as f64);
            x.push(z.sig as f64);
            x.push(dist(z.near));
            x.push(dist(z.time));
            x.push(dist(z.first));
            x.push(dist(z.first) / end);
            x.push(z.clean as f64 / z.hits as f64);
            x.push(z.comment as f64 / z.hits as f64);
            x.push(if lead.is_some() { 1.0 } else { 0.0 });
            x.push(if heading.is_some() { 1.0 } else { 0.0 });
            x.push(if ORG_WORD_RE.is_match(s) { 1.0 } else { 0.0 });
            x.push(if ENDS_SENTENCE_RE.is_match(s) {
                1.0
            } else {
                0.0
            });
            x.push(if NAME_CHARS_ONLY_RE.is_match(s) {
                1.0
            } else {
                0.0
            });
            debug_assert_eq!(x.len(), 70);
            AuthorCandidate {
                value: z.value.clone(),
                x,
            }
        })
        .collect()
}
