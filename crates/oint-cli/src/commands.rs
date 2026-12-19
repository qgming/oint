use crate::Backend;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_COMMANDS: usize = 512;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CommandChoice {
    pub name: String,
    pub description: String,
    pub argument_hint: String,
    pub insert_text: String,
    pub source: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CommandCatalog {
    pub commands: Vec<CommandChoice>,
    pub supported: bool,
    pub notice: String,
}

fn text(value: &Value, key: &str, limit: usize) -> String {
    value[key]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_control() || *character == '\n')
        .take(limit)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn name(value: &Value) -> Option<String> {
    let raw = value.as_str().or_else(|| value["name"].as_str())?;
    let name = raw.strip_prefix('/').unwrap_or(raw);
    if name.is_empty()
        || name.len() > 128
        || !name.chars().all(|character| {
            character.is_alphanumeric() || matches!(character, '-' | '_' | ':' | '.')
        })
    {
        return None;
    }
    Some(name.to_owned())
}

fn choices(values: &Value, backend: Backend) -> CommandCatalog {
    let mut seen = HashSet::new();
    let commands = values
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|value| {
            let name = name(value)?;
            if !seen.insert(name.clone()) {
                return None;
            }
            let source = if backend == Backend::Pi {
                text(value, "source", 32)
            } else if value["builtin"] == true {
                "builtin".into()
            } else {
                "command".into()
            };
            let argument_hint = value
                .pointer("/input/hint")
                .and_then(Value::as_str)
                .map(|hint| hint.chars().take(256).collect())
                .unwrap_or_else(|| text(value, "argumentHint", 256));
            Some(CommandChoice {
                insert_text: format!("/{name}"),
                name,
                description: text(value, "description", 1024),
                argument_hint,
                source,
            })
        })
        .take(MAX_COMMANDS)
        .collect();
    CommandCatalog {
        commands,
        supported: values.is_array(),
        notice: String::new(),
    }
}

pub fn claude(value: &Value) -> Option<CommandCatalog> {
    value
        .get("commands")
        .or_else(|| value.get("slash_commands"))
        .filter(|commands| commands.is_array())
        .map(|commands| choices(commands, Backend::Claude))
}

pub(crate) fn claude_update(
    value: &Value,
    previous: Option<&CommandCatalog>,
) -> Option<CommandCatalog> {
    let mut catalog = claude(value)?;
    if value.get("commands").is_none()
        && let Some(previous) = previous
    {
        let saved: HashMap<_, _> = previous
            .commands
            .iter()
            .map(|command| (command.name.as_str(), command))
            .collect();
        for command in &mut catalog.commands {
            if let Some(previous) = saved.get(command.name.as_str()) {
                *command = (*previous).clone();
            }
        }
    }
    Some(catalog)
}

pub fn pi(value: &Value) -> CommandCatalog {
    let mut catalog = choices(&value["commands"], Backend::Pi);
    catalog.notice = "仅列出 Pi RPC 可执行的扩展、提示模板与技能，不包含终端专用命令。".into();
    catalog
}

pub fn acp(value: &Value) -> Option<CommandCatalog> {
    (value["sessionUpdate"] == "available_commands_update")
        .then(|| choices(&value["availableCommands"], Backend::OpenCode))
}

pub fn codex(value: &Value) -> CommandCatalog {
    let mut seen = HashSet::new();
    let mut ambiguous = HashSet::new();
    let mut commands = Vec::new();
    for skill in value["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
        .filter(|skill| skill["enabled"] != false)
    {
        let Some(name) = name(skill) else {
            continue;
        };
        if seen.contains(&name) {
            ambiguous.insert(name);
            continue;
        }
        if commands.len() >= MAX_COMMANDS {
            continue;
        }
        seen.insert(name.clone());
        let description = text(&skill["interface"], "shortDescription", 1024);
        commands.push(CommandChoice {
            insert_text: format!("${name}"),
            name,
            description: if description.is_empty() {
                text(skill, "description", 1024)
            } else {
                description
            },
            argument_hint: String::new(),
            source: "skill".into(),
        });
    }
    commands.retain(|command| !ambiguous.contains(&command.name));
    let mut notice =
        "Codex 通过 $技能名调用；仅终端可用的 / 指令不在 app-server 中执行。".to_owned();
    if !ambiguous.is_empty() {
        notice.push_str(" 同名技能未列出，以免调用错误的技能。");
    }
    if value["data"].as_array().is_some_and(|entries| {
        entries.iter().any(|entry| {
            entry["errors"]
                .as_array()
                .is_some_and(|errors| !errors.is_empty())
        })
    }) {
        notice.push_str(" 部分技能加载失败，修复 SKILL.md 后刷新。");
    }
    CommandCatalog {
        commands,
        supported: value["data"].is_array(),
        notice,
    }
}

#[cfg(test)]
mod tests;
