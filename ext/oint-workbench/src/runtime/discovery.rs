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
        "omp" => &["omp"],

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
                if id == "omp" {
                    return vec![
                        directory.join(format!("{name}.exe")),
                        directory.join(format!("{name}.com")),
                    ];
                }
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

pub(super) fn extra_search_directories(id: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join("AppData").join("Local")));
    let roaming = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join("AppData").join("Roaming")));

    if cfg!(windows) {
        if let Some(roaming) = &roaming {
            dirs.push(roaming.join("npm"));
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            dirs.push(PathBuf::from(pf).join("nodejs"));
        }
        if let Some(home) = &home {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join(".cargo").join("bin"));
            dirs.push(home.join(".bun").join("bin"));
            dirs.push(home.join(".opencode").join("bin"));
            dirs.push(home.join("scoop").join("shims"));
            dirs.push(home.join(".volta").join("bin"));
        }
        if let Some(local) = &local {
            dirs.push(local.join("pnpm"));
            if id == "omp" {
                dirs.push(local.join("omp"));
            }
            if id == "antigravity" {
                dirs.push(local.join("agy").join("bin"));
                dirs.push(local.join("Programs").join("antigravity").join("bin"));
            }
            if id == "claude" {
                dirs.push(local.join("Programs").join("claude").join("bin"));
            }
            if id == "opencode" {
                dirs.push(local.join("Programs").join("opencode").join("bin"));
            }
        }
        if let Some(home) = &home
            && id == "antigravity"
        {
            dirs.push(home.join(".gemini").join("antigravity-cli").join("bin"));
        }
    } else if let Some(home) = &home {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
    }
    dirs
}

#[cfg(test)]
pub(super) fn passive_discover_in(
    id: &str,
    configured: &str,
    path: Option<&std::ffi::OsStr>,
    is_file: impl Fn(&Path) -> bool,
) -> Discovery {
    passive_discover_with_extras(id, configured, path, &[], is_file)
}

pub(super) fn passive_discover_with_extras(
    id: &str,
    configured: &str,
    path: Option<&std::ffi::OsStr>,
    extra_dirs: &[PathBuf],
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
        if !supported_entry_path(id, &target) {
            return Discovery {
                path: None,
                status: "invalid",
                error: "OMP on Windows requires a direct .exe or .com executable; command and PowerShell shims cannot be launched".into(),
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

    let path_dirs: Vec<PathBuf> = path
        .map(|value| {
            std::env::split_paths(value)
                .filter(|entry| entry.is_absolute())
                .collect()
        })
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    for directory in path_dirs.into_iter().chain(extra_dirs.iter().cloned()) {
        let key = directory.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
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

fn supported_entry_path(id: &str, path: &Path) -> bool {
    if id != "omp" || !cfg!(windows) {
        return true;
    }
    path.extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("exe") || extension.eq_ignore_ascii_case("com")
    })
}

pub(crate) fn resolve(entry: &BackendView) -> Result<Launcher, String> {
    let backend = match entry.id.as_str() {
        "claude" => Backend::Claude,
        "codex" => Backend::Codex,
        "pi" => Backend::Pi,
        "opencode" => Backend::OpenCode,
        "omp" => Backend::Omp,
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
