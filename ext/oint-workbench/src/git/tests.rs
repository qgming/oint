use super::*;
use std::{
    fs,
    time::{SystemTime, UNIX_EPOCH},
};

struct Repository(PathBuf);

impl Repository {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("oint-git-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).unwrap();
        git(&root, &["init", "--quiet"]).unwrap();
        Self(root)
    }
}

impl Drop for Repository {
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
    let repo = Repository::new();
    let root = repo.0.join("nested");
    fs::create_dir(&root).unwrap();
    fs::write(repo.0.join("outside.txt"), "other\n").unwrap();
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
    assert!(git(&repo.0, &["ls-files"]).unwrap().is_empty());
}
