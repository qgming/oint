use super::*;

#[test]
fn publishes_whole_task_once_without_touching_dirty_subproject_or_cleaning_up() {
    let repo = Repo::new();
    let root = &repo.project;
    let nested = root.join("nested");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("file.txt"), "base").unwrap();
    crate::init_repository(root, true).unwrap();
    let workspace = create(&nested, &repo.data, "nested").unwrap();
    let task = Path::new(&workspace.handle.worktree_path);
    worktree_git(root, &["checkout", "-b", "other"]).unwrap();
    fs::write(nested.join("file.txt"), "staged").unwrap();
    worktree_git(root, &["add", "nested/file.txt"]).unwrap();
    fs::write(nested.join("file.txt"), "user").unwrap();
    fs::write(task.join("nested/file.txt"), "task").unwrap();
    fs::write(task.join("outside.txt"), "outside").unwrap();

    let snapshot = || snapshot_candidate(&nested, &repo.data, &workspace, "测试任务").unwrap();
    let commit = snapshot();
    assert_eq!(snapshot(), commit);
    assert_eq!(
        git(task, &["show", "HEAD:nested/file.txt"]).unwrap(),
        "task"
    );
    assert_eq!(git(task, &["show", "HEAD:outside.txt"]).unwrap(), "outside");
    let publish = || publish_candidate(&nested, &repo.data, &workspace, &commit).unwrap();
    let name = publish();
    assert_eq!(
        name,
        format!("oint/result-{}-{}", workspace.dir_id, &commit[..12])
    );
    assert_eq!(publish(), name);
    assert_eq!(local_branch_tip(root, &name).unwrap(), commit);
    assert_eq!(branch(task).unwrap().unwrap(), workspace.handle.branch);
    assert_eq!(head(task).unwrap(), commit);
    assert!(!dirty(task).unwrap());
    assert_eq!(branch(root).unwrap().as_deref(), Some("other"));
    assert_eq!(head(root).unwrap(), workspace.handle.base_commit);
    assert_eq!(
        local_branch_tip(root, &workspace.target_branch).unwrap(),
        workspace.handle.base_commit
    );
    assert_eq!(git(root, &["show", ":nested/file.txt"]).unwrap(), "staged");
    assert_eq!(fs::read_to_string(nested.join("file.txt")).unwrap(), "user");
    assert!(!root.join("outside.txt").exists());
}

#[test]
fn rejects_empty_invalid_dirty_and_superseded_candidates_without_moving_results() {
    let repo = Repo::new();
    let workspace = repo.start();
    let task = Path::new(&workspace.handle.worktree_path);
    let snapshot = || snapshot_candidate(&repo.project, &repo.data, &workspace, "task");
    let publish = |commit: &str| publish_candidate(&repo.project, &repo.data, &workspace, commit);
    assert!(snapshot().is_err());
    assert_eq!(head(task).unwrap(), workspace.handle.base_commit);
    commit_with_fallback_identity(task, &["--allow-empty"], "empty").unwrap();
    assert!(snapshot().is_err());
    assert!(publish(&head(task).unwrap()).is_err());

    fs::write(task.join("shared.txt"), "first").unwrap();
    let first = snapshot().unwrap();
    for invalid in [
        "HEAD",
        "--help",
        &first[..12],
        &workspace.handle.base_commit,
    ] {
        assert!(publish(invalid).is_err());
    }
    let name = publish(&first).unwrap();
    worktree_git(
        task,
        &["branch", "-f", &name, &workspace.handle.base_commit],
    )
    .unwrap();
    assert!(publish(&first).is_err());
    assert_eq!(
        local_branch_tip(task, &name).unwrap(),
        workspace.handle.base_commit
    );
    worktree_git(task, &["branch", "-f", &name, &first]).unwrap();
    fs::write(task.join("later.txt"), "later").unwrap();
    assert!(publish(&first).is_err());
    assert_eq!(head(task).unwrap(), first);
    let next = snapshot().unwrap();
    assert!(publish(&first).is_err());
    let next_name = publish(&next).unwrap();
    assert_ne!(name, next_name);
    assert_eq!(local_branch_tip(task, &name).unwrap(), first);
    assert_eq!(local_branch_tip(task, &next_name).unwrap(), next);
}

#[test]
fn rejects_wrong_workspace_and_unfinished_merge_even_after_staging_resolution() {
    let repo = Repo::new();
    let workspace = repo.start();
    let task = Path::new(&workspace.handle.worktree_path);
    let snapshot = |ws| snapshot_candidate(&repo.project, &repo.data, ws, "task");
    let publish = |ws, commit: &str| publish_candidate(&repo.project, &repo.data, ws, commit);
    fs::write(task.join("shared.txt"), "task").unwrap();
    fs::write(repo.project.join("shared.txt"), "user").unwrap();
    let mut tampered = workspace.clone();
    tampered.handle.worktree_path = workspace.handle.git_root.clone();
    assert!(snapshot(&tampered).is_err());
    assert!(dirty(task).unwrap() && dirty(&repo.project).unwrap());
    let commit = snapshot(&workspace).unwrap();
    assert!(publish(&tampered, &commit).is_err());
    crate::commit_worktree_changes(&repo.project, "user").unwrap();
    let target = head(&repo.project).unwrap();
    assert!(
        worktree_git(
            task,
            &[
                "-c",
                "user.name=Oint",
                "-c",
                "user.email=oint@local",
                "merge",
                "--no-commit",
                &target
            ]
        )
        .is_err()
    );
    assert_eq!(conflicts(task).unwrap(), ["shared.txt"]);
    assert!(snapshot(&workspace).is_err());
    assert_eq!(conflicts(task).unwrap(), ["shared.txt"]);
    fs::write(task.join("shared.txt"), "task").unwrap();
    worktree_git(task, &["add", "shared.txt"]).unwrap();
    assert!(!dirty(task).unwrap());
    assert!(snapshot(&workspace).is_err());
    assert!(publish(&workspace, &commit).is_err());
    assert_eq!(operation(task).unwrap(), Some("MERGE_HEAD"));
    assert_eq!(head(task).unwrap(), commit);
    assert_eq!(head(&repo.project).unwrap(), target);
}
