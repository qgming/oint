use crate::{Backend, commands::CommandCatalog, launcher::Launcher, magpie};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};
use transport::CatalogProcess;

mod acp;
mod transport;

#[derive(Default, Clone, Debug)]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
    pub description: String,
    pub aliases: Vec<String>,
    pub reasoning_efforts: Vec<String>,
    pub default_reasoning_effort: String,
}

#[derive(Default, Clone, Debug)]
pub struct ModelCatalog {
    pub models: Vec<ModelChoice>,
    pub default_model: String,
    pub default_reasoning_effort: String,
}

#[derive(Clone, Debug)]
pub struct CliCatalog {
    pub models: Result<ModelCatalog, String>,
    pub commands: Result<CommandCatalog, String>,
}

fn field(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

impl ModelChoice {
    fn new(id: String, label: String, description: String) -> Self {
        Self {
            label: if label.is_empty() { id.clone() } else { label },
            id,
            description,
            ..Self::default()
        }
    }
}

pub fn read(launcher: &Launcher, root: &Path, selected: &str) -> Result<ModelCatalog, String> {
    read_catalog(launcher, root, selected)?.models
}

pub fn read_catalog(
    launcher: &Launcher,
    root: &Path,
    selected: &str,
) -> Result<CliCatalog, String> {
    if let Some(executable) = launcher.magpie_executable() {
        let ids = magpie::model_ids(executable.to_str().ok_or("Magpie 路径无效。")?)?;
        return Ok(CliCatalog {
            models: Ok(ModelCatalog {
                default_model: ids.first().cloned().unwrap_or_default(),
                models: ids
                    .into_iter()
                    .map(|id| {
                        let label = id.trim_start_matches("magpie/").to_owned();
                        ModelChoice::new(id, label, "Magpie".into())
                    })
                    .collect(),
                ..ModelCatalog::default()
            }),
            commands: Ok(CommandCatalog {
                notice: "Magpie 模式未提供可枚举的 CLI 指令。".into(),
                ..CommandCatalog::default()
            }),
        });
    }
    let path = root.to_str().ok_or("项目路径无效。")?;
    let cwd = path
        .strip_prefix(r"\\?\")
        .filter(|path| Path::new(path).is_absolute())
        .unwrap_or(path);
    let (mut process, initialized) =
        CatalogProcess::initialize(launcher, Path::new(cwd), String::new())?;
    let command_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let commands = match launcher.backend {
        Backend::Claude => Ok(
            crate::commands::claude(&initialized).unwrap_or(CommandCatalog {
                notice: "此版本 Claude CLI 未公布指令目录，请升级 CLI 后重试。".into(),
                ..CommandCatalog::default()
            }),
        ),
        Backend::Codex => process
            .request_until(
                "skills/list",
                json!({"cwds":[cwd],"forceReload":true}),
                command_deadline,
            )
            .map(|value| crate::commands::codex(&value)),
        Backend::Pi => process
            .request_until("get_commands", json!({}), command_deadline)
            .map(|value| crate::commands::pi(&value)),
        Backend::Antigravity | Backend::OpenCode | Backend::Omp => Ok(CommandCatalog::default()),
    };
    let result = match launcher.backend {
        Backend::Claude => {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            let settings = process
                .request_until("get_settings", json!({}), deadline)
                .unwrap_or(Value::Null);
            Ok(claude(&initialized, &settings))
        }
        Backend::Codex => codex(&mut process, cwd),
        Backend::Pi => pi(&mut process, &initialized),
        Backend::Antigravity | Backend::OpenCode | Backend::Omp => {
            acp::read(&mut process, &initialized, cwd, selected)
        }
    };
    let commands = if matches!(
        launcher.backend,
        Backend::Antigravity | Backend::OpenCode | Backend::Omp
    ) {
        Ok(process.command_catalog().unwrap_or(CommandCatalog {
            notice: "此 CLI 尚未通过 ACP 公布可用指令。".into(),
            ..CommandCatalog::default()
        }))
    } else if launcher.backend == Backend::Claude {
        process.command_catalog().map(Ok).unwrap_or(commands)
    } else {
        commands
    };
    process.finish()?;
    Ok(CliCatalog {
        models: result.and_then(normalize),
        commands,
    })
}

fn normalize(mut catalog: ModelCatalog) -> Result<ModelCatalog, String> {
    let mut seen = HashSet::new();
    catalog.models.retain_mut(|model| {
        let mut efforts = HashSet::new();
        model.reasoning_efforts.retain(|value| {
            !value.is_empty()
                && value.len() <= 128
                && !value.starts_with('-')
                && !value.chars().any(char::is_control)
                && efforts.insert(value.clone())
        });
        !model.id.is_empty()
            && !model.id.starts_with('-')
            && model.id.len() <= 512
            && !model.id.chars().any(char::is_control)
            && seen.insert(model.id.clone())
    });
    if catalog.models.is_empty() {
        return Err("CLI 未返回可用模型，请检查提供商配置后重试。".into());
    }
    Ok(catalog)
}

fn claude(initialized: &Value, settings: &Value) -> ModelCatalog {
    let settings = settings
        .get("effective")
        .or_else(|| settings.get("settings"))
        .unwrap_or(settings);
    let mut catalog = ModelCatalog {
        default_model: settings["env"]["ANTHROPIC_MODEL"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                std::env::var("ANTHROPIC_MODEL")
                    .ok()
                    .filter(|value| !value.is_empty())
            })
            .unwrap_or_else(|| field(settings, "model")),
        default_reasoning_effort: settings["effortLevel"]
            .as_str()
            .unwrap_or_else(|| initialized["effortLevel"].as_str().unwrap_or_default())
            .to_owned(),
        ..ModelCatalog::default()
    };
    for model in items(&initialized["models"]) {
        let id = field(model, "value");
        let resolved = field(model, "resolvedModel");
        if id == "default" {
            if catalog.default_model.is_empty() {
                catalog.default_model = resolved;
            }
            continue;
        }
        let mut choice =
            ModelChoice::new(id, field(model, "displayName"), field(model, "description"));
        if !resolved.is_empty() {
            choice.aliases.push(resolved);
        }
        choice.reasoning_efforts = items(&model["supportedEffortLevels"])
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        choice.default_reasoning_effort = std::iter::once(&choice.id)
            .chain(choice.aliases.iter())
            .find_map(|id| settings["modelSettings"][id]["effortLevel"].as_str())
            .unwrap_or_default()
            .to_owned();
        catalog.models.push(choice);
    }
    catalog
}

fn codex(process: &mut CatalogProcess, cwd: &str) -> Result<ModelCatalog, String> {
    let mut catalog = ModelCatalog::default();
    let mut params = json!({"limit":100});
    let mut cursors = HashSet::new();
    loop {
        let page = process.request("model/list", params.clone())?;
        for model in items(&page["data"]) {
            let id = model["model"]
                .as_str()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| model["id"].as_str().unwrap_or_default())
                .to_owned();
            if model["isDefault"] == true {
                catalog.default_model.clone_from(&id);
            }
            let mut choice =
                ModelChoice::new(id, field(model, "displayName"), field(model, "description"));
            choice.reasoning_efforts = items(&model["supportedReasoningEfforts"])
                .map(|effort| field(effort, "reasoningEffort"))
                .collect();
            choice.default_reasoning_effort = field(model, "defaultReasoningEffort");
            catalog.models.push(choice);
        }
        let cursor = field(&page, "nextCursor");
        if cursor.is_empty() {
            break;
        }
        if !cursors.insert(cursor.clone()) || catalog.models.len() >= 10_000 || cursors.len() > 100
        {
            return Err("CLI 列表分页无效。".into());
        }
        params["cursor"] = json!(cursor);
    }
    if let Ok(response) = process.request("config/read", json!({"cwd":cwd,"includeLayers":false})) {
        let config = &response["config"];
        let model = field(config, "model");
        if !model.is_empty() {
            if !catalog.models.iter().any(|item| item.id == model) {
                catalog.models.push(ModelChoice::new(
                    model.clone(),
                    model.clone(),
                    String::new(),
                ));
            }
            catalog.default_model = model;
        }
        catalog.default_reasoning_effort = field(config, "model_reasoning_effort");
    }
    Ok(catalog)
}

