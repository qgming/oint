//! Pure-Rust port of Webxtract v0.0.7 (v10 GBDT ML extraction engine, MIT License).
//!
//! Combines 10 quantized GBDT forests (`page`, `title`, `author`, `date`, `root`,
//! `semantic`, `structure`, `complete`, `passage`, `intent`) with HTML5 DOM parsing,
//! multilingual & CJK date/boilerplate handling, and rich Markdown / plain-text
//! document rendering — with zero JS runtime and zero external model files.

pub mod author;
pub mod dates;
pub mod document;
pub mod edges;
pub mod features;
pub mod forest;
pub mod html_tree;
pub mod metadata;
pub mod prune;

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Instant;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::webxtract::document::{
    ChartItem, CodeBlockItem, EmbedItem, EquationItem, FootnoteItem, ImageItem, MetaTagItem,
    ModelSnapshot, SpanRange, build_document, norm, span_range, url_of,
};
use crate::webxtract::edges::{article_content, article_edges};
use crate::webxtract::features::{CandidateRow, PageFeaturesData, extract_features};
use crate::webxtract::forest::MODELS;
use crate::webxtract::html_tree::{
    AtomicBlock, CHROME_COMMENT, CHROME_SIDEBAR, Child, DomNode, DomTree, EXT_BYLINE, NodeId,
};
use crate::webxtract::metadata::{AuthorScore, ExtractionMetadata, refine_metadata};

pub const MODEL_VERSION: &str = "0.0.7-v10-rust";
const MAX_HTML_BYTES: usize = 10 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExtractError {
    EmptyInput,
    InputTooLarge,
    ParseError(String),
}

impl std::fmt::Display for ExtractError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::EmptyInput => write!(f, "html is empty"),
            Self::InputTooLarge => write!(f, "HTML exceeds 10 MB"),
            Self::ParseError(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for ExtractError {}

#[derive(Clone, Debug)]
pub struct ExtractOptions {
    /// Whether to run rich Markdown & structured element rendering (tables, code, equations, footnotes, discussions).
    pub rich: bool,
    /// Whether to prepend YAML frontmatter to `markdown`.
    pub frontmatter: bool,
    /// Source page URL for resolving relative links/images and domain metadata.
    pub url: Option<String>,
}

impl Default for ExtractOptions {
    fn default() -> Self {
        Self {
            rich: true,
            frontmatter: false,
            url: None,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ExtractedDocument {
    pub model_version: String,
    pub is_article: bool,
    pub is_article_confidence: f64,
    pub title: Option<String>,
    pub title_confidence: f64,
    pub authors: Vec<String>,
    pub author_confidences: Vec<f64>,
    pub byline_confidence: f64,
    pub author_presence: Option<f64>,
    pub published_at: Option<String>,
    pub published_at_raw: Option<String>,
    pub published_at_confidence: f64,
    pub body_text: Option<String>,
    pub body_confidence: f64,
    pub body_block_ids: Vec<usize>,
    // Rich fields
    pub markdown: Option<String>,
    pub author: String,
    pub published: String,
    pub site: String,
    pub domain: String,
    pub description: String,
    pub language: String,
    pub favicon: String,
    pub word_count: usize,
    pub parse_time_ms: u64,
    pub extractor_type: String,
    pub schema_org_data: Vec<Value>,
    pub meta_tags: Vec<MetaTagItem>,
    pub image: Option<String>,
    pub images: Vec<ImageItem>,
    pub embeds: Vec<EmbedItem>,
    pub charts: Vec<ChartItem>,
    pub equations: Vec<EquationItem>,
    pub code_blocks: Vec<CodeBlockItem>,
    pub footnotes: Vec<FootnoteItem>,
}

// ---------------------------------------------------------------------------
// Regexes matching research/v10/index.js
// ---------------------------------------------------------------------------

static HTML_TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[a-zA-Z][^>]*>").unwrap());
static NON_PUB_DATE_ANCESTOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|[\s_-])(?:related|recommend(?:ed|ations)?|more-stories|read-next|footnotes?|endnotes?|references|bibliography|reflist|citation|cite[-_]note|infobox|doc-noteref|fn\d+|updated-at|updated-time)(?:$|[\s_:-])",
    )
    .unwrap()
});
static UPDATED_BEFORE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:updated|modified|revised)\s*(?:on|at)?\s*[:·-]?\s*$").unwrap()
});
static FOOTNOTE_BEFORE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*\d+\s*\w{0,12}\s*$").unwrap());
static FEED_COMMENT_BODY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bfeedCommentBody-").unwrap());
static FEED_PERMALINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bfeedPermalinkUnit-").unwrap());
static ARTICLE_CONTENT_CLS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|\s)(?:[\w-]*article-content|markdown-preview-view|single_post__content|letter-body)(?:\s|$)",
    )
    .unwrap()
});
static RELATED_REC_COMMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)related|recommend|comment").unwrap());
static SENTENCE_END_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.!?。！？]").unwrap());
static PRE_SENTENCE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\p{L}(?:[.!?](?:\s|$)|[。！？])").unwrap());
static META_DESC_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:og:)?description$").unwrap());
static GAP_PROMO_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)related|recommend|promot|newsletter|advert").unwrap());

