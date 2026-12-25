//! Multilingual & CJK date extraction and parsing (30+ formats).
//!
//! Ported from Webxtract v0.0.7 (`src/dates.js`, MIT License).

use std::sync::LazyLock;

use regex::Regex;

pub const MIN_YEAR: i32 = 1990;
pub const MAX_YEAR: i32 = 2035;
const MIN_EPOCH_S: i64 = 631_152_000;
const MAX_EPOCH_S: i64 = 2_082_758_399;
const MIN_EPOCH_MS: i64 = MIN_EPOCH_S * 1000;
const MAX_EPOCH_MS: i64 = MAX_EPOCH_S * 1000 + 999;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DateMention {
    pub iso: String,
    pub raw_match: String,
    pub format_kind: &'static str,
    pub has_published_cue: bool,
    pub has_updated_cue: bool,
    pub has_reading_time: bool,
    pub is_press_dateline: bool,
    pub is_ambiguous: bool,
    pub start: usize,
    pub end: usize,
}

pub fn month_number(name: &str) -> Option<u32> {
    let lower = name.to_lowercase();
    match lower.as_str() {
        "january" | "jan" | "janvier" | "janv" | "januar" | "jänner" | "enero" | "ene"
        | "січня" | "января" => Some(1),
        "february" | "feb" | "février" | "fevrier" | "févr" | "fevr" | "fév" | "fev"
        | "februar" | "febrero" | "лютого" | "февраля" => Some(2),
        "march" | "mar" | "mars" | "märz" | "maerz" | "mrz" | "marzo" | "березня" | "марта" => {
            Some(3)
        }
        "april" | "apr" | "avril" | "avr" | "abril" | "квітня" | "апреля" => Some(4),
        "may" | "mai" | "mayo" | "травня" | "мая" => Some(5),
        "june" | "jun" | "juin" | "juni" | "junio" | "червня" | "июня" => Some(6),
        "july" | "jul" | "juillet" | "juil" | "juli" | "julio" | "липня" | "июля" => {
            Some(7)
        }
        "august" | "aug" | "août" | "aout" | "agosto" | "серпня" | "августа" => {
            Some(8)
        }
        "september" | "sept" | "sep" | "septembre" | "septiembre" | "setiembre" | "вересня"
        | "сентября" => Some(9),
        "october" | "oct" | "octobre" | "oktober" | "okt" | "octubre" | "жовтня" | "октября" => {
            Some(10)
        }
        "november" | "nov" | "novembre" | "noviembre" | "листопада" | "ноября" => {
            Some(11)
        }
        "december" | "dec" | "décembre" | "decembre" | "déc" | "dezember" | "dez" | "diciembre"
        | "dic" | "грудня" | "декабря" => Some(12),
        _ => None,
    }
}

const MONTH_ALT: &str = "septiembre|setiembre|septembre|september|noviembre|diciembre|novembre|november|décembre|decembre|dezember|december|сентября|февраля|октября|декабря|листопада|february|janvier|juillet|octobre|october|oktober|februar|febrero|octubre|березня|вересня|августа|января|апреля|серпня|грудня|january|février|fevrier|jänner|januar|agosto|квітня|травня|червня|жовтня|ноября|august|лютого|січня|липня|march|april|avril|abril|marzo|junio|julio|марта|июня|июля|sept|janv|févr|fevr|juil|août|aout|märz|maerz|june|july|juin|juni|juli|mars|mayo|enero|fév|fev|avr|mai|déc|mrz|okt|dez|ene|dic|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|мая";

const WEEKDAY_OPT: &str = "(?:(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\\.?\\s*,?\\s+)?";

pub static MONTH_YEAR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"(?i)^(?P<mon>{MONTH_ALT})\.?\s+(?P<y>\d{{4}})$")).unwrap()
});

