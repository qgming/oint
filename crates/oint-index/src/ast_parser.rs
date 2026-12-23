use std::collections::{HashMap, HashSet};

use tree_sitter::{Language, Node, Parser};

use crate::parser::{ParsedCall, ParsedFile, ParsedImport, ParsedRoute, ParsedSymbol};

const MAX_CALLS_PER_SYMBOL: usize = 600;
const MAX_LINES_PER_CALLEE: usize = 8;
const MAX_JSON_SYMBOLS: usize = 500;

pub fn parse_with_tree_sitter(rel_path: &str, language: &str, content: &str) -> Option<ParsedFile> {
    let ts_lang: Language = match language {
        "rust" => tree_sitter_rust::LANGUAGE.into(),
        "go" => tree_sitter_go::LANGUAGE.into(),
        "typescript" => {
            if rel_path.to_ascii_lowercase().ends_with(".tsx") {
                tree_sitter_typescript::LANGUAGE_TSX.into()
            } else {
                tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()
            }
        }
        "javascript" => tree_sitter_javascript::LANGUAGE.into(),
        "python" => tree_sitter_python::LANGUAGE.into(),
        "json" => tree_sitter_json::LANGUAGE.into(),
        _ => return None,
    };

    let mut parser = Parser::new();
    parser.set_language(&ts_lang).ok()?;
    let tree = parser.parse(content, None)?;
    let root = tree.root_node();
    let lines: Vec<&str> = content.lines().collect();
    let line_count = lines.len() as u32;

    let mut out = ParsedFile {
        language: language.to_owned(),
        package_name: String::new(),
        line_count,
        imports: Vec::new(),
        symbols: Vec::new(),
        routes: Vec::new(),
    };

    match language {
        "go" => extract_go(root, content, &lines, &mut out),
        "rust" => extract_rust(root, content, &lines, &mut out),
        "typescript" | "javascript" => extract_ts_js(root, content, &lines, &mut out),
        "python" => extract_python(root, content, &lines, &mut out),
        "json" => extract_json(root, content, &mut out),
        _ => return None,
    }

    Some(out)
}

fn node_text<'a>(node: Node<'_>, src: &'a str) -> &'a str {
    let range = node.byte_range();
    src.get(range).unwrap_or("")
}

fn start_line_1(node: Node<'_>) -> u32 {
    node.start_position().row as u32 + 1
}

fn end_line_1(node: Node<'_>) -> u32 {
    let row = node.end_position().row as u32;
    if node.end_position().column == 0 && row > node.start_position().row as u32 {
        row
    } else {
        row + 1
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let mut out: String = collapsed
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    out.push('…');
    out
}

fn signature_before_body(node: Node<'_>, body: Option<Node<'_>>, src: &str) -> String {
    let start = node.start_byte();
    let end = body
        .map(|b| b.start_byte())
        .unwrap_or_else(|| node.end_byte())
        .min(src.len());
    if start >= end {
        return truncate_chars(node_text(node, src), 240);
    }
    let raw = src.get(start..end).unwrap_or("");
    let cleaned = raw.trim().trim_end_matches('{').trim();
    truncate_chars(cleaned, 240)
}

fn extract_doc_above(lines: &[&str], start_line_1: u32, prefixes: &[&str]) -> String {
    let idx = start_line_1.saturating_sub(1) as usize;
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
        // Skip attributes / decorators right above doc or between doc and decl
        if trimmed.starts_with("#[") || trimmed.starts_with('@') {
            continue;
        }
        let mut matched = None;
        for prefix in prefixes {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                matched = Some(rest.trim());
                break;
            }
        }
        if let Some(comment) = matched {
            if !comment.is_empty() {
                collected.push(comment.to_owned());
            }
        } else if trimmed.starts_with("*/") {
            let mut block = Vec::new();
            let mut bcur = cur;
            loop {
                let btrim = lines[bcur]
                    .trim()
                    .trim_start_matches("/**")
                    .trim_start_matches("/*")
                    .trim_end_matches("*/")
                    .trim_start_matches('*')
                    .trim();
                if !btrim.is_empty() {
                    block.push(btrim.to_owned());
                }
                if lines[bcur].contains("/*") || bcur == 0 || block.len() >= 4 {
                    break;
                }
                bcur -= 1;
            }
            block.reverse();
            collected.extend(block);
            break;
        } else {
            break;
        }
    }
    collected.reverse();
    truncate_chars(&collected.join(" "), 200)
}

fn push_unique_call(
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
    call: ParsedCall,
) {
    if calls.len() >= MAX_CALLS_PER_SYMBOL || call.name.is_empty() {
        return;
    }
    let same_target = calls
        .iter()
        .filter(|c| {
            c.qualifier == call.qualifier && c.name == call.name && c.edge_kind == call.edge_kind
        })
        .count();
    if same_target >= MAX_LINES_PER_CALLEE {
        return;
    }
    let key = (
        call.qualifier.clone(),
        call.name.clone(),
        call.edge_kind.clone(),
        call.line,
    );
    if seen.insert(key) {
        calls.push(call);
    }
}

fn strip_quotes(raw: &str) -> &str {
    raw.trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim_matches('`')
}

fn is_route_path_literal(s: &str) -> bool {
    let trimmed = s.trim();
    if !trimmed.starts_with('/') || trimmed.len() < 2 || trimmed.len() > 200 {
        return false;
    }
    if trimmed.starts_with("//") || trimmed.contains(' ') || trimmed.contains('\n') {
        return false;
    }
    trimmed.chars().any(|c| c.is_ascii_alphanumeric())
}

fn extract_route_from_template(raw: &str) -> Option<String> {
    let inner = raw.trim().trim_matches('`');
    if inner.is_empty() || inner.contains('\n') {
        return None;
    }
    // Find `/api/...` or leading `/...` inside template literals like `${BASE_URL}/api/kill-switch`
    let idx = inner.find("/api/").or_else(|| {
        if inner.starts_with('/') {
            Some(0)
        } else {
            // `${base}/kill-switch`
            inner.find("}/").map(|p| p + 1)
        }
    })?;
    let tail = &inner[idx..];
    // Replace `${...}` with `:param` and strip query string
    let before_query = tail.split('?').next().unwrap_or(tail);
    let mut normalized = String::new();
    let mut chars = before_query.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '$' && chars.peek() == Some(&'{') {
            chars.next();
            let mut depth = 1usize;
            for c in chars.by_ref() {
                if c == '{' {
                    depth += 1;
                } else if c == '}' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
            }
            normalized.push_str(":param");
        } else {
            normalized.push(ch);
        }
    }
    if is_route_path_literal(&normalized) {
        Some(normalized)
    } else {
        None
    }
}

// ============================================================================
// Go AST Extractor
// ============================================================================

fn go_base_type(type_node: Node<'_>, src: &str) -> String {
    match type_node.kind() {
        "pointer_type" | "slice_type" | "array_type" | "variadic_parameter_declaration" => {
            for i in 0..type_node.named_child_count() {
                if let Some(child) = type_node.named_child(i) {
                    let t = go_base_type(child, src);
                    if !t.is_empty() {
                        return t;
                    }
                }
            }
            String::new()
        }
        "generic_type" => type_node
            .child_by_field_name("type")
            .map(|c| go_base_type(c, src))
            .unwrap_or_default(),
        "qualified_type" => type_node
            .child_by_field_name("name")
            .map(|c| node_text(c, src).to_owned())
            .unwrap_or_default(),
        "type_identifier" => node_text(type_node, src).to_owned(),
        _ => String::new(),
    }
}

fn is_go_builtin(name: &str) -> bool {
    matches!(
        name,
        "append"
            | "cap"
            | "clear"
            | "close"
            | "complex"
            | "copy"
            | "delete"
            | "imag"
            | "len"
            | "make"
            | "max"
            | "min"
            | "new"
            | "panic"
            | "print"
            | "println"
            | "real"
            | "recover"
            | "any"
            | "bool"
            | "byte"
            | "comparable"
            | "complex64"
            | "complex128"
            | "error"
            | "float32"
            | "float64"
            | "int"
            | "int8"
            | "int16"
            | "int32"
            | "int64"
            | "rune"
            | "string"
            | "uint"
            | "uint8"
            | "uint16"
            | "uint32"
            | "uint64"
            | "uintptr"
    )
}

fn is_go_http_route_method(name: &str) -> Option<&'static str> {
    match name {
        "GET" | "Get" => Some("GET"),
        "POST" | "Post" => Some("POST"),
        "PUT" | "Put" => Some("PUT"),
        "DELETE" | "Delete" => Some("DELETE"),
        "PATCH" | "Patch" => Some("PATCH"),
        "HEAD" | "Head" => Some("HEAD"),
        "OPTIONS" | "Options" => Some("OPTIONS"),
        "Any" | "Handle" | "HandleFunc" | "Route" => Some("ANY"),
        _ => None,
    }
}

fn collect_go_params(param_list: Node<'_>, src: &str, local_types: &mut HashMap<String, String>) {
    let mut cursor = param_list.walk();
    for child in param_list.named_children(&mut cursor) {
        if child.kind() != "parameter_declaration"
            && child.kind() != "variadic_parameter_declaration"
        {
            continue;
        }
        let Some(ty_node) = child.child_by_field_name("type") else {
            continue;
        };
        let ty_name = go_base_type(ty_node, src);
        if ty_name.is_empty() {
            continue;
        }
        let mut pcursor = child.walk();
        for pchild in child.children_by_field_name("name", &mut pcursor) {
            let var_name = node_text(pchild, src).trim();
            if !var_name.is_empty() && var_name != "_" {
                local_types.insert(var_name.to_owned(), ty_name.clone());
            }
        }
    }
}