// ---------------------------------------------------------------------------
// v10 scoring & selection helpers (1:1 port of research/v10/index.js)
// ---------------------------------------------------------------------------

fn cls(node: &DomNode) -> &str {
    node.attr("class").unwrap_or("")
}

fn body_text_of(tree: &DomTree, b: &AtomicBlock) -> String {
    if b.tag != "table" || !b.text.starts_with("- ") || !b.text.contains("\n  - ") {
        return b.text.clone();
    }
    let mut rows = Vec::new();
    for tr in tree.find_all(b.element, "tr") {
        let nearest_table = tree
            .ancestors(tr)
            .into_iter()
            .find(|&a| tree.nodes[a].tag == "table");
        if nearest_table != Some(b.element) {
            continue;
        }
        let cells: Vec<String> = tree.nodes[tr]
            .children
            .iter()
            .filter_map(|c| match c {
                Child::Element(cid) if matches!(tree.nodes[*cid].tag.as_str(), "th" | "td") => {
                    Some(tree.spaced_text(*cid))
                }
                _ => None,
            })
            .collect();
        if !cells.is_empty() {
            rows.push(cells.join(" | "));
        }
    }
    if rows.is_empty() {
        b.text.clone()
    } else {
        rows.join("\n")
    }
}

fn best_candidate<F>(rows: &[CandidateRow], score: F) -> Option<(&CandidateRow, f64)>
where
    F: Fn(&[f64]) -> f64,
{
    let mut top: Option<(&CandidateRow, f64)> = None;
    for row in rows {
        let p = score(&row.x);
        if top.map(|(_, tp)| p > tp).unwrap_or(true) {
            top = Some((row, p));
        }
    }
    top
}

fn publication_dates<'a>(f: &'a PageFeaturesData, url: Option<&str>) -> Vec<&'a CandidateRow> {
    let base_url = url.and_then(|u| Url::parse(u).ok());
    let mut articles_cache: Option<Vec<NodeId>> = None;
    let mut heading_cache: Option<Option<NodeId>> = None;
    let mut containers_cache: Option<HashSet<NodeId>> = None;

    f.date
        .iter()
        .filter(|row| {
            let Some(nid) = row.node else {
                return true;
            };
            if row.bits[0] != 0 || row.bits[1] != 0 || row.bits[4] != 0 || row.bits[9] != 0 {
                return true;
            }
            let mut path = vec![nid];
            path.extend(f.root.ancestors(nid));

            if let Some(&owner) = path.iter().find(|&&n| f.root.nodes[n].tag == "article") {
                let articles = articles_cache.get_or_insert_with(|| f.root.find_all(0, "article"));
                let heading = *heading_cache.get_or_insert_with(|| f.root.find(0, "h1"));
                if articles.len() > 1 && containers_cache.is_none() {
                    let mut set = HashSet::new();
                    for pair in articles.windows(2) {
                        if pair[1] <= f.root.nodes[pair[0]].stop {
                            set.insert(pair[0]);
                        }
                    }
                    containers_cache = Some(set);
                }
                if articles.len() > 1
                    && f.root.find(owner, "h1").is_none()
                    && !path.iter().any(|&n| {
                        let nd = &f.root.nodes[n];
                        nd.tag == "a"
                            && nd.attr("href").is_some()
                            && url.is_some()
                            && url_of(nd.attr("href").unwrap_or(""), base_url.as_ref()).as_deref()
                                == url
                    })
                {
                    let nested_articles = path
                        .iter()
                        .filter(|&&n| f.root.nodes[n].tag == "article")
                        .count();
                    let is_container = containers_cache
                        .as_ref()
                        .map(|s| s.contains(&owner))
                        .unwrap_or(false);
                    if nested_articles > 1
                        || (!is_container
                            && f.root.find_all(owner, "p").len() < 2
                            && match heading {
                                Some(h) => h < owner,
                                None => f.root.find(owner, "a").is_some(),
                            })
                    {
                        return false;
                    }
                }
            }

            if path.iter().any(|&n| {
                let nd = &f.root.nodes[n];
                if nd.tag == "cite" || nd.attr("itemprop") == Some("dateModified") {
                    return true;
                }
                if matches!(nd.tag.as_str(), "html" | "body" | "main") {
                    return false;
                }
                let combined = format!(
                    "{} {} {} {}",
                    cls(nd),
                    nd.attr("id").unwrap_or(""),
                    nd.attr("role").unwrap_or(""),
                    nd.attr("itemprop").unwrap_or("")
                );
                NON_PUB_DATE_ANCESTOR_RE.is_match(&combined)
            }) {
                return false;
            }

            let line = if f.root.nodes[nid].tag == "time" {
                f.root.nodes[nid].parent.unwrap_or(nid)
            } else {
                nid
            };
            let full_val = if f.root.nodes[line].stop.saturating_sub(line) < 24 {
                f.root.spaced_text(line)
            } else {
                f.root.readable_text(nid, false)
            };
            let value: String = full_val.chars().take(360).collect();
            let before = if let Some(pos) = value.find(&row.raw) {
                value[..pos].to_string()
            } else if nid != line {
                let nt = f.root.spaced_text(nid);
                if !nt.is_empty() {
                    value.split(&nt).next().unwrap_or(&value).to_string()
                } else {
                    value.clone()
                }
            } else {
                value.clone()
            };

            !(UPDATED_BEFORE_RE.is_match(&before)
                || (f.root.nodes[line].tag == "p"
                    && f.root.find(line, "sup").is_some()
                    && FOOTNOTE_BEFORE_RE.is_match(&before)))
        })
        .collect()
}