static ISO_DATETIME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?P<y>199\d|20[0-3]\d)-(?P<m>\d{1,2})-(?P<d>\d{1,2})(?:[T\s]+|-)(?P<time>\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC))?)").unwrap()
});
static ISO_DATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<y>199\d|20[0-3]\d)(?P<sep>[-/])(?P<m>\d{1,2})(?P<sep2>[-/])(?P<d>\d{1,2})")
        .unwrap()
});
static DOT_YMD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<y>199\d|20[0-3]\d)\.(?P<m>\d{1,2})\.(?P<d>\d{1,2})").unwrap()
});
static DOT_DMY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<d>\d{1,2})\.(?P<m>\d{1,2})\.(?P<y>199\d|20[0-3]\d)").unwrap()
});
static FRENCH_LE_DMY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\ble\s+(?P<d>\d{1,2})(?P<sep>[/. -])(?P<m>\d{1,2})(?P<sep2>[/. -])(?P<y>199\d|20[0-3]\d|\d{2})").unwrap()
});
static MONTH_FIRST_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i){WEEKDAY_OPT}(?P<mon>{MONTH_ALT})\.?\s+(?P<d>\d{{1,2}})(?:st|nd|rd|th|er)?\.?\s*(?:,\s*|\s+)(?P<y>199\d|20[0-3]\d)"
    ))
    .unwrap()
});
static DAY_FIRST_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i){WEEKDAY_OPT}(?P<d>\d{{1,2}})(?:st|nd|rd|th|er)?\.?\s+(?:de\s+)?(?P<mon>{MONTH_ALT})\.?\s*(?:(?:de\s+|,\s*)|\s+)(?P<y>199\d|20[0-3]\d)"
    ))
    .unwrap()
});
static YEAR_FIRST_TEXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)(?P<y>199\d|20[0-3]\d)(?:\s*,\s*|\s+)(?P<mon>{MONTH_ALT})\.?\s+(?P<d>\d{{1,2}})(?:st|nd|rd|th|er)?"
    ))
    .unwrap()
});
static CJK_YMD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<y>199\d|20[0-3]\d)\s*年\s*(?P<m>\d{1,2})\s*月\s*(?P<d>\d{1,2})\s*日").unwrap()
});
static NUMERIC_SLASH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<a>\d{1,2})/(?P<b>\d{1,2})/(?P<y>199\d|20[0-3]\d|\d{2})").unwrap()
});

static YEAR_HINT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"199\d|20[0-3]\d").unwrap());
static POSSIBLE_DATE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{4}|\d[/. -]\d").unwrap());

static PUBLISHED_CUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:published(?:\s+on|\s+at)?|posted(?:\s+on|\s+at)?|written(?:\s+on)?|created(?:\s+on)?|date\s*:|publi[ée](?:\s+le)?|post[ée](?:\s+le)?|ver[öo]ffentlicht(?:\s+am)?|publicado(?:\s+el)?)\b|发布时间|发布日期|发文日期|公布日期|印发日期|成文日期").unwrap()
});
static FRENCH_LE_BEFORE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\ble\s+$").unwrap());
static UPDATED_CUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:(?:last\s+)?updated(?:\s+on|\s+at)?|(?:last\s+)?modified(?:\s+on|\s+at)?|(?:last\s+)?edited(?:\s+on|\s+at)?|revised(?:\s+on)?|mis[e]?\s+[àa]\s+jour(?:\s+le)?|aktualisiert(?:\s+am)?|actualizado(?:\s+el)?)\b|更新时间|修改时间|最后更新").unwrap()
});
static READING_TIME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:\d+\s*(?:min(?:ute)?s?)\s*(?:read|to\s+read|reading)|(?:est\.?\s+)?reading\s+time|time\s+to\s+read|temps\s+de\s+lecture)\b").unwrap()
});
static PRESS_DATELINE_BEFORE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[\n\r])\s*(?P<city>[A-Z][A-Z\s.\-]{2,30})(?:,\s*(?:[A-Z]{2}|[A-Z][a-z]{1,6}\.))?(?:\s*\([A-Za-z\s.&-]{2,30}\))?\s*(?:—|–|--|-|,)\s*$").unwrap()
});
static FRENCH_EU_CONTEXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:le|du|publi[ée]|post[ée]|par|mis\s+[àa]\s+jour|am|vom|el)\b").unwrap()
});
static EFFECTIVE_BEFORE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:施行|生效)日期[：:\s]*$").unwrap());
static EFFECTIVE_AFTER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*起?(?:施行|生效)").unwrap());

