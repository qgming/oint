use super::*;
use oint_cli::{Backend, models::ModelChoice};
use std::sync::{
    Barrier,
    atomic::{AtomicUsize, Ordering},
};

fn backend() -> BackendView {
    BackendView {
        id: "codex".into(),
        label: "Codex".into(),
        enabled: true,
        available: true,
        configured_path: String::new(),
        executable_path: std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        status: "available".into(),
        error: String::new(),
        default_model: "saved-configured-model".into(),
        default_reasoning_effort: "saved-effort".into(),
        models: vec![],
        launch_mode: "direct".into(),
        magpie_executable: String::new(),
        detected_magpie_path: String::new(),
    }
}

#[test]
fn cli_default_is_not_replaced_by_the_workbench_configured_default() {
    let entry = backend();
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let actual = read_with(&entry, root, "selected-model", |launcher, cwd, selected| {
        assert_eq!(launcher.backend, Backend::Codex);
        assert_eq!(cwd, root);
        assert_eq!(selected, "selected-model");
        Ok(ModelCatalog {
            default_model: "model-default".into(),
            default_reasoning_effort: "medium".into(),
            models: vec![ModelChoice {
                id: "model-default".into(),
                label: "CLI model".into(),
                aliases: vec!["cli-alias".into()],
                reasoning_efforts: vec!["low".into(), "high".into()],
                default_reasoning_effort: "low".into(),
                ..ModelChoice::default()
            }],
        })
    })
    .unwrap();
    assert_eq!(actual.default_model, "model-default");
    assert_eq!(actual.default_reasoning_effort, "medium");
    assert_eq!(actual.models[0].aliases, ["cli-alias"]);
    assert_eq!(actual.models[0].reasoning_efforts, ["low", "high"]);
    assert_eq!(actual.models[0].default_reasoning_effort, "low");
}

#[test]
fn failed_queries_do_not_fall_back_to_configured_or_stale_models() {
    let entry = backend();
    let error = read_with(
        &entry,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        "",
        |_, _, _| Err("CLI unavailable".into()),
    )
    .unwrap_err();
    assert_eq!(error, "CLI unavailable");
}

#[test]
fn magpie_uses_the_same_launcher_for_ui_and_collaboration_catalogs() {
    let mut entry = backend();
    entry.id = "antigravity".into();
    entry.launch_mode = "magpie".into();
    entry.magpie_executable = entry.executable_path.clone();
    let actual = read_with(
        &entry,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        "magpie/selected",
        |launcher, _, selected| {
            assert_eq!(launcher.backend, Backend::Antigravity);
            assert_eq!(
                launcher.magpie_executable(),
                Some(Path::new(&entry.magpie_executable))
            );
            assert_eq!(selected, "magpie/selected");
            Ok(ModelCatalog {
                default_model: "magpie/native-default".into(),
                ..ModelCatalog::default()
            })
        },
    )
    .unwrap();
    assert_eq!(actual.default_model, "magpie/native-default");
}