fn content_block(b: &AtomicBlock) -> bool {
    let c = &b.context;
    !b.bio
        && !c.is_hidden
        && !c.in_aside
        && c.chrome_flags == 0
        && !c.has_ext(EXT_BYLINE)
        && !c.in_nav
        && !c.in_header
        && !c.in_footer
        && !c.in_form
        && !c.in_button
        && b.link_word_count * 4 < b.word_count
}

fn is_prose(b: &AtomicBlock) -> bool {
    b.tag == "p" && content_block(b)
}

fn page_score(f: &PageFeaturesData, scores: &[f64]) -> f64 {
    let page = MODELS.page.eval(&f.doc);
    if !(0.25..0.5).contains(&page) {
        return page;
    }
    let mut parent: Option<NodeId> = None;
    let mut count = 0usize;
    let mut sum = 0.0f64;
    let mut words = 0usize;
    for (i, &sc) in scores.iter().enumerate() {
        let b = &f.blocks[i];
        if sc < 0.5 || !is_prose(b) {
            parent = None;
            continue;
        }
        let p = f.root.nodes[b.element].parent;
        if parent != p {
            parent = p;
            count = 0;
            sum = 0.0;
            words = 0;
        }
        sum += sc;
        count += 1;
        words += b.word_count.saturating_sub(b.link_word_count);
        if count >= 3 && words >= 80 && sum / (count as f64) >= 0.75 {
            return (page + sum / (count as f64)) / 2.0;
        }
    }
    page
}

#[derive(Default)]
struct SectionRun<'tree> {
    first: usize,
    style: &'tree str,
    hits: usize,
    words: usize,
    gaps: usize,
    missing: usize,
    end: usize,
}

fn continue_section(
    tree: &DomTree,
    blocks: &[AtomicBlock],
    selected: Vec<usize>,
    scores: &[f64],
) -> Vec<usize> {
    if selected.len() < 3 {
        return selected;
    }
    let mut sections = HashMap::new();
    for (index, block) in blocks.iter().enumerate().skip(selected[0]) {
        if !is_prose(block) {
            continue;
        }
        let Some(parent) = tree.nodes[block.element].parent else {
            continue;
        };
        let style = cls(&tree.nodes[block.element]);
        let run = match sections.entry(parent) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(_) if scores[index] < 0.5 => continue,
            Entry::Vacant(entry) => entry.insert(SectionRun {
                first: index,
                end: index,
                style,
                ..Default::default()
            }),
        };
        if style != run.style {
            continue;
        }
        if scores[index] >= 0.5 {
            run.hits += 1;
            run.words += block.word_count;
        } else if run.hits >= 3 && run.words >= 80 {
            run.gaps += 1;
            run.missing += block.word_count;
            run.end = index;
        }
    }
    sections.retain(|_, r| r.gaps >= 3 && r.missing >= 80);
    if sections.is_empty() {
        return selected;
    }
    let mut result = Vec::with_capacity(selected.len() + 8);
    let mut cursor = 0usize;
    for (index, block) in blocks.iter().enumerate().skip(selected[0]) {
        if selected.get(cursor) == Some(&index) {
            result.push(index);
            cursor += 1;
            continue;
        }
        let Some(parent) = tree.nodes[block.element].parent else {
            continue;
        };
        let key_parent = if block.tag == "li" {
            tree.nodes[parent].parent.unwrap_or(parent)
        } else {
            parent
        };
        let Some(run) = sections.get(&key_parent) else {
            continue;
        };
        if index <= run.first || index > run.end || !content_block(block) {
            continue;
        }
        let keep = if block.tag == "p" {
            cls(&tree.nodes[block.element]) == run.style
        } else {
            matches!(
                block.tag.as_str(),
                "h2" | "h3" | "h4" | "h5" | "h6" | "pre" | "li" | "blockquote"
            )
        };
        if keep {
            result.push(index);
        }
    }
    result
}

