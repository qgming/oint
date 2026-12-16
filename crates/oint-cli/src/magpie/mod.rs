use std::{
    env,
    path::{Path, PathBuf},
    time::Duration,
};

use crate::process;
use models::{Catalog, Revision};
use url::Url;

mod models;

pub fn find_executable(configured: &str) -> Result<PathBuf, String> {
    let configured = configured.trim();
    if !configured.is_empty() {
        let path = PathBuf::from(configured);
        if !path.is_absolute() || !path.is_file() {
            return Err("请指定 Magpie 可执行文件的有效绝对路径。".into());
        }
        if cfg!(windows)
            && !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err("请指定 Magpie 的 .exe 文件。".into());
        }
        return Ok(path);
    }
    let search = env::var_os("PATH").unwrap_or_default();
    let binary = if cfg!(windows) {
        "magpie.exe"
    } else {
        "magpie"
    };
    let installed = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join("AppData/Local"))
        })
        .map(|local| local.join("Programs/magpie/magpie.exe"));
    env::split_paths(&search)
        .map(|directory| directory.join(binary))
        .chain(installed)
        .find(|candidate| candidate.is_absolute() && candidate.is_file())
        .ok_or_else(|| "找不到 Magpie，请在 Antigravity 设置中指定路径。".into())
}

pub fn model_ids(configured: &str) -> Result<Vec<String>, String> {
    let executable = find_executable(configured)?;
    let cwd = executable.parent().ok_or("Magpie 安装目录无效")?;
    let config = Configuration::read(&executable, cwd, "")?;
    Ok(config.models)
}

pub(crate) struct Gateway {
    pub name: String,
    revision: Option<Revision>,
}

impl Gateway {
    pub fn is_current(&self) -> bool {
        self.revision.as_ref().is_some_and(Revision::is_current)
    }
}

pub(crate) struct Configuration {
    key: String,
    base: String,
    models: Vec<String>,
    pub args: Vec<String>,
    pub gateway: Gateway,
}

impl Configuration {
    pub fn read(executable: &Path, cwd: &Path, requested: &str) -> Result<Self, String> {
        let output = process::capture(
            executable,
            &["agy".into(), "env".into()],
            cwd,
            Duration::from_secs(12),
        )
        .map_err(|_| "无法读取 Magpie 配置，请检查路径、版本和网关运行状态。")?;
        Self::parse(&output, requested)
    }

    fn parse(output: &str, requested: &str) -> Result<Self, String> {
        let mut fields = std::collections::HashMap::new();
        for line in output.trim_start_matches('\u{feff}').lines() {
            let Some((name, value)) = line.split_once('=') else {
                continue;
            };
            if !matches!(
                name,
                "GEMINI_API_KEY" | "GOOGLE_GEMINI_BASE_URL" | "settings" | "model"
            ) {
                continue;
            }
            if value.chars().any(char::is_control) || fields.insert(name, value).is_some() {
                return Err("Magpie 返回了无效或重复的 Antigravity 配置字段。".into());
            }
        }
        let key = fields.remove("GEMINI_API_KEY").unwrap_or_default();
        let base = fields.remove("GOOGLE_GEMINI_BASE_URL").unwrap_or_default();
        if key.trim().is_empty() || base.trim().is_empty() {
            return Err("请在 Magpie 中连接 Antigravity CLI 并启用网关，然后重试。".into());
        }
        if !Url::parse(base)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some())
        {
            return Err("Magpie 返回的网关地址无效。".into());
        }
        let settings = fields.remove("settings").unwrap_or_default();
        let model = fields.remove("model").unwrap_or_default();
        let catalog = Catalog::read(settings, model)?;
        let selected = if requested.is_empty() {
            &catalog.ids[0]
        } else {
            catalog
                .ids
                .iter()
                .find(|id| *id == requested)
                .ok_or("所选模型已不在 Magpie 的模型列表中，请重新选择或跟随 Magpie。")?
        };
        let name = selected
            .strip_prefix("magpie/")
            .unwrap_or(selected)
            .to_owned();
        let mut args = Vec::new();
        if !settings.is_empty() {
            args.extend(["--settings".into(), settings.into()]);
        }
        let launch_model = if requested.is_empty() {
            model
        } else {
            requested
        };
        if !launch_model.is_empty() {
            args.extend(["--model".into(), launch_model.into()]);
        }
        Ok(Self {
            key: key.into(),
            base: base.into(),
            models: catalog.ids,
            args,
            gateway: Gateway {
                name,
                revision: catalog.revision,
            },
        })
    }

    pub fn environment(&self) -> [(&str, &str); 6] {
        [
            ("GEMINI_API_KEY", &self.key),
            ("GOOGLE_GEMINI_BASE_URL", &self.base),
            ("AGY_LLM_GATEWAY_URL", &self.base),
            ("AGY_LLM_GATEWAY_API_KEY", &self.key),
            ("AGY_LLM_GATEWAY_WIRE_PROTOCOL", "genai"),
            ("AGY_LLM_GATEWAY_MODELS", &self.gateway.name),
        ]
    }
}
