use crate::{
    dto::{BackendView, CommandCatalogView, ModelCatalogView},
    runtime::resolve_launcher,
};
#[cfg(test)]
use oint_cli::{launcher::Launcher, models::ModelCatalog};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CACHE_FILE: &str = "model-catalog-cache.json";
const CACHE_TTL_SECS: u64 = 12 * 60 * 60;
const CACHE_MAX_ENTRIES: usize = 32;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct CachedCatalogEntry {
    identity: String,
    updated_at: u64,
    catalog: ModelCatalogView,
}

#[derive(Default, Serialize, Deserialize)]
struct DiskCache {
    version: u32,
    entries: HashMap<String, CachedCatalogEntry>,
}

pub(crate) struct CatalogCache {
    path: PathBuf,
    entries: Mutex<HashMap<String, CachedCatalogEntry>>,
    probes: Mutex<HashMap<ProbeKey, Arc<Mutex<ProbeSnapshot>>>>,
    active_probes: Mutex<usize>,
    probe_available: Condvar,
    persistence: Mutex<()>,
}

#[derive(Clone, Debug)]
pub(crate) struct CliCatalogView {
    pub identity: String,
    pub models: Result<ModelCatalogView, String>,
    pub commands: Result<CommandCatalogView, String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ProbeKey {
    identity: String,
    root: PathBuf,
    selected: String,
}

type ProbeSnapshot = Option<(Instant, Result<CliCatalogView, String>)>;

struct ProbePermit<'cache>(&'cache CatalogCache);

impl Drop for ProbePermit<'_> {
    fn drop(&mut self) {
        let mut active = self
            .0
            .active_probes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *active -= 1;
        self.0.probe_available.notify_one();
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) fn backend_identity(entry: &BackendView) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}",
        entry.id,
        entry.executable_path,
        entry.configured_path,
        entry.launch_mode,
        entry.magpie_executable,
        executable_stamp(&entry.executable_path),
        executable_stamp(&entry.magpie_executable),
    )
}

fn executable_stamp(path: &str) -> String {
    fs::metadata(path)
        .ok()
        .map(|metadata| format!("{}:{:?}", metadata.len(), metadata.modified().ok()))
        .unwrap_or_default()
}