fn restore_prose(f: &PageFeaturesData, selected: &mut Vec<usize>, scores: &[f64]) {
    if selected.is_empty() {
        return;
    }
    let first = selected[0];
    if first > 0 {
        let prev = &f.blocks[first - 1];
        if prev.tag == "p"
            && prev.text.encode_utf16().count() >= 50
            && !f.root.nodes[prev.element].context.is_hidden
            && !f.root.ancestors(prev.element).iter().any(|&a| {
                matches!(
                    f.root.nodes[a].tag.as_str(),
                    "aside" | "nav" | "footer" | "a"
                )
            })
        {
            let prev_norm = norm(&prev.text);
            let matches_desc = f.root.find_all(0, "meta").into_iter().any(|mid| {
                let m = &f.root.nodes[mid];
                let k = m.attr("name").or_else(|| m.attr("property")).unwrap_or("");
                META_DESC_RE.is_match(k) && norm(m.attr("content").unwrap_or("")) == prev_norm
            });
            if matches_desc {
                selected.insert(0, first - 1);
            }
        }
    }

    let mut j = selected.len();
    while j > 1 {
        j -= 1;
        let lo = selected[j - 1];
        let hi = selected[j];
        if hi - lo < 2 || hi - lo > 3 || scores[lo].min(scores[hi]) < 0.85 {
            continue;
        }
        let left = &f.blocks[lo];
        let right = &f.blocks[hi];
        let parent = f.root.nodes[left.element].parent;
        if left.tag != "p"
            || right.tag != "p"
            || parent.is_none()
            || parent != f.root.nodes[right.element].parent
        {
            continue;
        }
        let parent_id = parent.unwrap();
        let mut gap = Vec::new();
        for (k, &score) in scores.iter().enumerate().take(hi).skip(lo + 1) {
            let mid = &f.blocks[k];
            if score < 0.35 || mid.text.encode_utf16().count() < 80 || !is_prose(mid) {
                break;
            }
            let path = f.root.ancestors(mid.element);
            if !path.contains(&parent_id) {
                break;
            }
            let bad = std::iter::once(mid.element)
                .chain(path.iter().copied())
                .any(|n| {
                    f.root.nodes[n].tag == "a" || GAP_PROMO_RE.is_match(cls(&f.root.nodes[n]))
                });
            if bad {
                break;
            }
            gap.push(k);
        }
        if gap.len() == hi - lo - 1 {
            for (offset, idx) in gap.into_iter().enumerate() {
                selected.insert(j + offset, idx);
            }
        }
    }
}

struct RecoveredRun {
    start: usize,
    end: usize,
    confidence: f64,
    brief: bool,
}

fn recover_prose(f: &PageFeaturesData, scores: &[f64], page: f64) -> Option<RecoveredRun> {
    let blocks = &f.blocks;
    let heading = f.root.find(0, "h1");
    let article =
        f.meta.og_type.as_deref() == Some("article") || !f.meta.jsonld_articles.is_empty();
    let mut best: Option<RecoveredRun> = None;
    let mut parent: Option<NodeId> = None;
    let mut start = 0usize;
    let mut sum = 0.0f64;
    let mut local = 0.0f64;
    let mut longest = 0usize;
    let mut weight = 0.0f64;
    let mut words = 0usize;

    for (i, b) in blocks.iter().enumerate() {
        let valid_tag = matches!(
            b.tag.as_str(),
            "p" | "div" | "#inline" | "blockquote" | "pre" | "table"
        );
        let pre_bad = b.tag == "pre" && !PRE_SENTENCE_RE.is_match(&b.text);
        let table_bad = b.tag == "table"
            && f.root.find(b.element, "p").is_none()
            && f.root.find(b.element, "br").is_none()
            && !SENTENCE_END_RE.is_match(&b.text);
        if !content_block(b) || !valid_tag || pre_bad || table_bad {
            words = 0;
            continue;
        }
        let bp = f.root.nodes[b.element].parent;
        if words == 0 || bp != parent {
            parent = bp;
            start = i;
            local = 0.0;
            sum = 0.0;
            words = 0;
            longest = 0;
        }
        let n = b.word_count.saturating_sub(b.link_word_count);
        longest = longest.max(n);
        words += n;
        sum += scores[i] * (n as f64);
        local += MODELS.passage.eval(&f.body[i].x) * (n as f64);
        if longest < 15 || sum <= weight || words == 0 {
            continue;
        }
        let vote = sum / (words as f64);
        let sentence = SENTENCE_END_RE.is_match(&b.text);
        let anchored = (article || heading.map(|h| h < b.element).unwrap_or(false)) && sentence;
        let corroborated = vote >= 0.5 && local >= (words as f64) * 0.5;
        let is_product = f
            .meta
            .og_type
            .as_deref()
            .map(|t| t.starts_with("product"))
            .unwrap_or(false);
        let brief = anchored
            && corroborated
            && !is_product
            && (f.doc[6] <= 1.0 || (f.doc[4] == 1.0 && f.meta.og_title.is_some()));
        if !brief && words < if start == i { 60 } else { 40 } {
            continue;
        }
        let mut confidence = page;
        if page < 0.5 {
            let sustained = start != i || (words >= 80 && sentence);
            confidence =
                if brief || (sustained && corroborated) || (blocks.len() == 1 && words >= 160) {
                    vote
                } else {
                    (page + vote) / 2.0
                };
        }
        if vote < 0.25 || confidence < 0.5 {
            continue;
        }
        best = Some(RecoveredRun {
            start,
            end: i,
            confidence,
            brief,
        });
        weight = sum;
    }
    best
}

