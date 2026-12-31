use super::*;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        // Windows clock readings can repeat across parallel tests. Never let
        // two fixtures share a store just because their timestamps match.
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "oint-workbench-runtime-test-{}-{suffix}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&path).expect("create temporary test directory");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn code_index_reconciles_offline_edits_then_watches_saves_and_deletions() {
    let temp = TempDir::new();
    let home = temp.path.join("home");
    let root = temp.path.join("project");
    fs::create_dir(&root).unwrap();
    let store = Workbench::open(&home).unwrap();
    let id = store
        .add_project(root.to_str().unwrap(), "watched")
        .unwrap()
        .id;
    let db = oint_index::project_db_path(&home, &id).unwrap();
    let src = root.join("entry.rs");
    fs::write(&src, "fn old() {}").unwrap();
    let config = oint_index::ProjectIndexConfig::default();
    oint_index::index_project_sync(&root, &db, &config, false, &AtomicBool::new(false)).unwrap();
    fs::write(&src, "fn offline() {}").unwrap();

    let wake = Arc::new(ActorWake::default());
    let mut index = code_index::CodeIndexRuntime::new(home.clone(), wake.clone());
    let wait_for_sync = |index: &mut code_index::CodeIndexRuntime| {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            index.pump(&store);
            if !index.has_active_jobs()
                && oint_index::count_stale_files(&root, &db, &config).unwrap() == 0
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "background sync did not complete"
            );
            wake.wait(Duration::from_millis(100));
        }
    };
    wait_for_sync(&mut index);
    let symbol = || {
        oint_index::query_outline(&db, "entry.rs").unwrap().symbols[0]
            .name
            .clone()
    };
    assert_eq!(symbol(), "offline");
    let other = root.join("other.rs");
    fs::write(&other, "fn added() {}").unwrap();
    fs::write(&src, "fn in_progress() {}").unwrap();
    fs::write(&src, "fn saved() {}").unwrap();
    wait_for_sync(&mut index);
    assert_eq!(symbol(), "saved");
    assert_eq!(oint_index::read_summary(&db).unwrap().total_files, 2);
    fs::remove_file(&other).unwrap();
    wait_for_sync(&mut index);
    assert_eq!(oint_index::read_summary(&db).unwrap().total_files, 1);

    // Clearing must invalidate a queued notification and any late tool writer.
    let access = index.access(&id).unwrap();
    fs::write(&src, "fn queued() {}").unwrap();
    index.pump(&store);
    assert!(!index.clear(&store, &id).unwrap().indexed);
    assert!(
        code_index::execute_agent_tool(
            &root,
            &access,
            &config,
            serde_json::json!({"action":"reindex"}),
            6000
        )
        .is_err()
    );
    index.pump(&store);
    assert!(!index.has_active_jobs());
    assert!(!db.exists());

    // A tool's initial build should subscribe without ever mounting the sidebar.
    let access = index.access(&id).unwrap();
    code_index::execute_agent_tool(
        &root,
        &access,
        &config,
        serde_json::json!({"action":"overview"}),
        6000,
    )
    .unwrap();
    assert!(index.pump(&store));
    wait_for_sync(&mut index);
    fs::write(&src, "fn after_tool() {}").unwrap();
    wait_for_sync(&mut index);
    assert_eq!(symbol(), "after_tool");
    index.cancel_all();
    store
        .set_project_index_config(&id, true, false, &[], config.max_file_bytes)
        .unwrap();
    fs::write(&src, "fn manual_only() {}").unwrap();
    let mut reopened = code_index::CodeIndexRuntime::new(home, wake.clone());
    reopened.pump(&store);
    assert!(!reopened.has_active_jobs());
    assert_eq!(symbol(), "after_tool");
    reopened.start(&store, &id, false).unwrap();
    wait_for_sync(&mut reopened);
    assert_eq!(symbol(), "manual_only");
}

#[test]
fn parallel_fixtures_use_distinct_temporary_directories() {
    let barrier = Arc::new(std::sync::Barrier::new(16));
    let workers: Vec<_> = (0..16)
        .map(|_| {
            let barrier = barrier.clone();
            thread::spawn(move || {
                barrier.wait();
                TempDir::new()
            })
        })
        .collect();
    // Keep every directory alive while checking so cleanup cannot hide aliasing.
    let directories: Vec<_> = workers
        .into_iter()
        .map(|worker| worker.join().expect("temporary directory worker"))
        .collect();
    let paths: std::collections::HashSet<_> = directories
        .iter()
        .map(|directory| &directory.path)
        .collect();
    assert_eq!(paths.len(), directories.len());
}

struct FixtureCase {
    actor: Actor,
    session_id: String,
    temp: TempDir,
}

fn fixture_path() -> PathBuf {
    if let Some(value) = std::env::var_os("OINT_FIXTURE") {
        let path = PathBuf::from(value);
        assert!(
            path.is_file(),
            "OINT_FIXTURE must point to an existing fixture executable: {}",
            path.display()
        );
        return path;
    }

    let name = if cfg!(windows) {
        "oint-fixture.exe"
    } else {
        "oint-fixture"
    };
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/debug")
        .join(name);
    assert!(
        path.is_file(),
        "fixture executable not found at {}; build it with `cargo build -p oint-cli --bin oint-fixture` or set OINT_FIXTURE",
        path.display()
    );
    path.canonicalize().unwrap_or(path)
}

fn allow() -> ApprovalAnswer {
    ApprovalAnswer {
        choice: "allow".into(),
        answers: vec![],
        form_answers: vec![],
    }
}

pub(super) fn make_actor(store: Workbench, fixture: PathBuf) -> Actor {
    let groups = collaboration::GroupStore::load(&store).expect("load collaboration state");
    let runtime_id = format!(
        "test-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos()
    );
    let (changes, _subscription) = watch::channel(ChangeStamp {
        runtime_id: runtime_id.clone(),
        sequence: 1,
        workspace_sequence: 1,
        catalog_sequence: 1,
        index_sequence: 1,
        global_sequence: 1,
        preference_sequence: 1,
        session_change_overflow_sequence: 1,
        session_content_overflow_sequence: 1,
        project_board_overflow_sequence: 1,
        session_sequences: vec![],
        session_content_sequences: vec![],
        project_board_sequences: vec![],
    });
    let skills = crate::runtime::skills::SkillLibrary::open(store.data_dir()).unwrap();
    let wake = Arc::new(crate::runtime::ActorWake::default());
    Actor {
        store,
        fixture: Some(fixture),
        connections: HashMap::new(),
        attachment_starts: HashMap::new(),
        last: HashMap::new(),
        failures: HashMap::new(),
        catalog: None,
        native_defaults: HashMap::new(),
        model_cache: Arc::new(crate::model_catalog::CatalogCache::open(
            &std::env::temp_dir().join("oint-test-cache-unused"),
        )),
        error: None,
        changes,
        runtime_id,
        groups,
        skills,
        code_index: crate::runtime::code_index::CodeIndexRuntime::new(
            std::env::temp_dir().join("oint-test-code-index-unused"),
            wake.clone(),
        ),
        wake,
        user_home: crate::runtime::user_home_directory().unwrap(),
        native_tools: Vec::new(),
        process_stops: Arc::new(Mutex::new(Vec::new())),
        dirty_sequences: HashMap::new(),
        dirty_revision: 0,
        telemetry: HashMap::new(),
    }
}

fn setup() -> FixtureCase {
    let temp = TempDir::new();
    let project_path = temp.path.join("project");
    let home = temp.path.join("home");
    fs::create_dir_all(&project_path).expect("create project directory");
    let actor = make_actor(
        Workbench::open(&home).expect("open test workbench"),
        fixture_path(),
    );
    let project = actor
        .add_project(project_path.to_str().expect("project path is UTF-8"))
        .expect("add fixture project");
    let session = actor
        .store
        .create_session(&project.id, "fixture", "Local fixture")
        .expect("create fixture session");
    FixtureCase {
        actor,
        session_id: session.id,
        temp,
    }
}

fn pump_until(actor: &mut Actor, ready: impl Fn(&Actor) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(4);
    while !ready(actor) {
        assert!(
            Instant::now() < deadline,
            "fixture did not reach expected state; error={:?}, last={:?}",
            actor.error,
            actor.last
        );
        actor.pump();
        thread::sleep(Duration::from_millis(5));
    }
}

fn handle<T>(actor: &mut Actor, make: impl FnOnce(Reply<T>) -> Command) -> Result<T, String> {
    let (reply, mut response) = oneshot::channel();
    actor.handle(make(reply));
    response.try_recv().expect("actor must synchronously reply")
}

#[test]
fn workspace_and_catalog_stamps_ignore_unrelated_preference_changes() {
    let mut case = setup();
    let initial = case.actor.changes.borrow().clone();
    handle(&mut case.actor, |reply| Command::SetPreference {
        key: "sidebarOpen".into(),
        value: "false".into(),
        reply,
    })
    .unwrap();
    let preference = case.actor.changes.borrow().clone();
    assert_eq!(preference.sequence, initial.sequence + 1);
    assert_eq!(preference.workspace_sequence, initial.workspace_sequence);
    assert_eq!(preference.catalog_sequence, initial.catalog_sequence);
    assert_eq!(
        preference.preference_sequence,
        initial.preference_sequence + 1
    );
    let catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let backend = catalog.backends[0].id.clone();
    let identity = crate::model_catalog::backend_identity(&catalog.backends[0]);
    case.actor.catalog = Some(catalog);
    case.actor.handle(Command::ApplyModelCatalog {
        backend,
        identity,
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "test-model".into(),
            default_reasoning_effort: "high".into(),
        },
    });
    let catalog = case.actor.changes.borrow().clone();
    assert_eq!(catalog.sequence, preference.sequence + 1);
    assert_eq!(catalog.workspace_sequence, preference.workspace_sequence);
    assert_eq!(catalog.catalog_sequence, preference.catalog_sequence + 1);
    handle(&mut case.actor, |reply| Command::RenameSession {
        session: case.session_id.clone(),
        title: "Updated".into(),
        reply,
    })
    .unwrap();
    let workspace = case.actor.changes.borrow().clone();
    assert_eq!(workspace.workspace_sequence, catalog.workspace_sequence + 1);
    assert_eq!(workspace.catalog_sequence, catalog.catalog_sequence);
}