#[test]
fn disk_catalog_cache_persists_and_populates_backends_immediately() {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir =
        std::env::temp_dir().join(format!("oint-catalog-cache-{}-{nonce}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let entry = backend();
    let catalog = ModelCatalogView {
        default_model: "gpt-5.3-codex".into(),
        default_reasoning_effort: "high".into(),
        models: vec![crate::dto::ModelView {
            id: "gpt-5.3-codex".into(),
            label: "GPT-5.3 Codex".into(),
            description: "Fast".into(),
            aliases: vec![],
            reasoning_efforts: vec!["low".into(), "medium".into(), "high".into()],
            default_reasoning_effort: "high".into(),
        }],
    };
    let cache = CatalogCache::open(&dir);
    cache.put(&entry.id, backend_identity(&entry), &catalog);
    assert!(cache.get(&entry).is_some());

    // Reopen from disk and confirm populate() hydrates BackendView instantly.
    let reopened = CatalogCache::open(&dir);
    let mut fresh = backend();
    fresh.default_model.clear();
    fresh.default_reasoning_effort.clear();
    reopened.populate(&mut fresh);
    assert_eq!(fresh.models.len(), 1);
    assert_eq!(fresh.models[0].id, "gpt-5.3-codex");
    assert_eq!(fresh.default_model, "gpt-5.3-codex");
    assert_eq!(fresh.default_reasoning_effort, "high");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn disk_catalog_cache_rejects_expired_defaults() {
    let cache = cache();
    let entry = backend();
    cache.put(
        &entry.id,
        backend_identity(&entry),
        &ModelCatalogView {
            default_model: "stale-model".into(),
            default_reasoning_effort: "stale-effort".into(),
            models: vec![crate::dto::ModelView {
                id: "stale-model".into(),
                label: "Stale model".into(),
                description: String::new(),
                aliases: vec![],
                reasoning_efforts: vec![],
                default_reasoning_effort: String::new(),
            }],
        },
    );
    cache
        .entries
        .lock()
        .unwrap()
        .get_mut(&entry.id)
        .unwrap()
        .updated_at -= CACHE_TTL_SECS;

    assert!(cache.get(&entry).is_none());
}

fn cache() -> CatalogCache {
    static NEXT_CACHE: AtomicUsize = AtomicUsize::new(0);
    CatalogCache::open(&std::env::temp_dir().join(format!(
        "oint-command-cache-test-{}-{}-{}",
        std::process::id(),
        now_secs(),
        NEXT_CACHE.fetch_add(1, Ordering::Relaxed)
    )))
}

fn probe_catalog() -> CliCatalogView {
    CliCatalogView {
        identity: String::new(),
        models: Ok(ModelCatalogView {
            models: vec![],
            default_model: "model".into(),
            default_reasoning_effort: String::new(),
        }),
        commands: Ok(CommandCatalogView {
            commands: vec![crate::dto::CommandView {
                name: "review".into(),
                description: "Review".into(),
                argument_hint: String::new(),
                insert_text: "/review".into(),
                source: "command".into(),
            }],
            supported: true,
            notice: String::new(),
        }),
    }
}

fn expire(cache: &CatalogCache, seconds: u64) {
    let slot = cache
        .probes
        .lock()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone();
    slot.lock().unwrap().as_mut().unwrap().0 -= Duration::from_secs(seconds);
}

#[test]
fn model_and_command_queries_share_the_same_cached_cli_probe() {
    let cache = cache();
    let entry = backend();
    let root = Path::new("project");
    let first = cache
        .load_with(&entry, root, "", false, || Ok(probe_catalog()))
        .unwrap();
    assert_eq!(first.identity, backend_identity(&entry));
    assert_eq!(first.models.unwrap().default_model, "model");
    let second = cache
        .load_with(&entry, root, "", false, || {
            panic!("cached probe must not spawn another CLI")
        })
        .unwrap();
    assert_eq!(second.commands.unwrap().commands[0].name, "review");
    expire(&cache, 301);
    let refreshed = cache
        .load_with(&entry, root, "", false, || {
            let mut next = probe_catalog();
            next.commands.as_mut().unwrap().commands.clear();
            Ok(next)
        })
        .unwrap();
    assert!(refreshed.commands.unwrap().commands.is_empty());
}

#[test]
fn same_source_concurrent_queries_are_singleflight() {
    let cache = Arc::new(cache());
    let entry = backend();
    let barrier = Arc::new(Barrier::new(8));
    let calls = Arc::new(AtomicUsize::new(0));
    std::thread::scope(|scope| {
        for _ in 0..8 {
            let cache = cache.clone();
            let entry = entry.clone();
            let barrier = barrier.clone();
            let calls = calls.clone();
            scope.spawn(move || {
                barrier.wait();
                let result = cache
                    .load_with(&entry, Path::new("project"), "", false, || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(20));
                        Ok(probe_catalog())
                    })
                    .unwrap();
                assert!(result.commands.unwrap().supported);
            });
        }
    });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn different_cli_queries_never_run_more_than_two_probe_processes() {
    let cache = Arc::new(cache());
    let entry = backend();
    let barrier = Arc::new(Barrier::new(8));
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    std::thread::scope(|scope| {
        for index in 0..8 {
            let cache = cache.clone();
            let entry = entry.clone();
            let barrier = barrier.clone();
            let active = active.clone();
            let peak = peak.clone();
            scope.spawn(move || {
                barrier.wait();
                cache
                    .load_with(
                        &entry,
                        Path::new("project"),
                        &index.to_string(),
                        false,
                        || {
                            let count = active.fetch_add(1, Ordering::SeqCst) + 1;
                            peak.fetch_max(count, Ordering::SeqCst);
                            std::thread::sleep(Duration::from_millis(20));
                            active.fetch_sub(1, Ordering::SeqCst);
                            Ok(probe_catalog())
                        },
                    )
                    .unwrap();
            });
        }
    });
    assert!(peak.load(Ordering::SeqCst) <= 2);
    assert_eq!(active.load(Ordering::SeqCst), 0);
    assert_eq!(*cache.active_probes.lock().unwrap(), 0);
}

#[test]
fn probe_cache_isolates_project_model_and_backend_configuration() {
    let cache = cache();
    let entry = backend();
    let mut calls = 0;
    for (root, selected, backend) in [
        ("project", "", entry.clone()),
        ("other-project", "", entry.clone()),
        ("project", "other-model", entry.clone()),
        ("project", "", {
            let mut other = entry.clone();
            other.configured_path = "changed".into();
            other
        }),
    ] {
        cache
            .load_with(&backend, Path::new(root), selected, false, || {
                calls += 1;
                Ok(probe_catalog())
            })
            .unwrap();
    }
    assert_eq!(calls, 4);
    assert_eq!(cache.probes.lock().unwrap().len(), 4);
}

#[test]
fn failed_refreshes_remove_stale_commands_and_retry_after_the_short_ttl() {
    let cache = cache();
    let entry = backend();
    let root = Path::new("project");
    cache
        .load_with(&entry, root, "", false, || Ok(probe_catalog()))
        .unwrap();
    assert_eq!(
        cache
            .load_with(&entry, root, "", true, || Err("CLI unavailable".into()))
            .unwrap_err(),
        "CLI unavailable"
    );
    assert_eq!(
        cache
            .load_with(&entry, root, "", false, || panic!("negative cache"))
            .unwrap_err(),
        "CLI unavailable"
    );
    expire(&cache, 11);
    assert!(
        cache
            .load_with(&entry, root, "", false, || Ok(probe_catalog()))
            .unwrap()
            .commands
            .is_ok()
    );
}

#[test]
fn forced_capability_refresh_reads_current_defaults_even_when_the_probe_cache_is_fresh() {
    let cache = cache();
    let mut entry = backend();
    entry.id = "opencode".into();
    let root = Path::new("project");
    cache
        .load_with(&entry, root, "", false, || {
            let mut catalog = probe_catalog();
            catalog.models.as_mut().unwrap().default_model = "group/freegpt".into();
            Ok(catalog)
        })
        .unwrap();
    let fresh = cache
        .load_with(&entry, root, "", true, || {
            let mut catalog = probe_catalog();
            catalog.models.as_mut().unwrap().default_model = "provider/actual".into();
            Ok(catalog)
        })
        .unwrap();
    assert_eq!(fresh.models.unwrap().default_model, "provider/actual");
    let cached = cache
        .load_with(&entry, root, "", false, || {
            panic!("ordinary queries still reuse the fresh initialization result")
        })
        .unwrap();
    assert_eq!(cached.models.unwrap().default_model, "provider/actual");
}

#[test]
fn forced_refresh_does_not_reuse_a_probe_that_was_already_in_flight() {
    let cache = Arc::new(cache());
    let entry = backend();
    let root = PathBuf::from("project");
    let (entered_sender, entered_receiver) = std::sync::mpsc::channel();
    let (release_sender, release_receiver) = std::sync::mpsc::channel();

    let first_cache = cache.clone();
    let first_entry = entry.clone();
    let first_root = root.clone();
    let first = std::thread::spawn(move || {
        first_cache
            .load_with(&first_entry, &first_root, "", false, || {
                entered_sender.send(()).unwrap();
                release_receiver.recv().unwrap();
                let mut catalog = probe_catalog();
                catalog.models.as_mut().unwrap().default_model = "group/freegpt".into();
                Ok(catalog)
            })
            .unwrap()
    });
    entered_receiver
        .recv_timeout(Duration::from_secs(1))
        .unwrap();

    let refresh_cache = cache.clone();
    let refresh_entry = entry.clone();
    let refresh_root = root.clone();
    let refresh = std::thread::spawn(move || {
        refresh_cache
            .load_with(&refresh_entry, &refresh_root, "", true, || {
                let mut catalog = probe_catalog();
                catalog.models.as_mut().unwrap().default_model = "provider/actual".into();
                Ok(catalog)
            })
            .unwrap()
    });
    std::thread::sleep(Duration::from_millis(10));
    release_sender.send(()).unwrap();
    first.join().unwrap();
    let refreshed = refresh.join().unwrap();
    assert_eq!(refreshed.models.unwrap().default_model, "provider/actual");
}

#[test]
fn model_failures_do_not_hide_successful_commands_and_use_a_short_retry_ttl() {
    let cache = cache();
    let entry = backend();
    let root = Path::new("project");
    let first = cache
        .load_with(&entry, root, "", false, || {
            let mut catalog = probe_catalog();
            catalog.models = Err("No models".into());
            Ok(catalog)
        })
        .unwrap();
    assert!(first.models.is_err());
    assert_eq!(first.commands.unwrap().commands[0].name, "review");
    expire(&cache, 11);
    assert!(
        cache
            .load_with(&entry, root, "", false, || Ok(probe_catalog()))
            .unwrap()
            .models
            .is_ok()
    );
}

#[test]
fn probe_cache_evicts_completed_entries_at_its_capacity() {
    let cache = cache();
    let entry = backend();
    for index in 0..CACHE_MAX_ENTRIES + 1 {
        cache
            .load_with(
                &entry,
                Path::new("project"),
                &index.to_string(),
                false,
                || Ok(probe_catalog()),
            )
            .unwrap();
    }
    let probes = cache.probes.lock().unwrap();
    assert_eq!(probes.len(), CACHE_MAX_ENTRIES);
    assert!(!probes.keys().any(|key| key.selected == "0"));
}

#[test]
fn replacing_a_cli_during_a_probe_cannot_stamp_old_results_as_the_new_version() {
    let cache = cache();
    let directory = cache.path.parent().unwrap();
    fs::create_dir_all(directory).unwrap();
    let executable = directory.join("cli.exe");
    fs::write(&executable, b"old-cli").unwrap();
    let mut entry = backend();
    entry.executable_path = executable.to_string_lossy().into_owned();
    let initial = backend_identity(&entry);
    let result = cache.load_with(&entry, directory, "", false, || {
        fs::write(&executable, b"new-cli-version").unwrap();
        Ok(probe_catalog())
    });
    assert!(result.unwrap_err().contains("CLI 配置已更新"));
    assert!(cache.get(&entry).is_none());
    assert_ne!(initial, backend_identity(&entry));
    let fresh = cache
        .load_with(&entry, directory, "", false, || Ok(probe_catalog()))
        .unwrap();
    assert_eq!(fresh.identity, backend_identity(&entry));
    fs::remove_dir_all(directory).unwrap();
}
