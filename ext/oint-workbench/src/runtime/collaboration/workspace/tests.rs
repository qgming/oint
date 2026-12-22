use super::*;
use std::{
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

mod deletion;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "oint-worktree-{}-{time}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(root: &Path, args: &[&str]) {
    let hooks = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let status = Command::new("git")
        .args(["-c", hooks, "-c", "commit.gpgsign=false", "-C"])
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_AUTHOR_NAME", "Oint Test")
        .env("GIT_AUTHOR_EMAIL", "oint-test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Oint Test")
        .env("GIT_COMMITTER_EMAIL", "oint-test@example.invalid")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed");
}

fn repository(directory: &TempDir) -> (PathBuf, PathBuf) {
    let root = directory.0.join("repository");
    let data = directory.0.join("state");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&data).unwrap();
    run(&root, &["init"]);
    fs::create_dir_all(root.join("nested")).unwrap();
    fs::write(root.join("README.md"), "baseline\n").unwrap();
    fs::write(root.join("nested").join("module.rs"), "baseline\n").unwrap();
    run(&root, &["add", "README.md", "nested/module.rs"]);
    run(&root, &["commit", "-m", "baseline"]);
    (root, data)
}

fn agent(id: &str, cwd: &Path) -> Agent {
    Agent {
        id: id.into(),
        parent: String::from("lead"),
        name: String::from("reviewer"),
        backend: String::from("codex"),
        model: String::new(),
        member: false,
        stopped: false,
        cwd: cwd.to_string_lossy().into_owned(),
        workspace: None,
        status: String::from("queued"),
        role: String::new(),
        group: String::new(),
        last_read_seq: 0,
        last_woken_seq: 0,
        last_activity_at: 0,
        failed_notified: false,
        stalled_notified: false,
    }
}

#[test]
fn worktree_starts_at_head_uses_scoped_cwd_and_removes_untouched_branch() {
    let directory = TempDir::new();
    let (root, data) = repository(&directory);
    let project = root.join("nested");
    fs::create_dir_all(&project).unwrap();
    let mut agent = agent("0f724f2a-daf4-4be6-a135-2145f8eb5cd1", &project);
    let base = git(&root, &["rev-parse", "HEAD"])
        .unwrap()
        .trim()
        .to_owned();
    fs::write(root.join("README.md"), "uncommitted source edit\n").unwrap();

    create_in(&project, &data, &mut agent).unwrap();

    let workspace = agent.workspace.as_ref().unwrap();
    assert_eq!(workspace.mode, "worktree");
    assert_eq!(workspace.base_commit, base);
    assert_eq!(
        git(Path::new(&agent.cwd), &["rev-parse", "HEAD"])
            .unwrap()
            .trim(),
        base
    );
    assert_eq!(Path::new(&agent.cwd).file_name().unwrap(), "nested");
    assert!(!agent.cwd.starts_with(&workspace.git_root));
    assert!(Path::new(&agent.cwd).join("module.rs").is_file());
    let worktree = Path::new(&agent.cwd).ancestors().nth(1).unwrap();
    let worktree = worktree.canonicalize().unwrap();
    let worktree_root = data.join("worktrees").canonicalize().unwrap();
    assert!(worktree.starts_with(worktree_root));
    assert_eq!(
        fs::read_to_string(worktree.join("README.md"))
            .unwrap()
            .trim_end(),
        "baseline"
    );

    cleanup_in(&data, &agent).unwrap();
    assert!(!worktree.exists());
    assert!(
        git(
            &root,
            &[
                "show-ref",
                "--verify",
                &format!("refs/heads/{}", workspace.branch)
            ]
        )
        .is_err()
    );
}

#[test]
fn cleanup_preserves_modified_worktree_and_never_deletes_its_branch() {
    let directory = TempDir::new();
    let (root, data) = repository(&directory);
    let mut agent = agent("4c8ddfe8-4939-4d27-a1d0-c7183c124aed", &root);
    create_in(&root, &data, &mut agent).unwrap();
    let workspace = agent.workspace.as_ref().unwrap();
    let target = Path::new(&agent.cwd).to_path_buf();
    fs::write(target.join("draft.txt"), "retain this change\n").unwrap();

    assert!(cleanup_in(&data, &agent).is_err());
    assert!(target.join("draft.txt").is_file());
    assert!(
        git(
            &root,
            &[
                "show-ref",
                "--verify",
                &format!("refs/heads/{}", workspace.branch)
            ]
        )
        .is_ok()
    );
}

#[test]
fn worktree_requires_git_without_touching_the_project_directory() {
    let directory = TempDir::new();
    let project = directory.0.join("not-a-repository");
    let data = directory.0.join("state");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&data).unwrap();
    let mut agent = agent("6d47d778-c88d-4c31-8f9a-e625edcfa18f", &project);

    assert!(create_in(&project, &data, &mut agent).is_err());
    assert!(project.is_dir());
    assert!(agent.workspace.is_none());
    assert!(!data.join("worktrees").exists());
}

#[test]
fn worktree_refuses_untracked_project_subfolders_and_existing_targets() {
    let directory = TempDir::new();
    let (root, data) = repository(&directory);
    let untracked = root.join("untracked");
    fs::create_dir_all(&untracked).unwrap();
    let mut agent = agent("6d47d778-c88d-4c31-8f9a-e625edcfa18f", &untracked);
    assert!(create_in(&untracked, &data, &mut agent).is_err());
    assert!(!data.join("worktrees").exists());

    agent.cwd = root.to_string_lossy().into_owned();
    create_in(&root, &data, &mut agent).unwrap();
    let target = agent.cwd.clone();
    assert!(create_in(&root, &data, &mut agent).is_err());
    assert_eq!(agent.cwd, target);
    assert!(Path::new(&target).join("README.md").is_file());
}

#[test]
fn cleanup_keeps_agent_commits_on_the_owned_branch() {
    let directory = TempDir::new();
    let (root, data) = repository(&directory);
    let mut agent = agent("1423212a-69a3-4d8d-89a7-0b0c58b59524", &root);
    create_in(&root, &data, &mut agent).unwrap();
    let target = PathBuf::from(&agent.cwd);
    fs::write(target.join("agent-work.md"), "committed agent work\n").unwrap();
    run(&target, &["add", "agent-work.md"]);
    run(&target, &["commit", "-m", "agent work"]);
    let workspace = agent.workspace.as_ref().unwrap();
    let commit = git(&target, &["rev-parse", "HEAD"]).unwrap();

    cleanup_in(&data, &agent).unwrap();

    assert!(!target.exists());
    assert_eq!(
        git(&root, &["rev-parse", "--verify", &workspace.branch]).unwrap(),
        commit
    );
    assert_ne!(commit.trim(), workspace.base_commit);
}

#[test]
fn cleanup_refuses_changed_branches_and_invalid_owned_paths() {
    let directory = TempDir::new();
    let (root, data) = repository(&directory);
    let mut agent = agent("b0f6de95-0589-41f2-845e-0c6b2cd27756", &root);
    create_in(&root, &data, &mut agent).unwrap();
    let target = PathBuf::from(&agent.cwd);
    run(&target, &["checkout", "-b", "manual-review"]);
    assert!(cleanup_in(&data, &agent).is_err());
    assert!(target.is_dir());
    assert_eq!(
        git(&target, &["symbolic-ref", "--short", "HEAD"])
            .unwrap()
            .trim(),
        "manual-review"
    );
    assert!(target_path(&data, "../../outside").is_err());
    assert!(target_path(&data, "------------------------------------").is_err());
    assert!(target_path(Path::new("relative"), &agent.id).is_err());
}
