use std::collections::HashSet;

pub fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

pub fn contains_cjk(input: &str) -> bool {
    input.chars().any(is_cjk)
}

fn push_cjk_index_terms(run: &str, out: &mut String) {
    let chars: Vec<char> = run.chars().collect();
    if chars.is_empty() {
        return;
    }
    let emit = |piece: &str, out: &mut String| {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(piece);
    };
    if chars.len() == 1 {
        emit(run, out);
        return;
    }
    // Emit overlapping bigrams so any >=2-char CJK query matches in FTS5.
    for pair in chars.windows(2) {
        let mut buf = String::with_capacity(8);
        buf.push(pair[0]);
        buf.push(pair[1]);
        emit(&buf, out);
    }
    // Also keep short exact phrases (<= 6 chars) for exact phrase scoring.
    if chars.len() > 2 && chars.len() <= 6 {
        emit(run, out);
    }
}

fn extract_cjk_query_tokens(run: &str) -> Vec<String> {
    let chars: Vec<char> = run.chars().collect();
    match chars.len() {
        0 => Vec::new(),
        1 => vec![run.to_owned()],
        2 => vec![run.to_owned()],
        3 => {
            let first: String = chars[0..2].iter().collect();
            let second: String = chars[1..3].iter().collect();
            vec![first, second]
        }
        len => {
            // Non-overlapping 2-char pairs (e.g. "内置工具设置" -> ["内置", "工具", "设置"])
            // plus trailing bigram when odd length so no character is dropped.
            let mut out = Vec::new();
            let mut idx = 0;
            while idx + 2 <= len {
                out.push(chars[idx..idx + 2].iter().collect());
                idx += 2;
            }
            if idx < len {
                out.push(chars[len - 2..len].iter().collect());
            }
            out
        }
    }
}

/// Splits source identifiers (camelCase, PascalCase, snake_case, kebab-case,
/// path separators) and CJK text into searchable space-separated terms while
/// preserving original identifiers so both exact and sub-token queries match in FTS5.
pub fn code_search_terms(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + input.len() / 2);
    let mut ascii_run = String::new();
    let mut cjk_run = String::new();

    let flush_ascii = |run: &mut String, out: &mut String| {
        if run.is_empty() {
            return;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(run);
        let subtokens = split_identifier(run);
        if subtokens.len() > 1 {
            for token in subtokens {
                if token.len() >= 2 && !token.eq_ignore_ascii_case(run) {
                    out.push(' ');
                    out.push_str(&token);
                }
            }
        }
        run.clear();
    };

    let flush_cjk = |run: &mut String, out: &mut String| {
        if run.is_empty() {
            return;
        }
        push_cjk_index_terms(run, out);
        run.clear();
    };

    for ch in input.chars() {
        if is_cjk(ch) {
            flush_ascii(&mut ascii_run, &mut out);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() || ch == '_' {
            flush_cjk(&mut cjk_run, &mut out);
            ascii_run.push(ch);
        } else {
            flush_ascii(&mut ascii_run, &mut out);
            flush_cjk(&mut cjk_run, &mut out);
        }
    }
    flush_ascii(&mut ascii_run, &mut out);
    flush_cjk(&mut cjk_run, &mut out);
    out
}

pub fn split_identifier(ident: &str) -> Vec<String> {
    let mut parts = Vec::new();
    for segment in ident.split('_') {
        if segment.is_empty() {
            continue;
        }
        let chars: Vec<char> = segment.chars().collect();
        let mut start = 0usize;
        for i in 1..chars.len() {
            let prev = chars[i - 1];
            let curr = chars[i];
            let next = chars.get(i + 1).copied();
            let boundary = (prev.is_lowercase() && curr.is_uppercase())
                || (prev.is_ascii_digit() != curr.is_ascii_digit())
                || (prev.is_uppercase()
                    && curr.is_uppercase()
                    && next.is_some_and(char::is_lowercase));
            if boundary {
                parts.push(chars[start..i].iter().collect::<String>().to_lowercase());
                start = i;
            }
        }
        if start < chars.len() {
            parts.push(chars[start..].iter().collect::<String>().to_lowercase());
        }
    }
    parts
}

fn is_query_stopword(word: &str) -> bool {
    matches!(
        word,
        "a" | "an"
            | "the"
            | "in"
            | "on"
            | "of"
            | "to"
            | "for"
            | "by"
            | "at"
            | "from"
            | "with"
            | "and"
            | "or"
            | "is"
            | "are"
            | "be"
            | "how"
            | "what"
            | "where"
            | "when"
            | "why"
            | "which"
            | "this"
            | "that"
            | "code"
            | "file"
            | "files"
    )
}

/// Extracts normalized query tokens (splitting camelCase/snake_case, CJK runs,
/// and stripping common natural-language stopwords unless all tokens are stopwords).
pub fn extract_query_tokens(raw: &str) -> Vec<String> {
    let mut unique = HashSet::new();
    let mut all_tokens = Vec::new();
    let mut ascii_run = String::new();
    let mut cjk_run = String::new();

    let flush_ascii = |run: &mut String, unique: &mut HashSet<String>, tokens: &mut Vec<String>| {
        if run.is_empty() {
            return;
        }
        let lower = run.to_lowercase();
        let subtokens = split_identifier(run);
        if subtokens.len() > 1 {
            for sub in subtokens {
                if sub.len() >= 2 && unique.insert(sub.clone()) {
                    tokens.push(sub);
                }
            }
        } else if unique.insert(lower.clone()) {
            tokens.push(lower);
        }
        run.clear();
    };

    let flush_cjk = |run: &mut String, unique: &mut HashSet<String>, tokens: &mut Vec<String>| {
        if run.is_empty() {
            return;
        }
        for tok in extract_cjk_query_tokens(run) {
            if unique.insert(tok.clone()) {
                tokens.push(tok);
            }
        }
        run.clear();
    };

    for ch in raw.chars() {
        if is_cjk(ch) {
            flush_ascii(&mut ascii_run, &mut unique, &mut all_tokens);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() || ch == '_' {
            flush_cjk(&mut cjk_run, &mut unique, &mut all_tokens);
            ascii_run.push(ch);
        } else {
            flush_ascii(&mut ascii_run, &mut unique, &mut all_tokens);
            flush_cjk(&mut cjk_run, &mut unique, &mut all_tokens);
        }
    }
    flush_ascii(&mut ascii_run, &mut unique, &mut all_tokens);
    flush_cjk(&mut cjk_run, &mut unique, &mut all_tokens);

    let filtered: Vec<String> = all_tokens
        .iter()
        .filter(|tok| !is_query_stopword(tok))
        .cloned()
        .collect();
    let chosen = if filtered.is_empty() {
        all_tokens
    } else {
        filtered
    };
    chosen.into_iter().take(12).collect()
}

/// Extracts exact compound identifiers (snake_case or camelCase/PascalCase) from a query
/// so searches like `oint_code_index` or `CodeIndexSurface` strongly prioritize exact
/// literal/identifier occurrences over split sub-token matches.
pub fn extract_exact_identifiers(raw: &str) -> Vec<String> {
    let mut unique = HashSet::new();
    let mut out = Vec::new();
    let mut current = String::new();

    let flush = |run: &mut String, unique: &mut HashSet<String>, out: &mut Vec<String>| {
        if run.len() >= 4 {
            let subtokens = split_identifier(run);
            if subtokens.len() > 1 {
                let lower = run.to_lowercase();
                if unique.insert(lower.clone()) {
                    out.push(lower);
                }
            }
        }
        run.clear();
    };

    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            current.push(ch);
        } else {
            flush(&mut current, &mut unique, &mut out);
        }
    }
    flush(&mut current, &mut unique, &mut out);
    out.into_iter().take(4).collect()
}