fn extract_go(root: Node<'_>, src: &str, lines: &[&str], out: &mut ParsedFile) {
    let mut import_aliases = HashMap::<String, String>::new();
    let mut struct_fields = HashMap::<(String, String), String>::new();

    // Pass 1: collect package name, imports, and struct field types
    let mut cursor = root.walk();
    for child in root.named_children(&mut cursor) {
        match child.kind() {
            "package_clause" => {
                let mut pc = child.walk();
                for sub in child.named_children(&mut pc) {
                    if sub.kind() == "package_identifier" {
                        out.package_name = node_text(sub, src).trim().to_owned();
                    }
                }
            }
            "import_declaration" => {
                collect_go_imports(child, src, &mut out.imports, &mut import_aliases);
            }
            "type_declaration" => {
                let mut tc = child.walk();
                for spec in child.named_children(&mut tc) {
                    if spec.kind() != "type_spec" {
                        continue;
                    }
                    let Some(name_node) = spec.child_by_field_name("name") else {
                        continue;
                    };
                    let type_name = node_text(name_node, src).trim().to_owned();
                    if let Some(ty_node) = spec.child_by_field_name("type")
                        && ty_node.kind() == "struct_type"
                    {
                        collect_go_struct_fields(ty_node, &type_name, src, &mut struct_fields);
                    }
                }
            }
            _ => {}
        }
    }

    // Pass 2: extract symbols, calls, callbacks, and HTTP routes
    let mut cursor = root.walk();
    for child in root.named_children(&mut cursor) {
        match child.kind() {
            "type_declaration" => {
                let mut tc = child.walk();
                for spec in child.named_children(&mut tc) {
                    if spec.kind() != "type_spec" {
                        continue;
                    }
                    let Some(name_node) = spec.child_by_field_name("name") else {
                        continue;
                    };
                    let name = node_text(name_node, src).trim().to_owned();
                    if name.is_empty() {
                        continue;
                    }
                    let kind = match spec.child_by_field_name("type").map(|n| n.kind()) {
                        Some("struct_type") => "struct",
                        Some("interface_type") => "interface",
                        _ => "type",
                    };
                    let start = start_line_1(spec);
                    let end = end_line_1(spec);
                    let sig_body = spec
                        .child_by_field_name("type")
                        .filter(|n| matches!(n.kind(), "struct_type" | "interface_type"));
                    let sig = if sig_body.is_some() {
                        format!("type {name} {kind}")
                    } else {
                        format!("type {}", truncate_chars(node_text(spec, src), 200))
                    };
                    let mut calls = Vec::new();
                    let mut seen = HashSet::new();
                    if let Some(ty_node) = spec.child_by_field_name("type") {
                        collect_go_qualified_types(
                            ty_node,
                            src,
                            &import_aliases,
                            &mut calls,
                            &mut seen,
                        );
                    }
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: kind.into(),
                        signature: sig,
                        doc_summary: extract_doc_above(lines, start_line_1(child), &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: String::new(),
                        calls,
                    });
                }
            }
            "const_declaration" | "var_declaration" => {
                let kind = if child.kind() == "const_declaration" {
                    "const"
                } else {
                    "variable"
                };
                let mut vc = child.walk();
                for spec in child.named_children(&mut vc) {
                    if spec.kind() != "const_spec" && spec.kind() != "var_spec" {
                        continue;
                    }
                    let mut nc = spec.walk();
                    let names: Vec<String> = spec
                        .children_by_field_name("name", &mut nc)
                        .map(|n| node_text(n, src).trim().to_owned())
                        .filter(|n| !n.is_empty() && n != "_")
                        .collect();
                    let start = start_line_1(spec);
                    let end = end_line_1(spec);
                    let sig = truncate_chars(node_text(spec, src), 140);
                    let doc = extract_doc_above(lines, start, &["//"]);
                    for name in names {
                        out.symbols.push(ParsedSymbol {
                            name: name.clone(),
                            qualified_name: name,
                            kind: kind.into(),
                            signature: sig.clone(),
                            doc_summary: doc.clone(),
                            start_line: start,
                            end_line: end,
                            parent_name: String::new(),
                            calls: Vec::new(),
                        });
                    }
                }
            }
            "function_declaration" => {
                let Some(name_node) = child.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let body = child.child_by_field_name("body");
                let mut local_types = HashMap::new();
                if let Some(params) = child.child_by_field_name("parameters") {
                    collect_go_params(params, src, &mut local_types);
                }
                let start = start_line_1(child);
                let end = end_line_1(child);
                let sym_idx = out.symbols.len();
                let mut calls = Vec::new();
                let mut seen = HashSet::new();
                if let Some(params) = child.child_by_field_name("parameters") {
                    collect_go_qualified_types(params, src, &import_aliases, &mut calls, &mut seen);
                }
                if let Some(result) = child.child_by_field_name("result") {
                    collect_go_qualified_types(result, src, &import_aliases, &mut calls, &mut seen);
                }
                if let Some(body_node) = body {
                    let mut route_prefixes = HashMap::<String, String>::new();
                    walk_go_body(
                        body_node,
                        src,
                        &import_aliases,
                        &struct_fields,
                        &mut local_types,
                        &mut route_prefixes,
                        sym_idx,
                        &mut calls,
                        &mut seen,
                        &mut out.routes,
                    );
                }
                out.symbols.push(ParsedSymbol {
                    name: name.clone(),
                    qualified_name: name,
                    kind: "function".into(),
                    signature: signature_before_body(child, body, src),
                    doc_summary: extract_doc_above(lines, start, &["//"]),
                    start_line: start,
                    end_line: end,
                    parent_name: String::new(),
                    calls,
                });
            }
            "method_declaration" => {
                let Some(name_node) = child.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let mut local_types = HashMap::new();
                let mut recv_type = String::new();
                if let Some(recv) = child.child_by_field_name("receiver") {
                    collect_go_params(recv, src, &mut local_types);
                    // Also handle unnamed receiver `func (*App) Foo()`
                    let mut rc = recv.walk();
                    for p in recv.named_children(&mut rc) {
                        if let Some(ty) = p.child_by_field_name("type") {
                            let bt = go_base_type(ty, src);
                            if !bt.is_empty() {
                                recv_type = bt;
                                break;
                            }
                        }
                    }
                }
                if let Some(params) = child.child_by_field_name("parameters") {
                    collect_go_params(params, src, &mut local_types);
                }
                let body = child.child_by_field_name("body");
                let start = start_line_1(child);
                let end = end_line_1(child);
                let sym_idx = out.symbols.len();
                let mut calls = Vec::new();
                let mut seen = HashSet::new();
                if let Some(params) = child.child_by_field_name("parameters") {
                    collect_go_qualified_types(params, src, &import_aliases, &mut calls, &mut seen);
                }
                if let Some(result) = child.child_by_field_name("result") {
                    collect_go_qualified_types(result, src, &import_aliases, &mut calls, &mut seen);
                }
                if let Some(body_node) = body {
                    let mut route_prefixes = HashMap::<String, String>::new();
                    walk_go_body(
                        body_node,
                        src,
                        &import_aliases,
                        &struct_fields,
                        &mut local_types,
                        &mut route_prefixes,
                        sym_idx,
                        &mut calls,
                        &mut seen,
                        &mut out.routes,
                    );
                }
                let qualified_name = if recv_type.is_empty() {
                    name.clone()
                } else {
                    format!("{recv_type}::{name}")
                };
                out.symbols.push(ParsedSymbol {
                    name,
                    qualified_name,
                    kind: "method".into(),
                    signature: signature_before_body(child, body, src),
                    doc_summary: extract_doc_above(lines, start, &["//"]),
                    start_line: start,
                    end_line: end,
                    parent_name: recv_type,
                    calls,
                });
            }
            _ => {}
        }
    }
}

fn collect_go_imports(
    node: Node<'_>,
    src: &str,
    imports: &mut Vec<ParsedImport>,
    aliases: &mut HashMap<String, String>,
) {
    let mut stack = vec![node];
    while let Some(cur) = stack.pop() {
        if cur.kind() == "import_spec" {
            let Some(path_node) = cur.child_by_field_name("path") else {
                continue;
            };
            let target = strip_quotes(node_text(path_node, src)).to_owned();
            if target.is_empty() {
                continue;
            }
            let explicit_alias = cur
                .child_by_field_name("name")
                .map(|n| node_text(n, src).trim().to_owned())
                .unwrap_or_default();
            let default_alias = go_default_import_alias(&target);
            let alias = if explicit_alias.is_empty() {
                default_alias
            } else {
                explicit_alias
            };
            if !alias.is_empty() && alias != "_" && alias != "." {
                aliases.insert(alias.clone(), target.clone());
            }
            imports.push(ParsedImport { target, alias });
            continue;
        }
        let mut c = cur.walk();
        for ch in cur.named_children(&mut c) {
            stack.push(ch);
        }
    }
}

fn go_default_import_alias(import_path: &str) -> String {
    let parts: Vec<&str> = import_path.split('/').filter(|s| !s.is_empty()).collect();
    let Some(&last) = parts.last() else {
        return String::new();
    };
    // Handle Go v2/v3 suffix like `github.com/foo/bar/v2`
    if last.starts_with('v')
        && last.len() >= 2
        && last[1..].chars().all(|c| c.is_ascii_digit())
        && parts.len() >= 2
    {
        return parts[parts.len() - 2]
            .rsplit('-')
            .next()
            .unwrap_or(parts[parts.len() - 2])
            .to_owned();
    }
    last.to_owned()
}

fn collect_go_struct_fields(
    struct_node: Node<'_>,
    struct_name: &str,
    src: &str,
    struct_fields: &mut HashMap<(String, String), String>,
) {
    let mut stack = vec![struct_node];
    while let Some(cur) = stack.pop() {
        if cur.kind() == "field_declaration" {
            if let Some(ty_node) = cur.child_by_field_name("type") {
                let ty_name = go_base_type(ty_node, src);
                if !ty_name.is_empty() {
                    let mut fc = cur.walk();
                    let mut had_name = false;
                    for name_node in cur.children_by_field_name("name", &mut fc) {
                        had_name = true;
                        let fname = node_text(name_node, src).trim();
                        if !fname.is_empty() {
                            struct_fields.insert(
                                (struct_name.to_owned(), fname.to_owned()),
                                ty_name.clone(),
                            );
                        }
                    }
                    if !had_name {
                        // Embedded struct field
                        struct_fields.insert((struct_name.to_owned(), ty_name.clone()), ty_name);
                    }
                }
            }
            continue;
        }
        let mut c = cur.walk();
        for ch in cur.named_children(&mut c) {
            stack.push(ch);
        }
    }
}