impl CatalogCache {
    pub(crate) fn open(home: &Path) -> Self {
        let path = home.join(CACHE_FILE);
        let entries = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<DiskCache>(&raw).ok())
            .filter(|disk| disk.version == 1)
            .map(|disk| disk.entries)
            .unwrap_or_default();
        Self {
            path,
            entries: Mutex::new(entries),
            probes: Mutex::new(HashMap::new()),
            active_probes: Mutex::new(0),
            probe_available: Condvar::new(),
            persistence: Mutex::new(()),
        }
    }

    pub(crate) fn load(
        &self,
        entry: &BackendView,
        root: &Path,
        selected: &str,
        force: bool,
    ) -> Result<CliCatalogView, String> {
        self.load_with(entry, root, selected, force, || {
            let launcher = resolve_launcher(entry)?;
            oint_cli::models::read_catalog(&launcher, root, selected).map(|catalog| {
                CliCatalogView {
                    identity: String::new(),
                    models: catalog.models.map(Into::into),
                    commands: catalog.commands.map(Into::into),
                }
            })
        })
    }

    fn load_with(
        &self,
        entry: &BackendView,
        root: &Path,
        selected: &str,
        force: bool,
        reader: impl FnOnce() -> Result<CliCatalogView, String>,
    ) -> Result<CliCatalogView, String> {
        let requested = Instant::now();
        let identity = backend_identity(entry);
        let path = root
            .to_str()
            .and_then(|path| path.strip_prefix(r"\\?\"))
            .filter(|path| Path::new(path).is_absolute());
        let key = ProbeKey {
            identity: identity.clone(),
            root: path
                .map(PathBuf::from)
                .unwrap_or_else(|| root.to_path_buf()),
            selected: selected.into(),
        };
        let slot = {
            let mut probes = self.probes.lock().map_err(|_| "CLI 目录缓存已失效")?;
            if !probes.contains_key(&key) && probes.len() >= CACHE_MAX_ENTRIES {
                let oldest = probes
                    .iter()
                    .filter(|(_, slot)| Arc::strong_count(slot) == 1)
                    .filter_map(|(key, slot)| {
                        slot.try_lock()
                            .ok()
                            .map(|snapshot| (key.clone(), snapshot.as_ref().map(|(time, _)| *time)))
                    })
                    .min_by_key(|(_, time)| *time)
                    .map(|(key, _)| key);
                if let Some(oldest) = oldest {
                    probes.remove(&oldest);
                } else {
                    return Err("CLI 目录正在读取，请稍后重试。".into());
                }
            }
            probes
                .entry(key)
                .or_insert_with(|| Arc::new(Mutex::new(None)))
                .clone()
        };
        let mut snapshot = slot.lock().map_err(|_| "CLI 目录请求已失效")?;
        if let Some((completed, result)) = snapshot.as_ref() {
            let ttl = Duration::from_secs(
                if result
                    .as_ref()
                    .is_ok_and(|catalog| catalog.models.is_ok() && catalog.commands.is_ok())
                {
                    300
                } else {
                    10
                },
            );
            if *completed >= requested || (!force && completed.elapsed() < ttl) {
                return result.clone();
            }
        }
        let _permit = self.acquire_probe();
        let mut result = reader();
        if backend_identity(entry) != identity {
            result = Err("CLI 配置已更新，请重新读取指令。".into());
        }
        if let Ok(catalog) = &mut result {
            catalog.identity.clone_from(&identity);
            if let Ok(models) = &catalog.models {
                self.put(&entry.id, identity, models);
            }
        }
        *snapshot = Some((Instant::now(), result.clone()));
        result
    }

    fn acquire_probe(&self) -> ProbePermit<'_> {
        let mut active = self
            .active_probes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        while *active >= 2 {
            active = self
                .probe_available
                .wait(active)
                .unwrap_or_else(|error| error.into_inner());
        }
        *active += 1;
        ProbePermit(self)
    }

    pub(crate) fn get(&self, entry: &BackendView) -> Option<ModelCatalogView> {
        let identity = backend_identity(entry);
        let guard = self.entries.lock().ok()?;
        let cached = guard.get(&entry.id)?;
        if cached.identity != identity || cached.catalog.models.is_empty() {
            return None;
        }
        Some(cached.catalog.clone())
    }

    pub(crate) fn is_fresh(&self, entry: &BackendView) -> bool {
        let identity = backend_identity(entry);
        let Ok(guard) = self.entries.lock() else {
            return false;
        };
        guard.get(&entry.id).is_some_and(|cached| {
            cached.identity == identity
                && !cached.catalog.models.is_empty()
                && now_secs().saturating_sub(cached.updated_at) < CACHE_TTL_SECS
        })
    }

    fn put(&self, backend: &str, identity: String, catalog: &ModelCatalogView) {
        if catalog.models.is_empty() {
            return;
        }
        let Ok(_persistence) = self.persistence.lock() else {
            return;
        };
        let snapshot = {
            let Ok(mut guard) = self.entries.lock() else {
                return;
            };
            guard.insert(
                backend.to_owned(),
                CachedCatalogEntry {
                    identity,
                    updated_at: now_secs(),
                    catalog: catalog.clone(),
                },
            );
            while guard.len() > CACHE_MAX_ENTRIES {
                let oldest = guard
                    .iter()
                    .min_by_key(|(_, item)| item.updated_at)
                    .map(|(k, _)| k.clone());
                if let Some(key) = oldest {
                    guard.remove(&key);
                } else {
                    break;
                }
            }
            DiskCache {
                version: 1,
                entries: guard.clone(),
            }
        };
        if let Ok(json) = serde_json::to_string(&snapshot) {
            let tmp = self.path.with_extension("json.tmp");
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.path);
            }
        }
    }

    pub(crate) fn populate(&self, backend: &mut BackendView) {
        if let Some(cached) = self.get(backend) {
            backend.models = cached.models;
            if backend.default_model.is_empty() {
                backend.default_model = cached.default_model;
            }
            if backend.default_reasoning_effort.is_empty() {
                backend.default_reasoning_effort = cached.default_reasoning_effort;
            }
        }
    }
}

#[cfg(test)]
fn read_with(
    entry: &BackendView,
    root: &Path,
    selected: &str,
    reader: impl FnOnce(&Launcher, &Path, &str) -> Result<ModelCatalog, String>,
) -> Result<ModelCatalogView, String> {
    let launcher = resolve_launcher(entry)?;
    reader(&launcher, root, selected).map(Into::into)
}

#[cfg(test)]
mod tests;
