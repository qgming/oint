use super::*;
use oint_cli::{Backend, launcher::Launcher};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Discovery {
    pub(super) path: Option<String>,
    pub(super) status: &'static str,
    pub(super) error: String,
}

impl Discovery {
    fn unavailable(error: &str) -> Self {
        Self {
            path: None,
            status: "unavailable",
            error: error.into(),
        }
    }
}

fn executable_names(id: &str) -> &'static [&'static str] {
    match id {
        "claude" => &["claude"],
        "codex" => &["codex"],
        "pi" => &["pi"],
        "antigravity" => &["agy"],
        "opencode" => &["opencode"],

        _ => &[],
    }
}

pub(super) fn metadata_is_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|metadata| metadata.is_file())
}

pub(super) fn candidate_paths(directory: &Path, id: &str) -> Vec<PathBuf> {
    executable_names(id)
        .iter()
        .flat_map(|name| {
            if cfg!(windows) {
                vec![
                    directory.join(format!("{name}.exe")),
                    directory.join(format!("{name}.cmd")),
                    directory.join(format!("{name}.ps1")),
                    directory.join(name),
                ]
            } else {
                vec![directory.join(name)]
            }
        })
        .collect()
}

pub(super) fn passive_discover_in(
    id: &str,
    configured: &str,
    path: Option<&std::ffi::OsStr>,
    is_file: impl Fn(&Path) -> bool,
) -> Discovery {
    if !configured.is_empty() {
        let target = PathBuf::from(configured);
        if !target.is_absolute() {
            return Discovery {
                path: None,
                status: "invalid",
                error: "configured path must be absolute".into(),
            };
        }
        return if is_file(&target) {
            Discovery {
                path: Some(target.to_string_lossy().into_owned()),
                status: "available",
                error: String::new(),
            }
        } else {
            Discovery {
                path: None,
                status: "invalid",
                error: "configured executable was not found as a file".into(),
            }
        };
    }

    let Some(path) = path else {
        return Discovery::unavailable("");
    };
    for directory in std::env::split_paths(path).filter(|entry| entry.is_absolute()) {
        for candidate in candidate_paths(&directory, id) {
            if is_file(&candidate) {
                return Discovery {
                    path: Some(candidate.to_string_lossy().into_owned()),
                    status: "available",
                    error: String::new(),
                };
            }
        }
    }
    Discovery::unavailable("")
}

pub(crate) fn resolve(entry: &BackendView) -> Result<Launcher, String> {
    let backend = match entry.id.as_str() {
        "claude" => Backend::Claude,
        "codex" => Backend::Codex,
        "pi" => Backend::Pi,
        "opencode" => Backend::OpenCode,
        "antigravity" => Backend::Antigravity,
        _ => return Err("不支持的 Agent CLI".into()),
    };
    let launcher = Launcher::resolve(backend, Path::new(&entry.executable_path))?;
    if entry.launch_mode == "magpie" {
        launcher.with_magpie(&entry.magpie_executable)
    } else {
        Ok(launcher)
    }
}

pub(super) fn select_session_backend(
    catalog: &AgentCatalog,
) -> Result<(oint_core::BackendId, String), String> {
    let available = |id: &str| {
        catalog
            .backends
            .iter()
            .find(|entry| entry.id == id && entry.enabled && entry.available)
    };
    let selected = available(&catalog.default_backend)
        .or_else(|| {
            oint_core::BackendId::NATIVE
                .into_iter()
                .find_map(|backend| available(backend.as_str()))
        })
        .ok_or("未找到可用的 Agent，请在设置中启用 CLI 并检查路径")?;
    Ok((
        oint_core::BackendId::parse(&selected.id).map_err(|error| error.to_string())?,
        String::new(),
    ))
}
