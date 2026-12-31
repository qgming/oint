use oint_cli::{ApprovalDecision, protocol::PermissionOption};
use oint_core::PermissionMode;
use serde_json::Value;
use std::path::Path;

#[cfg(test)]
#[path = "policy/tests.rs"]
mod tests;
#[path = "policy/workspace.rs"]
mod workspace;

/// Only known file tools can operate unattended. Even a seemingly read-only
/// shell command can run project-specific programs through local configuration.
pub(super) fn automatic_board_edit(
    cwd: &str,
    kind: &str,
    title: &str,
    input: &Value,
    options: &[PermissionOption],
) -> Option<ApprovalDecision> {
    if !matches!(kind, "permission" | "tool" | "decision")
        || !tool_request(kind, title, input)
        || title == "item/commandExecution/requestApproval"
        || !input["additionalPermissions"].is_null()
        || !input["networkApprovalContext"].is_null()
        || !input["grantRoot"].is_null()
    {
        return None;
    }
    let (name, args) = if let Some(tool) = input.get("toolCall") {
        if kind != "decision" || !matches!(tool["kind"].as_str(), Some("read" | "search" | "edit"))
        {
            return None;
        }
        (tool["name"].as_str()?, &tool["rawInput"])
    } else if title == "item/fileChange/requestApproval" && kind == "decision" {
        ("file_change", input)
    } else {
        (
            input["tool_name"].as_str()?,
            input.get("tool_input").unwrap_or(&input["input"]),
        )
    };
    let scoped = match name.to_ascii_lowercase().as_str() {
        "glob" | "find" => args.get("pattern").is_none_or(|value| {
            value.as_str().is_some_and(|pattern| {
                !pattern.starts_with(['/', '\\', '~'])
                    && !pattern.contains([':', '\\'])
                    && !pattern.split('/').any(|part| part == "..")
            })
        }),
        "grep" | "ls" | "list" | "list_directory" => true,
        "file_change" => args["changes"]
            .as_array()
            .is_some_and(|changes| !changes.is_empty()),
        "apply_patch" | "patch" => args.get("patchText").is_some() || args.get("patch").is_some(),
        "read" | "read_file" | "readfile" | "write" | "write_file" | "writefile" | "edit"
        | "edit_file" | "multiedit" | "notebookedit" => workspace::FILE_PATH_FIELDS
            .iter()
            .any(|field| args.get(field).is_some()),
        _ => false,
    };
    if !scoped
        || !args.is_object()
        || [input, args].iter().any(|value| {
            ["command", "CommandLine", "command_line"]
                .iter()
                .any(|key| value.get(key).is_some())
        })
        || !ordinary(PermissionMode::AutoEdit, Path::new(cwd), title, input)
    {
        return None;
    }
    allow_tool(kind, options, false)
}

pub(super) fn automatic(
    mode: PermissionMode,
    cwd: &str,
    kind: &str,
    title: &str,
    input: &Value,
    options: &[PermissionOption],
) -> Option<ApprovalDecision> {
    if mode == PermissionMode::FullAccess
        && kind == "elicitation"
        && title == "mcpServer/elicitation/request"
        && oint_cli::protocol::elicitation::is_permission(input)
        && oint_cli::protocol::elicitation::form(&input["requestedSchema"])
            .errors
            .is_empty()
    {
        return Some(ApprovalDecision::Allow);
    }
    if !matches!(kind, "permission" | "decision" | "permissions" | "tool")
        || !tool_request(kind, title, input)
    {
        return None;
    }
    if !matches!(mode, PermissionMode::FullAccess | PermissionMode::AutoEdit)
        && !ordinary(mode, Path::new(cwd), title, input)
    {
        return None;
    }
    allow_tool(kind, options, mode == PermissionMode::FullAccess)
}

fn allow_tool(
    kind: &str,
    options: &[PermissionOption],
    full_access: bool,
) -> Option<ApprovalDecision> {
    if kind != "decision" {
        return Some(ApprovalDecision::Allow);
    }
    let selected = options
        .iter()
        .find(|option| option.kind.as_deref() == Some("allow_once"))
        .or_else(|| {
            options
                .iter()
                .find(|option| full_access && option.kind.as_deref() == Some("allow_always"))
        })?;
    if selected.id.is_empty()
        || options
            .iter()
            .filter(|option| option.id == selected.id)
            .count()
            != 1
    {
        return None;
    }
    Some(ApprovalDecision::Select(selected.id.clone()))
}

fn tool_request(kind: &str, title: &str, input: &Value) -> bool {
    if kind == "permissions" {
        return title == "item/permissions/requestApproval" && input["permissions"].is_object();
    }
    if kind == "decision" {
        return input["toolCall"].is_object()
            || matches!(
                title,
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval"
            );
    }
    input["tool_name"].as_str().is_some_and(|name| {
        !name.is_empty() && !matches!(name, "AskUserQuestion" | "request_user_input")
    })
}

