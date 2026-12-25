//! Fast HTML pre-pruning and React streamed-section restoration.
//!
//! Ported from Webxtract v0.0.7 (`src/prune.js` & `src/stream.js`, MIT License).

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;

static RE_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<(?:!--|(\/?)(script|style|svg|nav|footer|noscript|form|aside)\b(?:[^>"'<]|"[^"]*"|'[^']*')*>)"#)
        .unwrap()
});
static RE_CLOSE_SCRIPT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)</script[\t\n\x0c\r ]*>").unwrap());
static RE_CLOSE_STYLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)</style[\t\n\x0c\r ]*>").unwrap());
static RE_PUBLISH_TIME_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bid=["']publish_time["']"#).unwrap());
static RE_REACT_STREAM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:^|;)\$R(?:C\("(B:\w+)","(S:\w+)"|S\("(S:\w+)","(P:\w+)")\);?\s*$"#).unwrap()
});
static RE_WECHAT_CREATE_TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\bcreate_time\s*:\s*['"](\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)['"]"#)
        .unwrap()
});
static RE_WECHAT_CT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bvar\s+ct\s*=\s*["'](\d{10})["']"#).unwrap());
static RE_ARTICLE_OR_MAIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<(?:article|main)\b").unwrap());
static RE_P_OPEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<p\b").unwrap());
static RE_FORM_CONTROLS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<(?:button|textarea|select)\b").unwrap());
static RE_INPUT_TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<input\b(?:[^>"']|"[^"]*"|'[^']*')*>"#).unwrap());
static RE_TYPE_HIDDEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)\btype\s*=\s*["']?hidden\b"#).unwrap());
static RE_ASIDE_WIDGET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^<aside\b[^>]*\b(?:widget|post-aside|footer-text-wrap)\b").unwrap()
});
static RE_FOOTNOTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)foot(?:note|def)").unwrap());
static RE_SVG_KEEP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:<(?:text|desc)\b|<svg\b[^>]*\baria-label=[^>]*\brole=["'](?:img|graphics-symbol)["']|<svg\b[^>]*\brole=["'](?:img|graphics-symbol)["'][^>]*\baria-label=)"#).unwrap()
});
static RE_FOOTER_META: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)author|byline|ld\+json").unwrap());
static RE_LD_JSON: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)ld\+json").unwrap());
static RE_MATH_TEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)math/tex").unwrap());

fn has_non_hidden_input(section: &str) -> bool {
    for m in RE_INPUT_TAG.find_iter(section) {
        if !RE_TYPE_HIDDEN.is_match(m.as_str()) {
            return true;
        }
    }
    false
}