/// Builds a strict FTS5 MATCH expression for exact compound identifiers (without prefix `*`
/// expansion so `oint_code_index` matches exact `oint_code_index` tokens).
pub fn build_fts_query_exact_identifiers(idents: &[String]) -> Option<String> {
    if idents.is_empty() {
        return None;
    }
    let clauses: Vec<String> = idents
        .iter()
        .map(|id| format!("\"{}\"", id.replace('"', "\"\"")))
        .collect();
    Some(clauses.join(" AND "))
}

fn format_fts_clauses(tokens: &[String], operator: &str) -> Option<String> {
    if tokens.is_empty() {
        return None;
    }
    let clauses: Vec<String> = tokens
        .iter()
        .map(|tok| {
            let escaped = tok.replace('"', "\"\"");
            if tok.chars().count() >= 3 && tok.is_ascii() {
                format!("\"{escaped}\"*")
            } else {
                format!("\"{escaped}\"")
            }
        })
        .collect();

    if clauses.len() == 1 {
        Some(clauses[0].clone())
    } else {
        Some(clauses.join(operator))
    }
}

/// Converts a free-form user/agent query into a strict (AND) SQLite FTS5 MATCH expression.
pub fn build_fts_query_and(raw: &str) -> Option<String> {
    let tokens = extract_query_tokens(raw);
    format_fts_clauses(&tokens, " AND ")
}

/// Converts a free-form user/agent query into a broad (OR) SQLite FTS5 MATCH expression.
/// Returns `None` when no searchable tokens remain.
pub fn build_fts_query(raw: &str) -> Option<String> {
    let tokens = extract_query_tokens(raw);
    format_fts_clauses(&tokens, " OR ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_camel_pascal_and_snake_case() {
        assert_eq!(
            split_identifier("getUserById"),
            vec!["get", "user", "by", "id"]
        );
        assert_eq!(
            split_identifier("HTTPSConnection"),
            vec!["https", "connection"]
        );
        assert_eq!(
            split_identifier("accept_native_tool"),
            vec!["accept", "native", "tool"]
        );
    }

    #[test]
    fn fts_query_handles_punctuation_safely() {
        assert_eq!(
            build_fts_query("Actor::accept_native_tool()"),
            Some("\"actor\"* OR \"accept\"* OR \"native\"* OR \"tool\"*".into())
        );
        assert_eq!(build_fts_query("   ::: --- "), None);
    }

    #[test]
    fn tokenizes_cjk_bigrams_for_index_and_query() {
        let indexed = code_search_terms("内置工具控制设置");
        assert!(indexed.contains("内置"));
        assert!(indexed.contains("工具"));
        assert!(indexed.contains("设置"));

        assert_eq!(
            extract_query_tokens("内置工具设置"),
            vec!["内置", "工具", "设置"]
        );
        assert_eq!(
            build_fts_query_and("内置工具设置"),
            Some("\"内置\" AND \"工具\" AND \"设置\"".into())
        );
    }

    #[test]
    fn extracts_exact_compound_identifiers() {
        assert_eq!(
            extract_exact_identifiers("oint_code_index"),
            vec!["oint_code_index"]
        );
        assert_eq!(
            extract_exact_identifiers("builtin tools settings"),
            Vec::<String>::new()
        );
    }
}