fn passage_scores(f: &PageFeaturesData, raw: &[f64]) -> (Vec<f64>, usize) {
    let mut alt: Vec<Option<f64>> = vec![None; raw.len()];
    let mut mass = 0usize;
    let mut added = 0usize;
    let mut lost = 0usize;

    for (i, &r) in raw.iter().enumerate() {
        let b = &f.blocks[i];
        let w = b.word_count.saturating_sub(b.link_word_count);
        if r >= 0.5 {
            mass += b.word_count;
        } else if w >= 15
            && !b.is_hidden
            && !b.context.has_chrome(CHROME_COMMENT)
            && !b.context.has_chrome(CHROME_SIDEBAR)
            && b.unique
            && !matches!(b.tag.as_str(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6")
        {
            let p = MODELS.passage.eval(&f.body[i].x);
            alt[i] = Some(p);
            if p >= 0.5 {
                added += w;
            }
        }
    }

    if mass > 0 && added == 0 {
        return (raw.to_vec(), mass);
    }
    if mass > 0 && added * 4 <= mass {
        for (i, &r) in raw.iter().enumerate() {
            let b = &f.blocks[i];
            let w = b.word_count.saturating_sub(b.link_word_count);
            if r >= 0.5 && w >= 15 {
                let p = MODELS.passage.eval(&f.body[i].x);
                alt[i] = Some(p);
                if p < 0.25 {
                    lost += w;
                }
            }
        }
        if (added + lost) * 4 <= mass {
            return (raw.to_vec(), mass);
        }
    }

    let last_idx = raw.len().saturating_sub(1);
    let scores = raw
        .iter()
        .enumerate()
        .map(|(i, &p)| {
            let b = &f.blocks[i];
            if mass > 0
                && ((p >= 0.85 && b.tag == "p")
                    || (!b.unique && b.word_count >= 15)
                    || b.context.has_chrome(CHROME_COMMENT)
                    || (b.word_count < 15 && p < 0.25 && (i == last_idx || i == 0)))
            {
                return p;
            }
            let a = alt[i].unwrap_or_else(|| MODELS.passage.eval(&f.body[i].x));
            (2.0 * a + p) / 3.0
        })
        .collect();
    (scores, mass)
}

fn document_root(f: &PageFeaturesData, articles: &[NodeId], selected: &[usize]) -> Option<NodeId> {
    let mut candidates: Vec<NodeId> = Vec::new();
    let page_title = f.meta.page_title.as_deref().unwrap_or("");

    for nid in 1..f.root.nodes.len() {
        let n = &f.root.nodes[nid];
        if n.tag == "div"
            && n.has_attr("hidden")
            && n.attr("role") != Some("tabpanel")
            && !f
                .root
                .ancestors(nid)
                .iter()
                .any(|&a| f.root.nodes[a].attr("role") == Some("tabpanel"))
            && f.root.find(nid, "h1").is_some()
            && !selected.is_empty()
            && selected
                .iter()
                .all(|&i| f.blocks[i].element >= nid && f.blocks[i].element <= n.stop)
            && selected
                .iter()
                .any(|&i| f.blocks[i].tag == "p" && f.blocks[i].text.encode_utf16().count() > 100)
        {
            return Some(nid);
        }

        if n.attr("data-testid") == Some("twitterArticleRichTextView")
            && f.root
                .ancestors(nid)
                .iter()
                .any(|&q| f.root.nodes[q].attr("data-testid") == Some("twitterArticleReadView"))
            && !n.context.is_hidden
        {
            return Some(nid);
        }

        if n.context.is_hidden
            && cls(n).contains("letter-body")
            && f.root.find(nid, "h1").is_some()
            && !selected.is_empty()
            && selected.iter().all(|&i| {
                let b = &f.blocks[i];
                b.tag != "p" || f.root.ancestors(b.element).contains(&nid)
            })
            && selected.iter().any(|&i| f.blocks[i].tag == "p")
            && !f
                .root
                .ancestors(nid)
                .iter()
                .any(|&a| f.root.nodes[a].attr("role") == Some("tabpanel"))
        {
            return Some(nid);
        }

        if n.context.is_hidden || !matches!(n.tag.as_str(), "div" | "section") {
            continue;
        }
        let c = cls(n);
        if FEED_COMMENT_BODY_RE.is_match(c) {
            let intro: String = norm(&f.root.spaced_text(nid)).chars().take(40).collect();
            if f.root
                .ancestors(nid)
                .iter()
                .any(|&a| FEED_PERMALINK_RE.is_match(cls(&f.root.nodes[a])))
                || (intro.chars().count() >= 24 && page_title.contains(&intro))
            {
                return Some(nid);
            }
        }

        if c.contains("letter-body") {
            let sibling_email_meta = n
                .parent
                .map(|pid| {
                    f.root.nodes[pid].children.iter().any(|ch| match ch {
                        Child::Element(cid) => f.root.nodes[*cid].has_class("email-meta"),
                        Child::Text(_) => false,
                    })
                })
                .unwrap_or(false);
            if sibling_email_meta
                || (f.root.find(nid, "h1").is_some()
                    && f.root.find(nid, "p").is_some()
                    && articles.is_empty())
            {
                return Some(nid);
            }
        }

        if (n.attr("itemprop") == Some("articleBody") || ARTICLE_CONTENT_CLS_RE.is_match(c))
            && !f.root.ancestors(nid).iter().any(|&a| {
                matches!(
                    f.root.nodes[a].tag.as_str(),
                    "aside" | "nav" | "footer" | "template"
                )
            })
            && f.root.find(nid, "p").is_some()
        {
            candidates.push(nid);
        }
    }

    if candidates.len() == 1 {
        let nid = candidates[0];
        let stop = f.root.nodes[nid].stop;
        let lead = selected
            .iter()
            .find(|&&i| f.blocks[i].tag == "p")
            .map(|&i| f.blocks[i].element);
        if lead.map(|l| l >= nid && l <= stop).unwrap_or(true)
            && f.root.find_all(nid, "p").len() > 1
            && (articles.is_empty()
                || (articles.len() == 1 && f.root.ancestors(nid).contains(&articles[0])))
        {
            return Some(nid);
        }
    }

    let &outer = articles.first()?;
    if f.root.nodes[outer].context.is_hidden {
        return None;
    }
    if articles.len() > 1 {
        let outer_stop = f.root.nodes[outer].stop;
        let a1 = articles[1];
        if articles.len() >= 3
            && selected.len() <= 2
            && articles[1..].iter().all(|&n| {
                f.root.nodes[n].parent == f.root.nodes[a1].parent
                    && f.root.nodes[n].stop <= outer_stop
            })
            && !selected.is_empty()
            && selected
                .iter()
                .all(|&i| f.blocks[i].element < a1 && f.blocks[i].element >= outer)
            && !f
                .root
                .ancestors(a1)
                .iter()
                .any(|&n| RELATED_REC_COMMENT_RE.is_match(cls(&f.root.nodes[n])))
        {
            return Some(outer);
        }
        return None;
    }

    if f.root.find_all(outer, "p").len() <= 6
        && (f.root.find(outer, "pre").is_some() || f.root.find(outer, "dl").is_some())
        && (2..=6).any(|lvl| f.root.find(outer, &format!("h{lvl}")).is_some())
        && f.root.find(outer, "p").is_some()
        && f.root.find(outer, "aside").is_none()
        && !(outer..=f.root.nodes[outer].stop)
            .any(|q| f.root.nodes[q].attr("role") == Some("tabpanel"))
    {
        return Some(outer);
    }

    None
}

fn select_root_and_span(
    f: &PageFeaturesData,
    selected: &[usize],
    clip: bool,
) -> (NodeId, Option<SpanRange>) {
    let articles = f.root.find_all(0, "article");
    if let Some(whole) = document_root(f, &articles, selected) {
        if clip && !selected.is_empty() && !f.root.nodes[whole].context.is_hidden {
            let whole_stop = f.root.nodes[whole].stop;
            let mut links = 0usize;
            let mut chrome = false;
            if let Some(&last_sel) = selected.last() {
                for b in &f.blocks[(last_sel + 1)..] {
                    if b.element > whole_stop {
                        break;
                    }
                    if b.element < whole {
                        continue;
                    }
                    if b.link_word_count > 0 && b.link_word_count * 2 >= b.word_count {
                        links += 1;
                    }
                    chrome |= b.context.chrome_flags != 0;
                }
            }
            if links >= 3 && chrome {
                return (whole, span_range(&f.root, &f.blocks, selected));
            }
        }
        return (whole, None);
    }

    let landmark = if articles.len() == 1 && f.root.nodes[articles[0]].auxiliary != Some(true) {
        Some(articles[0])
    } else {
        f.root.find(0, "main")
    };

    if !clip {
        let mut best_root: Option<(NodeId, f64)> = None;
        for cand in f.roots() {
            let nd = &f.root.nodes[cand.node];
            let hidden_tabpanel = nd.context.is_hidden
                && (nd.attr("role") == Some("tabpanel")
                    || f.root
                        .ancestors(cand.node)
                        .iter()
                        .any(|&a| f.root.nodes[a].attr("role") == Some("tabpanel")));
            if hidden_tabpanel {
                continue;
            }
            let p = MODELS.root.eval(&cand.x);
            if best_root.map(|(_, bp)| p > bp).unwrap_or(true) {
                best_root = Some((cand.node, p));
            }
        }
        let main = best_root
            .filter(|&(_, p)| p >= 0.5)
            .map(|(n, _)| n)
            .or(landmark)
            .or_else(|| f.root.find(0, "body"))
            .unwrap_or(0);
        return (main, None);
    }

    let mut main = landmark.or_else(|| f.root.find(0, "body")).unwrap_or(0);
    if f.root.nodes[main].tag == "main"
        && f.root.find_all(0, "main").len() > 1
        && let Some(&lead) = selected
            .iter()
            .find(|&&index| is_prose(&f.blocks[index]) && f.blocks[index].word_count >= 15)
        && let Some(owner) = f
            .root
            .ancestors(f.blocks[lead].element)
            .into_iter()
            .find(|&node| f.root.nodes[node].tag == "main")
    {
        main = owner;
    }

    let main_stop = f.root.nodes[main].stop;
    let members: Vec<usize> = selected
        .iter()
        .copied()
        .filter(|&i| {
            let n = f.blocks[i].element;
            main <= n && n <= main_stop
        })
        .collect();
    let picked = if members.is_empty() {
        selected
    } else {
        &members
    };
    let span = span_range(&f.root, &f.blocks, picked);
    (main, span)
}

// ---------------------------------------------------------------------------
// Public API: extract()
// ---------------------------------------------------------------------------

pub fn extract(html: &str, options: &ExtractOptions) -> Result<ExtractedDocument, ExtractError> {
    if html.trim().is_empty() {
        return Err(ExtractError::EmptyInput);
    }
    if html.len() > MAX_HTML_BYTES {
        return Err(ExtractError::InputTooLarge);
    }
    if !HTML_TAG_RE.is_match(html) {
        return Err(ExtractError::ParseError(
            "HTML has no usable DOM elements".to_string(),
        ));
    }

    let started = Instant::now();
    let url_ref = options.url.as_deref();
    let mut f = extract_features(html, options.rich, url_ref);

    let raw: Vec<f64> = f.body.iter().map(|b| MODELS.body(&b.x)).collect();
    let page = page_score(&f, &raw);
    let (mut scores, mass) = passage_scores(&f, &raw);

    let mut selected: Vec<usize> = scores
        .iter()
        .enumerate()
        .filter(|&(_, &s)| s >= 0.5)
        .map(|(i, _)| i)
        .collect();

    if selected.is_empty() && mass > 0 {
        scores = raw.clone();
        selected = raw
            .iter()
            .enumerate()
            .filter(|&(_, &s)| s >= 0.5)
            .map(|(i, _)| i)
            .collect();
    }

    let recovered = if page < 0.5 || selected.is_empty() {
        recover_prose(&f, &raw, page).or_else(|| {
            if scores != raw {
                recover_prose(&f, &scores, page)
            } else {
                None
            }
        })
    } else {
        None
    };

    let region = recovered.as_ref().map(|run| run.confidence).unwrap_or(page);
    let has_region = region >= 0.5;
    let intent = if has_region {
        let intent_feats = f.page_intent_features(&raw);
        MODELS.intent.eval(&intent_feats)
    } else {
        1.0
    };
    let p = if intent < 0.047 { intent } else { region };
    let is_article = p >= 0.5;
    let enabled = has_region || options.rich;

    let title = if enabled {
        best_candidate(&f.title, |x| MODELS.title.eval(x))
    } else {
        None
    };

    let pub_dates = if enabled {
        publication_dates(&f, url_ref)
    } else {
        Vec::new()
    };
    let date: Option<(&CandidateRow, f64)> = if enabled {
        let mut top: Option<(&CandidateRow, f64)> = None;
        for row in pub_dates {
            let sc = MODELS.date.eval(&row.x);
            if top.map(|(_, tp)| sc > tp).unwrap_or(true) {
                top = Some((row, sc));
            }
        }
        top
    } else {
        None
    };

    let names: Vec<AuthorScore> = if enabled {
        f.author
            .iter()
            .map(|c| AuthorScore {
                value: c.value.clone(),
                p: MODELS.author.eval(&c.x),
            })
            .collect()
    } else {
        Vec::new()
    };
    let credit: Vec<&AuthorScore> = names.iter().filter(|c| c.p >= 0.5).collect();
    let presence = names.iter().map(|c| c.p).fold(0.0f64, f64::max);

    if !enabled {
        selected.clear();
    }
    if selected.is_empty()
        && let Some(run) = &recovered
    {
        selected.extend(run.start..=run.end);
    }

    if has_region && selected.is_empty() {
        for (i, b) in f.blocks.iter().enumerate() {
            if !b.is_hidden
                && !b.context.in_nav
                && !b.context.in_footer
                && !b.context.in_button
                && b.link_word_count * 2 < b.word_count
                && MODELS.passage.eval(&f.body[i].x) >= 0.5
            {
                selected.push(i);
            }
        }
    }

    if has_region
        && selected.len() <= 1
        && selected
            .first()
            .and_then(|&i| f.blocks.get(i))
            .map(|b| b.word_count)
            .unwrap_or(0)
            < 5
    {
        let posts: Vec<usize> = f
            .blocks
            .iter()
            .enumerate()
            .filter(|&(i, b)| {
                b.context.in_article
                    && matches!(b.tag.as_str(), "div" | "p")
                    && content_block(b)
                    && b.word_count >= 80
                    && scores[i] >= 0.35
            })
            .map(|(i, _)| i)
            .collect();
        if posts.len() == 1 {
            selected = posts;
        }
    }

    let bounded = match &recovered {
        None => true,
        Some(fb) => fb.brief && (f.doc[6] <= 1.0 || selected.len() == 1),
    };
    let clip = mass > 0
        && bounded
        && has_region
        && !selected.is_empty()
        && MODELS.complete.eval(&f.doc) < 0.5;

    if has_region && !selected.is_empty() {
        selected = continue_section(&f.root, &f.blocks, selected, &scores);
        restore_prose(&f, &mut selected, &scores);
        if clip && selected.len() > 1 {
            selected = article_edges(&f.root, &f.blocks, &selected, &scores);
        }
    }

    let title_val = title.map(|(r, _)| r.value.clone());
    let title_conf = title.map(|(_, sc)| sc).unwrap_or(0.0);
    let pub_at = date
        .filter(|&(_, sc)| sc >= 0.5)
        .map(|(r, _)| r.value.clone());
    let pub_raw = date
        .filter(|&(_, sc)| sc >= 0.5)
        .map(|(r, _)| r.raw.clone());
    let pub_conf = match date {
        Some((_, sc)) if sc >= 0.5 => sc,
        Some((_, sc)) => 1.0 - sc,
        None => 1.0,
    };

    if !selected.is_empty() {
        selected = article_content(&mut f, &selected, title_val.as_deref());
    }

    let mut meta_out = ExtractionMetadata {
        title: title_val,
        title_confidence: title_conf,
        authors: credit.iter().map(|c| c.value.clone()).collect(),
        author_confidences: credit.iter().map(|c| c.p).collect(),
        byline_confidence: if !credit.is_empty() {
            presence
        } else {
            1.0 - presence
        },
        published_at: pub_at,
        published_at_raw: pub_raw,
        published_at_confidence: pub_conf,
    };

    let body_text_vec: Vec<String> = selected
        .iter()
        .map(|&i| body_text_of(&f.root, &f.blocks[i]))
        .collect();
    let raw_body_text = if body_text_vec.is_empty() {
        None
    } else {
        Some(body_text_vec.join("\n\n"))
    };
    let body_confidence = if selected.is_empty() {
        0.0
    } else {
        selected.iter().map(|&i| scores[i]).sum::<f64>() / (selected.len() as f64)
    };

    let mut out = ExtractedDocument {
        model_version: MODEL_VERSION.to_string(),
        is_article,
        is_article_confidence: if is_article { p } else { 1.0 - p },
        title: meta_out.title.clone(),
        title_confidence: meta_out.title_confidence,
        authors: meta_out.authors.clone(),
        author_confidences: meta_out.author_confidences.clone(),
        byline_confidence: meta_out.byline_confidence,
        author_presence: if enabled { Some(presence) } else { None },
        published_at: meta_out.published_at.clone(),
        published_at_raw: meta_out.published_at_raw.clone(),
        published_at_confidence: meta_out.published_at_confidence,
        body_text: raw_body_text.clone(),
        body_confidence,
        body_block_ids: selected.clone(),
        extractor_type: if is_article {
            "article".to_string()
        } else {
            "document".to_string()
        },
        ..Default::default()
    };

    if options.rich {
        let overrides = refine_metadata(
            &f.root,
            &f.meta,
            &f.schema,
            &f.blocks,
            &mut meta_out,
            &names,
            url_ref.unwrap_or(""),
        );
        out.title = meta_out.title.clone();
        out.title_confidence = meta_out.title_confidence;
        out.authors = meta_out.authors.clone();
        out.author_confidences = meta_out.author_confidences.clone();
        out.byline_confidence = meta_out.byline_confidence;
        out.published_at = meta_out.published_at.clone();
        out.published_at_raw = meta_out.published_at_raw.clone();
        out.published_at_confidence = meta_out.published_at_confidence;

        let (main_root, span) = select_root_and_span(&f, &selected, clip);
        let snapshot = ModelSnapshot {
            is_article,
            title: out.title.clone(),
            authors: out.authors.clone(),
            published_at: out.published_at.clone(),
            body_text: raw_body_text,
            body_block_ids: selected,
            blocks: f.blocks,
            root: Some(main_root),
            span,
        };

        let rendered = build_document(&f.root, &snapshot, url_ref, options.frontmatter);

        out.body_text = if rendered.body_text.is_empty() {
            out.body_text
        } else {
            Some(rendered.body_text)
        };
        out.markdown = Some(rendered.markdown);
        out.author = overrides.author.unwrap_or(rendered.fields.author);
        out.published = overrides.published.unwrap_or(rendered.fields.published);
        out.site = overrides.site.unwrap_or(rendered.fields.site);
        out.domain = rendered.fields.domain;
        out.description = rendered.fields.description;
        out.language = rendered.fields.language;
        out.favicon = rendered.fields.favicon;
        out.word_count = rendered.word_count;
        out.extractor_type = rendered.extractor_type;
        out.schema_org_data = rendered.fields.schema_org_data;
        out.meta_tags = rendered.fields.meta_tags;
        out.image = rendered.image;
        out.images = rendered.images;
        out.embeds = rendered.embeds;
        out.charts = rendered.charts;
        out.equations = rendered.equations;
        out.code_blocks = rendered.code_blocks;
        out.footnotes = rendered.footnotes;
    }

    out.parse_time_ms = started.elapsed().as_millis() as u64;
    Ok(out)
}