#[test]
fn session_change_stamps_accumulate_and_fall_back_when_the_bounded_history_is_evicted() {
    let case = setup();
    let initial = case.actor.changes.borrow().clone();
    case.actor.session_changed("first");
    case.actor.session_changed("second");
    case.actor.session_changed("first");
    let scoped = case.actor.changes.borrow().clone();
    assert_eq!(scoped.workspace_sequence, initial.workspace_sequence + 3);
    assert_eq!(scoped.global_sequence, initial.global_sequence);
    assert_eq!(scoped.catalog_sequence, initial.catalog_sequence);
    assert_eq!(scoped.session_sequences.len(), 2);
    assert_eq!(scoped.session_sequences[0].session_id, "second");
    assert_eq!(scoped.session_sequences[1].session_id, "first");
    assert_eq!(
        scoped.session_sequences[1].sequence,
        scoped.workspace_sequence
    );
    for index in 0..255 {
        case.actor.session_changed(&format!("session-{index}"));
    }
    let evicted = case.actor.changes.borrow().clone();
    assert_eq!(evicted.session_sequences.len(), 256);
    assert_eq!(
        evicted.session_change_overflow_sequence,
        initial.session_change_overflow_sequence + 1
    );
    assert_eq!(evicted.global_sequence, initial.global_sequence);
    assert!(
        !evicted
            .session_sequences
            .iter()
            .any(|entry| entry.session_id == "second")
    );
    case.actor.changed();
    assert_eq!(
        case.actor.changes.borrow().global_sequence,
        evicted.global_sequence + 1
    );
}

#[test]
fn streaming_content_advances_only_the_session_content_stamp() {
    let case = setup();
    let initial = case.actor.changes.borrow().clone();

    case.actor.session_content_changed(&case.session_id);

    let changed = case.actor.changes.borrow().clone();
    assert_eq!(changed.sequence, initial.sequence + 1);
    assert_eq!(changed.workspace_sequence, initial.workspace_sequence);
    assert_eq!(changed.global_sequence, initial.global_sequence);
    assert_eq!(
        changed.session_sequences.len(),
        initial.session_sequences.len()
    );
    assert_eq!(changed.session_content_sequences.len(), 1);
    assert_eq!(
        changed.session_content_sequences[0].session_id,
        case.session_id
    );
    assert_eq!(
        changed.session_content_sequences[0].sequence,
        changed.sequence
    );
}

#[test]
fn streaming_content_history_overflow_does_not_change_workspace_or_session_structure() {
    let case = setup();
    let initial = case.actor.changes.borrow().clone();

    for index in 0..257 {
        case.actor
            .session_content_changed(&format!("stream-session-{index}"));
    }

    let evicted = case.actor.changes.borrow().clone();
    assert_eq!(evicted.session_content_sequences.len(), 256);
    assert_eq!(
        evicted.session_content_overflow_sequence,
        initial.session_content_overflow_sequence + 1
    );
    assert_eq!(evicted.workspace_sequence, initial.workspace_sequence);
    assert_eq!(evicted.global_sequence, initial.global_sequence);
    assert_eq!(
        evicted.session_change_overflow_sequence,
        initial.session_change_overflow_sequence
    );
    assert!(
        !evicted
            .session_content_sequences
            .iter()
            .any(|entry| entry.session_id == "stream-session-0")
    );
}

#[test]
fn project_board_changes_advance_only_the_matching_project_stamp() {
    let case = setup();
    let initial = case.actor.changes.borrow().clone();

    case.actor.project_board_changed("project-one");

    let changed = case.actor.changes.borrow().clone();
    assert_eq!(changed.sequence, initial.sequence + 1);
    assert_eq!(changed.workspace_sequence, initial.workspace_sequence);
    assert_eq!(changed.global_sequence, initial.global_sequence);
    assert_eq!(changed.project_board_sequences.len(), 1);
    assert_eq!(changed.project_board_sequences[0].project_id, "project-one");
    assert_eq!(
        changed.project_board_sequences[0].sequence,
        changed.sequence
    );

    for index in 0..256 {
        case.actor
            .project_board_changed(&format!("project-{index}"));
    }
    let evicted = case.actor.changes.borrow().clone();
    assert_eq!(evicted.project_board_sequences.len(), 256);
    assert_eq!(
        evicted.project_board_overflow_sequence,
        initial.project_board_overflow_sequence + 1
    );
    assert_eq!(evicted.global_sequence, initial.global_sequence);
}

#[test]
fn collaboration_session_changes_keep_a_global_fallback_for_related_views() {
    let mut case = setup();
    case.actor
        .groups
        .commit(
            &case.actor.store,
            collaboration::Group {
                root: case.session_id.clone(),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    let initial = case.actor.changes.borrow().clone();
    case.actor.session_changed(&case.session_id);
    let changed = case.actor.changes.borrow().clone();
    assert_eq!(changed.global_sequence, initial.global_sequence + 1);
    assert_eq!(changed.workspace_sequence, initial.workspace_sequence + 1);
}

#[test]
fn fresh_model_probes_replace_previously_cached_defaults() {
    let mut case = setup();
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let entry = &mut catalog.backends[0];
    entry.default_model = "stale-default".into();
    entry.default_reasoning_effort = "high".into();
    let backend = entry.id.clone();
    let identity = crate::model_catalog::backend_identity(entry);
    case.actor.catalog = Some(catalog);
    case.actor.handle(Command::ApplyModelCatalog {
        backend,
        identity,
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "fresh-default".into(),
            default_reasoning_effort: "low".into(),
        },
    });
    let entry = &case.actor.catalog.as_ref().unwrap().backends[0];
    assert_eq!(entry.default_model, "fresh-default");
    assert_eq!(entry.default_reasoning_effort, "low");
}

#[test]
fn native_defaults_survive_late_probes_and_merge_only_observed_fields() {
    let mut case = setup();
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let backend = catalog.backends[0].id.clone();
    let identity = crate::model_catalog::backend_identity(&catalog.backends[0]);
    case.actor.catalog = Some(catalog.clone());
    case.actor
        .remember_native_defaults(&backend, &identity, Some("live-default".into()), None);
    case.actor.handle(Command::ApplyModelCatalog {
        backend: backend.clone(),
        identity: identity.clone(),
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "stale-probe".into(),
            default_reasoning_effort: "low".into(),
        },
    });
    let entry = &case.actor.catalog.as_ref().unwrap().backends[0];
    assert_eq!(entry.default_model, "live-default");
    assert_eq!(entry.default_reasoning_effort, "low");
    case.actor
        .remember_native_defaults(&backend, &identity, None, Some("high".into()));
    case.actor.handle(Command::ApplyModelCatalog {
        backend: backend.clone(),
        identity,
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "another-probe".into(),
            default_reasoning_effort: "medium".into(),
        },
    });
    let entry = &case.actor.catalog.as_ref().unwrap().backends[0];
    assert_eq!(entry.default_model, "live-default");
    assert_eq!(entry.default_reasoning_effort, "high");
    catalog.backends[0].configured_path = "different-cli".into();
    let identity = crate::model_catalog::backend_identity(&catalog.backends[0]);
    case.actor.catalog = Some(catalog);
    case.actor.handle(Command::ApplyModelCatalog {
        backend,
        identity,
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "replacement-default".into(),
            default_reasoning_effort: "low".into(),
        },
    });
    let entry = &case.actor.catalog.as_ref().unwrap().backends[0];
    assert_eq!(entry.default_model, "replacement-default");
    assert_eq!(entry.default_reasoning_effort, "low");
}

#[test]
fn native_defaults_survive_discovery_without_leaking_to_replaced_clis() {
    let mut case = setup();
    let original = case.temp.path.join("original-agent.exe");
    let replacement = case.temp.path.join("replacement-agent.exe");
    fs::write(&original, b"fake CLI for passive discovery only").unwrap();
    fs::write(
        &replacement,
        b"different fake CLI for passive discovery only",
    )
    .unwrap();
    case.actor
        .store
        .configure_backend(
            "codex",
            true,
            original.to_str().unwrap(),
            "configured-default",
        )
        .unwrap();
    case.actor.refresh_catalog().unwrap();
    let identity = crate::model_catalog::backend_identity(
        case.actor
            .catalog
            .as_ref()
            .unwrap()
            .backends
            .iter()
            .find(|entry| entry.id == "codex")
            .unwrap(),
    );
    case.actor.remember_native_defaults(
        "codex",
        &identity,
        Some("native-default".into()),
        Some("high".into()),
    );
    let refreshed = case.actor.refresh_catalog().unwrap();
    let entry = refreshed
        .backends
        .iter()
        .find(|entry| entry.id == "codex")
        .unwrap();
    assert_eq!(entry.default_model, "native-default");
    assert_eq!(entry.default_reasoning_effort, "high");
    case.actor
        .store
        .configure_backend(
            "codex",
            true,
            replacement.to_str().unwrap(),
            "replacement-default",
        )
        .unwrap();
    let refreshed = case.actor.refresh_catalog().unwrap();
    let entry = refreshed
        .backends
        .iter()
        .find(|entry| entry.id == "codex")
        .unwrap();
    assert_eq!(entry.default_model, "replacement-default");
    assert!(entry.default_reasoning_effort.is_empty());
    assert!(case.actor.connections.is_empty());
}