fn collect_go_qualified_types(
    node: Node<'_>,
    src: &str,
    import_aliases: &HashMap<String, String>,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
) {
    let mut stack = vec![node];
    while let Some(cur) = stack.pop() {
        if cur.kind() == "qualified_type" {
            if let (Some(pkg_node), Some(name_node)) = (
                cur.child_by_field_name("package"),
                cur.child_by_field_name("name"),
            ) {
                let pkg = node_text(pkg_node, src).trim();
                let ty_name = node_text(name_node, src).trim();
                if let Some(import_path) = import_aliases.get(pkg)
                    && !ty_name.is_empty()
                    && ty_name.chars().next().is_some_and(char::is_uppercase)
                {
                    push_unique_call(
                        calls,
                        seen,
                        ParsedCall {
                            name: ty_name.to_owned(),
                            qualifier: import_path.clone(),
                            call_style: "package".into(),
                            edge_kind: "uses_type".into(),
                            line: start_line_1(cur),
                        },
                    );
                }
            }
            continue;
        }
        let mut c = cur.walk();
        for ch in cur.named_children(&mut c) {
            stack.push(ch);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn walk_go_body(
    node: Node<'_>,
    src: &str,
    import_aliases: &HashMap<String, String>,
    struct_fields: &HashMap<(String, String), String>,
    local_types: &mut HashMap<String, String>,
    route_prefixes: &mut HashMap<String, String>,
    sym_idx: usize,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
    routes: &mut Vec<ParsedRoute>,
) {
    // Track route groups like `authed := api.Group("/v1")` or `api := r.Group("/api")`
    if matches!(
        node.kind(),
        "short_var_declaration" | "assignment_statement"
    ) && let (Some(lhs), Some(rhs)) = (
        node.child_by_field_name("left"),
        node.child_by_field_name("right"),
    ) {
        let lhs_ident = lhs
            .named_child(0)
            .filter(|n| n.kind() == "identifier")
            .map(|n| node_text(n, src).trim().to_owned());
        if let Some(var_name) = lhs_ident {
            if let Some(call_node) = rhs.named_child(0).filter(|n| n.kind() == "call_expression") {
                if let Some(func_node) = call_node.child_by_field_name("function")
                    && func_node.kind() == "selector_expression"
                {
                    let op = func_node
                        .child_by_field_name("operand")
                        .map(|n| node_text(n, src).trim())
                        .unwrap_or("");
                    let field = func_node
                        .child_by_field_name("field")
                        .map(|n| node_text(n, src).trim())
                        .unwrap_or("");
                    if field == "Group" {
                        if let Some(args) = call_node.child_by_field_name("arguments")
                            && let Some(first_str) = first_go_string_arg(args, src)
                        {
                            let parent_prefix = route_prefixes.get(op).cloned().unwrap_or_default();
                            let combined = join_route_paths(&parent_prefix, &first_str);
                            route_prefixes.insert(var_name.clone(), combined);
                        }
                    } else if let Some(base_prefix) = route_prefixes.get(op).cloned()
                        && matches!(field, "With" | "Use" | "WithMiddleware")
                    {
                        route_prefixes.insert(var_name.clone(), base_prefix);
                    }
                }
            } else if let Some(unary) = rhs.named_child(0) {
                // `x := &Engine{}` or `x := Engine{}`
                let raw_rhs = node_text(unary, src).trim();
                if let Some(ty) = extract_go_composite_type(raw_rhs) {
                    local_types.insert(var_name, ty);
                }
            }
        }
    }

    if node.kind() == "qualified_type" {
        if let (Some(pkg_node), Some(name_node)) = (
            node.child_by_field_name("package"),
            node.child_by_field_name("name"),
        ) {
            let pkg = node_text(pkg_node, src).trim();
            let ty_name = node_text(name_node, src).trim();
            if let Some(import_path) = import_aliases.get(pkg)
                && !ty_name.is_empty()
                && ty_name.chars().next().is_some_and(char::is_uppercase)
            {
                push_unique_call(
                    calls,
                    seen,
                    ParsedCall {
                        name: ty_name.to_owned(),
                        qualifier: import_path.clone(),
                        call_style: "package".into(),
                        edge_kind: "uses_type".into(),
                        line: start_line_1(node),
                    },
                );
            }
        }
        return;
    }

    if node.kind() == "call_expression" {
        let line = start_line_1(node);
        if let Some(func_node) = node.child_by_field_name("function") {
            match func_node.kind() {
                "identifier" => {
                    let name = node_text(func_node, src).trim();
                    if !name.is_empty() && !is_go_builtin(name) {
                        push_unique_call(
                            calls,
                            seen,
                            ParsedCall {
                                name: name.to_owned(),
                                qualifier: String::new(),
                                call_style: "free".into(),
                                edge_kind: "calls".into(),
                                line,
                            },
                        );
                    }
                }
                "selector_expression" => {
                    let (qualifier, style, field) = resolve_go_selector(
                        func_node,
                        src,
                        import_aliases,
                        struct_fields,
                        local_types,
                    );
                    if !field.is_empty() && !is_go_builtin(&field) {
                        push_unique_call(
                            calls,
                            seen,
                            ParsedCall {
                                name: field.clone(),
                                qualifier: qualifier.clone(),
                                call_style: style,
                                edge_kind: "calls".into(),
                                line,
                            },
                        );
                    }

                    // Check HTTP route registration: `authed.POST("/kill-switch", a.handleKillSwitch)`
                    if let Some(http_method) = is_go_http_route_method(&field)
                        && let Some(args) = node.child_by_field_name("arguments")
                        && let Some(raw_route) = first_go_string_arg(args, src)
                        && is_route_path_literal(&raw_route)
                    {
                        let op_name = func_node
                            .child_by_field_name("operand")
                            .map(|n| node_text(n, src).trim())
                            .unwrap_or("");
                        let prefix = route_prefixes
                            .get(op_name)
                            .map(String::as_str)
                            .unwrap_or("");
                        let full_path = join_route_paths(prefix, &raw_route);
                        let (h_name, h_qual) = extract_go_route_handler(
                            args,
                            src,
                            import_aliases,
                            struct_fields,
                            local_types,
                        );
                        routes.push(ParsedRoute {
                            role: "server".into(),
                            method: http_method.into(),
                            path: full_path,
                            symbol_index: Some(sym_idx),
                            handler_name: h_name,
                            handler_qualifier: h_qual,
                            line,
                        });
                    }
                }
                _ => {}
            }
        }

        // Extract method-value / function callbacks passed as arguments (e.g. `a.handleKillSwitch`)
        if let Some(args) = node.child_by_field_name("arguments") {
            let mut ac = args.walk();
            for arg in args.named_children(&mut ac) {
                if arg.kind() == "selector_expression" {
                    let (qual, style, field) =
                        resolve_go_selector(arg, src, import_aliases, struct_fields, local_types);
                    // Only treat as callback if operand resolved to a known receiver/struct/package
                    // and field looks like a function/method (not ALL_CAPS const or obvious field)
                    if !field.is_empty()
                        && !is_go_builtin(&field)
                        && !qual.is_empty()
                        && (style == "package"
                            || local_types.values().any(|t| t == &qual)
                            || struct_fields.values().any(|t| t == &qual))
                    {
                        push_unique_call(
                            calls,
                            seen,
                            ParsedCall {
                                name: field,
                                qualifier: qual,
                                call_style: style,
                                edge_kind: "callback".into(),
                                line: start_line_1(arg),
                            },
                        );
                    }
                }
            }
        }
    }

    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        walk_go_body(
            ch,
            src,
            import_aliases,
            struct_fields,
            local_types,
            route_prefixes,
            sym_idx,
            calls,
            seen,
            routes,
        );
    }
}

fn resolve_go_selector(
    sel: Node<'_>,
    src: &str,
    import_aliases: &HashMap<String, String>,
    struct_fields: &HashMap<(String, String), String>,
    local_types: &HashMap<String, String>,
) -> (String, String, String) {
    let field = sel
        .child_by_field_name("field")
        .map(|n| node_text(n, src).trim().to_owned())
        .unwrap_or_default();
    let Some(operand) = sel.child_by_field_name("operand") else {
        return (String::new(), "free".into(), field);
    };
    match operand.kind() {
        "identifier" => {
            let op = node_text(operand, src).trim();
            if let Some(pkg_path) = import_aliases.get(op) {
                (pkg_path.clone(), "package".into(), field)
            } else if let Some(ty) = local_types.get(op) {
                (ty.clone(), "method".into(), field)
            } else {
                (op.to_owned(), "method".into(), field)
            }
        }
        "selector_expression" => {
            // e.g. `a.store.SetKillSwitch()` -> operand is `a.store`
            let inner_field = operand
                .child_by_field_name("field")
                .map(|n| node_text(n, src).trim())
                .unwrap_or("");
            let inner_op = operand
                .child_by_field_name("operand")
                .map(|n| node_text(n, src).trim())
                .unwrap_or("");
            if let Some(owner_ty) = local_types.get(inner_op)
                && let Some(field_ty) =
                    struct_fields.get(&(owner_ty.clone(), inner_field.to_owned()))
            {
                return (field_ty.clone(), "method".into(), field);
            }
            (inner_field.to_owned(), "method".into(), field)
        }
        _ => (String::new(), "method".into(), field),
    }
}

fn first_go_string_arg(args: Node<'_>, src: &str) -> Option<String> {
    let mut c = args.walk();
    for arg in args.named_children(&mut c) {
        if matches!(
            arg.kind(),
            "interpreted_string_literal" | "raw_string_literal"
        ) {
            let s = strip_quotes(node_text(arg, src));
            if !s.is_empty() {
                return Some(s.to_owned());
            }
        }
    }
    None
}

fn extract_go_route_handler(
    args: Node<'_>,
    src: &str,
    import_aliases: &HashMap<String, String>,
    struct_fields: &HashMap<(String, String), String>,
    local_types: &HashMap<String, String>,
) -> (String, String) {
    let mut c = args.walk();
    let children: Vec<Node<'_>> = args.named_children(&mut c).collect();
    // Handler is usually the last argument (after path & optional middleware)
    for arg in children.into_iter().rev() {
        match arg.kind() {
            "selector_expression" => {
                let (qual, _, field) =
                    resolve_go_selector(arg, src, import_aliases, struct_fields, local_types);
                if !field.is_empty() {
                    return (field, qual);
                }
            }
            "identifier" => {
                let name = node_text(arg, src).trim();
                if !name.is_empty() {
                    return (name.to_owned(), String::new());
                }
            }
            _ => {}
        }
    }
    (String::new(), String::new())
}

fn extract_go_composite_type(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('&');
    let head = trimmed.split('{').next()?.trim();
    if head.is_empty() || head.contains(' ') || head.contains('(') {
        return None;
    }
    let last = head.rsplit('.').next().unwrap_or(head);
    if last.chars().next().is_some_and(char::is_uppercase)
        && last.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        Some(last.to_owned())
    } else {
        None
    }
}

fn join_route_paths(prefix: &str, path: &str) -> String {
    if prefix.is_empty() {
        return path.to_owned();
    }
    let p = prefix.trim_end_matches('/');
    let s = path.trim_start_matches('/');
    if s.is_empty() {
        p.to_owned()
    } else {
        format!("{p}/{s}")
    }
}

// ============================================================================
// Rust AST Extractor
// ============================================================================

fn extract_rust(root: Node<'_>, src: &str, lines: &[&str], out: &mut ParsedFile) {
    walk_rust_items(root, src, lines, "", "", out);
}

fn walk_rust_items(
    container: Node<'_>,
    src: &str,
    lines: &[&str],
    enclosing_type: &str,
    enclosing_mod: &str,
    out: &mut ParsedFile,
) {
    let mut cursor = container.walk();
    for child in container.named_children(&mut cursor) {
        match child.kind() {
            "use_declaration" => {
                if let Some(arg) = child.child_by_field_name("argument") {
                    flatten_rust_use(arg, src, "", &mut out.imports);
                }
            }
            "struct_item" | "enum_item" | "trait_item" | "type_item" | "const_item"
            | "static_item" => {
                let Some(name_node) = child.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let kind = match child.kind() {
                    "struct_item" => "struct",
                    "enum_item" => "enum",
                    "trait_item" => "trait",
                    "type_item" => "type",
                    "const_item" | "static_item" => "const",
                    _ => "item",
                };
                let body = child.child_by_field_name("body");
                let start = start_line_1(child);
                let end = end_line_1(child);
                let qualified_name = qualify_rust_name(enclosing_mod, enclosing_type, &name);
                out.symbols.push(ParsedSymbol {
                    name,
                    qualified_name,
                    kind: kind.into(),
                    signature: signature_before_body(child, body, src),
                    doc_summary: extract_doc_above(lines, start, &["///", "//!"]),
                    start_line: start,
                    end_line: end,
                    parent_name: if !enclosing_type.is_empty() {
                        enclosing_type.to_owned()
                    } else {
                        enclosing_mod.to_owned()
                    },
                    calls: Vec::new(),
                });
            }
            "mod_item" => {
                let Some(name_node) = child.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                if let Some(body) = child.child_by_field_name("body") {
                    let start = start_line_1(child);
                    let end = end_line_1(child);
                    let next_mod = if enclosing_mod.is_empty() {
                        name.clone()
                    } else {
                        format!("{enclosing_mod}::{name}")
                    };
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: next_mod.clone(),
                        kind: "module".into(),
                        signature: format!("mod {name}"),
                        doc_summary: extract_doc_above(lines, start, &["///", "//!"]),
                        start_line: start,
                        end_line: end,
                        parent_name: enclosing_mod.to_owned(),
                        calls: Vec::new(),
                    });
                    walk_rust_items(body, src, lines, "", &next_mod, out);
                }
            }
            "impl_item" => {
                let impl_type = child
                    .child_by_field_name("type")
                    .map(|n| rust_base_type(n, src))
                    .unwrap_or_default();
                let trait_name = child
                    .child_by_field_name("trait")
                    .map(|n| rust_base_type(n, src))
                    .unwrap_or_default();
                let body = child.child_by_field_name("body");
                let start = start_line_1(child);
                let end = end_line_1(child);
                let mut impl_calls = Vec::new();
                if !trait_name.is_empty() {
                    impl_calls.push(ParsedCall {
                        name: trait_name.clone(),
                        qualifier: String::new(),
                        call_style: "free".into(),
                        edge_kind: "implements".into(),
                        line: start,
                    });
                }
                if !impl_type.is_empty() {
                    let qname = if enclosing_mod.is_empty() {
                        impl_type.clone()
                    } else {
                        format!("{enclosing_mod}::{impl_type}")
                    };
                    out.symbols.push(ParsedSymbol {
                        name: impl_type.clone(),
                        qualified_name: qname,
                        kind: "impl".into(),
                        signature: signature_before_body(child, body, src),
                        doc_summary: extract_doc_above(lines, start, &["///"]),
                        start_line: start,
                        end_line: end,
                        parent_name: enclosing_mod.to_owned(),
                        calls: impl_calls,
                    });
                }
                if let Some(body_node) = body {
                    walk_rust_items(body_node, src, lines, &impl_type, enclosing_mod, out);
                }
            }
            "function_item" => {
                let Some(name_node) = child.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let body = child.child_by_field_name("body");
                let mut local_types = HashMap::new();
                if let Some(params) = child.child_by_field_name("parameters") {
                    collect_rust_params(params, src, &mut local_types);
                }
                let start = start_line_1(child);
                let end = end_line_1(child);
                let sym_idx = out.symbols.len();
                let mut calls = Vec::new();
                let mut seen = HashSet::new();
                if let Some(body_node) = body {
                    walk_rust_body(
                        body_node,
                        src,
                        sym_idx,
                        &mut local_types,
                        &mut calls,
                        &mut seen,
                        &mut out.routes,
                    );
                }
                let kind = if enclosing_type.is_empty() {
                    "function"
                } else {
                    "method"
                };
                let qualified_name = qualify_rust_name(enclosing_mod, enclosing_type, &name);
                out.symbols.push(ParsedSymbol {
                    name,
                    qualified_name,
                    kind: kind.into(),
                    signature: signature_before_body(child, body, src),
                    doc_summary: extract_doc_above(lines, start, &["///"]),
                    start_line: start,
                    end_line: end,
                    parent_name: if !enclosing_type.is_empty() {
                        enclosing_type.to_owned()
                    } else {
                        enclosing_mod.to_owned()
                    },
                    calls,
                });
            }
            _ => {}
        }
    }
}

