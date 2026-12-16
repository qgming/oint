use serde_json::Value;
use std::{
    collections::HashSet,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(PartialEq)]
pub(super) struct Revision {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
}

impl Revision {
    fn read(path: &Path) -> Option<Self> {
        let metadata = path.metadata().ok()?;
        Some(Self {
            path: path.into(),
            size: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }

    pub fn is_current(&self) -> bool {
        Self::read(&self.path).as_ref() == Some(self)
    }
}

pub(super) struct Catalog {
    pub ids: Vec<String>,
    pub revision: Option<Revision>,
}

fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 505
        && !name.starts_with('-')
        && !name
            .chars()
            .any(|ch| ch == ',' || ch.is_whitespace() || ch.is_control())
}

fn read_settings(path: &Path) -> Result<Value, String> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    const FAILURE: &str = "无法读取 Magpie 的 Antigravity 模型列表，请在 Magpie 中重新同步。";
    let mut source = String::new();
    let file = File::open(path).map_err(|_| FAILURE)?;
    file.take(LIMIT + 1)
        .read_to_string(&mut source)
        .map_err(|_| FAILURE)?;
    if source.len() > LIMIT as usize {
        return Err(FAILURE.into());
    }
    serde_json::from_str(source.trim_start_matches('\u{feff}')).map_err(|_| FAILURE.into())
}

impl Catalog {
    pub fn read(settings: &str, model: &str) -> Result<Self, String> {
        let (revision, config) = if settings.is_empty() {
            (None, Value::Null)
        } else {
            let path = Path::new(settings);
            if !path.is_absolute() || !path.is_file() {
                return Err("Magpie 返回的配置文件路径无效。".into());
            }
            (Revision::read(path), read_settings(path)?)
        };
        let model = if model.is_empty() {
            config["model"].as_str().unwrap_or_default()
        } else {
            model
        };
        let custom = &config["customModelsConfig"]["customModels"];
        let name = custom[model]["modelName"]
            .as_str()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| model.strip_prefix("magpie/").unwrap_or(model));
        if !valid(model) || !valid(name) {
            return Err("请在 Magpie 中为 Antigravity CLI 选择有效模型并重新检测。".into());
        }
        let mut ids = vec![format!("magpie/{name}")];
        let mut seen = HashSet::from([name]);
        if let Some(entries) = custom.as_object() {
            for (id, entry) in entries {
                if id.starts_with("magpie/")
                    && let Some(value) = entry["modelName"].as_str()
                    && valid(value)
                    && seen.insert(value)
                {
                    ids.push(format!("magpie/{value}"));
                }
            }
        }
        Ok(Self { ids, revision })
    }
}