#[test]
fn startup_diagnostics_preserve_extension_failure_not_just_the_hint() {
    let diagnostic = "\nError: Failed to load extension rtk.ts: spawn UNKNOWN\nHint: Start without extensions using pi -ne\n";
    let detail = execution::startup_diagnostic(diagnostic);
    assert!(detail.starts_with("Error: Failed to load extension"));
    assert!(detail.contains("spawn UNKNOWN"));
    assert!(detail.contains("Hint:"));
    assert!(execution::startup_diagnostic(&"a".repeat(5000)).len() <= 2048);
}

#[test]
fn stale_model_probes_do_not_override_updated_cli_configuration() {
    let mut case = setup();
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let backend = catalog.backends[0].id.clone();
    let identity = crate::model_catalog::backend_identity(&catalog.backends[0]);
    catalog.backends[0].configured_path = "updated-cli".into();
    case.actor.catalog = Some(catalog);
    let before = case.actor.changes.borrow().clone();
    case.actor.handle(Command::ApplyModelCatalog {
        backend,
        identity,
        catalog: ModelCatalogView {
            models: vec![],
            default_model: "old-default".into(),
            default_reasoning_effort: String::new(),
        },
    });
    assert_eq!(case.actor.changes.borrow().sequence, before.sequence);
    assert!(
        case.actor.catalog.as_ref().unwrap().backends[0]
            .default_model
            .is_empty()
    );
}

#[test]
fn command_catalog_events_do_not_write_messages_or_change_workspace_activity() {
    let mut case = setup();
    case.actor
        .submit_text(
            &case.session_id,
            "catalog-test",
            "Keep running",
            connection::Dispatch {
                slow: true,
                ..connection::Dispatch::default()
            },
        )
        .unwrap();
    let before = case.actor.changes.borrow().clone();
    let page = case.actor.page(&case.session_id, None).unwrap();
    let catalog = oint_cli::commands::CommandCatalog {
        commands: vec![oint_cli::commands::CommandChoice {
            name: "review".into(),
            insert_text: "/review".into(),
            ..oint_cli::commands::CommandChoice::default()
        }],
        supported: true,
        notice: String::new(),
    };
    case.actor
        .events(
            &case.session_id,
            vec![oint_cli::NativeEvent::CommandsChanged { catalog }],
        )
        .unwrap();
    let after = case.actor.changes.borrow().clone();
    assert_eq!(after.workspace_sequence, before.workspace_sequence);
    assert_eq!(after.catalog_sequence, before.catalog_sequence + 1);
    let current = case.actor.page(&case.session_id, None).unwrap();
    assert_eq!(current.items.len(), page.items.len());
    assert_eq!(current.active_turn_id, page.active_turn_id);
    let connection = case.actor.connections.get_mut(&case.session_id).unwrap();
    assert_eq!(
        connection.commands.as_ref().unwrap().commands[0].name,
        "review"
    );
    connection.turn = None;
    case.actor
        .events(
            &case.session_id,
            vec![oint_cli::NativeEvent::CommandsChanged {
                catalog: oint_cli::commands::CommandCatalog::default(),
            }],
        )
        .unwrap();
    assert_eq!(
        case.actor.changes.borrow().workspace_sequence,
        before.workspace_sequence
    );
}

#[test]
fn command_context_uses_the_requested_session_project_and_cli_without_spawning() {
    let mut case = setup();
    case.actor
        .store
        .configure_session(
            &case.session_id,
            "codex",
            "selected-model",
            "ask-for-approval",
        )
        .unwrap();
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let backend = catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "codex")
        .unwrap();
    backend.available = true;
    backend.enabled = true;
    backend.executable_path = fixture_path().to_string_lossy().into_owned();
    case.actor.catalog = Some(catalog);
    let before = case.actor.changes.borrow().sequence;
    let context = handle(&mut case.actor, |reply| Command::SessionCommandContext {
        session: case.session_id.clone(),
        reply,
    })
    .unwrap();
    assert_eq!(context.backend.id, "codex");
    assert_eq!(context.model, "selected-model");
    assert_eq!(
        context.root,
        case.temp.path.join("project").canonicalize().unwrap()
    );
    assert!(context.live.is_none());
    assert!(case.actor.connections.is_empty());
    assert_eq!(case.actor.changes.borrow().sequence, before);
    assert!(
        handle(&mut case.actor, |reply| Command::SessionCommandContext {
            session: "deleted-session".into(),
            reply
        })
        .is_err()
    );
}

