use super::*;
use std::sync::atomic::AtomicBool;

fn backend(id: &str, enabled: bool, available: bool) -> BackendView {
    BackendView {
        id: id.into(),
        label: id.into(),
        enabled,
        available,
        configured_path: String::new(),
        executable_path: String::new(),
        status: if available {
            "available"
        } else {
            "unavailable"
        }
        .into(),
        error: String::new(),
        default_model: "stale-configured".into(),
        default_reasoning_effort: String::new(),
        models: vec![],
        launch_mode: "direct".into(),
        magpie_executable: String::new(),
        detected_magpie_path: String::new(),
    }
}

fn query(backends: Vec<BackendView>) -> Query {
    Query {
        catalog: AgentCatalog {
            backends,
            default_backend: "codex".into(),
            default_permission_mode: "ask-for-approval".into(),
            execution_mode: "native".into(),
        },
        cwd: PathBuf::from(env!("CARGO_MANIFEST_DIR")),
        backend: "codex".into(),
        model: "selected".into(),
        permission: "full-access".into(),
    }
}

#[test]
fn catalog_only_probes_enabled_available_providers_and_returns_real_defaults() {
    let query = query(vec![
        backend("claude", false, true),
        backend("codex", true, true),
        backend("pi", true, false),
        backend("opencode", true, true),
    ]);
    let result = read_parallel(
        &query,
        &|entry, cwd, selected| {
            assert_eq!(cwd, query.cwd);
            if entry.id == "codex" {
                assert_eq!(selected, "selected");
                Ok(ModelCatalogView {
                    default_model: "live-model-default".into(),
                    default_reasoning_effort: "medium".into(),
                    models: vec![ModelView {
                        id: "live-model-default".into(),
                        label: "Live".into(),
                        description: String::new(),
                        aliases: vec!["live-alias".into()],
                        reasoning_efforts: vec!["low".into(), "high".into()],
                        default_reasoning_effort: "high".into(),
                    }],
                })
            } else {
                assert_eq!(entry.id, "opencode");
                assert_eq!(selected, "");
                Err("authentication unavailable".into())
            }
        },
        &|| false,
    );
    let actual: Value = serde_json::from_str(&result).unwrap();
    let backends = actual["backends"].as_array().unwrap();
    // Disabled (claude) and uninstalled/supported-only (pi) CLIs must not be returned.
    assert_eq!(backends.len(), 2);
    assert_eq!(backends[0]["id"], "codex");
    assert_eq!(backends[0]["available"], true);
    assert_eq!(backends[0]["defaultModel"], "live-model-default");
    assert_eq!(backends[0]["defaultReasoningEffort"], "medium");
    assert_eq!(
        backends[0]["models"][0]["reasoningEfforts"],
        json!(["low", "high"])
    );
    assert_eq!(backends[0]["models"][0]["aliases"], json!(["live-alias"]));
    assert_eq!(backends[1]["id"], "opencode");
    assert_eq!(backends[1]["optionsError"], "authentication unavailable");
    assert_eq!(backends[1]["models"], json!([]));
    assert_eq!(backends[1]["defaultModel"], "");
    assert_eq!(actual["workspaces"], json!(["shared", "worktree"]));
    assert_eq!(actual["freshContext"], true);
    assert_eq!(actual["defaultPermission"], "full-access");
}

#[test]
fn bounded_parallel_reads_never_exceed_three_and_preserve_backend_order() {
    let query = query(
        (0..12)
            .map(|index| backend(&format!("provider-{index}"), true, true))
            .collect(),
    );
    let active = AtomicUsize::new(0);
    let maximum = AtomicUsize::new(0);
    let calls = AtomicUsize::new(0);
    let result = read_parallel(
        &query,
        &|entry, _, _| {
            let count = active.fetch_add(1, Ordering::AcqRel) + 1;
            maximum.fetch_max(count, Ordering::AcqRel);
            thread::sleep(Duration::from_millis(3));
            calls.fetch_add(1, Ordering::AcqRel);
            active.fetch_sub(1, Ordering::AcqRel);
            Ok(ModelCatalogView {
                models: vec![],
                default_model: entry.id.clone(),
                default_reasoning_effort: String::new(),
            })
        },
        &|| false,
    );
    assert!(maximum.load(Ordering::Acquire) <= PARALLEL_READS);
    assert_eq!(active.load(Ordering::Acquire), 0);
    assert_eq!(calls.load(Ordering::Acquire), 12);
    let result: Value = serde_json::from_str(&result).unwrap();
    for (index, entry) in result["backends"].as_array().unwrap().iter().enumerate() {
        assert_eq!(entry["defaultModel"], format!("provider-{index}"));
    }
}

#[test]
fn individual_provider_panics_are_reported_without_losing_other_results() {
    let result = read_parallel(
        &query(vec![
            backend("bad", true, true),
            backend("good", true, true),
        ]),
        &|entry, _, _| {
            assert_ne!(entry.id, "bad");
            Ok(ModelCatalogView {
                models: vec![],
                default_model: "real".into(),
                default_reasoning_effort: String::new(),
            })
        },
        &|| false,
    );
    let result: Value = serde_json::from_str(&result).unwrap();
    assert!(
        result["backends"][0]["optionsError"]
            .as_str()
            .unwrap()
            .contains("中断")
    );
    assert_eq!(result["backends"][1]["defaultModel"], "real");
}

#[test]
fn cancelled_queries_never_start_cli_catalog_processes() {
    let result = read_parallel(
        &query(vec![backend("codex", true, true)]),
        &|_, _, _| panic!("cancelled query must not probe"),
        &|| true,
    );
    let result: Value = serde_json::from_str(&result).unwrap();
    assert_eq!(result["backends"][0]["models"], json!([]));
}

#[test]
fn asynchronous_requests_release_the_actor_and_enforce_global_capacity() {
    let release = Arc::new(AtomicBool::new(false));
    let worker_release = release.clone();
    let (entered_tx, entered_rx) = mpsc::channel();
    let mut first = start_with(query(vec![backend("codex", true, true)]), move |_, _, _| {
        entered_tx.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while !worker_release.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(1));
        }
        Ok(ModelCatalogView {
            models: vec![],
            default_model: "first".into(),
            default_reasoning_effort: String::new(),
        })
    })
    .unwrap();
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(matches!(
        first.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    let _second = Permit::acquire().unwrap();
    assert!(Permit::acquire().is_err());
    release.store(true, Ordering::Release);
    let result = first.blocking_recv().unwrap().unwrap();
    assert!(result.contains("first"));
}