fn qualify_rust_name(enclosing_mod: &str, enclosing_type: &str, name: &str) -> String {
    match (enclosing_mod.is_empty(), enclosing_type.is_empty()) {
        (true, true) => name.to_owned(),
        (true, false) => format!("{enclosing_type}::{name}"),
        (false, true) => format!("{enclosing_mod}::{name}"),
        (false, false) => format!("{enclosing_mod}::{enclosing_type}::{name}"),
    }
}

fn rust_base_type(node: Node<'_>, src: &str) -> String {
    match node.kind() {
        "type_identifier" => node_text(node, src).trim().to_owned(),
        "scoped_type_identifier" => node
            .child_by_field_name("name")
            .map(|n| node_text(n, src).trim().to_owned())
            .unwrap_or_default(),
        "generic_type" => node
            .child_by_field_name("type")
            .map(|n| rust_base_type(n, src))
            .unwrap_or_default(),
        "reference_type" => node
            .child_by_field_name("type")
            .map(|n| rust_base_type(n, src))
            .unwrap_or_default(),
        _ => {
            // Unwrap wrapper types like `Option<T>`, `Arc<T>`, `Box<T>` when looking at parameter types
            let mut c = node.walk();
            for ch in node.named_children(&mut c) {
                let t = rust_base_type(ch, src);
                if !t.is_empty() {
                    return t;
                }
            }
            String::new()
        }
    }
}

fn collect_rust_params(params: Node<'_>, src: &str, local_types: &mut HashMap<String, String>) {
    let mut c = params.walk();
    for child in params.named_children(&mut c) {
        if child.kind() != "parameter" {
            continue;
        }
        let Some(pat) = child.child_by_field_name("pattern") else {
            continue;
        };
        let Some(ty) = child.child_by_field_name("type") else {
            continue;
        };
        let var_name = node_text(pat, src).trim().trim_start_matches("mut ").trim();
        let ty_name = rust_base_type(ty, src);
        if !var_name.is_empty()
            && var_name
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
            && !ty_name.is_empty()
        {
            local_types.insert(var_name.to_owned(), ty_name);
        }
    }
}

fn flatten_rust_use(node: Node<'_>, src: &str, prefix: &str, imports: &mut Vec<ParsedImport>) {
    if imports.len() >= 128 {
        return;
    }
    let join = |p: &str, s: &str| {
        if p.is_empty() {
            s.to_owned()
        } else if s == "self" {
            p.to_owned()
        } else {
            format!("{p}::{s}")
        }
    };
    match node.kind() {
        "identifier" | "crate" | "super" | "self" => {
            let name = node_text(node, src).trim();
            let full = join(prefix, name);
            let alias = full.rsplit("::").next().unwrap_or(&full).to_owned();
            imports.push(ParsedImport {
                target: full,
                alias,
            });
        }
        "scoped_identifier" => {
            let text = node_text(node, src).trim();
            let full = join(prefix, text);
            let alias = full.rsplit("::").next().unwrap_or(&full).to_owned();
            imports.push(ParsedImport {
                target: full,
                alias,
            });
        }
        "use_wildcard" => {
            let text = node_text(node, src).trim();
            let full = if text == "*" {
                join(prefix, "*")
            } else {
                join(prefix, text)
            };
            imports.push(ParsedImport {
                target: full,
                alias: "*".into(),
            });
        }
        "use_as_clause" => {
            let path = node
                .child_by_field_name("path")
                .map(|n| node_text(n, src).trim())
                .unwrap_or("");
            let alias = node
                .child_by_field_name("alias")
                .map(|n| node_text(n, src).trim())
                .unwrap_or("");
            if !path.is_empty() {
                imports.push(ParsedImport {
                    target: join(prefix, path),
                    alias: alias.to_owned(),
                });
            }
        }
        "scoped_use_list" => {
            let sub_prefix = node
                .child_by_field_name("path")
                .map(|n| join(prefix, node_text(n, src).trim()))
                .unwrap_or_else(|| prefix.to_owned());
            if let Some(list) = node.child_by_field_name("list") {
                flatten_rust_use(list, src, &sub_prefix, imports);
            }
        }
        "use_list" => {
            let mut c = node.walk();
            for ch in node.named_children(&mut c) {
                flatten_rust_use(ch, src, prefix, imports);
            }
        }
        _ => {}
    }
}

fn is_rust_builtin(name: &str) -> bool {
    matches!(
        name,
        "Some" | "None" | "Ok" | "Err" | "Box" | "Arc" | "Rc" | "Vec" | "String" | "drop"
    )
}

fn is_rust_keyword(word: &str) -> bool {
    matches!(
        word,
        "as" | "async"
            | "await"
            | "break"
            | "const"
            | "continue"
            | "crate"
            | "dyn"
            | "else"
            | "enum"
            | "extern"
            | "false"
            | "fn"
            | "for"
            | "if"
            | "impl"
            | "in"
            | "let"
            | "loop"
            | "match"
            | "mod"
            | "move"
            | "mut"
            | "pub"
            | "ref"
            | "return"
            | "self"
            | "Self"
            | "static"
            | "struct"
            | "super"
            | "trait"
            | "true"
            | "type"
            | "unsafe"
            | "use"
            | "where"
            | "while"
    )
}

fn is_dispatch_enum_pair(en: &str, variant: &str) -> bool {
    if en.len() < 3 || variant.len() < 2 {
        return false;
    }
    if !en.chars().next().is_some_and(char::is_uppercase)
        || !variant.chars().next().is_some_and(char::is_uppercase)
    {
        return false;
    }
    let lower = en.to_ascii_lowercase();
    const DISPATCH_SUFFIXES: &[&str] = &[
        "command",
        "cmd",
        "message",
        "msg",
        "event",
        "action",
        "request",
        "req",
        "dispatch",
        "job",
        "task",
        "rpc",
        "notification",
        "signal",
        "intent",
        "instruction",
    ];
    DISPATCH_SUFFIXES.iter().any(|suf| lower.ends_with(suf))
}

fn split_enum_variant(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let (head, tail) = trimmed.rsplit_once("::")?;
    let en = head
        .rsplit("::")
        .next()
        .unwrap_or(head)
        .split('<')
        .next()
        .unwrap_or(head)
        .trim();
    let variant = tail.split('<').next().unwrap_or(tail).trim();
    if is_dispatch_enum_pair(en, variant) {
        Some((en.to_owned(), variant.to_owned()))
    } else {
        None
    }
}

fn collect_rust_pattern_variants(node: Node<'_>, src: &str, out: &mut Vec<(String, String)>) {
    match node.kind() {
        "struct_pattern" | "tuple_struct_pattern" => {
            if let Some(ty) = node.child_by_field_name("type")
                && let Some(pair) = split_enum_variant(node_text(ty, src))
            {
                out.push(pair);
            }
            return;
        }
        "scoped_identifier" => {
            if let Some(pair) = split_enum_variant(node_text(node, src)) {
                out.push(pair);
            }
            return;
        }
        _ => {}
    }
    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        collect_rust_pattern_variants(ch, src, out);
    }
}