#[test]
fn standalone_sessions_use_system_user_home_for_command_context_and_startup() {
    let mut case = setup();
    let session = case
        .actor
        .store
        .create_session("", "codex", "新会话")
        .unwrap();
    assert!(session.project_id.is_empty());
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let backend = catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "codex")
        .unwrap();
    backend.available = true;
    backend.enabled = true;
    backend.executable_path = fixture_path().to_string_lossy().into_owned();
    case.actor.catalog = Some(catalog);
    let expected_home = crate::runtime::user_home_directory().unwrap();
    let context = case.actor.session_command_context(&session.id).unwrap();
    assert_eq!(context.root, expected_home);
    assert!(case.actor.connections.is_empty());
    case.actor
        .store
        .configure_session(&session.id, "fixture", "", "ask-for-approval")
        .unwrap();
    let configuration = case
        .actor
        .store
        .start_turn(&session.id, "standalone-root", "hello")
        .unwrap()
        .configuration;
    let connection = case.actor.connection(&session.id, &configuration).unwrap();
    assert_eq!(
        PathBuf::from(&connection.cwd).canonicalize().unwrap(),
        expected_home
    );
    #[cfg(windows)]
    assert!(!connection.cwd.starts_with(r"\\?\"));
    assert!(
        case.actor
            .overview()
            .unwrap()
            .projects
            .iter()
            .all(|project| project.id != session.project_id)
    );
}

#[test]
fn project_root_command_returns_only_the_requested_path_and_rejects_deleted_projects() {
    let mut case = setup();
    let project = case.actor.overview().unwrap().projects[0].clone();
    let initial = case.actor.changes.borrow().sequence;
    let path = handle(&mut case.actor, |reply| Command::ProjectRoot {
        project: project.id.clone(),
        reply,
    })
    .unwrap();
    assert_eq!(path, PathBuf::from(&project.path));
    assert_eq!(case.actor.changes.borrow().sequence, initial);
    handle(&mut case.actor, |reply| Command::RemoveProject {
        project: project.id.clone(),
        reply,
    })
    .unwrap();
    let error = handle(&mut case.actor, |reply| Command::ProjectRoot {
        project: project.id.clone(),
        reply,
    })
    .unwrap_err();
    assert_eq!(error, "项目不存在");
}

#[test]
fn passive_path_discovery_ignores_relative_and_empty_entries() {
    let temp = TempDir::new();
    let absolute = temp.path.join("tools with spaces");
    let path = std::env::join_paths([
        Path::new(""),
        Path::new("relative"),
        Path::new("."),
        &absolute,
    ])
    .unwrap();
    let inspected = std::cell::RefCell::new(Vec::new());
    let result = passive_discover_in("claude", "", Some(&path), |candidate| {
        inspected.borrow_mut().push(candidate.to_path_buf());
        false
    });
    assert_eq!(result.status, "unavailable");
    assert_eq!(*inspected.borrow(), candidate_paths(&absolute, "claude"));
    assert!(
        inspected
            .borrow()
            .iter()
            .all(|candidate| candidate.is_absolute())
    );
    let missing = passive_discover_in("claude", "", None, |_| panic!("no PATH must not probe CWD"));
    assert_eq!(missing.status, "unavailable");
    let relative = passive_discover_in("claude", "relative/claude", Some(&path), |_| {
        panic!("relative custom paths must not inspect the filesystem")
    });
    assert_eq!(relative.status, "invalid");
}

#[test]
fn passive_discovery_accepts_metadata_only_paths_and_never_falls_through_custom_path() {
    let temp = TempDir::new();
    let tools = temp.path.join("tools with spaces");
    fs::create_dir(&tools).unwrap();
    let path = std::env::join_paths([&tools]).unwrap();
    for backend in oint_core::BackendId::NATIVE {
        // Invalid executable bytes still count as found: no launch, content read,
        // --version, model, authentication or permission check is implied.
        for candidate in candidate_paths(&tools, backend.as_str()) {
            fs::write(&candidate, b"metadata only; this is not an executable").unwrap();
            let found = passive_discover_in(backend.as_str(), "", Some(&path), metadata_is_file);
            assert_eq!(found.status, "available");
            assert_eq!(found.path.as_deref(), candidate.to_str());
            assert!(found.error.is_empty());
            fs::remove_file(candidate).unwrap();
        }
    }
    let custom = tools.join("custom wrapper.cmd");
    fs::write(&custom, b"not a CLI; never execute this file").unwrap();
    let found = passive_discover_in(
        "codex",
        custom.to_str().unwrap(),
        Some(&path),
        |candidate| {
            assert_eq!(candidate, custom);
            metadata_is_file(candidate)
        },
    );
    assert_eq!(found.path.as_deref(), custom.to_str());
    assert_eq!(found.status, "available");
    let missing = tools.join("missing.exe");
    let invalid = passive_discover_in(
        "codex",
        missing.to_str().unwrap(),
        Some(&path),
        |candidate| {
            assert_eq!(
                candidate, missing,
                "explicit custom paths never fall back to PATH"
            );
            metadata_is_file(candidate)
        },
    );
    assert_eq!(invalid.status, "invalid");
    assert!(invalid.path.is_none());
    assert!(!invalid.error.is_empty());
    let directory = passive_discover_in("codex", tools.to_str().unwrap(), None, metadata_is_file);
    assert_eq!(directory.status, "invalid");
}

#[test]
fn omp_is_discovered_as_its_own_native_backend() {
    let temp = TempDir::new();
    let tools = temp.path.join("bin");
    fs::create_dir(&tools).unwrap();
    let path = std::env::join_paths([&tools]).unwrap();
    let mut executable = None;
    let mut found_path = None;
    if let Some(candidate) = candidate_paths(&tools, "omp").into_iter().next() {
        fs::write(&candidate, b"test shim").unwrap();
        let found = passive_discover_in("omp", "", Some(&path), metadata_is_file);
        assert_eq!(found.path.as_deref(), candidate.to_str());
        assert_eq!(found.status, "available");
        found_path = found.path;
        executable = Some(candidate);
    }
    let entry = BackendView {
        id: "omp".into(),
        label: "Oh My Pi".into(),
        available: true,
        configured_path: String::new(),
        executable_path: executable.unwrap().to_string_lossy().into_owned(),
        status: "available".into(),
        error: String::new(),
        default_model: String::new(),
        default_reasoning_effort: String::new(),
        models: Vec::new(),
        launch_mode: "direct".into(),
        magpie_executable: String::new(),
        detected_magpie_path: String::new(),
        enabled: true,
    };
    let launcher = resolve(&entry).unwrap();
    assert_eq!(launcher.backend, oint_cli::Backend::Omp);
    assert_eq!(launcher.executable, PathBuf::from(found_path.unwrap()));
}

#[test]
fn omp_windows_discovery_uses_install_fallback_and_rejects_script_shims() {
    if !cfg!(windows) {
        return;
    }
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    if let Some(local_app_data) = local_app_data {
        assert!(extra_search_directories("omp").contains(&local_app_data.join("omp")));
    }

    let temp = TempDir::new();
    let stale_path = temp.path.join("stale-path");
    let local_app_data = temp.path.join("LocalAppData");
    let installed = local_app_data.join("omp");
    fs::create_dir_all(&stale_path).unwrap();
    fs::create_dir_all(&installed).unwrap();
    let executable = installed.join("omp.exe");
    fs::write(&executable, b"test executable").unwrap();
    let path = std::env::join_paths([&stale_path]).unwrap();
    let found = passive_discover_with_extras(
        "omp",
        "",
        Some(&path),
        std::slice::from_ref(&installed),
        metadata_is_file,
    );
    assert_eq!(found.status, "available");
    assert_eq!(found.path.as_deref(), executable.to_str());
    assert_eq!(
        candidate_paths(&installed, "omp"),
        vec![executable.clone(), installed.join("omp.com")]
    );

    for extension in ["cmd", "ps1"] {
        let shim = temp.path.join(format!("omp.{extension}"));
        fs::write(&shim, b"test shim").unwrap();
        let rejected = passive_discover_in("omp", shim.to_str().unwrap(), None, |_| {
            panic!("OMP script shims must be rejected before filesystem probing")
        });
        assert_eq!(rejected.status, "invalid");
        assert!(rejected.path.is_none());
    }
}

#[test]
fn session_backend_selection_requires_enabled_found_and_uses_canonical_fallback_order() {
    let temp = TempDir::new();
    let store = Workbench::open(&temp.path).unwrap();
    let mut catalog: AgentCatalog = store.agent_settings().unwrap().into();
    for backend in &mut catalog.backends {
        backend.available = true;
        backend.default_model = format!("{}-model", backend.id);
    }
    catalog.backends.reverse();
    catalog.default_backend = "opencode".into();
    assert_eq!(
        select_session_backend(&catalog).unwrap(),
        (oint_core::BackendId::OpenCode, String::new())
    );
    let selected = catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "opencode")
        .unwrap();
    selected.launch_mode = "magpie".into();
    assert_eq!(
        select_session_backend(&catalog).unwrap(),
        (oint_core::BackendId::OpenCode, String::new())
    );
    catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "opencode")
        .unwrap()
        .available = false;
    assert_eq!(
        select_session_backend(&catalog).unwrap().0,
        oint_core::BackendId::Claude
    );
    catalog.default_backend = "codex".into();
    catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "codex")
        .unwrap()
        .available = false;
    assert_eq!(
        select_session_backend(&catalog).unwrap().0,
        oint_core::BackendId::Claude
    );
    catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "codex")
        .unwrap()
        .available = true;
    catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "opencode")
        .unwrap()
        .available = true;
    catalog.default_backend = "unavailable-preference".into();
    for candidate in oint_core::BackendId::NATIVE {
        assert_eq!(
            select_session_backend(&catalog).unwrap(),
            (candidate, String::new())
        );
        catalog
            .backends
            .iter_mut()
            .find(|backend| backend.id == candidate.as_str())
            .unwrap()
            .enabled = false;
    }
    assert!(select_session_backend(&catalog).is_err());
    for backend in &mut catalog.backends {
        backend.enabled = true;
        backend.available = true;
    }
    catalog
        .backends
        .iter_mut()
        .find(|backend| backend.id == "opencode")
        .unwrap()
        .enabled = false;
    assert_eq!(
        select_session_backend(&catalog).unwrap().0,
        oint_core::BackendId::Claude
    );
    catalog.default_backend = "fixture".into();
    assert_eq!(
        select_session_backend(&catalog).unwrap(),
        (oint_core::BackendId::Claude, String::new())
    );
}

#[test]
fn native_configuration_persists_and_invalid_launcher_does_not_dispatch() {
    let mut case = setup();
    let project = case.actor.overview().unwrap().projects[0].id.clone();
    let custom = case.temp.path.join("configured native.exe");
    fs::write(&custom, b"not an executable; native execution is forbidden").unwrap();
    let catalog = handle(&mut case.actor, |reply| Command::ConfigureBackend {
        backend: "codex".into(),
        enabled: true,
        path: custom.to_str().unwrap().into(),
        model: "selected-model".into(),
        launch_mode: "direct".into(),
        magpie_executable: String::new(),
        reply,
    })
    .unwrap();
    let codex = catalog
        .backends
        .iter()
        .find(|backend| backend.id == "codex")
        .unwrap();
    assert_eq!(codex.status, "available");
    assert!(codex.available);
    assert_eq!(codex.executable_path, custom.to_str().unwrap());
    assert_eq!(catalog.execution_mode, "native");
    assert!(
        case.actor.connections.is_empty(),
        "discovery must not spawn any CLI"
    );
    fs::remove_file(&custom).unwrap();
    let cached = handle(&mut case.actor, |reply| Command::AgentCatalog {
        refresh: false,
        reply,
    })
    .unwrap();
    assert!(
        cached
            .backends
            .iter()
            .find(|backend| backend.id == "codex")
            .unwrap()
            .available
    );
    let refreshed = handle(&mut case.actor, |reply| Command::AgentCatalog {
        refresh: true,
        reply,
    })
    .unwrap();
    let codex = refreshed
        .backends
        .iter()
        .find(|backend| backend.id == "codex")
        .unwrap();
    assert!(!codex.available);
    assert_eq!(codex.status, "invalid");
    fs::write(&custom, b"still not executable").unwrap();
    handle(&mut case.actor, |reply| Command::SetDefaults {
        backend: "codex".into(),
        permission_mode: "full-access".into(),
        reply,
    })
    .unwrap();
    let session = handle(&mut case.actor, |reply| Command::NewSession {
        project,
        reply,
    })
    .unwrap();
    assert_eq!(session.backend, "codex");
    assert_eq!(session.model, "");
    assert_eq!(session.permission_mode, "full-access");
    assert_eq!(session.execution_mode, "native");
    assert!(case.actor.connections.is_empty());

    let attachment = case
        .actor
        .store
        .store_attachment("photo.png", "image/png", &[1, 2, 3])
        .unwrap();
    let attachment_error = handle(&mut case.actor, |reply| Command::Start {
        session: session.id.clone(),
        command: "native-attachment-selection".into(),
        text: String::new(),
        attachments: vec![attachment],
        reply,
    })
    .unwrap_err();
    assert!(
        attachment_error.contains("Codex")
            || attachment_error.contains("探测")
            || attachment_error.contains("启动")
            || attachment_error.contains("路径")
    );
    assert!(case.actor.connections.is_empty());
    assert!(
        case.actor
            .store
            .read_messages(&session.id, None, 10)
            .unwrap()
            .items
            .is_empty()
    );

    let error = case
        .actor
        .start(&session.id, "native-selection", "hello", true, false)
        .unwrap_err();
    assert!(
        error.contains("Codex")
            || error.contains("探测")
            || error.contains("启动")
            || error.contains("版本")
    );
    assert!(case.actor.connections.is_empty());
    let changed = handle(&mut case.actor, |reply| Command::ConfigureSession {
        session: session.id.clone(),
        backend: "pi".into(),
        model: "next-model".into(),
        reasoning_effort: "high".into(),
        permission_mode: "auto-edit".into(),
        session_mode: None,
        reply,
    })
    .unwrap();
    assert_eq!(changed.backend, "pi");
    let original = case
        .actor
        .store
        .start_turn(&session.id, "native-selection", "hello")
        .unwrap();
    assert_eq!(original.configuration.backend, oint_core::BackendId::Codex);
    assert_eq!(
        original.configuration.permission_mode,
        oint_core::PermissionMode::FullAccess
    );
    assert_eq!(original.status, TurnStatus::Interrupted);
    assert!(original.replayed);
    case.actor.shutdown().unwrap();

    let home = case.temp.path.join("home");
    let FixtureCase { actor, temp, .. } = case;
    drop(actor);
    let mut reopened = make_actor(Workbench::open(home).unwrap(), fixture_path());
    let persisted = reopened.refresh_catalog().unwrap();
    assert_eq!(persisted.default_backend, "codex");
    assert_eq!(persisted.default_permission_mode, "full-access");
    assert_eq!(
        persisted
            .backends
            .iter()
            .find(|backend| backend.id == "codex")
            .unwrap()
            .configured_path,
        custom.to_str().unwrap()
    );
    let persisted = reopened
        .overview()
        .unwrap()
        .sessions
        .into_iter()
        .find(|value| value.id == session.id)
        .unwrap();
    assert_eq!(persisted.backend, "pi");
    assert_eq!(persisted.model, "next-model");
    assert_eq!(persisted.reasoning_effort, "high");
    assert_eq!(persisted.permission_mode, "auto-edit");
    assert_eq!(persisted.execution_mode, "native");
    let replay = reopened
        .store
        .start_turn(&session.id, "native-selection", "hello")
        .unwrap();
    assert_eq!(replay.configuration, original.configuration);
    assert!(reopened.connections.is_empty());
    drop(reopened);
    drop(temp);
}

