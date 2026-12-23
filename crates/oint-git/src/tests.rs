use crate::{
    command::git,
    integrate::{
        MergeOutcome, abort_integration_merge, cleanup_board_integration, cleanup_module_worktree,
        commit_worktree_changes, create_module_worktree, ensure_board_integration,
        merge_board_into_baseline, record_stage_snapshot, squash_merge_into_integration,
    },
    parse,
    repo::{init_repository, probe},
    status_diff::{overview, patch, stage},
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "oint-git-{prefix}-{}-{nonce}-{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn parses_renames_conflicts_binary_and_outside_paths() {
    let raw =
        "## main...origin/main [ahead 1]\0R  sub/new name\0sub/old name\0UU sub/文件\0?? outside\0";
    let summary = parse::status(raw, "sub/").unwrap();
    assert_eq!(summary.branch, "main");
    assert_eq!(summary.upstream, "origin/main");
    assert_eq!(summary.ahead, 1);
    assert_eq!(summary.behind, 0);
    assert_eq!(summary.files.len(), 2);
    assert_eq!(summary.files[0].old_path, "old name");
    assert!(summary.files[1].conflicted);
    let stats = parse::stats("2\t1\t\0old name\0new name\0-\t-\tbinary\0").unwrap();
    assert_eq!(stats["new name"].added, 2);
    assert!(stats["binary"].binary);
    assert!(parse::status("## main\0R  missing\0", "").is_err());
}

#[test]
fn separates_branch_names_from_real_tracking_and_detached_states() {
    let tracking = parse::status(
        "## feature/ui...origin/feature/ui [ahead 2, behind 3]\0",
        "",
    )
    .unwrap();
    assert_eq!(tracking.branch, "feature/ui");
    assert_eq!(tracking.upstream, "origin/feature/ui");
    assert_eq!((tracking.ahead, tracking.behind), (2, 3));
    assert!(!tracking.detached);
    let gone = parse::status("## main...origin/main [gone]\0", "").unwrap();
    assert_eq!(gone.branch, "main");
    assert_eq!(gone.upstream, "origin/main");
    let detached = parse::status("## HEAD (no branch)\0", "").unwrap();
    assert_eq!(detached.branch, "HEAD");
    assert!(detached.detached);
    let initial = parse::status("## No commits yet on main\0", "").unwrap();
    assert_eq!(initial.branch, "main");
    assert!(initial.unborn);
    assert!(parse::status("## main...origin/main [ahead unknown]\0", "").is_err());
}

#[test]
fn scoped_stage_and_unstage_keep_worktree_intact() {
    let repo = TempDir::new("stage");
    git(repo.path(), &["init", "--quiet"]).unwrap();
    let root = repo.path().join("nested");
    fs::create_dir(&root).unwrap();
    fs::write(repo.path().join("outside.txt"), "other\n").unwrap();
    let name = "[notes] 中文.txt";
    let file = root.join(name);
    fs::write(&file, "initial\n").unwrap();
    let summary = overview(root.clone()).unwrap();
    assert!(summary.unborn);
    assert_eq!(summary.files.len(), 1);
    assert_eq!(summary.files[0].path, name);
    assert!(stage(root.clone(), "../outside.txt".into(), true).is_err());
    assert!(stage(root.clone(), "*".into(), true).is_err());
    assert!(
        patch(root.clone(), name.into(), "combined".into())
            .unwrap()
            .contains("+initial")
    );
    let summary = stage(root.clone(), name.into(), true).unwrap();
    assert_eq!(summary.files[0].staged.as_ref().unwrap().added, 1);
    fs::write(&file, "edited\n").unwrap();
    assert!(
        patch(root.clone(), name.into(), "staged".into())
            .unwrap()
            .contains("+initial")
    );
    assert!(
        patch(root.clone(), name.into(), "changes".into())
            .unwrap()
            .contains("+edited")
    );
    stage(root.clone(), name.into(), true).unwrap();
    let summary = stage(root.clone(), name.into(), false).unwrap();
    assert_eq!(summary.files[0].index, "?");
    assert_eq!(fs::read_to_string(file).unwrap(), "edited\n");
    assert!(git(repo.path(), &["ls-files"]).unwrap().is_empty());
}

#[test]
fn probe_and_init_repository_prepare_unborn_directory_for_worktrees() {
    let project = TempDir::new("init");
    fs::write(project.path().join("README.md"), "# Hello\n").unwrap();
    let before = probe(project.path()).unwrap();
    assert!(!before.is_git_repo);

    let after = init_repository(project.path(), true).unwrap();
    assert!(after.is_git_repo);
    assert!(!after.unborn);
    assert!(!after.head_commit.is_empty());
}

