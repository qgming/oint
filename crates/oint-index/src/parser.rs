use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedCall {
    pub name: String,
    pub qualifier: String,
    pub call_style: String,
    pub edge_kind: String,
    pub line: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedImport {
    pub target: String,
    pub alias: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedRoute {
    pub role: String,
    pub method: String,
    pub path: String,
    pub symbol_index: Option<usize>,
    pub handler_name: String,
    pub handler_qualifier: String,
    pub line: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedSymbol {
    pub name: String,
    pub qualified_name: String,
    pub kind: String,
    pub signature: String,
    pub doc_summary: String,
    pub start_line: u32,
    pub end_line: u32,
    pub parent_name: String,
    pub calls: Vec<ParsedCall>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedFile {
    pub language: String,
    pub package_name: String,
    pub line_count: u32,
    pub imports: Vec<ParsedImport>,
    pub symbols: Vec<ParsedSymbol>,
    pub routes: Vec<ParsedRoute>,
}

pub fn detect_language(rel_path: &str) -> Option<&'static str> {
    let lower = rel_path.to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    if matches!(
        file_name,
        "dockerfile" | "makefile" | "cmakelists.txt" | "justfile"
    ) {
        return Some("config");
    }
    let ext = file_name.rsplit_once('.')?.1;
    match ext {
        "rs" => Some("rust"),
        "ts" | "tsx" | "mts" | "cts" => Some("typescript"),
        "js" | "jsx" | "mjs" | "cjs" => Some("javascript"),
        "py" | "pyi" => Some("python"),
        "go" => Some("go"),
        "java" => Some("java"),
        "kt" | "kts" => Some("kotlin"),
        "cs" => Some("csharp"),
        "c" | "h" => Some("c"),
        "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => Some("cpp"),
        "swift" => Some("swift"),
        "rb" => Some("ruby"),
        "php" => Some("php"),
        "lua" => Some("lua"),
        "sh" | "bash" | "zsh" | "ps1" => Some("shell"),
        "sql" => Some("sql"),
        "toml" => Some("toml"),
        "yaml" | "yml" => Some("yaml"),
        "json" | "jsonc" => Some("json"),
        "css" | "scss" | "less" => Some("css"),
        "html" | "htm" | "vue" | "svelte" => Some("html"),
        _ => None,
    }
}

pub fn parse_source(language: &str, content: &str) -> ParsedFile {
    parse_source_with_path("", language, content)
}

pub fn parse_source_with_path(rel_path: &str, language: &str, content: &str) -> ParsedFile {
    if let Some(ast_parsed) = crate::ast_parser::parse_with_tree_sitter(rel_path, language, content)
    {
        return ast_parsed;
    }

    let lines: Vec<&str> = content.lines().collect();
    let line_count = lines.len() as u32;
    let mut parsed = match language {
        "toml" => parse_toml(&lines),
        "yaml" => parse_yaml_keys(&lines),
        "sql" => parse_sql(&lines),
        "lua" => parse_lua(&lines),
        "ruby" => parse_ruby(&lines),
        "shell" => parse_shell(&lines),
        "java" | "kotlin" | "csharp" | "c" | "cpp" | "swift" | "php" => {
            parse_brace_language(language, &lines)
        }
        _ => ParsedFile {
            language: language.to_owned(),
            package_name: String::new(),
            line_count,
            imports: Vec::new(),
            symbols: Vec::new(),
            routes: Vec::new(),
        },
    };
    parsed.language = language.to_owned();
    parsed.line_count = line_count;
    parsed
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_owned();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn is_ident_start(ch: char) -> bool {
    ch.is_ascii_alphabetic() || ch == '_' || ch == '$'
}

fn is_ident_continue(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || ch == '$'
}

fn extract_ident(s: &str) -> Option<&str> {
    let s = s.trim_start();
    let mut chars = s.char_indices();
    let (_, first) = chars.next()?;
    if !is_ident_start(first) {
        return None;
    }
    let mut end = first.len_utf8();
    for (idx, ch) in chars {
        if is_ident_continue(ch) {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    Some(&s[..end])
}

fn extract_doc_above(lines: &[&str], idx: usize, comment_prefixes: &[&str]) -> String {
    let mut collected = Vec::new();
    let mut cur = idx;
    while cur > 0 && collected.len() < 4 {
        cur -= 1;
        let trimmed = lines[cur].trim();
        if trimmed.is_empty() {
            if !collected.is_empty() {
                break;
            }
            continue;
        }
        // Skip attributes / decorators directly above declaration
        if trimmed.starts_with("#[") || trimmed.starts_with('@') {
            continue;
        }
        if let Some(stripped) = comment_prefixes
            .iter()
            .find_map(|prefix| trimmed.strip_prefix(prefix))
        {
            let cleaned = stripped.trim().trim_start_matches('*').trim();
            if !cleaned.is_empty() && cleaned != "*/" && cleaned != "/**" {
                collected.push(cleaned.to_owned());
            }
        } else if trimmed.starts_with('*') && !trimmed.starts_with("*/") {
            let cleaned = trimmed.trim_start_matches('*').trim();
            if !cleaned.is_empty() {
                collected.push(cleaned.to_owned());
            }
        } else if trimmed == "*/" || trimmed == "/**" || trimmed == "/*" {
            continue;
        } else {
            break;
        }
    }
    collected.reverse();
    truncate_chars(&collected.join(" "), 220)
}

fn is_keyword(word: &str) -> bool {
    matches!(
        word,
        "if" | "else"
            | "for"
            | "while"
            | "loop"
            | "match"
            | "switch"
            | "case"
            | "return"
            | "break"
            | "continue"
            | "fn"
            | "pub"
            | "let"
            | "const"
            | "var"
            | "mut"
            | "struct"
            | "enum"
            | "trait"
            | "impl"
            | "type"
            | "mod"
            | "use"
            | "crate"
            | "self"
            | "Self"
            | "super"
            | "where"
            | "async"
            | "await"
            | "move"
            | "ref"
            | "in"
            | "as"
            | "true"
            | "false"
            | "null"
            | "None"
            | "Some"
            | "Ok"
            | "Err"
            | "nil"
            | "def"
            | "class"
            | "import"
            | "from"
            | "export"
            | "default"
            | "function"
            | "interface"
            | "extends"
            | "implements"
            | "new"
            | "try"
            | "catch"
            | "finally"
            | "throw"
            | "throws"
            | "yield"
            | "typeof"
            | "instanceof"
            | "delete"
            | "void"
            | "sizeof"
            | "func"
            | "package"
            | "defer"
            | "go"
            | "select"
            | "chan"
            | "map"
            | "range"
            | "public"
            | "private"
            | "protected"
            | "static"
            | "final"
            | "abstract"
            | "override"
            | "virtual"
            | "extern"
            | "unsafe"
            | "dyn"
            | "and"
            | "or"
            | "not"
            | "is"
            | "pass"
            | "with"
            | "lambda"
            | "assert"
            | "print"
            | "println"
            | "format"
            | "vec"
            | "panic"
            | "todo"
            | "unimplemented"
            | "unreachable"
            | "super_"
            | "this"
            | "String"
            | "Vec"
            | "Option"
            | "Result"
            | "Box"
            | "Arc"
            | "Mutex"
            | "HashMap"
            | "HashSet"
            | "require"
            | "len"
            | "cap"
            | "make"
            | "append"
            | "int"
            | "str"
            | "bool"
            | "list"
            | "dict"
            | "set"
            | "tuple"
            | "superclass"
            // Ubiquitous std/combinator/macro names that should not crowd out real call edges
            | "unwrap"
            | "unwrap_or"
            | "unwrap_or_else"
            | "unwrap_or_default"
            | "expect"
            | "clone"
            | "to_string"
            | "to_owned"
            | "as_str"
            | "as_ref"
            | "as_mut"
            | "is_empty"
            | "is_some"
            | "is_none"
            | "is_ok"
            | "is_err"
            | "ok_or"
            | "ok_or_else"
            | "map_err"
            | "iter"
            | "into_iter"
            | "collect"
            | "json"
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StringState {
    None,
    Normal { quote: char, multiline: bool },
    RawRust { hashes: usize },
    Template,
}

fn is_ident_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

/// Checks if `chars[i..]` starts a Rust raw string (`r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`).
/// Returns `Some((consumed_prefix_len, hash_count))` on match.
fn match_rust_raw_string_start(chars: &[char], i: usize) -> Option<(usize, usize)> {
    // Must not be preceded by an identifier character (avoid matching `bar#"..."` or `for"..."`)
    if i > 0 && is_ident_char(chars[i - 1]) {
        return None;
    }
    let mut pos = i;
    if matches!(chars[pos], 'b' | 'c') && chars.get(pos + 1) == Some(&'r') {
        pos += 2;
    } else if chars[pos] == 'r' {
        pos += 1;
    } else {
        return None;
    }
    let mut hashes = 0usize;
    while chars.get(pos) == Some(&'#') {
        hashes += 1;
        pos += 1;
    }
    if chars.get(pos) == Some(&'"') {
        Some((pos - i + 1, hashes))
    } else {
        None
    }
}

/// Strips strings (including multiline Rust raw strings `r#"..."#`, byte/C raw strings,
/// JS/TS/Go template/raw strings `` `...` ``, and multiline Rust double-quoted strings)
/// and comments (including nested Rust block comments) while preserving line count & positions.
fn strip_c_like_lines(language: &str, lines: &[&str]) -> Vec<String> {
    let is_rust = language == "rust";
    let allows_multiline_double = is_rust;
    let allows_backtick_multiline = matches!(language, "typescript" | "javascript" | "go");
    let mut out = Vec::with_capacity(lines.len());
    let mut block_comment_depth = 0usize;
    let mut string_state = StringState::None;

    for line in lines {
        let chars: Vec<char> = line.chars().collect();
        let mut cleaned = String::with_capacity(line.len());
        let mut i = 0;

        while i < chars.len() {
            if block_comment_depth > 0 {
                if is_rust && chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    block_comment_depth += 1;
                    cleaned.push(' ');
                    cleaned.push(' ');
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    block_comment_depth -= 1;
                    cleaned.push(' ');
                    cleaned.push(' ');
                    i += 2;
                } else {
                    cleaned.push(' ');
                    i += 1;
                }
                continue;
            }

            match string_state {
                StringState::RawRust { hashes } => {
                    if chars[i] == '"' {
                        let mut matched_hashes = 0usize;
                        while matched_hashes < hashes
                            && chars.get(i + 1 + matched_hashes) == Some(&'#')
                        {
                            matched_hashes += 1;
                        }
                        if matched_hashes == hashes {
                            string_state = StringState::None;
                            for _ in 0..=hashes {
                                cleaned.push(' ');
                            }
                            i += 1 + hashes;
                            continue;
                        }
                    }
                    cleaned.push(' ');
                    i += 1;
                    continue;
                }
                StringState::Template => {
                    if !matches!(language, "go") && chars[i] == '\\' && i + 1 < chars.len() {
                        cleaned.push(' ');
                        cleaned.push(' ');
                        i += 2;
                    } else if chars[i] == '`' {
                        string_state = StringState::None;
                        cleaned.push(' ');
                        i += 1;
                    } else {
                        cleaned.push(' ');
                        i += 1;
                    }
                    continue;
                }
                StringState::Normal { quote, .. } => {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        cleaned.push(' ');
                        cleaned.push(' ');
                        i += 2;
                    } else if chars[i] == quote {
                        string_state = StringState::None;
                        cleaned.push(' ');
                        i += 1;
                    } else {
                        cleaned.push(' ');
                        i += 1;
                    }
                    continue;
                }
                StringState::None => {}
            }

            if chars[i] == '/' && chars.get(i + 1) == Some(&'/') {
                break;
            }
            if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                block_comment_depth = 1;
                cleaned.push(' ');
                cleaned.push(' ');
                i += 2;
                continue;
            }
            if is_rust && let Some((prefix_len, hashes)) = match_rust_raw_string_start(&chars, i) {
                string_state = StringState::RawRust { hashes };
                for _ in 0..prefix_len {
                    cleaned.push(' ');
                }
                i += prefix_len;
                continue;
            }
            if chars[i] == '`' && allows_backtick_multiline {
                string_state = StringState::Template;
                cleaned.push(' ');
                i += 1;
                continue;
            }
            if chars[i] == '"' {
                string_state = StringState::Normal {
                    quote: '"',
                    multiline: allows_multiline_double,
                };
                cleaned.push(' ');
                i += 1;
                continue;
            }
            if chars[i] == '\'' {
                // Distinguish Rust lifetimes ('a, 'static) from char literals ('x', '\n')
                // and JS/TS single-quoted strings.
                let next = chars.get(i + 1).copied();
                let next2 = chars.get(i + 2).copied();
                let next3 = chars.get(i + 3).copied();
                if next == Some('\\') && next3 == Some('\'') {
                    cleaned.push_str("    ");
                    i += 4;
                    continue;
                } else if next.is_some() && next2 == Some('\'') {
                    cleaned.push_str("   ");
                    i += 3;
                    continue;
                } else if !is_rust {
                    string_state = StringState::Normal {
                        quote: '\'',
                        multiline: false,
                    };
                    cleaned.push(' ');
                    i += 1;
                    continue;
                } else if next.is_some_and(|c| c.is_ascii_alphabetic() || c == '_') {
                    // Rust lifetime (`'a`, `'static`): keep as-is
                }
            }

            cleaned.push(chars[i]);
            i += 1;
        }

        // Single-line strings reset at EOL unless multiline is permitted or line ends with `\`
        if let StringState::Normal { multiline, .. } = string_state
            && !multiline
            && !line.ends_with('\\')
        {
            string_state = StringState::None;
        }

        out.push(cleaned);
    }
    out
}

fn extract_preceding_ident(line: &str, mut end: usize) -> String {
    let bytes = line.as_bytes();
    while end > 0 && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    // Skip trailing generics like `Foo::<T>::bar` or `Foo<T>::bar`
    if end > 0 && bytes[end - 1] == b'>' {
        let mut depth = 0i32;
        let mut idx = end;
        while idx > 0 {
            idx -= 1;
            if bytes[idx] == b'>' {
                depth += 1;
            } else if bytes[idx] == b'<' {
                depth -= 1;
                if depth == 0 {
                    end = idx;
                    break;
                }
            }
        }
        while end > 0 && (bytes[end - 1] == b':' || bytes[end - 1].is_ascii_whitespace()) {
            end -= 1;
        }
    }
    let ident_end = end;
    while end > 0 && (bytes[end - 1].is_ascii_alphanumeric() || bytes[end - 1] == b'_') {
        end -= 1;
    }
    if end < ident_end && (bytes[end].is_ascii_alphabetic() || bytes[end] == b'_') {
        line[end..ident_end].to_owned()
    } else {
        String::new()
    }
}

fn detect_call_context(line: &str, ident_start: usize) -> (String, &'static str) {
    let bytes = line.as_bytes();
    let mut k = ident_start;
    while k > 0 && bytes[k - 1].is_ascii_whitespace() {
        k -= 1;
    }
    if k >= 2 && bytes[k - 1] == b':' && bytes[k - 2] == b':' {
        let qualifier = extract_preceding_ident(line, k - 2);
        return (qualifier, "scoped");
    }
    if k >= 2 && bytes[k - 1] == b'>' && bytes[k - 2] == b'-' {
        let qualifier = extract_preceding_ident(line, k - 2);
        return (qualifier, "method");
    }
    if k >= 1 && bytes[k - 1] == b'.' {
        let prev = if k >= 2 && bytes[k - 2] == b'?' {
            k - 2
        } else {
            k - 1
        };
        let qualifier = extract_preceding_ident(line, prev);
        return (qualifier, "method");
    }
    (String::new(), "free")
}

fn scan_calls_in_range(
    cleaned_lines: &[String],
    start_line: u32,
    end_line: u32,
    self_name: &str,
) -> Vec<ParsedCall> {
    let mut seen = HashSet::new();
    let mut calls = Vec::new();
    let start_idx = start_line.saturating_sub(1) as usize;
    let end_idx = (end_line as usize).min(cleaned_lines.len());

    for (offset, line) in cleaned_lines[start_idx..end_idx].iter().enumerate() {
        let line_no = (start_idx + offset + 1) as u32;
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if b.is_ascii_alphabetic() || b == b'_' {
                let start = i;
                i += 1;
                while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let ident = &line[start..i];
                // Skip optional whitespace and turbofish/generics `::<...>` before '('
                let mut j = i;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j + 2 < bytes.len()
                    && bytes[j] == b':'
                    && bytes[j + 1] == b':'
                    && bytes[j + 2] == b'<'
                {
                    let mut depth = 0i32;
                    j += 2;
                    while j < bytes.len() {
                        if bytes[j] == b'<' {
                            depth += 1;
                        } else if bytes[j] == b'>' {
                            depth -= 1;
                            j += 1;
                            if depth == 0 {
                                break;
                            }
                            continue;
                        }
                        j += 1;
                    }
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                }
                if j < bytes.len()
                    && bytes[j] == b'('
                    && ident.len() >= 2
                    && ident != self_name
                    && !is_keyword(ident)
                {
                    let (qualifier, call_style) = detect_call_context(line, start);
                    let key = (ident.to_owned(), qualifier.clone(), call_style);
                    if seen.insert(key) {
                        calls.push(ParsedCall {
                            name: ident.to_owned(),
                            qualifier,
                            call_style: call_style.to_owned(),
                            edge_kind: "calls".into(),
                            line: line_no,
                        });
                        if calls.len() >= 256 {
                            return calls;
                        }
                    }
                }
            } else {
                i += 1;
            }
        }
    }
    calls
}

struct ContainerScope {
    name: String,
    depth: i32,
}

fn find_brace_end(cleaned_lines: &[String], start_idx: usize, base_depth: i32) -> u32 {
    let mut depth = base_depth;
    let mut paren_depth: i32 = 0;
    let mut opened = false;
    let max_scan = (start_idx + 1200).min(cleaned_lines.len());
    for (idx, line) in cleaned_lines
        .iter()
        .enumerate()
        .take(max_scan)
        .skip(start_idx)
    {
        let mut saw_top_semicolon = false;
        for ch in line.chars() {
            if !opened {
                match ch {
                    '(' => paren_depth += 1,
                    ')' => paren_depth = (paren_depth - 1).max(0),
                    '{' if paren_depth == 0 => {
                        depth += 1;
                        opened = true;
                    }
                    ';' if paren_depth == 0 => {
                        saw_top_semicolon = true;
                        if idx > start_idx {
                            return (idx + 1) as u32;
                        }
                    }
                    _ => {}
                }
            } else if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth -= 1;
                if depth <= base_depth {
                    return (idx + 1) as u32;
                }
            }
        }
        if !opened && saw_top_semicolon {
            return (idx + 1) as u32;
        }
    }
    ((start_idx + 1).min(cleaned_lines.len())) as u32
}

fn parse_brace_language(language: &str, lines: &[&str]) -> ParsedFile {
    let cleaned = strip_c_like_lines(language, lines);
    let mut imports = Vec::new();
    let mut import_seen = HashSet::new();
    let mut symbols = Vec::new();
    let mut scopes: Vec<ContainerScope> = Vec::new();
    let mut depth: i32 = 0;

    for (idx, raw_line) in lines.iter().enumerate() {
        let clean = &cleaned[idx];
        let trimmed_clean = clean.trim();
        let trimmed_raw = raw_line.trim();
        let line_no = (idx + 1) as u32;

        // Pop closed container scopes
        while scopes.last().is_some_and(|scope| depth <= scope.depth) {
            scopes.pop();
        }

        if !trimmed_clean.is_empty()
            && let Some(imp) = extract_brace_import(language, trimmed_raw)
            && import_seen.insert(imp.clone())
            && imports.len() < 128
        {
            imports.push(ParsedImport {
                target: imp,
                alias: String::new(),
            });
        }

        let parent_name = scopes
            .last()
            .map(|scope| scope.name.clone())
            .unwrap_or_default();

        if let Some((kind, name, is_container)) =
            match_brace_declaration(language, trimmed_clean, &parent_name, depth)
        {
            let qualified_name = if parent_name.is_empty() {
                name.clone()
            } else {
                format!("{parent_name}::{name}")
            };
            let end_line = find_brace_end(&cleaned, idx, depth);
            let signature = build_signature(lines, idx);
            let doc_summary = extract_doc_above(lines, idx, &["///", "//!", "//", "/**"]);
            let calls = if matches!(kind.as_str(), "function" | "method") {
                scan_calls_in_range(&cleaned, line_no, end_line, &name)
            } else {
                Vec::new()
            };
            symbols.push(ParsedSymbol {
                name: name.clone(),
                qualified_name,
                kind,
                signature,
                doc_summary,
                start_line: line_no,
                end_line,
                parent_name,
                calls,
            });
            if is_container {
                scopes.push(ContainerScope { name, depth });
            }
        }

        for ch in clean.chars() {
            if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth = (depth - 1).max(0);
            }
        }
    }

    ParsedFile {
        language: language.to_owned(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports,
        symbols,
        routes: Vec::new(),
    }
}

fn find_top_level_open_brace(s: &str) -> Option<usize> {
    let mut paren_depth: i32 = 0;
    for (idx, ch) in s.char_indices() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = (paren_depth - 1).max(0),
            '{' if paren_depth == 0 => return Some(idx),
            _ => {}
        }
    }
    None
}

fn build_signature(lines: &[&str], idx: usize) -> String {
    let mut joined = lines[idx].trim().to_owned();
    if find_top_level_open_brace(&joined).is_none()
        && !joined.contains(';')
        && !joined.contains("=>")
    {
        for next in lines.iter().skip(idx + 1).take(3) {
            let t = next.trim();
            if t.is_empty() {
                break;
            }
            joined.push(' ');
            joined.push_str(t);
            if find_top_level_open_brace(&joined).is_some() || t.contains(';') || t.contains("=>") {
                break;
            }
        }
    }
    if let Some(pos) = find_top_level_open_brace(&joined) {
        joined.truncate(pos);
    }
    truncate_chars(&joined, 180)
}

fn extract_brace_import(language: &str, trimmed_raw: &str) -> Option<String> {
    match language {
        "java" | "kotlin" => {
            if let Some(rest) = trimmed_raw.strip_prefix("import ") {
                let target = rest.trim_end_matches(';').trim();
                if !target.is_empty() {
                    return Some(target.to_owned());
                }
            }
        }
        "csharp" => {
            if let Some(rest) = trimmed_raw.strip_prefix("using ") {
                let target = rest.trim_end_matches(';').trim();
                if !target.is_empty() && !target.starts_with('(') {
                    return Some(target.to_owned());
                }
            }
        }
        "c" | "cpp" => {
            if let Some(rest) = trimmed_raw.strip_prefix("#include") {
                let target = rest
                    .trim()
                    .trim_matches(|c| c == '"' || c == '<' || c == '>');
                if !target.is_empty() {
                    return Some(target.to_owned());
                }
            }
        }
        _ => {}
    }
    None
}

fn match_brace_declaration(
    language: &str,
    trimmed: &str,
    parent_name: &str,
    _depth: i32,
) -> Option<(String, String, bool)> {
    if trimmed.is_empty() {
        return None;
    }
    match language {
        "java" | "kotlin" | "csharp" | "swift" | "php" | "c" | "cpp" => {
            let mut s = trimmed;
            for kw in [
                "public ",
                "private ",
                "protected ",
                "internal ",
                "static ",
                "final ",
                "abstract ",
                "sealed ",
                "open ",
                "data ",
                "override ",
                "virtual ",
                "async ",
                "suspend ",
                "inline ",
                "extern ",
                "export ",
            ] {
                while let Some(rest) = s.strip_prefix(kw) {
                    s = rest.trim_start();
                }
            }
            for (prefix, kind, is_container) in [
                ("class ", "class", true),
                ("interface ", "interface", true),
                ("struct ", "struct", true),
                ("enum ", "enum", true),
                ("record ", "struct", true),
                ("protocol ", "interface", true),
                ("namespace ", "module", true),
                ("object ", "class", true),
                ("fun ", "function", false),
                ("func ", "function", false),
                ("function ", "function", false),
            ] {
                if let Some(rest) = s.strip_prefix(prefix) {
                    let name = extract_ident(rest)?;
                    let resolved_kind = if kind == "function" && !parent_name.is_empty() {
                        "method"
                    } else {
                        kind
                    };
                    return Some((resolved_kind.into(), name.into(), is_container));
                }
            }
            // C/C++/Java/C# method/function heuristic: ReturnType Name(args) {
            if let Some(paren_idx) = s.find('(')
                && (trimmed.contains('{') || trimmed.ends_with(')'))
                && !trimmed.ends_with(';')
            {
                let before = s[..paren_idx].trim();
                let name = before
                    .split(|c: char| c.is_whitespace() || c == '*' || c == '&' || c == ':')
                    .next_back()?;
                if extract_ident(name) == Some(name)
                    && !is_keyword(name)
                    && before.contains(char::is_whitespace)
                {
                    let kind = if parent_name.is_empty() {
                        "function"
                    } else {
                        "method"
                    };
                    return Some((kind.into(), name.into(), false));
                }
            }
            None
        }
        _ => None,
    }
}

fn parse_toml(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    let mut sections: Vec<(usize, String)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            let inner = trimmed.trim_matches(|c| c == '[' || c == ']').trim();
            if !inner.is_empty() {
                sections.push((idx, inner.to_owned()));
            }
        }
    }
    for (pos, (idx, name)) in sections.iter().enumerate() {
        let end_line = sections
            .get(pos + 1)
            .map(|(next_idx, _)| (*next_idx) as u32)
            .unwrap_or(lines.len() as u32)
            .max((*idx + 1) as u32);
        symbols.push(ParsedSymbol {
            name: name.clone(),
            qualified_name: name.clone(),
            kind: "section".into(),
            signature: format!("[{name}]"),
            doc_summary: String::new(),
            start_line: (*idx + 1) as u32,
            end_line,
            parent_name: String::new(),
            calls: Vec::new(),
        });
    }
    ParsedFile {
        language: "toml".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

fn parse_yaml_keys(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        if line.starts_with(' ') || line.starts_with('\t') || line.starts_with('#') {
            continue;
        }
        let trimmed = line.trim();
        if let Some((key, _)) = trimmed.split_once(':') {
            let key = key.trim().trim_matches(|c| c == '"' || c == '\'');
            if !key.is_empty() && !key.starts_with('-') && symbols.len() < 100 {
                let line_no = (idx + 1) as u32;
                symbols.push(ParsedSymbol {
                    name: key.to_owned(),
                    qualified_name: key.to_owned(),
                    kind: "key".into(),
                    signature: truncate_chars(trimmed, 140),
                    doc_summary: String::new(),
                    start_line: line_no,
                    end_line: line_no,
                    parent_name: String::new(),
                    calls: Vec::new(),
                });
            }
        }
    }
    ParsedFile {
        language: "yaml".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

fn parse_sql(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let upper = trimmed.to_ascii_uppercase();
        for (prefix, kind) in [
            ("CREATE TABLE ", "table"),
            ("CREATE TEMP TABLE ", "table"),
            ("CREATE VIEW ", "view"),
            ("CREATE INDEX ", "index"),
            ("CREATE UNIQUE INDEX ", "index"),
            ("CREATE FUNCTION ", "function"),
            ("CREATE OR REPLACE FUNCTION ", "function"),
        ] {
            if upper.starts_with(prefix) {
                let tail = trimmed[prefix.len()..].trim();
                let tail = if tail.to_ascii_uppercase().starts_with("IF NOT EXISTS ") {
                    tail["IF NOT EXISTS ".len()..].trim()
                } else {
                    tail
                };
                if let Some(name) = extract_ident(tail.trim_matches(|c| c == '"' || c == '`')) {
                    let line_no = (idx + 1) as u32;
                    symbols.push(ParsedSymbol {
                        name: name.to_owned(),
                        qualified_name: name.to_owned(),
                        kind: kind.into(),
                        signature: truncate_chars(trimmed, 180),
                        doc_summary: extract_doc_above(lines, idx, &["--"]),
                        start_line: line_no,
                        end_line: line_no,
                        parent_name: String::new(),
                        calls: Vec::new(),
                    });
                }
                break;
            }
        }
    }
    ParsedFile {
        language: "sql".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

fn parse_lua(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let rest = trimmed
            .strip_prefix("local function ")
            .or_else(|| trimmed.strip_prefix("function "));
        if let Some(tail) = rest {
            let head = tail.split('(').next().unwrap_or("").trim();
            if !head.is_empty() {
                let name = head.rsplit(['.', ':']).next().unwrap_or(head);
                let line_no = (idx + 1) as u32;
                symbols.push(ParsedSymbol {
                    name: name.to_owned(),
                    qualified_name: head.to_owned(),
                    kind: "function".into(),
                    signature: truncate_chars(trimmed, 180),
                    doc_summary: extract_doc_above(lines, idx, &["---", "--"]),
                    start_line: line_no,
                    end_line: line_no,
                    parent_name: String::new(),
                    calls: Vec::new(),
                });
            }
        }
    }
    ParsedFile {
        language: "lua".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

fn parse_ruby(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        for (prefix, kind) in [
            ("class ", "class"),
            ("module ", "module"),
            ("def ", "function"),
        ] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                let target = rest.trim_start_matches("self.");
                if let Some(name) = extract_ident(target) {
                    let line_no = (idx + 1) as u32;
                    symbols.push(ParsedSymbol {
                        name: name.to_owned(),
                        qualified_name: name.to_owned(),
                        kind: kind.into(),
                        signature: truncate_chars(trimmed, 180),
                        doc_summary: extract_doc_above(lines, idx, &["#"]),
                        start_line: line_no,
                        end_line: line_no,
                        parent_name: String::new(),
                        calls: Vec::new(),
                    });
                }
                break;
            }
        }
    }
    ParsedFile {
        language: "ruby".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

fn parse_shell(lines: &[&str]) -> ParsedFile {
    let mut symbols = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let name = if let Some(rest) = trimmed.strip_prefix("function ") {
            extract_ident(rest)
        } else if let Some(before) = trimmed.strip_suffix("() {") {
            extract_ident(before.trim())
        } else {
            None
        };
        if let Some(name) = name {
            let line_no = (idx + 1) as u32;
            symbols.push(ParsedSymbol {
                name: name.to_owned(),
                qualified_name: name.to_owned(),
                kind: "function".into(),
                signature: truncate_chars(trimmed, 160),
                doc_summary: extract_doc_above(lines, idx, &["#"]),
                start_line: line_no,
                end_line: line_no,
                parent_name: String::new(),
                calls: Vec::new(),
            });
        }
    }
    ParsedFile {
        language: "shell".into(),
        package_name: String::new(),
        line_count: lines.len() as u32,
        imports: Vec::new(),
        symbols,
        routes: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rust_structs_impls_methods_and_calls() {
        let src = r#"
use std::collections::HashMap;

/// Manages user accounts.
pub struct AccountService {
    users: HashMap<String, String>,
}

impl AccountService {
    /// Finds a user by ID.
    pub fn find_user(&self, id: &str) -> Option<&String> {
        validate_id(id);
        self.users.get(id)
    }
}

fn validate_id(id: &str) -> bool {
    !id.is_empty()
}
"#;
        let parsed = parse_source("rust", src);
        let imp_targets: Vec<&str> = parsed.imports.iter().map(|i| i.target.as_str()).collect();
        assert_eq!(imp_targets, vec!["std::collections::HashMap"]);
        let find = parsed
            .symbols
            .iter()
            .find(|s| s.name == "find_user")
            .expect("find_user parsed");
        assert_eq!(find.qualified_name, "AccountService::find_user");
        assert_eq!(find.kind, "method");
        assert!(find.doc_summary.contains("Finds a user by ID"));
        assert!(
            find.calls
                .iter()
                .any(|c| c.name == "validate_id" && c.call_style == "free")
        );
    }

    #[test]
    fn parses_typescript_exports_and_python_classes() {
        let ts = r#"
import { signal } from "nsh";
export interface WidgetProps { id: string; }
export function renderWidget(props: WidgetProps) {
  return buildLayout(props.id);
}
export function BuiltinTools(props: { actions: string }) {
  const x = buildLayout(props.actions);
  return x;
}
"#;
        let parsed_ts = parse_source("typescript", ts);
        let ts_targets: Vec<&str> = parsed_ts
            .imports
            .iter()
            .map(|i| i.target.as_str())
            .collect();
        assert_eq!(ts_targets, vec!["nsh"]);
        assert!(
            parsed_ts
                .symbols
                .iter()
                .any(|s| s.name == "WidgetProps" && s.kind == "interface")
        );
        let render = parsed_ts
            .symbols
            .iter()
            .find(|s| s.name == "renderWidget")
            .unwrap();
        assert!(
            render
                .calls
                .iter()
                .any(|c| c.name == "buildLayout" && c.call_style == "free")
        );
        let builtin = parsed_ts
            .symbols
            .iter()
            .find(|s| s.name == "BuiltinTools")
            .unwrap();
        assert_eq!(builtin.end_line - builtin.start_line, 3);
        assert!(builtin.signature.contains("actions: string"));

        let py = r#"
import os

class Indexer:
    """Indexes source trees."""
    def run(self, root):
        return scan_files(root)
"#;
        let parsed_py = parse_source("python", py);
        let py_targets: Vec<&str> = parsed_py
            .imports
            .iter()
            .map(|i| i.target.as_str())
            .collect();
        assert_eq!(py_targets, vec!["os"]);
        let run = parsed_py.symbols.iter().find(|s| s.name == "run").unwrap();
        assert_eq!(run.qualified_name, "Indexer.run");
        assert!(run.calls.iter().any(|c| c.name == "scan_files"));
    }

    #[test]
    fn captures_call_qualifier_and_style() {
        let src = r#"
impl Repo {
    fn work(&self, conn: &Connection) {
        self.prepare();
        conn.prepare("SELECT 1");
        Store::prepare();
        free_prepare();
    }
}
"#;
        let parsed = parse_source("rust", src);
        let work = parsed.symbols.iter().find(|s| s.name == "work").unwrap();
        assert!(
            work.calls
                .iter()
                .any(|c| c.name == "prepare" && c.qualifier == "self" && c.call_style == "method")
        );
        assert!(work.calls.iter().any(|c| c.name == "prepare"
            && c.qualifier == "Connection"
            && c.call_style == "method"));
        assert!(
            work.calls
                .iter()
                .any(|c| c.name == "prepare" && c.qualifier == "Store" && c.call_style == "scoped")
        );
        assert!(
            work.calls.iter().any(|c| c.name == "free_prepare"
                && c.qualifier.is_empty()
                && c.call_style == "free")
        );
    }
}