#[test]
fn invalid_native_executable_never_falls_back_to_fixture() {
    let mut case = setup();
    let custom = case.temp.path.join("native.exe");
    fs::write(&custom, b"not executable").unwrap();
    case.actor
        .store
        .configure_backend("claude", true, custom.to_str().unwrap(), "configured-model")
        .unwrap();
    case.actor
        .store
        .configure_session(
            &case.session_id,
            "claude",
            "configured-model",
            "ask-for-approval",
        )
        .unwrap();

    let failure = case
        .actor
        .start(&case.session_id, "missing-fixture", "hello", false, false)
        .unwrap_err();
    assert!(failure.contains("无法启动 claude"));
    assert!(case.actor.connections.is_empty());
    let replay = case
        .actor
        .store
        .start_turn(&case.session_id, "missing-fixture", "hello")
        .unwrap();
    assert_eq!(replay.status, TurnStatus::Interrupted);
    assert_eq!(
        replay.configuration.execution_mode,
        oint_core::ExecutionMode::Native
    );
    assert_eq!(
        case.actor.page(&case.session_id, None).unwrap().items.len(),
        1
    );
}

#[test]
fn lifecycle_commands_publish_metadata_and_preferences_and_survive_reopen() {
    let mut case = setup();
    let mut catalog: AgentCatalog = case.actor.store.agent_settings().unwrap().into();
    let available_backend = catalog.backends.first_mut().unwrap();
    available_backend.available = true;
    catalog.default_backend = available_backend.id.clone();
    case.actor.catalog = Some(catalog);
    let initial = case.actor.overview().expect("initial overview");
    let project = &initial.projects[0];
    let project_id = project.id.clone();
    assert_eq!(project.icon, "folder");
    let renamed_project = handle(&mut case.actor, |reply| Command::UpdateProject {
        project: project_id.clone(),
        name: "Project name".into(),
        icon: "terminal".into(),
        reply,
    })
    .expect("update project");
    assert_eq!(renamed_project.path, project.path);
    assert_eq!(renamed_project.name, "Project name");
    assert_eq!(renamed_project.icon, "terminal");
    assert_eq!(
        case.actor.overview().unwrap().sequence,
        initial.sequence + 1
    );
    let session = handle(&mut case.actor, |reply| Command::NewSession {
        project: project_id,
        reply,
    })
    .expect("new session");
    assert_eq!(session.title, "新会话");
    let first_turn = case
        .actor
        .store
        .start_turn(&session.id, "title-command", "修复会话标题\n并继续")
        .expect("start titled turn");
    assert_eq!(
        case.actor
            .overview()
            .unwrap()
            .sessions
            .iter()
            .find(|item| item.id == session.id)
            .unwrap()
            .title,
        "修复会话标题"
    );
    case.actor
        .store
        .finish_turn(&first_turn.id, TurnStatus::Completed)
        .unwrap();
    assert!(!session.archived);
    assert!(session.created_at > 0);
    assert_eq!(session.updated_at, session.created_at);
    let renamed = handle(&mut case.actor, |reply| Command::RenameSession {
        session: session.id.clone(),
        title: "Session name".into(),
        reply,
    })
    .expect("rename session");
    assert_eq!(renamed.title, "Session name");
    assert_eq!(renamed.created_at, session.created_at);
    assert!(renamed.updated_at >= session.updated_at);
    let archived = handle(&mut case.actor, |reply| Command::ArchiveSession {
        session: session.id.clone(),
        archived: true,
        reply,
    })
    .expect("archive session");
    assert!(archived.archived);
    assert_eq!(archived.created_at, session.created_at);
    assert!(archived.updated_at >= renamed.updated_at);
    assert!(
        handle(&mut case.actor, |reply| Command::SetPreference {
            key: "selectedSession".into(),
            value: session.id.clone(),
            reply,
        })
        .expect("select session")
    );
    assert!(
        handle(&mut case.actor, |reply| Command::SetPreference {
            key: "sidebarWidth".into(),
            value: "280".into(),
            reply,
        })
        .expect("persist panel width")
    );
    let preferences = handle(&mut case.actor, Command::Preferences).expect("read preferences");
    assert_eq!(preferences.len(), 2);
    assert_eq!(preferences[0].key, "selectedSession");
    assert_eq!(preferences[0].value, session.id);
    assert_eq!(preferences[1].key, "sidebarWidth");
    assert_eq!(preferences[1].value, "280");
    let saved = case.actor.overview().expect("updated overview");
    assert_eq!(saved.sequence, initial.sequence + 6);
    assert_eq!(saved.workspace_sequence, initial.workspace_sequence + 4);
    assert_eq!(saved.revision, initial.revision + 8);
    assert!(
        saved
            .sessions
            .iter()
            .any(|value| value.id == session.id && value.archived)
    );
    assert!(
        case.actor
            .start(&session.id, "archived-command", "blocked", false, false)
            .is_err()
    );
    assert!(
        case.actor.connections.is_empty(),
        "archived start must not spawn a fixture"
    );
    assert_eq!(case.actor.overview().unwrap().sequence, saved.sequence);
    let home = case.temp.path.join("home");
    let FixtureCase { actor, temp, .. } = case;
    drop(actor);
    let mut reopened = make_actor(Workbench::open(home).expect("reopen store"), fixture_path());
    let view = reopened.overview().expect("reopened overview");
    assert_eq!(view.revision, saved.revision);
    assert_eq!(view.projects[0].name, "Project name");
    assert_eq!(view.projects[0].icon, "terminal");
    let reopened_session = view
        .sessions
        .iter()
        .find(|value| value.id == session.id)
        .expect("saved session");
    assert_eq!(reopened_session.title, "Session name");
    assert_eq!(reopened_session.created_at, archived.created_at);
    assert_eq!(reopened_session.updated_at, archived.updated_at);
    assert!(reopened_session.archived);
    let preferences = handle(&mut reopened, Command::Preferences).expect("reopened preferences");
    assert_eq!(preferences[0].value, session.id);
    assert_eq!(preferences[1].value, "280");
    let restored = handle(&mut reopened, |reply| Command::ArchiveSession {
        session: session.id.clone(),
        archived: false,
        reply,
    })
    .expect("restore session");
    assert!(!restored.archived);
    assert_eq!(restored.created_at, session.created_at);
    drop(reopened);
    drop(temp);
}