fn ordinary(mode: PermissionMode, root: &Path, title: &str, request: &Value) -> bool {
    let mut paths = Vec::new();
    let (name, kind, input) = if let Some(tool) = request.get("toolCall") {
        if let Some(locations) = tool.get("locations") {
            let Some(items) = locations.as_array() else {
                return false;
            };
            paths.extend(
                items
                    .iter()
                    .map(|item| item["path"].as_str().unwrap_or_default()),
            );
        }
        for item in tool["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["type"] == "diff")
        {
            if item["newText"].as_str().is_none_or(str::is_empty) {
                return false;
            }
            paths.push(item["path"].as_str().unwrap_or_default());
        }
        (
            tool["name"].as_str().unwrap_or_default(),
            tool["kind"].as_str().unwrap_or_default(),
            &tool["rawInput"],
        )
    } else if title == "item/fileChange/requestApproval" {
        if request["grantRoot"].is_string() {
            return false;
        }
        for change in request["changes"].as_array().into_iter().flatten() {
            let kind = &change["kind"];
            if !matches!(
                kind["type"].as_str().or(kind.as_str()),
                Some("add" | "update")
            ) || !kind["movePath"].is_null()
                || !change["movePath"].is_null()
            {
                return false;
            }
            paths.push(change["path"].as_str().unwrap_or_default());
        }
        ("", "edit", request)
    } else if title == "item/commandExecution/requestApproval" {
        if !request["networkApprovalContext"].is_null()
            || !request["additionalPermissions"].is_null()
        {
            return false;
        }
        ("shell", "execute", request)
    } else if let Some(name) = request["tool_name"].as_str() {
        (
            name,
            "",
            request.get("tool_input").unwrap_or(&request["input"]),
        )
    } else {
        return false;
    };
    let (name, input) = if matches!(
        name,
        "oint_tools" | "mcp__oint__oint_tools" | "oint__oint_tools"
    ) {
        match input["op"].as_str() {
            Some("list" | "describe")
                if input.as_object().is_some_and(|fields| {
                    fields
                        .keys()
                        .all(|key| matches!(key.as_str(), "op" | "tool" | "group" | "action"))
                }) =>
            {
                ("tool_search", input)
            }
            Some("call") => {
                let Some(target) = input["tool"].as_str() else {
                    return false;
                };
                if !input["input"].is_object()
                    || !input.as_object().is_some_and(|fields| {
                        fields
                            .keys()
                            .all(|key| matches!(key.as_str(), "op" | "tool" | "input"))
                    })
                    || !matches!(
                        oint_cli::bridge::tools::group_for(target),
                        Some("code" | "delegate" | "swarm" | "progress" | "skills")
                    )
                {
                    return false;
                }
                (target, &input["input"])
            }
            _ => return false,
        }
    } else {
        (name, input)
    };
    let name = name.to_ascii_lowercase();
    if matches!(kind, "delete" | "move")
        || request.get("cwd").is_some_and(|value| {
            !workspace::ordinary_path(root, value.as_str().unwrap_or_default())
        })
        || input["description"]
            .as_str()
            .is_some_and(|value| value.starts_with("network-access "))
        || !workspace::collect_paths(input, &mut paths)
    {
        return false;
    }
    let auto = mode == PermissionMode::AutoEdit;
    let command = ["command", "CommandLine", "command_line"]
        .into_iter()
        .find_map(|field| input.get(field));
    if let Some(command) = command {
        let Some(command) = command.as_str() else {
            return false;
        };
        if name == "apply_patch" {
            if !workspace::patch_paths(command, &mut paths) {
                return false;
            }
        } else {
            return auto
                && paths
                    .iter()
                    .all(|path| workspace::ordinary_path(root, path))
                && workspace::read_only_command(root, command);
        }
    }
    if paths.len() > 256
        || paths
            .iter()
            .any(|path| !workspace::ordinary_path(root, path))
    {
        return false;
    }
    match name.as_str() {
        "read"
        | "read_file"
        | "readfile"
        | "glob"
        | "grep"
        | "find"
        | "ls"
        | "list"
        | "list_directory"
        | "todowrite"
        | "todoread"
        | "update_plan"
        | "tool_search"
        | "oint_clock"
        | "oint_sleep"
        | "oint_checkpoint"
        | "oint_todo"
        | "oint_code_index"
        | "oint_delegate"
        | "oint_swarm"
        | "oint_board_post"
        | "oint_board_read"
        | "oint_skills"
        | "mcp__oint__oint_clock"
        | "mcp__oint__oint_sleep"
        | "mcp__oint__oint_checkpoint"
        | "mcp__oint__oint_todo"
        | "mcp__oint__oint_code_index"
        | "mcp__oint__oint_delegate"
        | "mcp__oint__oint_swarm"
        | "mcp__oint__oint_board_post"
        | "mcp__oint__oint_board_read"
        | "mcp__oint__oint_skills"
        | "oint__oint_clock"
        | "oint__oint_sleep"
        | "oint__oint_checkpoint"
        | "oint__oint_todo"
        | "oint__oint_code_index"
        | "oint__oint_delegate"
        | "oint__oint_swarm"
        | "oint__oint_board_post"
        | "oint__oint_board_read"
        | "oint__oint_skills" => true,
        _ if matches!(kind, "read" | "search") => true,
        _ if auto && !paths.is_empty() => {
            kind == "edit"
                || matches!(
                    name.as_str(),
                    "write"
                        | "write_file"
                        | "writefile"
                        | "edit"
                        | "edit_file"
                        | "multiedit"
                        | "notebookedit"
                        | "apply_patch"
                        | "patch"
                        | "file_change"
                )
        }
        _ => false,
    }
}