fn pi_model(model: &Value) -> Option<ModelChoice> {
    let id = model["id"].as_str().filter(|name| !name.is_empty())?;
    let provider = model["provider"].as_str().filter(|name| !name.is_empty())?;
    let name = model["name"]
        .as_str()
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    let mut choice = ModelChoice::new(
        format!("{provider}/{id}"),
        format!("{name} · {provider}"),
        String::new(),
    );
    if model["reasoning"] == true {
        let mapping = &model["thinkingLevelMap"];
        choice.reasoning_efforts = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
            .into_iter()
            .filter(|level| match mapping.get(*level) {
                Some(value) => !value.is_null(),
                None => !matches!(*level, "xhigh" | "max"),
            })
            .map(str::to_owned)
            .collect();
    }
    Some(choice)
}

fn pi(process: &mut CatalogProcess, state: &Value) -> Result<ModelCatalog, String> {
    let available = process.request("get_available_models", json!({}))?;
    let selected = pi_model(&state["model"]);
    Ok(ModelCatalog {
        default_model: selected
            .as_ref()
            .map(|model| model.id.clone())
            .unwrap_or_default(),
        default_reasoning_effort: field(state, "thinkingLevel"),
        models: items(&available["models"])
            .filter_map(pi_model)
            .chain(selected)
            .collect(),
    })
}
