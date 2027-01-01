use serde_json::Value;
use std::{fs, io::ErrorKind, path::Path};

fn sensitive(part: &str) -> bool {
    let part = part.to_ascii_lowercase();
    matches!(
        part.as_str(),
        ".git"
            | ".ssh"
            | ".aws"
            | ".azure"
            | ".gnupg"
            | ".kube"
            | ".claude"
            | ".codex"
            | ".pi"
            | ".opencode"
            | ".gemini"
            | ".antigravity"
            | "opencode.json"
            | "opencode.jsonc"
            | ".env"
            | "credentials"
            | "id_rsa"
            | "id_ed25519"
    ) || part.starts_with(".env.")
        || part.starts_with("credentials.")
}

pub(super) fn ordinary_path(root: &Path, value: &str) -> bool {
    if value.is_empty()
        || value.starts_with('~')
        || value.chars().any(char::is_control)
        || value
            .split(['/', '\\'])
            .any(|part| part == ".." || (part != "." && part.ends_with(['.', ' '])))
        || (!cfg!(windows) && value.contains('\\'))
    {
        return false;
    }
    let joined = Path::new(value);
    let joined = if joined.is_absolute() {
        joined.to_owned()
    } else {
        root.join(joined)
    };
    let Ok(relative) = joined.strip_prefix(root) else {
        return false;
    };
    let Ok(physical) = root.canonicalize() else {
        return false;
    };
    let mut candidate = root.to_owned();
    for part in relative.iter() {
        let Some(name) = part.to_str() else {
            return false;
        };
        if sensitive(name) || name.contains(':') {
            return false;
        }
        candidate.push(part);
        match fs::symlink_metadata(&candidate) {
            Ok(metadata) => {
                if metadata.is_symlink() {
                    return false;
                }
                let Ok(resolved) = candidate.canonicalize() else {
                    return false;
                };
                let Ok(relative) = resolved.strip_prefix(&physical) else {
                    return false;
                };
                if relative
                    .iter()
                    .any(|part| part.to_str().is_none_or(sensitive))
                {
                    return false;
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    true
}

pub(super) fn patch_paths<'a>(patch: &'a str, paths: &mut Vec<&'a str>) -> bool {
    let before = paths.len();
    for line in patch.lines() {
        if line.starts_with("*** Delete File:") || line.starts_with("*** Move to:") {
            return false;
        }
        if let Some(path) = line
            .strip_prefix("*** Add File: ")
            .or_else(|| line.strip_prefix("*** Update File: "))
        {
            paths.push(path);
            if paths.len() > 256 {
                return false;
            }
        }
    }
    paths.len() > before
}

pub(super) const FILE_PATH_FIELDS: &[&str] = &[
    "path",
    "file_path",
    "filePath",
    "target_file",
    "TargetFile",
    "AbsolutePath",
    "notebook_path",
];

pub(super) fn collect_paths<'a>(input: &'a Value, paths: &mut Vec<&'a str>) -> bool {
    for key in FILE_PATH_FIELDS.iter().copied().chain([
        "TargetDirectory",
        "SearchPath",
        "directory",
        "cwd",
        "workdir",
    ]) {
        if let Some(value) = input.get(key) {
            paths.push(value.as_str().unwrap_or_default());
        }
    }
    if let Some(values) = input.get("paths") {
        let Some(values) = values.as_array() else {
            return false;
        };
        if values.len() > 256 {
            return false;
        }
        paths.extend(
            values
                .iter()
                .map(|value| value.as_str().unwrap_or_default()),
        );
    }
    for key in ["patch", "patchText"] {
        if let Some(patch) = input.get(key)
            && !patch_paths(patch.as_str().unwrap_or_default(), paths)
        {
            return false;
        }
    }
    if let Some(edits) = input.get("edits") {
        let Some(items) = edits.as_array() else {
            return false;
        };
        if !items.iter().all(|item| collect_paths(item, paths)) {
            return false;
        }
    }
    paths.len() <= 256
}

/// Worktree-local read-only shell commands; never includes test/build/install.
pub(super) fn read_only_command(root: &Path, command: &str) -> bool {
    if command.contains([
        '\n', '\r', ';', '&', '|', '<', '>', '\u{60}', '$', '(', ')', '{', '}', '[', ']', '*', '?',
        '!', '\\', '"', '\'',
    ]) {
        return false;
    }
    let words: Vec<_> = command.split_whitespace().collect();
    match words.as_slice() {
        ["pwd" | "whoami"] => true,
        ["git", "status" | "diff" | "log" | "show", args @ ..] => args.iter().all(|arg| {
            matches!(
                *arg,
                "--short"
                    | "--stat"
                    | "--name-only"
                    | "--oneline"
                    | "--cached"
                    | "--staged"
                    | "--no-ext-diff"
                    | "--no-textconv"
            )
        }),
        ["ls" | "cat" | "head" | "tail" | "wc", args @ ..] => args.iter().all(|arg| {
            if let Some(flags) = arg.strip_prefix('-') {
                !flags.is_empty() && flags.chars().all(|flag| "alhn".contains(flag))
            } else {
                ordinary_path(root, arg)
            }
        }),
        ["rg", "--files", paths @ ..] => paths
            .iter()
            .all(|path| !path.starts_with('-') && ordinary_path(root, path)),
        _ => false,
    }
}
