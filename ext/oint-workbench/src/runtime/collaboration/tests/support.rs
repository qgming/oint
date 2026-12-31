use super::super::*;
use oint_core::{BackendId, PermissionMode};
use std::{fs, process::Command, sync::atomic::AtomicU64};

pub(in crate::runtime::collaboration) struct Case {
    pub actor: Actor,
    pub root: String,
    _directory: TempDir,
}

struct TempDir(PathBuf);

pub(in crate::runtime::collaboration) fn git(root: &Path, args: &[&str]) {
    let hooks = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let output = Command::new("git")
        .args(["-c", hooks, "-c", "commit.gpgsign=false", "-C"])
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_AUTHOR_NAME", "Oint Test")
        .env("GIT_AUTHOR_EMAIL", "oint-test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Oint Test")
        .env("GIT_COMMITTER_EMAIL", "oint-test@example.invalid")
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(in crate::runtime::collaboration) fn setup() -> Case {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let directory = std::env::temp_dir().join(format!(
        "oint-collaboration-{}-{stamp}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let project = directory.join("project");
    fs::create_dir_all(&project).unwrap();
    git(&project, &["init"]);
    fs::write(project.join("README.md"), "baseline\n").unwrap();
    git(&project, &["add", "README.md"]);
    git(&project, &["commit", "-m", "baseline"]);
    let store = Workbench::open(directory.join("state")).unwrap();
    let entry = store
        .add_project(project.to_str().unwrap(), "Project")
        .unwrap();
    let root = store
        .create_session_with_configuration(
            &entry.id,
            BackendId::Codex,
            "lead-model",
            PermissionMode::AskForApproval,
            "Lead",
        )
        .unwrap();
    store
        .configure_session_with_effort(&root.id, "codex", "lead-model", "ask-for-approval", "high")
        .unwrap();
    let groups = GroupStore::load(&store).unwrap();
    let mut catalog: AgentCatalog = store.agent_settings().unwrap().into();
    for backend in &mut catalog.backends {
        backend.enabled = true;
        backend.available = true;
        backend.default_model = format!("{}-configured-default", backend.id);
    }
    let runtime_id = Workbench::collaboration_id();
    let (changes, _) = watch::channel(ChangeStamp {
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
    let actor = Actor {
        store,
        fixture: None,
        connections: HashMap::new(),
        attachment_starts: HashMap::new(),
        last: HashMap::new(),
        failures: HashMap::new(),
        catalog: Some(catalog),
        native_defaults: HashMap::new(),
        model_cache: Arc::new(crate::model_catalog::CatalogCache::open(&directory)),
        error: None,
        changes,
        runtime_id,
        groups,
        skills,
        code_index: crate::runtime::code_index::CodeIndexRuntime::new(
            directory.clone(),
            wake.clone(),
        ),
        wake,
        user_home: crate::runtime::user_home_directory().unwrap(),
        native_tools: vec![],
        process_stops: Default::default(),
        dirty_sequences: HashMap::new(),
        dirty_revision: 0,
        telemetry: HashMap::new(),
    };
    Case {
        actor,
        root: root.id,
        _directory: TempDir(directory),
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
