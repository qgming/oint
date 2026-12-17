use super::*;
use oint_cli::{Backend, models::ModelChoice};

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
    cache.put(&entry, &catalog);
    assert!(cache.is_fresh(&entry));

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