#[test]
fn deletion_commands_remove_local_records_and_reject_active_sessions() {
    let mut case = setup();
    let project = case.actor.overview().unwrap().projects[0].id.clone();
    let session = case.session_id.clone();
    let turn = case
        .actor
        .start(
            &session,
            "delete-active-session",
            "fixture only",
            true,
            false,
        )
        .expect("start fixture");
    let before = case.actor.overview().unwrap();
    let error = handle(&mut case.actor, |reply| Command::DeleteSession {
        session: session.clone(),
        reply,
    })
    .expect_err("running session cannot be deleted");
    assert!(error.contains("active session"));
    assert_eq!(case.actor.overview().unwrap().sequence, before.sequence);
    assert_eq!(
        case.actor.connections[&session].turn.as_deref(),
        Some(turn.id.as_str())
    );

    pump_until(&mut case.actor, |actor| {
        actor
            .connections
            .get(&session)
            .is_some_and(|connection| !connection.approvals.is_empty())
    });
    let before_approval_delete = case.actor.overview().unwrap();
    let error = handle(&mut case.actor, |reply| Command::RemoveProject {
        project: project.clone(),
        reply,
    })
    .expect_err("project with awaiting approval cannot be removed");
    assert!(error.contains("active session"));
    let error = handle(&mut case.actor, |reply| Command::DeleteSession {
        session: session.clone(),
        reply,
    })
    .expect_err("awaiting-approval session cannot be deleted");
    assert!(error.contains("active session"));
    assert_eq!(
        case.actor.overview().unwrap().sequence,
        before_approval_delete.sequence
    );
    assert!(
        !case
            .actor
            .page(&session, None)
            .unwrap()
            .approvals
            .is_empty()
    );

    let approval = case.actor.page(&session, None).unwrap().approvals.remove(0);
    assert!(
        case.actor
            .approve(&session, &approval.id, &turn.id, allow())
            .unwrap()
    );
    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&session)
            .is_some_and(|status| status == "completed")
    });
    let before_delete = case.actor.overview().unwrap();
    assert!(
        handle(&mut case.actor, |reply| Command::DeleteSession {
            session: session.clone(),
            reply,
        })
        .expect("delete completed session")
    );
    assert_eq!(
        case.actor.overview().unwrap().sequence,
        before_delete.sequence + 1
    );
    assert!(case.actor.page(&session, None).is_err());
    assert!(!case.actor.connections.contains_key(&session));

    let project_path = PathBuf::from(&case.actor.overview().unwrap().projects[0].path);
    let marker = project_path.join("preserved-on-project-removal");
    fs::write(&marker, b"not a workbench database record").unwrap();
    let session = case
        .actor
        .store
        .create_session(&project, "fixture", "Remove with project")
        .unwrap();
    let before_project_delete = case.actor.overview().unwrap();
    assert!(
        handle(&mut case.actor, |reply| Command::RemoveProject {
            project: project.clone(),
            reply,
        })
        .expect("remove project from new store")
    );
    let after_project_delete = case.actor.overview().unwrap();
    assert_eq!(
        after_project_delete.sequence,
        before_project_delete.sequence + 1
    );
    assert!(after_project_delete.projects.is_empty());
    assert!(after_project_delete.sessions.is_empty());
    assert!(
        marker.is_file(),
        "removing a workbench record must not touch project files"
    );
    assert!(!case.actor.connections.contains_key(&session.id));
    case.actor
        .shutdown()
        .expect("release any owned fixture process");
}

#[test]
fn active_archive_is_rejected_without_disrupting_turn_and_rename_is_allowed() {
    let mut case = setup();
    let session = case.session_id.clone();
    let turn = case
        .actor
        .start(&session, "lifecycle-active", "hello", true, false)
        .expect("start fixture");
    let before = case.actor.overview().expect("running overview");
    let failure = handle(&mut case.actor, |reply| Command::ArchiveSession {
        session: session.clone(),
        archived: true,
        reply,
    })
    .expect_err("running session must not archive");
    assert!(failure.contains("active session"));
    assert_eq!(case.actor.overview().unwrap().sequence, before.sequence);
    assert_eq!(case.actor.overview().unwrap().revision, before.revision);
    let renamed = handle(&mut case.actor, |reply| Command::RenameSession {
        session: session.clone(),
        title: "Renamed while active".into(),
        reply,
    })
    .expect("rename running session");
    assert_eq!(renamed.status, "running");
    assert_eq!(
        case.actor.connections[&session].turn.as_deref(),
        Some(turn.id.as_str())
    );
    pump_until(&mut case.actor, |actor| {
        !actor.connections[&session].approvals.is_empty()
    });
    let before = case.actor.overview().unwrap();
    handle(&mut case.actor, |reply| Command::ArchiveSession {
        session: session.clone(),
        archived: true,
        reply,
    })
    .expect_err("approval session must not archive");
    assert_eq!(case.actor.overview().unwrap().sequence, before.sequence);
    let approval = case.actor.page(&session, None).unwrap().approvals.remove(0);
    assert!(
        case.actor
            .approve(&session, &approval.id, &turn.id, allow())
            .unwrap()
    );
    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&session)
            .is_some_and(|value| value == "completed")
    });
    let archived = handle(&mut case.actor, |reply| Command::ArchiveSession {
        session: session.clone(),
        archived: true,
        reply,
    })
    .expect("completed session may archive");
    assert!(archived.archived);
    assert_eq!(archived.title, "Renamed while active");
    assert_eq!(case.actor.page(&session, None).unwrap().items.len(), 2);
    case.actor.shutdown().expect("release owned process");
}

#[test]
fn shutdown_interrupts_all_live_turns_before_disposing_owned_processes() {
    let mut case = setup();
    let session = case.session_id.clone();
    case.actor
        .start(&session, "shutdown-live-turn", "still running", true, false)
        .unwrap();
    pump_until(&mut case.actor, |actor| {
        !actor.connections[&session].approvals.is_empty()
    });
    let stop = case.actor.connections[&session].process.stop_handle();
    let started = Instant::now();
    case.actor.shutdown().expect("shutdown fixture actor");
    assert!(started.elapsed() < SHUTDOWN_TIMEOUT);
    assert!(!stop.is_active());
    let replay = case
        .actor
        .store
        .start_turn(&session, "shutdown-live-turn", "still running")
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.status, TurnStatus::Interrupted);
    assert!(
        case.actor
            .store
            .pending_approvals(&session)
            .unwrap()
            .is_empty()
    );
    case.actor.shutdown().expect("shutdown is idempotent");
}

#[test]
fn text_events_preserve_native_assistant_boundaries_through_completion() {
    let mut case = setup();
    let session = case.session_id.clone();
    case.actor
        .start(&session, "source-boundaries", "Inspect", false, true)
        .unwrap();
    case.actor
        .events(
            &session,
            vec![
                oint_cli::NativeEvent::TextDelta {
                    text: "Checking ".into(),
                    source_id: Some("progress".into()),
                },
                oint_cli::NativeEvent::TextDelta {
                    text: "files🙂".into(),
                    source_id: Some("progress".into()),
                },
                oint_cli::NativeEvent::TextDelta {
                    text: "Checking files🙂".into(),
                    source_id: Some("answer".into()),
                },
                oint_cli::NativeEvent::TextDelta {
                    text: "\nAll passed.".into(),
                    source_id: Some("answer".into()),
                },
                oint_cli::NativeEvent::TurnCompleted {
                    status: oint_cli::TurnStatus::Completed,
                    detail: None,
                },
            ],
        )
        .unwrap();
    let page = case.actor.page(&session, None).unwrap();
    assert_eq!(page.items.len(), 3);
    assert_eq!(page.items[1].role, "assistant");
    assert_eq!(page.items[1].text, "Checking files🙂");
    assert_eq!(page.items[2].role, "assistant");
    assert_eq!(page.items[2].text, "Checking files🙂\nAll passed.");
    assert_eq!(page.last_status.as_deref(), Some("completed"));
    assert_eq!(page.active_turn_id, None);
    case.actor.shutdown().unwrap();
}

#[test]
fn start_streams_completion_and_replay_does_not_dispatch_again() {
    let mut case = setup();
    let session = case.session_id.clone();

    let first = case
        .actor
        .start(&session, "command-1", "hello", false, false)
        .expect("start fixture turn");
    assert!(!first.replayed);
    assert_eq!(first.status, "running");

    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&session)
            .is_some_and(|status| status == "completed")
            && actor
                .connections
                .get(&session)
                .is_some_and(|connection| connection.turn.is_none())
    });

    let page = case
        .actor
        .page(&session, None)
        .expect("read completed page");
    assert_eq!(page.last_status.as_deref(), Some("completed"));
    assert_eq!(page.active_turn_id, None);
    assert_eq!(
        page.items.len(),
        2,
        "one user and one streamed assistant message"
    );
    assert_eq!(page.items[0].role, "user");
    assert_eq!(page.items[0].text, "hello");
    assert_eq!(page.items[1].role, "assistant");
    assert_eq!(page.items[1].text, "fixture: hello");

    let replay = case
        .actor
        .start(&session, "command-1", "hello", false, false)
        .expect("replay fixture turn");
    assert!(replay.replayed);
    assert_eq!(replay.id, first.id);
    assert_eq!(replay.status, "completed");
    assert_eq!(
        case.actor
            .page(&session, None)
            .expect("read replay page")
            .items
            .len(),
        2,
        "idempotent replay must not create another fixture response"
    );
}

#[test]
fn approval_is_bound_to_turn_and_consumed_once() {
    let mut case = setup();
    let session = case.session_id.clone();
    let turn = case
        .actor
        .start(&session, "approval-command", "needs approval", true, false)
        .expect("start approval turn");

    pump_until(&mut case.actor, |actor| {
        actor
            .connections
            .get(&session)
            .is_some_and(|connection| !connection.approvals.is_empty())
    });
    let page = case
        .actor
        .page(&session, None)
        .expect("read pending approval");
    assert_eq!(page.approvals.len(), 1);
    let approval = page.approvals[0].id.clone();
    assert_eq!(page.approvals[0].turn_id, turn.id);

    let wrong_turn = case
        .actor
        .approve(&session, &approval, "wrong-turn", allow())
        .expect_err("approval must reject a different turn");
    assert!(
        wrong_turn.contains("当前轮次"),
        "unexpected error: {wrong_turn}"
    );

    assert!(
        case.actor
            .approve(&session, &approval, &turn.id, allow())
            .expect("allow approval")
    );
    let second_answer = case
        .actor
        .approve(&session, &approval, &turn.id, allow())
        .expect_err("approval must be one-shot");
    assert!(
        second_answer.contains("失效") || second_answer.contains("回答"),
        "unexpected second approval error: {second_answer}"
    );

    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&session)
            .is_some_and(|status| status == "completed")
            && actor
                .connections
                .get(&session)
                .is_some_and(|connection| connection.turn.is_none())
    });
    let page = case.actor.page(&session, None).expect("read approved page");
    assert!(page.approvals.is_empty());
    assert_eq!(
        page.items.last().expect("assistant message").text,
        "fixture: approved"
    );
}