fn is_non_city_cap(s: &str) -> bool {
    matches!(
        s,
        "ARTICLE"
            | "BLOG"
            | "DATE"
            | "EDITED"
            | "MODIFIED"
            | "NEWS"
            | "POSTED"
            | "PUBLISHED"
            | "RELEASE"
            | "UPDATED"
            | "WRITTEN"
    )
}

fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

pub fn validate_ymd(year: i32, month: u32, day: u32) -> Option<String> {
    if !(MIN_YEAR..=MAX_YEAR).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let max_d = days_in_month(year, month);
    if day < 1 || day > max_d {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn expand_year(raw: &str) -> Option<i32> {
    let y: i32 = raw.parse().ok()?;
    match raw.len() {
        4 if (MIN_YEAR..=MAX_YEAR).contains(&y) => Some(y),
        2 if (0..=35).contains(&y) => Some(2000 + y),
        2 if (90..=99).contains(&y) => Some(1900 + y),
        _ => None,
    }
}

/// Converts Unix epoch seconds to UTC `(year, month, day)` using Howard Hinnant's algorithm.
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as i32, m as u32, d as u32)
}

fn parse_epoch_value(raw: &str) -> Option<DateMention> {
    let s = raw.trim();
    let is_ms = s.len() == 13 && s.bytes().all(|b| b.is_ascii_digit());
    let is_s = s.len() == 10 && s.bytes().all(|b| b.is_ascii_digit());
    if !is_ms && !is_s {
        return None;
    }
    let val: i64 = s.parse().ok()?;
    if is_ms {
        if !(MIN_EPOCH_MS..=MAX_EPOCH_MS).contains(&val) {
            return None;
        }
    } else if !(MIN_EPOCH_S..=MAX_EPOCH_S).contains(&val) {
        return None;
    }
    let secs = if is_ms { val / 1000 } else { val };
    let days = secs.div_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let iso = validate_ymd(y, m, d)?;
    Some(DateMention {
        iso,
        raw_match: s.to_owned(),
        format_kind: if is_ms { "epoch_ms" } else { "epoch_s" },
        has_published_cue: false,
        has_updated_cue: false,
        has_reading_time: false,
        is_press_dateline: false,
        is_ambiguous: false,
        start: 0,
        end: s.len(),
    })
}

fn prev_char(s: &str, idx: usize) -> Option<char> {
    s[..idx].chars().next_back()
}

fn next_char(s: &str, idx: usize) -> Option<char> {
    s[idx..].chars().next()
}

fn starts_with_dot_digit(s: &str, idx: usize) -> bool {
    let mut chars = s[idx..].chars();
    matches!((chars.next(), chars.next()), (Some('.'), Some(c)) if c.is_ascii_digit())
}

fn is_word_char(c: char) -> bool {
    c.is_alphabetic() || c.is_numeric() || c == '_'
}

