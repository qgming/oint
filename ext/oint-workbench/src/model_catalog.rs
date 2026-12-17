use crate::{
    dto::{BackendView, ModelCatalogView},
    runtime::resolve_launcher,
};
use oint_cli::{launcher::Launcher, models::ModelCatalog};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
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
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) fn backend_identity(entry: &BackendView) -> String {
    format!(
        "{}|{}|{}|{}|{}",
        entry.id,
        entry.executable_path,
        entry.configured_path,
        entry.launch_mode,
        entry.magpie_executable
    )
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
        }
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

    pub(crate) fn put(&self, entry: &BackendView, catalog: &ModelCatalogView) {
        if catalog.models.is_empty() {
            return;
        }
        let identity = backend_identity(entry);
        let snapshot = {
            let Ok(mut guard) = self.entries.lock() else {
                return;
            };
            guard.insert(
                entry.id.clone(),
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

pub(crate) fn read(
    entry: &BackendView,
    root: &Path,
    selected: &str,
) -> Result<ModelCatalogView, String> {
    read_with(entry, root, selected, oint_cli::models::read)
}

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