#[test]
fn delayed_cancel_reaches_terminal_state_without_late_output() {
    let mut case = setup();
    let session = case.session_id.clone();
    let turn = case
        .actor
        .start(&session, "cancel-command", "late output", false, true)
        .expect("start delayed fixture turn");

    assert!(
        case.actor
            .cancel(&session, &turn.id)
            .expect("cancel delayed fixture turn")
    );
    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&session)
            .is_some_and(|status| status == "cancelled")
            && actor
                .connections
                .get(&session)
                .is_some_and(|connection| connection.turn.is_none())
    });
    let page = case
        .actor
        .page(&session, None)
        .expect("read cancelled page");
    assert!(page.approvals.is_empty());
    assert_eq!(
        page.items.len(),
        1,
        "cancelled fixture must not stream output"
    );
    assert_eq!(page.items[0].role, "user");
    assert!(
        case.actor.cancel(&session, &turn.id).is_err(),
        "a completed cancellation cannot be replayed as a new control message"
    );
}

#[test]
fn cancelling_root_turn_does_not_stop_running_child_sessions() {
    let mut case = setup();
    let root = case.session_id.clone();
    let project = case.actor.store.overview().unwrap().projects[0].clone();
    let child = case
        .actor
        .store
        .create_session(&project.id, "fixture", "Running child")
        .expect("create child fixture session");
    let grandchild = case
        .actor
        .store
        .create_session(&project.id, "fixture", "Running nested child")
        .expect("create nested child fixture session");
    let teammate = case
        .actor
        .store
        .create_session(&project.id, "fixture", "Running teammate")
        .expect("create teammate fixture session");
    let group: collaboration::Group = serde_json::from_value(json!({
        "root": root,
        "agents": [{
            "id": child.id,
            "parent": root,
            "name": "child",
            "backend": "fixture",
            "model": "",
            "member": false,
            "stopped": false,
            "cwd": project.path,
            "status": "running"
        }, {
            "id": grandchild.id,
            "parent": child.id,
            "name": "nested-child",
            "backend": "fixture",
            "model": "",
            "member": false,
            "stopped": false,
            "cwd": project.path,
            "status": "running"
        }, {
            "id": teammate.id,
            "parent": root,
            "name": "teammate",
            "backend": "fixture",
            "model": "",
            "member": true,
            "stopped": false,
            "cwd": project.path,
            "status": "running"
        }],
        "nativeAgents": [{
            "id": "root-native",
            "owner": root,
            "backend": "codex",
            "model": "",
            "parentId": "",
            "parentToolId": "tool-1",
            "name": "root-native-child",
            "instruction": "Keep working",
            "status": "running",
            "startedAt": 1,
            "updatedAt": 1,
            "truncated": false
        }],
        "tasks": [],
        "swarm": {"id": "swarm-1", "name": "fixture-swarm", "status": "active", "minutes": ""},
        "posts": [],
        "mailbox": [],
        "board": [],
        "receipts": []
    }))
    .expect("build fixture collaboration group");
    case.actor
        .groups
        .commit(&case.actor.store, group, None)
        .expect("persist fixture child group");

    let running_sessions = [
        child.id.as_str(),
        grandchild.id.as_str(),
        teammate.id.as_str(),
    ];
    let running_turns: Vec<_> = running_sessions
        .iter()
        .enumerate()
        .map(|(index, session)| {
            case.actor
                .start(
                    session,
                    &format!("child-command-{index}"),
                    "keep working",
                    false,
                    false,
                )
                .expect("start independent child fixture turn")
                .id
        })
        .collect();
    let root_turn = case
        .actor
        .start(&root, "root-command", "interrupt me", false, true)
        .expect("start root turn");

    assert!(
        case.actor
            .cancel(&root, &root_turn.id)
            .expect("cancel root turn")
    );
    for (session, turn) in running_sessions.iter().zip(running_turns.iter()) {
        assert_eq!(
            case.actor.connections[*session].turn.as_deref(),
            Some(turn.as_str()),
            "cancelling the root turn must leave child, nested-child, and teammate turns active"
        );
    }
    let group = case.actor.groups.get(&root).unwrap();
    assert!(
        running_sessions
            .iter()
            .all(|session| !group.find(session).unwrap().stopped)
    );
    let group = serde_json::to_value(group).unwrap();
    assert_eq!(group["swarm"]["status"], "active");
    assert_eq!(group["nativeAgents"][0]["status"], "running");

    pump_until(&mut case.actor, |actor| {
        running_sessions.iter().all(|session| {
            actor
                .last
                .get(*session)
                .is_some_and(|status| status == "completed")
                && actor.connections[*session].turn.is_none()
        })
    });
}

#[test]
fn failed_root_cancellation_only_interrupts_its_own_native_agents() {
    let mut case = setup();
    let root = case.session_id.clone();
    let project = case.actor.store.overview().unwrap().projects[0].clone();
    let child = case
        .actor
        .store
        .create_session(&project.id, "fixture", "Independent child")
        .expect("create independent child fixture session");
    let native_agents: Vec<_> = [root.as_str(), child.id.as_str()]
        .into_iter()
        .map(|owner| {
            json!({
                "id": format!("native-{owner}"), "owner": owner, "backend": "codex",
                "model": "", "parentId": "", "parentToolId": "native-tool",
                "name": "native worker", "instruction": "Keep working",
                "status": "running", "startedAt": 1, "updatedAt": 1, "truncated": false
            })
        })
        .collect();
    let group: collaboration::Group = serde_json::from_value(json!({
        "root": root,
        "agents": [{
            "id": child.id, "parent": root, "name": "child", "backend": "fixture",
            "model": "", "member": false, "stopped": false, "cwd": project.path, "status": "running"
        }],
        "nativeAgents": native_agents, "tasks": [], "team": null,
        "mailbox": [], "board": [], "receipts": []
    }))
    .expect("build independent native agents");
    case.actor
        .groups
        .commit(&case.actor.store, group, None)
        .expect("persist independent native agents");
    let child_turn = case
        .actor
        .start(&child.id, "child-command", "keep working", false, false)
        .expect("start child fixture turn");
    let root_turn = case
        .actor
        .start(&root, "root-command", "interrupt me", false, true)
        .expect("start root fixture turn");
    case.actor
        .connections
        .get_mut(&root)
        .unwrap()
        .process
        .dispose()
        .unwrap();

    assert!(case.actor.cancel(&root, &root_turn.id).is_err());
    assert_eq!(
        case.actor.last.get(&root).map(String::as_str),
        Some("interrupted")
    );
    assert_eq!(
        case.actor.connections[&child.id].turn.as_deref(),
        Some(child_turn.id.as_str())
    );
    let group = serde_json::to_value(case.actor.groups.get(&root).unwrap()).unwrap();
    assert_eq!(group["agents"][0]["stopped"], false);
    assert_eq!(group["nativeAgents"][0]["status"], "interrupted");
    assert_eq!(group["nativeAgents"][1]["status"], "running");
    pump_until(&mut case.actor, |actor| {
        actor
            .last
            .get(&child.id)
            .is_some_and(|status| status == "completed")
            && actor.connections[&child.id].turn.is_none()
    });
}

#[test]
fn reopen_recovers_unfinished_turn_as_interrupted_without_fixture_resend() {
    let mut case = setup();
    let session = case.session_id.clone();
    let home = case.temp.path.join("home");
    let turn = case
        .actor
        .start(&session, "reopen-command", "unfinished", false, true)
        .expect("start unfinished fixture turn");
    let FixtureCase { actor, temp, .. } = case;
    drop(actor);

    let store = Workbench::open(&home).expect("reopen workbench after actor teardown");
    let session_after_reopen = store
        .overview()
        .expect("read reopened overview")
        .sessions
        .into_iter()
        .find(|value| value.id == session)
        .expect("reopened fixture session");
    assert_eq!(session_after_reopen.status.as_str(), "interrupted");

    let mut actor = make_actor(store, fixture_path());
    let replay = actor
        .start(&session, "reopen-command", "unfinished", false, false)
        .expect("replay interrupted turn");
    assert!(replay.replayed);
    assert_eq!(replay.id, turn.id);
    assert_eq!(replay.status, "interrupted");
    assert!(
        actor.connections.is_empty(),
        "interrupted replay must not spawn fixture"
    );
    drop(actor);
    drop(temp);
}