fn first_rust_arm_call(
    node: Node<'_>,
    src: &str,
    local_types: &HashMap<String, String>,
) -> Option<(String, String)> {
    if node.kind() == "call_expression"
        && let Some(mut func_node) = node.child_by_field_name("function")
    {
        if func_node.kind() == "generic_function"
            && let Some(inner) = func_node.child_by_field_name("function")
        {
            func_node = inner;
        }
        match func_node.kind() {
            "field_expression" => {
                let field = func_node
                    .child_by_field_name("field")
                    .map(|n| node_text(n, src).trim())
                    .unwrap_or("");
                if !field.is_empty()
                    && !matches!(
                        field,
                        "send"
                            | "clone"
                            | "unwrap"
                            | "ok"
                            | "map"
                            | "map_err"
                            | "as_deref"
                            | "as_str"
                            | "to_owned"
                            | "into"
                    )
                {
                    let receiver = func_node
                        .child_by_field_name("value")
                        .map(|n| {
                            if n.kind() == "field_expression" {
                                n.child_by_field_name("field")
                                    .map(|f| node_text(f, src).trim())
                                    .unwrap_or("")
                            } else if matches!(n.kind(), "identifier" | "self") {
                                node_text(n, src).trim()
                            } else {
                                ""
                            }
                        })
                        .unwrap_or("");
                    let qual = if receiver == "self" {
                        "self".to_owned()
                    } else if let Some(ty) = local_types.get(receiver) {
                        ty.clone()
                    } else {
                        receiver.to_owned()
                    };
                    return Some((qual, field.to_owned()));
                }
            }
            "scoped_identifier" => {
                let raw = node_text(func_node, src).trim();
                if let Some((head, tail)) = raw.rsplit_once("::") {
                    let clean_tail = tail.split('<').next().unwrap_or(tail).trim();
                    let clean_head = head.rsplit("::").next().unwrap_or(head).trim();
                    if !clean_tail.is_empty() && !is_rust_builtin(clean_tail) {
                        return Some((clean_head.to_owned(), clean_tail.to_owned()));
                    }
                }
            }
            "identifier" => {
                let name = node_text(func_node, src).trim();
                if !name.is_empty() && !is_rust_builtin(name) {
                    return Some((String::new(), name.to_owned()));
                }
            }
            _ => {}
        }
    }
    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        if let Some(found) = first_rust_arm_call(ch, src, local_types) {
            return Some(found);
        }
    }
    None
}

/// Scans a Rust `macro_invocation`'s `token_tree` for nested function/method calls
/// such as `assert!(prepare(...))` or `assert_eq!(svc.run(x), ok)`.
fn scan_rust_macro_tokens(
    token_tree: Node<'_>,
    src: &str,
    local_types: &HashMap<String, String>,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
) {
    #[derive(Clone, Debug, PartialEq, Eq)]
    enum Tok {
        Ident(String, u32),
        Dot,
        ColonColon,
        LParen,
        Other,
    }

    let raw = node_text(token_tree, src);
    let bytes = raw.as_bytes();
    let mut tokens: Vec<Tok> = Vec::new();
    let mut line = start_line_1(token_tree);
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Line comment
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Block comment (supports nesting)
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            let mut depth = 1usize;
            i += 2;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        // Raw string literal r"..." / r#"..."#
        if b == b'r' {
            let mut j = i + 1;
            let mut hashes = 0usize;
            while j < bytes.len() && bytes[j] == b'#' {
                hashes += 1;
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'"' {
                i = j + 1;
                while i < bytes.len() {
                    if bytes[i] == b'\n' {
                        line += 1;
                    }
                    if bytes[i] == b'"' {
                        let mut h = 0usize;
                        while h < hashes && i + 1 + h < bytes.len() && bytes[i + 1 + h] == b'#' {
                            h += 1;
                        }
                        if h == hashes {
                            i += 1 + hashes;
                            break;
                        }
                    }
                    i += 1;
                }
                tokens.push(Tok::Other);
                continue;
            }
        }
        // Normal string literal
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            tokens.push(Tok::Other);
            continue;
        }
        // Char literal (avoid swallowing lifetimes like 'a)
        if b == b'\'' && i + 2 < bytes.len() {
            if bytes[i + 1] == b'\\' {
                let mut j = i + 2;
                while j < bytes.len() && j < i + 8 && bytes[j] != b'\'' && bytes[j] != b'\n' {
                    j += 1;
                }
                if j < bytes.len() && bytes[j] == b'\'' {
                    i = j + 1;
                    tokens.push(Tok::Other);
                    continue;
                }
            } else if bytes[i + 2] == b'\'' {
                i += 3;
                tokens.push(Tok::Other);
                continue;
            }
        }
        if b == b':' && i + 1 < bytes.len() && bytes[i + 1] == b':' {
            tokens.push(Tok::ColonColon);
            i += 2;
            continue;
        }
        if b == b'.' {
            tokens.push(Tok::Dot);
            i += 1;
            continue;
        }
        if b == b'(' {
            tokens.push(Tok::LParen);
            i += 1;
            continue;
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            let tok_line = line;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let ident = raw[start..i].to_owned();
            tokens.push(Tok::Ident(ident, tok_line));
            continue;
        }
        tokens.push(Tok::Other);
        i += 1;
    }

    for idx in 0..tokens.len() {
        let Tok::Ident(ref name, tok_line) = tokens[idx] else {
            continue;
        };
        if !matches!(tokens.get(idx + 1), Some(Tok::LParen)) {
            continue;
        }
        if is_rust_keyword(name) || is_rust_builtin(name) {
            continue;
        }
        if idx >= 2
            && matches!(tokens[idx - 1], Tok::ColonColon)
            && let Tok::Ident(ref qual, _) = tokens[idx - 2]
        {
            push_unique_call(
                calls,
                seen,
                ParsedCall {
                    name: name.clone(),
                    qualifier: qual.clone(),
                    call_style: "scoped".into(),
                    edge_kind: "calls".into(),
                    line: tok_line,
                },
            );
        } else if idx >= 2
            && matches!(tokens[idx - 1], Tok::Dot)
            && let Tok::Ident(ref recv, _) = tokens[idx - 2]
        {
            let resolved_qual = if recv == "self" {
                "self".to_owned()
            } else if let Some(ty) = local_types.get(recv) {
                ty.clone()
            } else {
                recv.clone()
            };
            push_unique_call(
                calls,
                seen,
                ParsedCall {
                    name: name.clone(),
                    qualifier: resolved_qual,
                    call_style: "method".into(),
                    edge_kind: "calls".into(),
                    line: tok_line,
                },
            );
        } else {
            push_unique_call(
                calls,
                seen,
                ParsedCall {
                    name: name.clone(),
                    qualifier: String::new(),
                    call_style: "free".into(),
                    edge_kind: "calls".into(),
                    line: tok_line,
                },
            );
        }
    }
}

fn walk_rust_body(
    node: Node<'_>,
    src: &str,
    sym_idx: usize,
    local_types: &mut HashMap<String, String>,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
    routes: &mut Vec<ParsedRoute>,
) {
    // Track `let var: Type = ...` and `let var = Type::new(...)`
    if node.kind() == "let_declaration"
        && let Some(pat) = node.child_by_field_name("pattern")
    {
        let var_name = node_text(pat, src).trim().trim_start_matches("mut ").trim();
        if !var_name.is_empty()
            && var_name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            if let Some(ty) = node.child_by_field_name("type") {
                let ty_name = rust_base_type(ty, src);
                if !ty_name.is_empty() {
                    local_types.insert(var_name.to_owned(), ty_name);
                }
            } else if let Some(val) = node.child_by_field_name("value")
                && val.kind() == "call_expression"
                && let Some(f) = val.child_by_field_name("function")
                && f.kind() == "scoped_identifier"
            {
                let text = node_text(f, src).trim();
                if let Some((head, _)) = text.rsplit_once("::") {
                    let ty = head.rsplit("::").next().unwrap_or(head);
                    if ty.chars().next().is_some_and(char::is_uppercase) && !is_rust_builtin(ty) {
                        local_types.insert(var_name.to_owned(), ty.to_owned());
                    }
                }
            }
        }
    }

    // Enum variant construction (`Command::KanbanAddStage { ... }`) for dispatch bridging
    if node.kind() == "struct_expression"
        && let Some(name_node) = node.child_by_field_name("name")
        && name_node.kind() == "scoped_identifier"
        && let Some((en, variant)) = split_enum_variant(node_text(name_node, src))
    {
        routes.push(ParsedRoute {
            role: "dispatch_send".into(),
            method: "ENUM".into(),
            path: format!("{en}::{variant}"),
            symbol_index: Some(sym_idx),
            handler_name: String::new(),
            handler_qualifier: String::new(),
            line: start_line_1(node),
        });
    }

    // Unit enum variant expression (`Command::Shutdown`) passed as an expression value
    if node.kind() == "scoped_identifier"
        && let Some(parent) = node.parent()
        && !matches!(
            parent.kind(),
            "match_pattern"
                | "or_pattern"
                | "struct_pattern"
                | "tuple_struct_pattern"
                | "struct_expression"
                | "call_expression"
                | "scoped_identifier"
                | "use_declaration"
                | "scoped_use_list"
                | "use_as_clause"
        )
        && let Some((en, variant)) = split_enum_variant(node_text(node, src))
    {
        routes.push(ParsedRoute {
            role: "dispatch_send".into(),
            method: "ENUM".into(),
            path: format!("{en}::{variant}"),
            symbol_index: Some(sym_idx),
            handler_name: String::new(),
            handler_qualifier: String::new(),
            line: start_line_1(node),
        });
    }

    // Enum dispatch match arm (`Command::KanbanAddStage { .. } => { self.kanban.add_stage(...) }`)
    if node.kind() == "match_arm"
        && let Some(pat) = node.child_by_field_name("pattern")
    {
        let mut variants = Vec::new();
        collect_rust_pattern_variants(pat, src, &mut variants);
        if !variants.is_empty() {
            let (handler_qual, handler_name) = node
                .child_by_field_name("value")
                .and_then(|val| first_rust_arm_call(val, src, local_types))
                .unwrap_or_default();
            let line = start_line_1(node);
            for (en, variant) in variants {
                routes.push(ParsedRoute {
                    role: "dispatch_recv".into(),
                    method: "ENUM".into(),
                    path: format!("{en}::{variant}"),
                    symbol_index: Some(sym_idx),
                    handler_name: handler_name.clone(),
                    handler_qualifier: handler_qual.clone(),
                    line,
                });
            }
        }
    }

    // Scan Rust macro invocations (`assert!(prepare(...))`, `assert_eq!(...)`, `vec![...]`)
    if node.kind() == "macro_invocation" {
        let macro_name = node
            .child_by_field_name("macro")
            .map(|n| node_text(n, src).trim())
            .unwrap_or("");
        let short_macro = macro_name.rsplit("::").next().unwrap_or(macro_name);
        if !matches!(
            short_macro,
            "cfg"
                | "include"
                | "include_str"
                | "include_bytes"
                | "concat"
                | "env"
                | "option_env"
                | "stringify"
                | "file"
                | "line"
                | "column"
                | "module_path"
                | "compile_error"
        ) {
            let mut mc = node.walk();
            for ch in node.named_children(&mut mc) {
                if ch.kind() == "token_tree" {
                    scan_rust_macro_tokens(ch, src, local_types, calls, seen);
                }
            }
        }
    }

    if node.kind() == "call_expression" {
        let line = start_line_1(node);
        if let Some(mut func_node) = node.child_by_field_name("function") {
            if func_node.kind() == "generic_function"
                && let Some(inner) = func_node.child_by_field_name("function")
            {
                func_node = inner;
            }
            match func_node.kind() {
                "identifier" => {
                    let name = node_text(func_node, src).trim();
                    if !name.is_empty() && !is_rust_builtin(name) {
                        push_unique_call(
                            calls,
                            seen,
                            ParsedCall {
                                name: name.to_owned(),
                                qualifier: String::new(),
                                call_style: "free".into(),
                                edge_kind: "calls".into(),
                                line,
                            },
                        );
                    }
                }
                "scoped_identifier" => {
                    let raw = node_text(func_node, src).trim();
                    if let Some((en, variant)) = split_enum_variant(raw) {
                        routes.push(ParsedRoute {
                            role: "dispatch_send".into(),
                            method: "ENUM".into(),
                            path: format!("{en}::{variant}"),
                            symbol_index: Some(sym_idx),
                            handler_name: String::new(),
                            handler_qualifier: String::new(),
                            line,
                        });
                    } else if let Some((head, tail)) = raw.rsplit_once("::") {
                        let clean_tail = tail.split('<').next().unwrap_or(tail).trim();
                        let clean_head = head
                            .rsplit("::")
                            .next()
                            .unwrap_or(head)
                            .split('<')
                            .next()
                            .unwrap_or(head)
                            .trim();
                        if !clean_tail.is_empty() && !is_rust_builtin(clean_tail) {
                            push_unique_call(
                                calls,
                                seen,
                                ParsedCall {
                                    name: clean_tail.to_owned(),
                                    qualifier: clean_head.to_owned(),
                                    call_style: "scoped".into(),
                                    edge_kind: "calls".into(),
                                    line,
                                },
                            );
                        }
                    }
                }
                "field_expression" => {
                    let field = func_node
                        .child_by_field_name("field")
                        .map(|n| node_text(n, src).trim())
                        .unwrap_or("");
                    let receiver = func_node
                        .child_by_field_name("value")
                        .map(|n| {
                            if n.kind() == "field_expression" {
                                n.child_by_field_name("field")
                                    .map(|f| node_text(f, src).trim())
                                    .unwrap_or("")
                            } else if matches!(n.kind(), "identifier" | "self") {
                                node_text(n, src).trim()
                            } else {
                                ""
                            }
                        })
                        .unwrap_or("");
                    if !field.is_empty() {
                        let resolved_qual = if receiver == "self" {
                            "self".to_owned()
                        } else if let Some(ty) = local_types.get(receiver) {
                            ty.clone()
                        } else {
                            receiver.to_owned()
                        };
                        push_unique_call(
                            calls,
                            seen,
                            ParsedCall {
                                name: field.to_owned(),
                                qualifier: resolved_qual,
                                call_style: "method".into(),
                                edge_kind: "calls".into(),
                                line,
                            },
                        );
                    }
                }
                _ => {}
            }
        }
    }

    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        walk_rust_body(ch, src, sym_idx, local_types, calls, seen, routes);
    }
}

