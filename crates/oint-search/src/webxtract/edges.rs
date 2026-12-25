//! Article boundary & boilerplate trimming (`trim_detached`, `article_edges`,
//! `article_content`).
//!
//! Ported from Webxtract v0.0.7 (`research/v10/edges.js`, MIT License).

use std::sync::LazyLock;

use regex::Regex;

use crate::webxtract::features::PageFeaturesData;
use crate::webxtract::html_tree::{
    AtomicBlock, CHROME_FOOTER, CHROME_MENU, CHROME_RELATED, CHROME_SIDEBAR, Child, DomTree, NodeId,
};

static AUX_LABEL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:newsletter|subscription|disclaimer|related[-_ ]?(?:posts?|articles?|stories)|advertisement)\b",
    )
    .unwrap()
});
static CTA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(?:newsletter|subscribe)\b").unwrap());
static PROMO_CLASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[-_ ])(?:pitch|upsell|signup|subscribe)(?:[-_ ]|$)").unwrap()
});
static SUMMARY_PREFIX_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:summary|abstract|简介|摘要)\s*[:：]\s*(.{30,})").unwrap()
});
static ADINSERTER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\[adinserter\b[^\]]*\]$").unwrap());
static CN_PRINT_CLOSE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:打印本页|关闭窗口)(?:\s+(?:打印本页|关闭窗口))*$").unwrap());
static RELATED_LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:related|read (?:more|next)|see also):").unwrap());
static CN_META_LI_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:发布时间|发布日期|发文日期|信息来源)\s*[：:]").unwrap());
static CN_CLOSING_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[（(]?责任编辑[：:\s]|责编[：:\s]|【?免责声明[】：:]|(?:热门|相关)推荐$)")
        .unwrap()
});
static COPYRIGHT_CLASS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)copyright").unwrap());
static COPYRIGHT_TEXT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)版权|著作权|copyright|©").unwrap());

fn trim_detached(
    tree: &DomTree,
    blocks: &[AtomicBlock],
    selected: &[usize],
    scores: &[f64],
) -> Vec<usize> {
    let mut parent: Option<NodeId> = None;
    let mut count = 0usize;
    let mut words = 0usize;
    let mut edge: Option<usize> = None;

    for (j, &idx) in selected.iter().enumerate() {
        let b = &blocks[idx];
        if !matches!(b.tag.as_str(), "p" | "div")
            || b.link_word_count * 4 >= b.word_count
            || b.context.chrome_flags != 0
            || b.context.is_hidden
        {
            continue;
        }
        let p = tree.nodes[b.element].parent;
        if parent != p {
            parent = p;
            count = 0;
            words = 0;
        }
        count += 1;
        words += b.word_count;
        if words >= 80 && (count >= 3 || (b.tag == "div" && b.word_count >= 80)) {
            edge = Some(j);
        }
    }

    let Some(edge_j) = edge else {
        return selected.to_vec();
    };
    if edge_j + 1 == selected.len() {
        return selected.to_vec();
    }
    let Some(owner_id) = tree.nodes[blocks[selected[edge_j]].element].parent else {
        return selected.to_vec();
    };
    let owner_stop = tree.nodes[owner_id].stop;

    for j in (edge_j + 1)..selected.len() {
        let i = selected[j];
        let b = &blocks[i];
        let nid = b.element;
        if b.context.in_article || (owner_id <= nid && nid <= owner_stop) {
            continue;
        }
        let mut links = 0usize;
        let mut footer = false;
        for gap in &blocks[(selected[j - 1] + 1)..i] {
            footer |= gap.context.in_footer || gap.context.has_chrome(CHROME_FOOTER);
            if gap.word_count.saturating_sub(gap.link_word_count) >= 15 {
                links = 0;
            } else if gap.link_count > 0 && gap.link_word_count == gap.word_count {
                links += 1;
            }
        }
        let parent_tag = tree.nodes[nid]
            .parent
            .map(|pid| tree.nodes[pid].tag.as_str())
            .unwrap_or("");
        if footer && matches!(parent_tag, "body" | "html") && b.tag == "#inline" {
            return selected[..j].to_vec();
        }
        if j == selected.len() - 1
            && !b.context.in_main
            && (links >= 2 || footer || b.link_count >= 5)
            && b.link_count >= 2
            && b.link_word_count * 2 > b.word_count
            && !matches!(b.tag.as_str(), "pre" | "blockquote")
            && !(b.tag == "table" && tree.has_table_semantics(nid))
        {
            return selected[..j].to_vec();
        }
        let separate_list = links > 0
            && b.tag == "li"
            && i > 0
            && blocks[i - 1].tag == "li"
            && tree.nodes[nid].parent != tree.nodes[blocks[i - 1].element].parent;
        if !separate_list && !(scores[i] < 0.85 && (footer || links >= 2)) {
            continue;
        }

        let mut paragraphs = 0usize;
        for &k in &selected[j..] {
            let q = &blocks[k];
            if q.context.in_article
                || matches!(
                    q.tag.as_str(),
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" | "pre" | "table"
                )
            {
                return selected.to_vec();
            }
            if matches!(q.tag.as_str(), "p" | "div")
                && q.word_count.saturating_sub(q.link_word_count) >= 15
            {
                paragraphs += 1;
                if paragraphs > 1 || scores[k] >= 0.85 {
                    return selected.to_vec();
                }
            }
        }
        return selected[..j].to_vec();
    }
    selected.to_vec()
}