fn floor_char(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn slice_before_chars(s: &str, idx: usize, max_chars: usize) -> &str {
    let mut start = idx;
    let mut count = 0;
    for (pos, _) in s[..idx].char_indices().rev() {
        start = pos;
        count += 1;
        if count >= max_chars {
            break;
        }
    }
    &s[start..idx]
}

fn slice_after_chars(s: &str, idx: usize, max_chars: usize) -> &str {
    let mut end = idx;
    let mut count = 0;
    for (pos, ch) in s[idx..].char_indices() {
        end = idx + pos + ch.len_utf8();
        count += 1;
        if count >= max_chars {
            break;
        }
    }
    &s[idx..end]
}

fn context_flags(
    text: &str,
    start: usize,
    end: usize,
    default_published: bool,
) -> (bool, bool, bool, bool) {
    let before = slice_before_chars(text, start, 50);
    let after = slice_after_chars(text, end, 50);
    let after_25 = slice_after_chars(text, end, 25);
    let after_20 = slice_after_chars(text, end, 20);
    let win = format!("{before} {after}");
    let has_updated = UPDATED_CUE_RE.is_match(before)
        || (!PUBLISHED_CUE_RE.is_match(before) && UPDATED_CUE_RE.is_match(after_25));
    let mut has_published = default_published || PUBLISHED_CUE_RE.is_match(before);
    if !has_published && !has_updated {
        has_published = FRENCH_LE_BEFORE_RE.is_match(before) || PUBLISHED_CUE_RE.is_match(after_20);
    }
    let has_reading_time = READING_TIME_RE.is_match(&win);
    let line_before = slice_before_chars(text, start, 80);
    let is_press_dateline = PRESS_DATELINE_BEFORE_RE
        .captures(line_before)
        .is_some_and(|c| !is_non_city_cap(c["city"].trim()));
    (
        has_published,
        has_updated,
        has_reading_time,
        is_press_dateline,
    )
}

pub fn extract_date_mentions_from_text(text: &str) -> Vec<DateMention> {
    if text.is_empty() {
        return Vec::new();
    }
    let slash = text.contains('/');
    let dot = text.contains('.');
    let dash = text.contains('-');
    let spelled = text.chars().any(char::is_whitespace) && YEAR_HINT_RE.is_match(text);

    // (priority, start, end, iso, raw_match, format_kind, is_ambiguous, default_published)
    type DateCandidate = (u8, usize, usize, String, String, &'static str, bool, bool);
    let mut cands: Vec<DateCandidate> = Vec::new();

    if dash {
        for caps in ISO_DATETIME_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | '-'))
            {
                continue;
            }
            if next_char(text, m.end()).is_some_and(|c| is_word_char(c) || matches!(c, '/' | '-')) {
                continue;
            }
            if let Some(iso) = validate_ymd(
                caps["y"].parse().unwrap_or(0),
                caps["m"].parse().unwrap_or(0),
                caps["d"].parse().unwrap_or(0),
            ) {
                cands.push((
                    1,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "iso_datetime",
                    false,
                    false,
                ));
            }
        }
    }

    if dash || slash {
        for caps in ISO_DATE_RE.captures_iter(text) {
            if caps["sep"] != caps["sep2"] {
                continue;
            }
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | ':' | '-'))
            {
                continue;
            }
            if starts_with_dot_digit(text, m.end())
                || next_char(text, m.end())
                    .is_some_and(|c| is_word_char(c) || matches!(c, '/' | '-'))
            {
                continue;
            }
            if let Some(iso) = validate_ymd(
                caps["y"].parse().unwrap_or(0),
                caps["m"].parse().unwrap_or(0),
                caps["d"].parse().unwrap_or(0),
            ) {
                cands.push((
                    2,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "iso_date",
                    false,
                    false,
                ));
            }
        }
    }

    if text
        .as_bytes()
        .windows(2)
        .any(|w| w.eq_ignore_ascii_case(b"le"))
    {
        for caps in FRENCH_LE_DMY_RE.captures_iter(text) {
            if caps["sep"] != caps["sep2"] {
                continue;
            }
            let m = caps.get(0).unwrap();
            if starts_with_dot_digit(text, m.end())
                || next_char(text, m.end())
                    .is_some_and(|c| is_word_char(c) || matches!(c, '/' | '-'))
            {
                continue;
            }
            if let Some(y) = expand_year(&caps["y"])
                && let Some(iso) = validate_ymd(
                    y,
                    caps["m"].parse().unwrap_or(0),
                    caps["d"].parse().unwrap_or(0),
                )
            {
                cands.push((
                    2,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "french_le_dmy",
                    false,
                    true,
                ));
            }
        }
    }

    if spelled {
        for caps in MONTH_FIRST_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start()).is_some_and(is_word_char) {
                continue;
            }
            if next_char(text, m.end()).is_some_and(|c| c.is_ascii_digit()) {
                continue;
            }
            if let Some(mon) = month_number(&caps["mon"])
                && let Some(iso) = validate_ymd(
                    caps["y"].parse().unwrap_or(0),
                    mon,
                    caps["d"].parse().unwrap_or(0),
                )
            {
                cands.push((
                    3,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "month_first",
                    false,
                    false,
                ));
            }
        }
        for caps in DAY_FIRST_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | '-'))
            {
                continue;
            }
            if next_char(text, m.end()).is_some_and(|c| c.is_ascii_digit()) {
                continue;
            }
            if let Some(mon) = month_number(&caps["mon"])
                && let Some(iso) = validate_ymd(
                    caps["y"].parse().unwrap_or(0),
                    mon,
                    caps["d"].parse().unwrap_or(0),
                )
            {
                cands.push((
                    3,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "day_first",
                    false,
                    false,
                ));
            }
        }
        for caps in YEAR_FIRST_TEXT_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | '-'))
            {
                continue;
            }
            if next_char(text, m.end()).is_some_and(|c| c.is_ascii_digit()) {
                continue;
            }
            if let Some(mon) = month_number(&caps["mon"])
                && let Some(iso) = validate_ymd(
                    caps["y"].parse().unwrap_or(0),
                    mon,
                    caps["d"].parse().unwrap_or(0),
                )
            {
                cands.push((
                    4,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "year_first_text",
                    false,
                    false,
                ));
            }
        }
    }

    if text.contains('年') {
        for caps in CJK_YMD_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if let Some(iso) = validate_ymd(
                caps["y"].parse().unwrap_or(0),
                caps["m"].parse().unwrap_or(0),
                caps["d"].parse().unwrap_or(0),
            ) {
                cands.push((
                    4,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "cjk_ymd",
                    false,
                    false,
                ));
            }
        }
    }

    if dot {
        for caps in DOT_YMD_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | ':' | '-'))
            {
                continue;
            }
            if starts_with_dot_digit(text, m.end())
                || next_char(text, m.end()).is_some_and(is_word_char)
            {
                continue;
            }
            if let Some(iso) = validate_ymd(
                caps["y"].parse().unwrap_or(0),
                caps["m"].parse().unwrap_or(0),
                caps["d"].parse().unwrap_or(0),
            ) {
                cands.push((
                    5,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "dot_ymd",
                    false,
                    false,
                ));
            }
        }
        for caps in DOT_DMY_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | ':' | '-'))
            {
                continue;
            }
            if starts_with_dot_digit(text, m.end())
                || next_char(text, m.end()).is_some_and(is_word_char)
            {
                continue;
            }
            if let Some(iso) = validate_ymd(
                caps["y"].parse().unwrap_or(0),
                caps["m"].parse().unwrap_or(0),
                caps["d"].parse().unwrap_or(0),
            ) {
                cands.push((
                    5,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "dot_dmy",
                    false,
                    false,
                ));
            }
        }
    }

    if slash {
        for caps in NUMERIC_SLASH_RE.captures_iter(text) {
            let m = caps.get(0).unwrap();
            if prev_char(text, m.start())
                .is_some_and(|c| is_word_char(c) || matches!(c, '.' | '/' | ':' | '$' | '%' | '-'))
            {
                continue;
            }
            if starts_with_dot_digit(text, m.end())
                || next_char(text, m.end())
                    .is_some_and(|c| is_word_char(c) || matches!(c, '/' | '%' | '$' | '-'))
            {
                continue;
            }
            let Some(y) = expand_year(&caps["y"]) else {
                continue;
            };
            let a: u32 = caps["a"].parse().unwrap_or(0);
            let b: u32 = caps["b"].parse().unwrap_or(0);
            let before_short = slice_before_chars(text, m.start(), 25);
            let has_eu = FRENCH_EU_CONTEXT_RE.is_match(before_short);
            let mut ambig = false;
            let iso = if a > 12 && (1..=12).contains(&b) {
                validate_ymd(y, b, a)
            } else if b > 12 && (1..=12).contains(&a) {
                validate_ymd(y, a, b)
            } else if (1..=12).contains(&a) && (1..=12).contains(&b) {
                if a == b {
                    validate_ymd(y, a, b)
                } else if has_eu {
                    validate_ymd(y, b, a)
                } else {
                    ambig = true;
                    validate_ymd(y, a, b)
                }
            } else {
                None
            };
            if let Some(iso) = iso {
                cands.push((
                    6,
                    m.start(),
                    m.end(),
                    iso,
                    m.as_str().to_owned(),
                    "numeric_slash",
                    ambig,
                    false,
                ));
            }
        }
    }

    if spelled
        && cands.is_empty()
        && let Some(caps) = MONTH_YEAR_RE.captures(text)
    {
        let m = caps.get(0).unwrap();
        if let Some(mon) = month_number(&caps["mon"])
            && let Some(iso) = validate_ymd(caps["y"].parse().unwrap_or(0), mon, 1)
        {
            cands.push((
                7,
                m.start(),
                m.end(),
                iso,
                m.as_str().to_owned(),
                "month_year",
                false,
                false,
            ));
        }
    }

    if cands.is_empty() {
        return Vec::new();
    }

    cands.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| (b.2 - b.1).cmp(&(a.2 - a.1)))
            .then_with(|| a.1.cmp(&b.1))
    });

    let mut chosen: Vec<DateCandidate> = Vec::new();
    for c in cands {
        let (s, e) = (c.1, c.2);
        if chosen.iter().any(|ch| !(e <= ch.1 || s >= ch.2)) {
            continue;
        }
        chosen.push(c);
    }
    chosen.sort_by_key(|a| a.1);

    chosen
        .into_iter()
        .map(
            |(_, s, e, iso, raw_match, format_kind, is_ambiguous, def_pub)| {
                let (has_published_cue, has_updated_cue, has_reading_time, is_press_dateline) =
                    context_flags(text, s, e, def_pub);
                DateMention {
                    iso,
                    raw_match,
                    format_kind,
                    has_published_cue,
                    has_updated_cue,
                    has_reading_time,
                    is_press_dateline,
                    is_ambiguous,
                    start: s,
                    end: e,
                }
            },
        )
        .collect()
}