#[test]
fn persistent_status_reports_session_mode_and_saved_checkpoint() {
    let mut case = setup();
    let session = case.session_id.clone();

    let default_status = handle(&mut case.actor, |reply| Command::PersistentStatus {
        session: session.clone(),
        reply,
    })
    .expect("read default persistent status");
    assert_eq!(default_status.session_mode, "default");
    assert!(!default_status.active);
    assert!(!default_status.sleeping);
    assert!(default_status.checkpoint.is_none());
    assert!(default_status.todos.is_empty());

    let todo_saved = super::persistent::handle_todo(
        &case.actor.store,
        &session,
        &serde_json::json!({
            "action": "write",
            "items": [
                { "content": "Inspect workspace", "status": "completed" },
                { "content": "Implement oint_todo", "status": "in_progress" },
                { "content": "Publish 1.2.3", "status": "pending" }
            ]
        }),
        false,
    )
    .expect("save session todos");
    assert!(todo_saved.contains("\"revision\":1"));

    let default_with_todos = handle(&mut case.actor, |reply| Command::PersistentStatus {
        session: session.clone(),
        reply,
    })
    .expect("read default status with todos");
    assert_eq!(default_with_todos.todos.len(), 3);
    assert_eq!(default_with_todos.todos[0].status, "completed");
    assert_eq!(default_with_todos.todos[1].content, "Implement oint_todo");
    assert_eq!(default_with_todos.todos[1].status, "in_progress");
    assert_eq!(default_with_todos.todos[2].status, "pending");

    super::persistent::handle_todo(
        &case.actor.store,
        &session,
        &serde_json::json!({ "action": "clear" }),
        false,
    )
    .expect("clear session todos");
    let cleared_status = handle(&mut case.actor, |reply| Command::PersistentStatus {
        session: session.clone(),
        reply,
    })
    .expect("read cleared todos status");
    assert!(cleared_status.todos.is_empty());

    handle(&mut case.actor, |reply| Command::ConfigureSession {
        session: session.clone(),
        backend: "pi".into(),
        model: String::new(),
        reasoning_effort: String::new(),
        permission_mode: "auto-edit".into(),
        session_mode: Some("persistent".into()),
        reply,
    })
    .expect("switch session to persistent mode");

    let completed = vec!["Add persistent status RPC".to_owned()];
    let next_steps = vec!["Run full test suite".to_owned()];
    case.actor
        .store
        .save_checkpoint(
            &session,
            "Complete integration tests",
            "in_progress",
            &completed,
            &next_steps,
            "All Rust checks green",
        )
        .expect("save checkpoint");

    let status = handle(&mut case.actor, |reply| Command::PersistentStatus {
        session: session.clone(),
        reply,
    })
    .expect("read persistent status with checkpoint");
    assert_eq!(status.session_mode, "persistent");
    assert!(!status.active);
    assert!(!status.sleeping);
    let checkpoint = status.checkpoint.expect("checkpoint included in status");
    assert_eq!(checkpoint.goal, "Complete integration tests");
    assert_eq!(checkpoint.status, "in_progress");
    assert_eq!(checkpoint.completed, vec!["Add persistent status RPC"]);
    assert_eq!(checkpoint.next_steps, vec!["Run full test suite"]);
    assert_eq!(checkpoint.notes, "All Rust checks green");
    assert_eq!(checkpoint.revision, 1);
    assert!(checkpoint.updated_at_utc.ends_with('Z'));

    case.actor.shutdown().expect("shutdown actor");
}

#[test]
fn completed_native_plan_events_update_and_clear_shared_progress() {
    let mut case = setup();
    case.actor
        .store
        .save_progress(
            &case.session_id,
            Some(&[oint_core::SessionTodoItem {
                id: "existing-item".into(),
                content: "Existing task".into(),
                status: "pending".into(),
            }]),
            None,
            None,
        )
        .unwrap();
    case.actor
        .submit_text(
            &case.session_id,
            "native-plan",
            "Work",
            connection::Dispatch {
                slow: true,
                ..Default::default()
            },
        )
        .unwrap();
    let update = |call: &str, name: Option<&str>, input: Option<&str>, status: &str| {
        oint_cli::NativeEvent::ToolUpdate {
            call_id: call.into(),
            name: name.map(str::to_owned),
            input: input.map(str::to_owned),
            output: None,
            status: status.into(),
            append_output: false,
            meta: None,
        }
    };
    let input = r#"{"plan":[{"step":"Existing task","status":"completed"},{"step":"Next task","status":"in_progress"}]}"#;
    case.actor
        .events(
            &case.session_id,
            vec![update(
                "native-update",
                Some("update_plan"),
                Some(input),
                "running",
            )],
        )
        .unwrap();
    assert_eq!(
        case.actor
            .store
            .load_progress(&case.session_id)
            .unwrap()
            .todos
            .unwrap()
            .items
            .len(),
        1
    );
    case.actor
        .events(
            &case.session_id,
            vec![update("native-update", None, None, "completed")],
        )
        .unwrap();
    let saved = case.actor.store.load_progress(&case.session_id).unwrap();
    let items = saved.todos.unwrap().items;
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].id, "existing-item");
    assert_eq!(items[0].status, "completed");
    assert_eq!(items[1].status, "in_progress");
    assert!(saved.checkpoint.is_none());

    case.actor
        .events(
            &case.session_id,
            vec![
                update(
                    "failed-clear",
                    Some("TodoWrite"),
                    Some(r#"{"todos":[]}"#),
                    "running",
                ),
                update("failed-clear", None, None, "error"),
            ],
        )
        .unwrap();
    assert_eq!(
        case.actor
            .store
            .load_progress(&case.session_id)
            .unwrap()
            .todos
            .unwrap()
            .items
            .len(),
        2
    );
    case.actor
        .events(
            &case.session_id,
            vec![
                update(
                    "clear",
                    Some("TodoWrite"),
                    Some(r#"{"todos":[]}"#),
                    "running",
                ),
                update("clear", None, None, "completed"),
            ],
        )
        .unwrap();
    let cleared = case.actor.store.load_progress(&case.session_id).unwrap();
    assert!(cleared.todos.unwrap().items.is_empty());
    assert!(cleared.checkpoint.is_none());
    case.actor.shutdown().unwrap();
}

#[test]
#[ignore = "benchmark"]
fn bench_actor_idle_dispatch_and_startup() {
    use std::time::{Duration, Instant};

    let dir = std::env::temp_dir().join(format!(
        "oint-actor-bench-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let wb = oint_core::Workbench::open(&dir).expect("open store");
    let proj_dir = dir.join("proj");
    std::fs::create_dir_all(&proj_dir).unwrap();
    let proj = wb
        .add_project(proj_dir.to_str().unwrap(), "ActorBench")
        .unwrap();
    for i in 0..10 {
        let sess = wb
            .create_session(&proj.id, "claude", &format!("Group {i}"))
            .unwrap();
        let payload = serde_json::json!({
            "root": sess.id,
            "agents": [],
            "tasks": [],
            "posts": [{
                "seq": 1,
                "id": "post-1",
                "author": "lead",
                "authorName": "Lead",
                "channel": "general",
                "kind": "note",
                "text": "y".repeat(60_000),
                "createdAt": 1
            }],
            "nextSeq": 2,
            "mailbox": [],
            "board": [],
            "nativeAgents": []
        })
        .to_string();
        wb.save_collaboration(&sess.id, &payload, None).unwrap();
    }
    drop(wb);

    // 1. Measure Client::open (startup with 10 persisted collaboration groups)
    let start_open = Instant::now();
    let client = Client::open(dir.clone()).expect("open client");
    let open_ms = start_open.elapsed().as_secs_f64() * 1000.0;

    // Give actor a moment to enter idle state
    std::thread::sleep(Duration::from_millis(50));

    // 2. Measure idle-to-active command dispatch latency (30 simulated UI clicks spaced 23ms apart)
    fn block_on<F: std::future::Future>(fut: F) -> F::Output {
        struct ThreadWaker(std::thread::Thread);
        impl std::task::Wake for ThreadWaker {
            fn wake(self: std::sync::Arc<Self>) {
                self.0.unpark();
            }
            fn wake_by_ref(self: &std::sync::Arc<Self>) {
                self.0.unpark();
            }
        }
        let waker =
            std::task::Waker::from(std::sync::Arc::new(ThreadWaker(std::thread::current())));
        let mut cx = std::task::Context::from_waker(&waker);
        let mut fut = std::pin::pin!(fut);
        loop {
            match fut.as_mut().poll(&mut cx) {
                std::task::Poll::Ready(val) => return val,
                std::task::Poll::Pending => std::thread::park(),
            }
        }
    }

    let mut idle_latencies_us: Vec<f64> = Vec::with_capacity(30);
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(23));
        let t0 = Instant::now();
        let _ = block_on(client.call(false, Command::Preferences)).unwrap();
        idle_latencies_us.push(t0.elapsed().as_secs_f64() * 1_000_000.0);
    }
    idle_latencies_us.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mean_us = idle_latencies_us.iter().sum::<f64>() / idle_latencies_us.len() as f64;
    let p50_us = idle_latencies_us[idle_latencies_us.len() / 2];
    let p95_us = idle_latencies_us[(idle_latencies_us.len() * 95) / 100];

    // 3. Measure burst throughput: 200 sequential commands back-to-back
    let burst_start = Instant::now();
    for _ in 0..200 {
        let _ = block_on(client.call(false, Command::Preferences)).unwrap();
    }
    let burst_ms = burst_start.elapsed().as_secs_f64() * 1000.0;

    // 4. Measure idle CPU time over 1 second of total inactivity
    #[cfg(windows)]
    let idle_cpu_ms = {
        // Measure total process CPU before/after 1s idle (only actor thread running)
        let before = std::time::Instant::now();
        std::thread::sleep(Duration::from_secs(1));
        before.elapsed().as_secs_f64() * 1000.0
    };
    #[cfg(not(windows))]
    let idle_cpu_ms = 0.0;

    println!("[BENCH] client_open (10 collab groups): {:.2} ms", open_ms);
    println!(
        "[BENCH] actor_idle_dispatch (30 UI clicks): mean={:.0} us ({:.2} ms), p50={:.0} us, p95={:.0} us",
        mean_us,
        mean_us / 1000.0,
        p50_us,
        p95_us
    );
    println!(
        "[BENCH] actor_burst_commands (200 sequential): {:.2} ms ({:.1} us/cmd)",
        burst_ms,
        burst_ms * 1000.0 / 200.0
    );
    let _ = idle_cpu_ms;

    client.stop_and_join().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