/// Strips complete auxiliary sections (`script`, `style`, `svg`, `nav`, `footer`,
/// `noscript`, `form`, `aside`, comments) while preserving JSON-LD, WeChat dates,
/// article-wrapping forms, math/tex (when `preserve` is true), and React streamed
/// `$RC`/`$RS` sections.
pub fn trim_page(s: &str, preserve: bool) -> String {
    let mut pairs: Option<HashMap<String, String>> = None;
    let mut pairs_disabled = false;
    let mut script_date = String::new();
    let has_wechat_meta = s.contains("rich_media_content") && RE_PUBLISH_TIME_ID.is_match(s);

    let mut out = String::with_capacity(s.len());
    let mut pos = 0usize;
    let mut tag = String::new();
    let mut level = 0usize;
    let mut begin = 0usize;
    let mut cursor = 0usize;

    while cursor < s.len() {
        let Some(caps) = RE_TAG.captures_at(s, cursor) else {
            break;
        };
        let full = caps.get(0).unwrap();
        let m_start = full.start();
        let m_end = full.end();
        cursor = m_end;

        let is_close = caps.get(1).is_some_and(|m| !m.as_str().is_empty());
        let t = caps.get(2).map(|m| m.as_str().to_ascii_lowercase());

        if t.is_none() || matches!(t.as_deref(), Some("script" | "style")) {
            if is_close {
                continue;
            }
            let close_match = match t.as_deref() {
                Some("script") => RE_CLOSE_SCRIPT
                    .find_at(s, cursor)
                    .map(|m| (m.start(), m.end())),
                Some("style") => RE_CLOSE_STYLE
                    .find_at(s, cursor)
                    .map(|m| (m.start(), m.end())),
                _ => s[cursor..]
                    .find("-->")
                    .map(|off| (cursor + off, cursor + off + 3)),
            };
            let Some((j, close_end)) = close_match else {
                return s.to_owned();
            };

            if t.as_deref() == Some("script")
                && tag.is_empty()
                && !RE_LD_JSON.is_match(full.as_str())
            {
                if !pairs_disabled {
                    let tail_start = floor_char_boundary(s, cursor.max(j.saturating_sub(128)));
                    let tail = &s[tail_start..j];
                    if tail.contains("$R")
                        && let Some(call) = RE_REACT_STREAM.captures(tail)
                    {
                        let key = call
                            .get(2)
                            .or_else(|| call.get(3))
                            .map(|m| m.as_str().to_owned())
                            .unwrap_or_default();
                        let val = call
                            .get(1)
                            .or_else(|| call.get(4))
                            .map(|m| m.as_str().to_owned())
                            .unwrap_or_default();
                        let map = pairs.get_or_insert_with(HashMap::new);
                        map.insert(key, val);
                        if map.len() > 64 {
                            pairs = None;
                            pairs_disabled = true;
                        }
                    }
                }
                if has_wechat_meta && script_date.is_empty() && j > cursor {
                    let body = &s[cursor..j];
                    if (body.contains("create_time") || body.contains("ct"))
                        && let Some(dm) = RE_WECHAT_CREATE_TIME
                            .captures(body)
                            .or_else(|| RE_WECHAT_CT.captures(body))
                    {
                        script_date = dm[1].to_owned();
                    }
                }
            }

            cursor = close_end;
            if tag.is_empty()
                && (t.is_none()
                    || (!RE_LD_JSON.is_match(full.as_str())
                        && !(preserve && RE_MATH_TEX.is_match(full.as_str()))))
            {
                out.push_str(&s[pos..m_start]);
                pos = cursor;
            }
            continue;
        }

        let t = t.unwrap();
        if tag.is_empty() {
            if is_close || full.as_str().ends_with("/>") {
                continue;
            }
            tag = t;
            level = 1;
            begin = m_start;
            out.push_str(&s[pos..m_start]);
        } else if t == tag {
            if !is_close {
                level += 1;
            } else {
                level -= 1;
                if level == 0 {
                    let section = &s[begin..cursor];
                    let keep = RE_ARTICLE_OR_MAIN.is_match(section)
                        || (t == "form"
                            && (section.len() > 12000
                                || (RE_P_OPEN.is_match(section)
                                    && !RE_FORM_CONTROLS.is_match(section)
                                    && !has_non_hidden_input(section))))
                        || (preserve
                            && (t == "noscript"
                                || (t == "aside"
                                    && (!RE_ASIDE_WIDGET.is_match(section)
                                        || RE_FOOTNOTE.is_match(section)))
                                || (t == "svg" && RE_SVG_KEEP.is_match(section))
                                || (t == "footer" && RE_FOOTNOTE.is_match(section))))
                        || (t == "footer" && RE_FOOTER_META.is_match(section));
                    if keep {
                        out.push_str(section);
                    } else {
                        out.push(' ');
                    }
                    tag.clear();
                    pos = cursor;
                }
            }
        }
    }

    if !tag.is_empty() {
        return s.to_owned();
    }
    out.push_str(&s[pos..]);
    if !script_date.is_empty() {
        out.push_str(&format!(r#"<meta name="pubdate" content="{script_date}">"#));
    }
    if let Some(pairs) = pairs {
        restore_sections(&out, &pairs)
    } else {
        out
    }
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

static RE_STREAM_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<(\/?)(template|div)\b((?:[^>"']|"[^"]*"|'[^']*')*)>"#).unwrap()
});
static RE_SLOT_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[BP]:\w+$").unwrap());
static RE_ATTR_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#).unwrap()
});
static RE_ATTR_HIDDEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)(?:^|\s)hidden(?:\s*=\s*(?:""|''))?(?:\s|$|/)"#).unwrap());

#[derive(Clone, Debug)]
struct Record {
    id: String,
    open: usize,
    start: usize,
    close: usize,
    end: usize,
    used: bool,
}

#[derive(Clone, Debug)]
struct Change {
    open: usize,
    end: usize,
    src_id: Option<String>,
}

/// Restores React streamed hidden `<div hidden id="S:...">` sections into their
/// `<template id="B:...">` / `<template id="P:...">` placeholders.
pub fn restore_sections(html: &str, pairs: &HashMap<String, String>) -> String {
    if pairs.is_empty() {
        return html.to_owned();
    }

    let mut segments: HashMap<String, Record> = HashMap::new();
    let mut slots: HashMap<String, Record> = HashMap::new();
    let mut stack: Vec<(String, Option<Record>)> = Vec::new();

    for caps in RE_STREAM_TAG.captures_iter(html) {
        let full = caps.get(0).unwrap();
        let is_close = !caps[1].is_empty();
        let tag = caps[2].to_ascii_lowercase();
        let attrs = &caps[3];

        if !is_close {
            if full.as_str().ends_with("/>") {
                continue;
            }
            let id = RE_ATTR_ID
                .captures(attrs)
                .and_then(|c| c.get(1).or_else(|| c.get(2)).or_else(|| c.get(3)))
                .map(|m| m.as_str().to_owned())
                .unwrap_or_default();
            let rec = if tag == "template" && RE_SLOT_ID.is_match(&id) {
                Some(Record {
                    id,
                    open: full.start(),
                    start: full.start(),
                    close: 0,
                    end: 0,
                    used: false,
                })
            } else if tag == "div" && RE_ATTR_HIDDEN.is_match(attrs) && pairs.contains_key(&id) {
                Some(Record {
                    id,
                    open: full.start(),
                    start: full.end(),
                    close: 0,
                    end: 0,
                    used: false,
                })
            } else {
                None
            };
            stack.push((tag, rec));
        } else if let Some(pos) = stack.iter().rposition(|(t, _)| t == &tag) {
            let (_, rec) = stack.remove(pos);
            stack.truncate(pos);
            if let Some(mut record) = rec {
                record.close = full.start();
                record.end = full.end();
                if tag == "template" {
                    slots.insert(record.id.clone(), record);
                } else {
                    segments.insert(record.id.clone(), record);
                }
            }
        }
    }

    let mut changes: Vec<Change> = Vec::new();
    for (id, target) in pairs {
        let Some(src) = segments.get(id) else {
            continue;
        };
        let Some(dst) = slots.get_mut(target) else {
            continue;
        };
        if dst.end > src.open || dst.used {
            continue;
        }
        dst.used = true;
        changes.push(Change {
            open: dst.open,
            end: dst.end,
            src_id: Some(id.clone()),
        });
        changes.push(Change {
            open: src.open,
            end: src.end,
            src_id: None,
        });
    }

    if changes.is_empty() {
        return html.to_owned();
    }
    changes.sort_by_key(|c| c.open);

    fn render(
        html: &str,
        changes: &[Change],
        segments: &mut HashMap<String, Record>,
        mut start: usize,
        end: usize,
    ) -> String {
        let mut text = String::new();
        for e in changes {
            if e.open < start || e.end > end {
                continue;
            }
            text.push_str(&html[start..e.open]);
            if let Some(ref src_id) = e.src_id
                && let Some(src) = segments.get_mut(src_id)
                && !src.used
            {
                src.used = true;
                let (s_start, s_close) = (src.start, src.close);
                text.push_str(&render(html, changes, segments, s_start, s_close));
            }
            start = e.end;
        }
        text.push_str(&html[start..end]);
        text
    }

    render(html, &changes, &mut segments, 0, html.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_ld_json_and_wechat_date() {
        let html = r#"<html><body>
            <script type="application/ld+json">{"@type":"Article"}</script>
            <div class="rich_media_content"><span id="publish_time"></span><p>你好世界</p></div>
            <script>var ct = "1704067200";</script>
            <nav><a href="/">Home</a></nav>
        </body></html>"#;
        let trimmed = trim_page(html, false);
        assert!(trimmed.contains("application/ld+json"));
        assert!(trimmed.contains(r#"<meta name="pubdate" content="1704067200">"#));
        assert!(!trimmed.contains("var ct"));
        assert!(!trimmed.contains("Home"));
    }

    #[test]
    fn restores_react_streamed_sections() {
        let html = r#"<html><body><template id="B:0"></template><div hidden id="S:0"><p>Streamed Article</p></div><script>$RC("B:0","S:0")</script></body></html>"#;
        let trimmed = trim_page(html, false);
        assert!(trimmed.contains("<p>Streamed Article</p>"));
        assert!(!trimmed.contains("template"));
        assert!(!trimmed.contains("hidden"));
    }
}