pub fn parse_date_string(value: &str, allow_epoch: bool) -> Option<DateMention> {
    let s = value.trim();
    if s.is_empty() {
        return None;
    }
    if allow_epoch && let Some(ep) = parse_epoch_value(s) {
        return Some(ep);
    }
    if !POSSIBLE_DATE_RE.is_match(s) {
        return None;
    }
    let mentions = extract_date_mentions_from_text(s);
    mentions.into_iter().find(|m| {
        let before = &s[..floor_char(s, m.start)];
        let after = &s[ceil_char(s, m.end)..];
        if EFFECTIVE_BEFORE_RE.is_match(before) {
            return false;
        }
        if let Some(em) = EFFECTIVE_AFTER_RE.find(after) {
            let rest = &after[em.end()..];
            if !rest.starts_with("日期") {
                return false;
            }
        }
        true
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cjk_iso_english_and_epoch_dates() {
        assert_eq!(
            parse_date_string("发布时间：2025年3月15日", true)
                .unwrap()
                .iso,
            "2025-03-15"
        );
        assert_eq!(
            parse_date_string("Published on March 5, 2024", true)
                .unwrap()
                .iso,
            "2024-03-05"
        );
        assert_eq!(
            parse_date_string("2026-01-19T08:30:00Z", true).unwrap().iso,
            "2026-01-19"
        );
        assert_eq!(
            parse_date_string("1704067200", true).unwrap().iso,
            "2024-01-01"
        );
        // Skips effective date in Chinese government notices
        assert_eq!(
            parse_date_string("2025年1月1日起施行，发布日期：2024年11月20日", true)
                .unwrap()
                .iso,
            "2024-11-20"
        );
    }
}