// ============================================================================
// TypeScript / TSX / JavaScript AST Extractor
// ============================================================================

fn extract_ts_js(root: Node<'_>, src: &str, lines: &[&str], out: &mut ParsedFile) {
    let mut cursor = root.walk();
    for child in root.named_children(&mut cursor) {
        extract_ts_top_level(child, src, lines, out);
    }
}

fn extract_ts_top_level(node: Node<'_>, src: &str, lines: &[&str], out: &mut ParsedFile) {
    match node.kind() {
        "import_statement" => {
            collect_ts_import(node, src, &mut out.imports);
        }
        "export_statement" => {
            // Re-export `export { Foo } from "./bar"`
            if let Some(source) = node.child_by_field_name("source") {
                let target = strip_quotes(node_text(source, src)).to_owned();
                if !target.is_empty() {
                    out.imports.push(ParsedImport {
                        target,
                        alias: String::new(),
                    });
                }
            }
            if let Some(decl) = node.child_by_field_name("declaration") {
                extract_ts_top_level(decl, src, lines, out);
            }
        }
        "function_declaration" | "generator_function_declaration" => {
            let Some(name_node) = node.child_by_field_name("name") else {
                return;
            };
            let name = node_text(name_node, src).trim().to_owned();
            if name.is_empty() {
                return;
            }
            let body = node.child_by_field_name("body");
            let start = start_line_1(node);
            let end = end_line_1(node);
            let sym_idx = out.symbols.len();
            let mut calls = Vec::new();
            let mut seen = HashSet::new();
            if let Some(body_node) = body {
                walk_ts_body(
                    body_node,
                    src,
                    sym_idx,
                    &mut calls,
                    &mut seen,
                    &mut out.routes,
                );
            }
            out.symbols.push(ParsedSymbol {
                name: name.clone(),
                qualified_name: name,
                kind: "function".into(),
                signature: signature_before_body(node, body, src),
                doc_summary: extract_doc_above(lines, start, &["//"]),
                start_line: start,
                end_line: end,
                parent_name: String::new(),
                calls,
            });
        }
        "class_declaration" | "abstract_class_declaration" => {
            let Some(name_node) = node.child_by_field_name("name") else {
                return;
            };
            let class_name = node_text(name_node, src).trim().to_owned();
            if class_name.is_empty() {
                return;
            }
            let body = node.child_by_field_name("body");
            let start = start_line_1(node);
            let end = end_line_1(node);
            let mut class_calls = Vec::new();
            let mut c = node.walk();
            for ch in node.named_children(&mut c) {
                if ch.kind() == "class_heritage" {
                    let mut hc = ch.walk();
                    for clause in ch.named_children(&mut hc) {
                        let mut cc = clause.walk();
                        for id in clause.named_children(&mut cc) {
                            let raw = node_text(id, src).trim();
                            let base = raw.split('<').next().unwrap_or(raw).trim();
                            if !base.is_empty()
                                && base.chars().all(|x| x.is_ascii_alphanumeric() || x == '_')
                            {
                                class_calls.push(ParsedCall {
                                    name: base.to_owned(),
                                    qualifier: String::new(),
                                    call_style: "free".into(),
                                    edge_kind: "implements".into(),
                                    line: start_line_1(id),
                                });
                            }
                        }
                    }
                }
            }
            out.symbols.push(ParsedSymbol {
                name: class_name.clone(),
                qualified_name: class_name.clone(),
                kind: "class".into(),
                signature: signature_before_body(node, body, src),
                doc_summary: extract_doc_above(lines, start, &["//"]),
                start_line: start,
                end_line: end,
                parent_name: String::new(),
                calls: class_calls,
            });
            if let Some(body_node) = body {
                extract_ts_class_members(body_node, &class_name, src, lines, out);
            }
        }
        "interface_declaration" | "type_alias_declaration" | "enum_declaration" => {
            let Some(name_node) = node.child_by_field_name("name") else {
                return;
            };
            let name = node_text(name_node, src).trim().to_owned();
            if name.is_empty() {
                return;
            }
            let kind = match node.kind() {
                "interface_declaration" => "interface",
                "type_alias_declaration" => "type",
                "enum_declaration" => "enum",
                _ => "type",
            };
            let body = node.child_by_field_name("body");
            let start = start_line_1(node);
            let end = end_line_1(node);
            out.symbols.push(ParsedSymbol {
                name: name.clone(),
                qualified_name: name,
                kind: kind.into(),
                signature: signature_before_body(node, body, src),
                doc_summary: extract_doc_above(lines, start, &["//"]),
                start_line: start,
                end_line: end,
                parent_name: String::new(),
                calls: Vec::new(),
            });
        }
        "lexical_declaration" | "variable_declaration" => {
            let decl_head = node_text(node, src).trim_start();
            let (decl_kind, decl_kw) = if node.kind() == "variable_declaration" {
                ("variable", "var")
            } else if decl_head.starts_with("let ") || decl_head.starts_with("let\t") {
                ("variable", "let")
            } else {
                ("const", "const")
            };
            let mut vc = node.walk();
            for decl in node.named_children(&mut vc) {
                if decl.kind() != "variable_declarator" {
                    continue;
                }
                let Some(name_node) = decl.child_by_field_name("name") else {
                    continue;
                };
                if name_node.kind() != "identifier" {
                    continue;
                }
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let Some(value) = decl.child_by_field_name("value") else {
                    continue;
                };
                let start = start_line_1(node);
                let end = end_line_1(decl);

                // Arrow function / function expression (or wrapped in React.memo / forwardRef)
                if let Some(fn_node) = unwrap_ts_function_value(value) {
                    let body = fn_node.child_by_field_name("body");
                    let sym_idx = out.symbols.len();
                    let mut calls = Vec::new();
                    let mut seen = HashSet::new();
                    if let Some(body_node) = body {
                        walk_ts_body(
                            body_node,
                            src,
                            sym_idx,
                            &mut calls,
                            &mut seen,
                            &mut out.routes,
                        );
                    }
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: "function".into(),
                        signature: signature_before_body(decl, body, src),
                        doc_summary: extract_doc_above(lines, start, &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: String::new(),
                        calls,
                    });
                } else if value.kind() == "object" {
                    // Object namespace like `export const api = { setKillSwitch: (...) => fetch(...) }`
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: name.clone(),
                        kind: decl_kind.into(),
                        signature: format!("{decl_kw} {name} = {{...}}"),
                        doc_summary: extract_doc_above(lines, start, &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: String::new(),
                        calls: Vec::new(),
                    });
                    extract_ts_object_methods(value, &name, src, lines, out);
                } else {
                    // Top-level const / let / var
                    let sym_idx = out.symbols.len();
                    let mut calls = Vec::new();
                    let mut seen = HashSet::new();
                    walk_ts_body(value, src, sym_idx, &mut calls, &mut seen, &mut out.routes);
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: decl_kind.into(),
                        signature: truncate_chars(node_text(decl, src), 200),
                        doc_summary: extract_doc_above(lines, start, &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: String::new(),
                        calls,
                    });
                }
            }
        }
        _ => {}
    }
}