pub fn article_edges(
    tree: &DomTree,
    blocks: &[AtomicBlock],
    selected: &[usize],
    scores: &[f64],
) -> Vec<usize> {
    let selected = trim_detached(tree, blocks, selected, scores);
    let mut first: Option<usize> = None;
    let mut last: Option<usize> = None;
    let mut words = 0usize;

    for &i in &selected {
        let b = &blocks[i];
        if b.word_count < 15
            || b.link_word_count * 4 >= b.word_count
            || b.context.chrome_flags != 0
            || b.is_hidden
        {
            continue;
        }
        if b.tag == "table" {
            if b.word_count < 80 || scores[i] < 0.7 {
                continue;
            }
        } else if !matches!(b.tag.as_str(), "p" | "div" | "#inline" | "blockquote")
            || scores[i] < 0.85
        {
            continue;
        }
        if first.is_none() {
            first = Some(i);
        }
        last = Some(i);
        words += b.word_count.saturating_sub(b.link_word_count);
    }

    if words < 80 {
        return selected;
    }
    let first_idx = first.unwrap();
    let last_idx = last.unwrap();

    let peripheral = |i: usize, anchor: usize| -> bool {
        let b = &blocks[i];
        let nid = b.element;
        let c = b.context;
        if c.in_nav
            || c.in_footer
            || c.in_aside
            || c.has_chrome(CHROME_FOOTER | CHROME_SIDEBAR | CHROME_MENU | CHROME_RELATED)
        {
            return true;
        }
        b.tag == "table"
            && !c.in_article
            && tree.nodes[nid].parent != tree.nodes[blocks[anchor].element].parent
            && b.link_count >= 3
            && (b.link_word_count * 2 >= b.word_count
                || (scores[i] < 0.85
                    && tree.nodes[nid]
                        .parent
                        .is_some_and(|pid| tree.nodes[pid].tag == "td")))
            && !tree.has_table_semantics(nid)
    };

    let mut lo = 0usize;
    let mut hi = selected.len() - 1;
    while lo < selected.len() && selected[lo] < first_idx && peripheral(selected[lo], first_idx) {
        lo += 1;
    }
    while hi > lo && selected[hi] > last_idx && peripheral(selected[hi], last_idx) {
        hi -= 1;
    }
    if lo > 0 || hi + 1 < selected.len() {
        selected[lo..=hi].to_vec()
    } else {
        selected
    }
}

fn is_auxiliary(tree: &mut DomTree, nid: Option<NodeId>) -> bool {
    let Some(id) = nid else { return false };
    if id == 0 || matches!(tree.nodes[id].tag.as_str(), "body" | "main" | "article") {
        return false;
    }
    if let Some(cached) = tree.nodes[id].auxiliary {
        return cached;
    }

    let label = format!(
        "{} {}",
        tree.nodes[id].attr("aria-label").unwrap_or(""),
        tree.nodes[id].attr("data-testid").unwrap_or(""),
    );
    if AUX_LABEL_RE.is_match(&label) {
        tree.nodes[id].auxiliary = Some(true);
        return true;
    }

    if tree.nodes[id].stop - id < 20 {
        let cls_id = format!(
            "{} {}",
            tree.nodes[id].attr("class").unwrap_or(""),
            tree.nodes[id].attr("id").unwrap_or(""),
        );
        let promo = PROMO_CLASS_RE.is_match(&cls_id);
        let section_cta = tree.nodes[id].tag == "section"
            && tree.nodes[id].children.iter().any(|ch| {
                if let Child::Element(cid) = *ch
                    && matches!(tree.nodes[cid].tag.as_str(), "h2" | "h3" | "h4")
                {
                    CTA_RE.is_match(&tree.readable_text(cid, false))
                } else {
                    false
                }
            });
        if promo || section_cta {
            let value = tree.readable_text(id, false);
            if value.encode_utf16().count() < 360 && CTA_RE.is_match(&value) {
                tree.nodes[id].auxiliary = Some(true);
                return true;
            }
        }
    }

    let parent = tree.nodes[id].parent;
    let res = is_auxiliary(tree, parent);
    tree.nodes[id].auxiliary = Some(res);
    res
}