#[test]
fn board_integration_squash_merges_modules_detects_conflicts_and_merges_to_baseline() {
    let project = TempDir::new("board-proj");
    let data = TempDir::new("board-data");
    fs::write(project.path().join("shared.txt"), "line1\n").unwrap();
    init_repository(project.path(), true).unwrap();

    let board_id = "board-0001-demo";
    let integration = ensure_board_integration(project.path(), data.path(), board_id).unwrap();

    // Stage 1: two parallel modules touching different files
    let m1 = create_module_worktree(
        project.path(),
        data.path(),
        board_id,
        "mod-a",
        &integration.integration_branch,
    )
    .unwrap();
    let m2 = create_module_worktree(
        project.path(),
        data.path(),
        board_id,
        "mod-b",
        &integration.integration_branch,
    )
    .unwrap();

    fs::write(Path::new(&m1.cwd).join("api.rs"), "pub fn api() {}\n").unwrap();
    fs::write(Path::new(&m2.cwd).join("ui.tsx"), "export const UI = 1;\n").unwrap();
    assert!(commit_worktree_changes(Path::new(&m1.worktree_path), "wip: mod-a").unwrap());
    assert!(commit_worktree_changes(Path::new(&m2.worktree_path), "wip: mod-b").unwrap());

    let out1 = squash_merge_into_integration(
        Path::new(&integration.integration_worktree),
        &m1.branch,
        "feat(stage-1/mod-a): add api",
    )
    .unwrap();
    assert!(matches!(out1, MergeOutcome::Merged { .. }));

    let out2 = squash_merge_into_integration(
        Path::new(&integration.integration_worktree),
        &m2.branch,
        "feat(stage-1/mod-b): add ui",
    )
    .unwrap();
    let stage1_commit = match out2 {
        MergeOutcome::Merged { commit, summary } => {
            assert_eq!(summary.files_changed, 1);
            commit
        }
        other => panic!("expected merged, got {other:?}"),
    };

    record_stage_snapshot(
        Path::new(&integration.git_root),
        board_id,
        1,
        &stage1_commit,
    )
    .unwrap();
    cleanup_module_worktree(data.path(), board_id, "mod-a", &m1, true).unwrap();
    cleanup_module_worktree(data.path(), board_id, "mod-b", &m2, true).unwrap();

    // Main project directory is STILL untouched!
    assert!(!project.path().join("api.rs").exists());
    assert!(!project.path().join("ui.tsx").exists());

    // Stage 2 module inherits Stage 1 merged files
    let m3 = create_module_worktree(
        project.path(),
        data.path(),
        board_id,
        "mod-c",
        &integration.integration_branch,
    )
    .unwrap();
    assert!(Path::new(&m3.cwd).join("api.rs").exists());
    assert!(Path::new(&m3.cwd).join("ui.tsx").exists());

    // Conflict test: two modules modifying shared.txt differently
    let m4 = create_module_worktree(
        project.path(),
        data.path(),
        board_id,
        "mod-d",
        &integration.integration_branch,
    )
    .unwrap();
    fs::write(Path::new(&m3.cwd).join("shared.txt"), "from-m3\n").unwrap();
    fs::write(Path::new(&m4.cwd).join("shared.txt"), "from-m4\n").unwrap();
    commit_worktree_changes(Path::new(&m3.worktree_path), "wip: m3").unwrap();
    commit_worktree_changes(Path::new(&m4.worktree_path), "wip: m4").unwrap();

    assert!(matches!(
        squash_merge_into_integration(
            Path::new(&integration.integration_worktree),
            &m3.branch,
            "feat(stage-2/mod-c): edit shared",
        )
        .unwrap(),
        MergeOutcome::Merged { .. }
    ));
    let conflict = squash_merge_into_integration(
        Path::new(&integration.integration_worktree),
        &m4.branch,
        "feat(stage-2/mod-d): edit shared",
    )
    .unwrap();
    match conflict {
        MergeOutcome::Conflict { files, .. } => assert!(files.iter().any(|f| f == "shared.txt")),
        other => panic!("expected conflict, got {other:?}"),
    }
    abort_integration_merge(Path::new(&integration.integration_worktree)).unwrap();
    cleanup_module_worktree(data.path(), board_id, "mod-c", &m3, true).unwrap();
    cleanup_module_worktree(data.path(), board_id, "mod-d", &m4, true).unwrap();

    // Final merge into baseline
    let final_merge = merge_board_into_baseline(
        project.path(),
        &integration.integration_branch,
        true,
        "feat(board): deliver board changes",
    )
    .unwrap();
    assert!(matches!(final_merge, MergeOutcome::Merged { .. }));
    assert!(project.path().join("api.rs").exists());
    assert!(project.path().join("ui.tsx").exists());
    assert_eq!(
        fs::read_to_string(project.path().join("shared.txt"))
            .unwrap()
            .trim(),
        "from-m3"
    );

    cleanup_board_integration(data.path(), &integration, true).unwrap();
}