fn unwrap_ts_function_value(value: Node<'_>) -> Option<Node<'_>> {
    match value.kind() {
        "arrow_function" | "function_expression" | "generator_function" => Some(value),
        "call_expression" => {
            // React.memo(function ...), forwardRef((props, ref) => ...), etc.
            let args = value.child_by_field_name("arguments")?;
            let mut c = args.walk();
            for arg in args.named_children(&mut c) {
                if matches!(arg.kind(), "arrow_function" | "function_expression") {
                    return Some(arg);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_ts_class_members(
    body: Node<'_>,
    class_name: &str,
    src: &str,
    lines: &[&str],
    out: &mut ParsedFile,
) {
    let mut c = body.walk();
    for member in body.named_children(&mut c) {
        match member.kind() {
            "method_definition" => {
                let Some(name_node) = member.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                if name.is_empty() {
                    continue;
                }
                let mbody = member.child_by_field_name("body");
                let start = start_line_1(member);
                let end = end_line_1(member);
                let sym_idx = out.symbols.len();
                let mut calls = Vec::new();
                let mut seen = HashSet::new();
                if let Some(b) = mbody {
                    walk_ts_body(b, src, sym_idx, &mut calls, &mut seen, &mut out.routes);
                }
                out.symbols.push(ParsedSymbol {
                    name: name.clone(),
                    qualified_name: format!("{class_name}.{name}"),
                    kind: "method".into(),
                    signature: signature_before_body(member, mbody, src),
                    doc_summary: extract_doc_above(lines, start, &["//"]),
                    start_line: start,
                    end_line: end,
                    parent_name: class_name.to_owned(),
                    calls,
                });
            }
            "public_field_definition" | "field_definition" => {
                let Some(name_node) = member.child_by_field_name("name") else {
                    continue;
                };
                let Some(val) = member.child_by_field_name("value") else {
                    continue;
                };
                if let Some(fn_node) = unwrap_ts_function_value(val) {
                    let name = node_text(name_node, src).trim().to_owned();
                    let mbody = fn_node.child_by_field_name("body");
                    let start = start_line_1(member);
                    let end = end_line_1(member);
                    let sym_idx = out.symbols.len();
                    let mut calls = Vec::new();
                    let mut seen = HashSet::new();
                    if let Some(b) = mbody {
                        walk_ts_body(b, src, sym_idx, &mut calls, &mut seen, &mut out.routes);
                    }
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: format!("{class_name}.{name}"),
                        kind: "method".into(),
                        signature: signature_before_body(member, mbody, src),
                        doc_summary: extract_doc_above(lines, start, &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: class_name.to_owned(),
                        calls,
                    });
                }
            }
            _ => {}
        }
    }
}

fn extract_ts_object_methods(
    obj: Node<'_>,
    parent_name: &str,
    src: &str,
    lines: &[&str],
    out: &mut ParsedFile,
) {
    let mut c = obj.walk();
    for prop in obj.named_children(&mut c) {
        match prop.kind() {
            "method_definition" => {
                let Some(name_node) = prop.child_by_field_name("name") else {
                    continue;
                };
                let name = node_text(name_node, src).trim().to_owned();
                let mbody = prop.child_by_field_name("body");
                let start = start_line_1(prop);
                let end = end_line_1(prop);
                let sym_idx = out.symbols.len();
                let mut calls = Vec::new();
                let mut seen = HashSet::new();
                if let Some(b) = mbody {
                    walk_ts_body(b, src, sym_idx, &mut calls, &mut seen, &mut out.routes);
                }
                out.symbols.push(ParsedSymbol {
                    name: name.clone(),
                    qualified_name: format!("{parent_name}.{name}"),
                    kind: "method".into(),
                    signature: signature_before_body(prop, mbody, src),
                    doc_summary: extract_doc_above(lines, start, &["//"]),
                    start_line: start,
                    end_line: end,
                    parent_name: parent_name.to_owned(),
                    calls,
                });
            }
            "pair" => {
                let Some(key_node) = prop.child_by_field_name("key") else {
                    continue;
                };
                let Some(val_node) = prop.child_by_field_name("value") else {
                    continue;
                };
                if let Some(fn_node) = unwrap_ts_function_value(val_node) {
                    let name = strip_quotes(node_text(key_node, src)).to_owned();
                    if name.is_empty() {
                        continue;
                    }
                    let mbody = fn_node.child_by_field_name("body");
                    let start = start_line_1(prop);
                    let end = end_line_1(prop);
                    let sym_idx = out.symbols.len();
                    let mut calls = Vec::new();
                    let mut seen = HashSet::new();
                    if let Some(b) = mbody {
                        walk_ts_body(b, src, sym_idx, &mut calls, &mut seen, &mut out.routes);
                    }
                    out.symbols.push(ParsedSymbol {
                        name: name.clone(),
                        qualified_name: format!("{parent_name}.{name}"),
                        kind: "method".into(),
                        signature: signature_before_body(prop, mbody, src),
                        doc_summary: extract_doc_above(lines, start, &["//"]),
                        start_line: start,
                        end_line: end,
                        parent_name: parent_name.to_owned(),
                        calls,
                    });
                }
            }
            _ => {}
        }
    }
}

fn collect_ts_import(node: Node<'_>, src: &str, imports: &mut Vec<ParsedImport>) {
    let Some(source_node) = node.child_by_field_name("source") else {
        return;
    };
    let target = strip_quotes(node_text(source_node, src)).to_owned();
    if target.is_empty() {
        return;
    }
    let mut aliases = Vec::new();
    let mut stack = vec![node];
    while let Some(cur) = stack.pop() {
        match cur.kind() {
            "import_specifier" => {
                let local = cur
                    .child_by_field_name("alias")
                    .or_else(|| cur.child_by_field_name("name"))
                    .map(|n| node_text(n, src).trim().to_owned())
                    .unwrap_or_default();
                if !local.is_empty() {
                    aliases.push(local);
                }
            }
            "namespace_import" => {
                let mut c = cur.walk();
                for ch in cur.named_children(&mut c) {
                    if ch.kind() == "identifier" {
                        aliases.push(node_text(ch, src).trim().to_owned());
                    }
                }
            }
            "import_clause" => {
                let mut c = cur.walk();
                for ch in cur.named_children(&mut c) {
                    if ch.kind() == "identifier" {
                        aliases.push(node_text(ch, src).trim().to_owned());
                    } else {
                        stack.push(ch);
                    }
                }
            }
            "named_imports" => {
                let mut c = cur.walk();
                for ch in cur.named_children(&mut c) {
                    stack.push(ch);
                }
            }
            "import_statement" => {
                let mut c = cur.walk();
                for ch in cur.named_children(&mut c) {
                    if ch.kind() == "import_clause" {
                        stack.push(ch);
                    }
                }
            }
            _ => {}
        }
    }
    if aliases.is_empty() {
        imports.push(ParsedImport {
            target,
            alias: String::new(),
        });
    } else {
        // Store compact comma-joined aliases on a single import entry for outline readability
        // plus resolver can split by `,`!
        imports.push(ParsedImport {
            target,
            alias: aliases.join(","),
        });
    }
}

fn is_ts_builtin(name: &str) -> bool {
    matches!(
        name,
        "require"
            | "console"
            | "setTimeout"
            | "clearTimeout"
            | "setInterval"
            | "clearInterval"
            | "Promise"
            | "Array"
            | "Object"
            | "String"
            | "Number"
            | "Boolean"
            | "Map"
            | "Set"
            | "WeakMap"
            | "WeakSet"
            | "Error"
            | "Date"
            | "Math"
            | "JSON"
            | "RegExp"
            | "Symbol"
            | "BigInt"
            | "parseInt"
            | "parseFloat"
            | "isNaN"
            | "encodeURIComponent"
            | "decodeURIComponent"
            | "super"
    )
}

fn walk_ts_body(
    node: Node<'_>,
    src: &str,
    sym_idx: usize,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
    routes: &mut Vec<ParsedRoute>,
) {
    match node.kind() {
        "call_expression" | "new_expression" => {
            let line = start_line_1(node);
            let func_node = node
                .child_by_field_name("function")
                .or_else(|| node.child_by_field_name("constructor"));
            if let Some(f) = func_node {
                match f.kind() {
                    "identifier" => {
                        let name = node_text(f, src).trim();
                        if !name.is_empty() && !is_ts_builtin(name) {
                            push_unique_call(
                                calls,
                                seen,
                                ParsedCall {
                                    name: name.to_owned(),
                                    qualifier: String::new(),
                                    call_style: "free".into(),
                                    edge_kind: "calls".into(),
                                    line,
                                },
                            );
                        }
                        // Client API calls: `fetch("/api/...")`, `request("/api/...")`, `apiFetch(...)`
                        let lower = name.to_lowercase();
                        if (lower == "fetch"
                            || lower.contains("fetch")
                            || lower.contains("request")
                            || lower.starts_with("api"))
                            && let Some(args) = node.child_by_field_name("arguments")
                            && let Some(path) = first_ts_route_arg(args, src)
                        {
                            routes.push(ParsedRoute {
                                role: "client".into(),
                                method: "ANY".into(),
                                path,
                                symbol_index: Some(sym_idx),
                                handler_name: String::new(),
                                handler_qualifier: String::new(),
                                line,
                            });
                        }
                    }
                    "member_expression" => {
                        let prop = f
                            .child_by_field_name("property")
                            .map(|n| node_text(n, src).trim())
                            .unwrap_or("");
                        let obj = f
                            .child_by_field_name("object")
                            .map(|n| {
                                if matches!(n.kind(), "identifier" | "this") {
                                    node_text(n, src).trim()
                                } else if n.kind() == "member_expression" {
                                    n.child_by_field_name("property")
                                        .map(|p| node_text(p, src).trim())
                                        .unwrap_or("")
                                } else {
                                    ""
                                }
                            })
                            .unwrap_or("");
                        if !prop.is_empty() && obj != "console" && obj != "Math" && obj != "Object"
                        {
                            push_unique_call(
                                calls,
                                seen,
                                ParsedCall {
                                    name: prop.to_owned(),
                                    qualifier: obj.to_owned(),
                                    call_style: "method".into(),
                                    edge_kind: "calls".into(),
                                    line,
                                },
                            );
                        }
                        // Client (`api.post("/kill-switch")`, `axios.get(...)`) or Server (`app.post("/...", handler)`)
                        let prop_lower = prop.to_lowercase();
                        if matches!(
                            prop_lower.as_str(),
                            "get" | "post" | "put" | "delete" | "patch" | "request" | "fetch"
                        ) && let Some(args) = node.child_by_field_name("arguments")
                            && let Some(path) = first_ts_route_arg(args, src)
                        {
                            let obj_lower = obj.to_lowercase();
                            let is_server = matches!(
                                obj_lower.as_str(),
                                "app" | "router" | "server" | "fastify" | "hono" | "express"
                            );
                            let method = match prop_lower.as_str() {
                                "get" => "GET",
                                "post" => "POST",
                                "put" => "PUT",
                                "delete" => "DELETE",
                                "patch" => "PATCH",
                                _ => "ANY",
                            };
                            let (h_name, h_qual) = if is_server {
                                extract_ts_route_handler(args, src)
                            } else {
                                (String::new(), String::new())
                            };
                            routes.push(ParsedRoute {
                                role: if is_server { "server" } else { "client" }.into(),
                                method: method.into(),
                                path,
                                symbol_index: Some(sym_idx),
                                handler_name: h_name,
                                handler_qualifier: h_qual,
                                line,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        "jsx_opening_element" | "jsx_self_closing_element" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let raw = node_text(name_node, src).trim();
                let (qual, comp) = if let Some((q, c)) = raw.rsplit_once('.') {
                    (q.to_owned(), c.to_owned())
                } else {
                    (String::new(), raw.to_owned())
                };
                if comp.chars().next().is_some_and(char::is_uppercase)
                    && !matches!(
                        comp.as_str(),
                        "Fragment" | "Suspense" | "Show" | "For" | "Switch" | "Match"
                    )
                {
                    push_unique_call(
                        calls,
                        seen,
                        ParsedCall {
                            name: comp,
                            qualifier: qual,
                            call_style: "jsx".into(),
                            edge_kind: "renders".into(),
                            line: start_line_1(node),
                        },
                    );
                }
            }
        }
        _ => {}
    }

    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        walk_ts_body(ch, src, sym_idx, calls, seen, routes);
    }
}

fn first_ts_route_arg(args: Node<'_>, src: &str) -> Option<String> {
    let mut c = args.walk();
    for arg in args.named_children(&mut c) {
        match arg.kind() {
            "string" => {
                let s = strip_quotes(node_text(arg, src));
                if is_route_path_literal(s) {
                    return Some(s.to_owned());
                }
            }
            "template_string" => {
                if let Some(p) = extract_route_from_template(node_text(arg, src)) {
                    return Some(p);
                }
            }
            _ => {}
        }
    }
    None
}

fn extract_ts_route_handler(args: Node<'_>, src: &str) -> (String, String) {
    let mut c = args.walk();
    let items: Vec<Node<'_>> = args.named_children(&mut c).collect();
    for arg in items.into_iter().rev() {
        match arg.kind() {
            "identifier" => return (node_text(arg, src).trim().to_owned(), String::new()),
            "member_expression" => {
                let prop = arg
                    .child_by_field_name("property")
                    .map(|n| node_text(n, src).trim().to_owned())
                    .unwrap_or_default();
                let obj = arg
                    .child_by_field_name("object")
                    .map(|n| node_text(n, src).trim().to_owned())
                    .unwrap_or_default();
                if !prop.is_empty() {
                    return (prop, obj);
                }
            }
            _ => {}
        }
    }
    (String::new(), String::new())
}

// ============================================================================
// Python AST Extractor
// ============================================================================

fn extract_python(root: Node<'_>, src: &str, lines: &[&str], out: &mut ParsedFile) {
    walk_python_items(root, src, lines, "", out);
}

fn walk_python_items(
    container: Node<'_>,
    src: &str,
    lines: &[&str],
    enclosing_class: &str,
    out: &mut ParsedFile,
) {
    let mut cursor = container.walk();
    for child in container.named_children(&mut cursor) {
        match child.kind() {
            "import_statement" => {
                let mut c = child.walk();
                for ch in child.named_children(&mut c) {
                    let text = node_text(ch, src).trim();
                    if !text.is_empty() {
                        let (target, alias) = if let Some((t, a)) = text.split_once(" as ") {
                            (t.trim().to_owned(), a.trim().to_owned())
                        } else {
                            let a = text.rsplit('.').next().unwrap_or(text).to_owned();
                            (text.to_owned(), a)
                        };
                        out.imports.push(ParsedImport { target, alias });
                    }
                }
            }
            "import_from_statement" => {
                let module = child
                    .child_by_field_name("module_name")
                    .map(|n| node_text(n, src).trim().to_owned())
                    .unwrap_or_default();
                let mut names = Vec::new();
                let mut c = child.walk();
                for ch in child.children_by_field_name("name", &mut c) {
                    let raw = node_text(ch, src).trim();
                    if !raw.is_empty() {
                        names.push(raw.to_owned());
                    }
                }
                if !module.is_empty() {
                    out.imports.push(ParsedImport {
                        target: module,
                        alias: names.join(","),
                    });
                }
            }
            "decorated_definition" => {
                let mut route_info: Option<(String, String, u32)> = None;
                let mut c = child.walk();
                for ch in child.named_children(&mut c) {
                    if ch.kind() == "decorator" {
                        let raw = node_text(ch, src);
                        if let Some((method, path)) = parse_python_route_decorator(raw) {
                            route_info = Some((method, path, start_line_1(ch)));
                        }
                    } else if matches!(ch.kind(), "function_definition" | "class_definition") {
                        let before_len = out.symbols.len();
                        extract_python_def(ch, src, lines, enclosing_class, out);
                        if let Some((method, path, rline)) = route_info.take()
                            && out.symbols.len() > before_len
                        {
                            let sym = &out.symbols[before_len];
                            out.routes.push(ParsedRoute {
                                role: "server".into(),
                                method,
                                path,
                                symbol_index: Some(before_len),
                                handler_name: sym.name.clone(),
                                handler_qualifier: sym.parent_name.clone(),
                                line: rline,
                            });
                        }
                    }
                }
            }
            "function_definition" | "class_definition" => {
                extract_python_def(child, src, lines, enclosing_class, out);
            }
            _ => {}
        }
    }
}

fn parse_python_route_decorator(raw: &str) -> Option<(String, String)> {
    let lower = raw.to_lowercase();
    let method = if lower.contains(".get(") {
        "GET"
    } else if lower.contains(".post(") {
        "POST"
    } else if lower.contains(".put(") {
        "PUT"
    } else if lower.contains(".delete(") {
        "DELETE"
    } else if lower.contains(".patch(") {
        "PATCH"
    } else if lower.contains(".route(") {
        "ANY"
    } else {
        return None;
    };
    let start_q = raw.find(['"', '\''])?;
    let quote = raw.as_bytes()[start_q] as char;
    let rest = &raw[start_q + 1..];
    let end_q = rest.find(quote)?;
    let path = &rest[..end_q];
    if is_route_path_literal(path) {
        Some((method.into(), path.to_owned()))
    } else {
        None
    }
}

fn extract_python_def(
    node: Node<'_>,
    src: &str,
    lines: &[&str],
    enclosing_class: &str,
    out: &mut ParsedFile,
) {
    let Some(name_node) = node.child_by_field_name("name") else {
        return;
    };
    let name = node_text(name_node, src).trim().to_owned();
    if name.is_empty() {
        return;
    }
    let body = node.child_by_field_name("body");
    let start = start_line_1(node);
    let end = end_line_1(node);

    if node.kind() == "class_definition" {
        let mut class_calls = Vec::new();
        if let Some(supers) = node.child_by_field_name("superclasses") {
            let mut sc = supers.walk();
            for s in supers.named_children(&mut sc) {
                let base = node_text(s, src).trim();
                let short = base.rsplit('.').next().unwrap_or(base);
                if !short.is_empty()
                    && short != "object"
                    && short.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    class_calls.push(ParsedCall {
                        name: short.to_owned(),
                        qualifier: String::new(),
                        call_style: "free".into(),
                        edge_kind: "implements".into(),
                        line: start,
                    });
                }
            }
        }
        out.symbols.push(ParsedSymbol {
            name: name.clone(),
            qualified_name: name.clone(),
            kind: "class".into(),
            signature: signature_before_body(node, body, src),
            doc_summary: extract_doc_above(lines, start, &["#"]),
            start_line: start,
            end_line: end,
            parent_name: String::new(),
            calls: class_calls,
        });
        if let Some(b) = body {
            walk_python_items(b, src, lines, &name, out);
        }
    } else {
        let kind = if enclosing_class.is_empty() {
            "function"
        } else {
            "method"
        };
        let qname = if enclosing_class.is_empty() {
            name.clone()
        } else {
            format!("{enclosing_class}.{name}")
        };
        let mut calls = Vec::new();
        let mut seen = HashSet::new();
        if let Some(b) = body {
            walk_python_body(b, src, &mut calls, &mut seen);
        }
        out.symbols.push(ParsedSymbol {
            name,
            qualified_name: qname,
            kind: kind.into(),
            signature: signature_before_body(node, body, src),
            doc_summary: extract_doc_above(lines, start, &["#"]),
            start_line: start,
            end_line: end,
            parent_name: enclosing_class.to_owned(),
            calls,
        });
    }
}

fn walk_python_body(
    node: Node<'_>,
    src: &str,
    calls: &mut Vec<ParsedCall>,
    seen: &mut HashSet<(String, String, String, u32)>,
) {
    if node.kind() == "call"
        && let Some(func) = node.child_by_field_name("function")
    {
        let line = start_line_1(node);
        match func.kind() {
            "identifier" => {
                let name = node_text(func, src).trim();
                if !name.is_empty()
                    && !matches!(
                        name,
                        "print"
                            | "len"
                            | "str"
                            | "int"
                            | "float"
                            | "bool"
                            | "list"
                            | "dict"
                            | "set"
                            | "tuple"
                            | "range"
                            | "enumerate"
                            | "zip"
                            | "isinstance"
                            | "hasattr"
                            | "getattr"
                            | "setattr"
                            | "super"
                            | "type"
                    )
                {
                    push_unique_call(
                        calls,
                        seen,
                        ParsedCall {
                            name: name.to_owned(),
                            qualifier: String::new(),
                            call_style: "free".into(),
                            edge_kind: "calls".into(),
                            line,
                        },
                    );
                }
            }
            "attribute" => {
                let attr = func
                    .child_by_field_name("attribute")
                    .map(|n| node_text(n, src).trim())
                    .unwrap_or("");
                let obj = func
                    .child_by_field_name("object")
                    .map(|n| node_text(n, src).trim())
                    .unwrap_or("");
                let qual = if obj.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    obj
                } else {
                    ""
                };
                if !attr.is_empty() {
                    push_unique_call(
                        calls,
                        seen,
                        ParsedCall {
                            name: attr.to_owned(),
                            qualifier: qual.to_owned(),
                            call_style: "method".into(),
                            edge_kind: "calls".into(),
                            line,
                        },
                    );
                }
            }
            _ => {}
        }
    }

    let mut c = node.walk();
    for ch in node.named_children(&mut c) {
        walk_python_body(ch, src, calls, seen);
    }
}

// ============================================================================
// JSON AST Extractor (Recursive key-path & string-value indexing)
// ============================================================================

fn extract_json(root: Node<'_>, src: &str, out: &mut ParsedFile) {
    let mut c = root.walk();
    for ch in root.named_children(&mut c) {
        if ch.kind() == "object" {
            walk_json_object(ch, src, "", 1, out);
        }
    }
}

fn walk_json_object(obj: Node<'_>, src: &str, prefix: &str, depth: usize, out: &mut ParsedFile) {
    if depth > 4 || out.symbols.len() >= MAX_JSON_SYMBOLS {
        return;
    }
    let mut c = obj.walk();
    for pair in obj.named_children(&mut c) {
        if out.symbols.len() >= MAX_JSON_SYMBOLS {
            break;
        }
        if pair.kind() != "pair" {
            continue;
        }
        let Some(key_node) = pair.child_by_field_name("key") else {
            continue;
        };
        let Some(val_node) = pair.child_by_field_name("value") else {
            continue;
        };
        let key = strip_quotes(node_text(key_node, src)).to_owned();
        if key.is_empty() {
            continue;
        }
        let qname = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{prefix}.{key}")
        };
        let start = start_line_1(pair);
        let end = end_line_1(pair);

        match val_node.kind() {
            "object" => {
                if depth <= 2 {
                    out.symbols.push(ParsedSymbol {
                        name: key.clone(),
                        qualified_name: qname.clone(),
                        kind: "key".into(),
                        signature: format!("\"{key}\": {{...}}"),
                        doc_summary: String::new(),
                        start_line: start,
                        end_line: end,
                        parent_name: prefix.to_owned(),
                        calls: Vec::new(),
                    });
                }
                walk_json_object(val_node, src, &qname, depth + 1, out);
            }
            "array" => {
                if depth <= 2 {
                    out.symbols.push(ParsedSymbol {
                        name: key.clone(),
                        qualified_name: qname,
                        kind: "key".into(),
                        signature: truncate_chars(node_text(pair, src), 120),
                        doc_summary: String::new(),
                        start_line: start,
                        end_line: end,
                        parent_name: prefix.to_owned(),
                        calls: Vec::new(),
                    });
                }
            }
            _ => {
                // Leaf string / number / boolean — index exact key-value pair!
                out.symbols.push(ParsedSymbol {
                    name: key,
                    qualified_name: qname,
                    kind: "key".into(),
                    signature: truncate_chars(node_text(pair, src), 140),
                    doc_summary: String::new(),
                    start_line: start,
                    end_line: end,
                    parent_name: prefix.to_owned(),
                    calls: Vec::new(),
                });
            }
        }
    }
}