fn inside(tree: &DomTree, container: NodeId, nid: NodeId) -> bool {
    container <= nid && nid <= tree.nodes[container].stop
}

pub fn article_content(
    f: &mut PageFeaturesData,
    selected: &[usize],
    title: Option<&str>,
) -> Vec<usize> {
    let articles = f.root.find_all(0, "article");
    let card = if articles.len() == 1 {
        Some(articles[0])
    } else {
        None
    };
    let main = card.and_then(|c| {
        f.root
            .ancestors(c)
            .into_iter()
            .find(|&n| f.root.nodes[n].tag == "main")
    });
    if let (Some(c), Some(m)) = (card, main)
        && f.root.find(c, "h1").is_none()
    {
        let mut inner = 0usize;
        let mut outer = 0usize;
        for &i in selected {
            let b = &f.blocks[i];
            if inside(&f.root, c, b.element) {
                inner += b.text.encode_utf16().count();
            } else if b.tag == "p"
                && inside(&f.root, m, b.element)
                && b.element < c
                && b.context.chrome_flags == 0
                && !b.is_hidden
                && b.link_word_count * 4 < b.word_count
            {
                outer += b.text.encode_utf16().count();
            }
        }
        if outer > (3 * inner).max(300) {
            f.root.nodes[c].auxiliary = Some(true);
        }
    }

    let mut keep = Vec::with_capacity(selected.len());
    for (j, &i) in selected.iter().enumerate() {
        let nid = f.blocks[i].element;
        let tag = f.blocks[i].tag.as_str();
        let t_len = f.blocks[i].text.encode_utf16().count();

        if j < 3
            && tag == "div"
            && t_len < 500
            && let Some(caps) = SUMMARY_PREFIX_RE.captures(&f.blocks[i].text)
            && let Some(m1) = caps.get(1)
            && let Some(&next_idx) = selected.get(j + 1)
            && f.blocks[next_idx].tag == "p"
            && f.blocks[next_idx].text.contains(m1.as_str())
        {
            f.root.nodes[nid].auxiliary = Some(true);
            continue;
        }

        let b = &f.blocks[i];
        let card_aux = card
            .is_some_and(|c| f.root.nodes[c].auxiliary == Some(true) && inside(&f.root, c, nid));
        let is_aux = if b.context.in_button
            || f.root.nodes[nid].attr("id") == Some("publish_time")
            || card_aux
        {
            true
        } else {
            is_auxiliary(&mut f.root, Some(nid))
        };

        let b = &f.blocks[i];
        let t = b.text.as_str();
        if is_aux
            || ADINSERTER_RE.is_match(t)
            || CN_PRINT_CLOSE_RE.is_match(t)
            || (b.tag == "p"
                && b.link_count == 1
                && b.link_word_count + 2 >= b.word_count
                && RELATED_LINK_RE.is_match(t))
            || (keep.is_empty()
                && b.tag == "li"
                && (title == Some(t) || (t_len < 100 && CN_META_LI_RE.is_match(t))))
        {
            continue;
        }
        keep.push(i);
    }

    if keep.is_empty() {
        return selected.to_vec();
    }

    let mut end = keep.len();
    let mut words = 0usize;
    for j in (1..keep.len()).rev() {
        let b = &f.blocks[keep[j]];
        let parent_cls = f.root.nodes[b.element]
            .parent
            .and_then(|pid| f.root.nodes[pid].attr("class"))
            .unwrap_or("");
        if CN_CLOSING_RE.is_match(&b.text)
            || (b.tag == "p"
                && COPYRIGHT_CLASS_RE.is_match(parent_cls)
                && COPYRIGHT_TEXT_RE.is_match(&b.text))
        {
            end = j;
        } else if b.tag == "p" && b.link_word_count * 4 < b.word_count {
            words += b.word_count;
            if words >= 40 {
                break;
            }
        }
    }

    if end == keep.len() {
        keep
    } else {
        keep[..end].to_vec()
    }
}
