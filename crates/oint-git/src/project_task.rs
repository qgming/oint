use crate::{
    WorktreeHandle,
    command::{git, git_raw, worktree_git, worktree_git_raw},
    create_worktree, path_text,
    repo::commit_with_fallback_identity,
    worktree::validate_identity,
};
use serde::{Deserialize, Serialize};
use std::{
    hash::{BuildHasher, RandomState},
    path::{Path, PathBuf},
};

mod candidate;
mod review;
pub use candidate::{publish_candidate, snapshot_candidate};
pub use review::TaskReview;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskWorkspace {
    pub handle: WorktreeHandle,
    pub target_branch: String,
    pub dir_id: String,
}

#[derive(Clone, Debug)]
pub enum TaskMerge {
    Completed { commit: String },
    Waiting { reason: String },
    Conflict { files: Vec<String>, reason: String },
}

fn branch(root: &Path) -> Result<Option<String>, String> {
    let output = git_raw(root, &["symbolic-ref", "--quiet", "HEAD"])?;
    if output.status_code == Some(1) {
        return Ok(None);
    }
    if !output.success {
        return Err(format!("无法读取项目分支：{}", output.stderr.trim()));
    }
    Ok(output
        .stdout
        .trim()
        .strip_prefix("refs/heads/")
        .map(str::to_owned))
}

fn head(root: &Path) -> Result<String, String> {
    Ok(git(root, &["rev-parse", "--verify", "HEAD^{commit}"])?
        .trim()
        .to_owned())
}

pub fn create(
    project_path: &Path,
    data_dir: &Path,
    task_id: &str,
) -> Result<TaskWorkspace, String> {
    let target_branch = branch(project_path)?.ok_or("请先切换到本地项目分支，再创建任务工作区")?;
    create_on_branch(project_path, data_dir, task_id, &target_branch)
}

fn local_branch_tip(root: &Path, target_branch: &str) -> Result<String, String> {
    if target_branch == "HEAD" || target_branch.starts_with('-') {
        return Err("无效的任务目标分支".into());
    }
    let reference = format!("refs/heads/{target_branch}");
    git(root, &["check-ref-format", &reference])?;
    git(root, &["show-ref", "--verify", "--hash", &reference])
        .map(|tip| tip.trim().to_owned())
        .map_err(|_| format!("本地目标分支 {target_branch} 不存在或尚无初始提交"))
}

pub fn create_on_branch(
    project_path: &Path,
    data_dir: &Path,
    task_id: &str,
    target_branch: &str,
) -> Result<TaskWorkspace, String> {
    let base = local_branch_tip(project_path, target_branch)?;
    let dir_id = format!("task-{:016x}", RandomState::new().hash_one(task_id));
    let branch = format!("oint/{dir_id}");
    let handle = create_worktree(project_path, data_dir, &dir_id, &branch, &base)?;
    Ok(TaskWorkspace {
        handle,
        target_branch: target_branch.to_owned(),
        dir_id,
    })
}

fn ancestor(root: &Path, older: &str, newer: &str) -> Result<bool, String> {
    let result = git_raw(root, &["merge-base", "--is-ancestor", older, newer])?;
    match result.status_code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(format!("无法验证任务提交历史：{}", result.stderr.trim())),
    }
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize()
        .map_err(|error| format!("无法验证工作区路径：{error}"))
}

fn top(path: &Path) -> Result<PathBuf, String> {
    let output = git(path, &["rev-parse", "--show-toplevel"])?;
    canonical(Path::new(output.trim_end_matches(['\r', '\n'])))
}

fn validate(data_dir: &Path, workspace: &TaskWorkspace) -> Result<Option<PathBuf>, String> {
    let handle = &workspace.handle;
    if !workspace
        .dir_id
        .strip_prefix("task-")
        .is_some_and(|id| id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        || handle.branch != format!("oint/{}", workspace.dir_id)
        || handle.branch == workspace.target_branch
        || !matches!(handle.base_commit.len(), 40 | 64)
        || !handle
            .base_commit
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("任务工作区标识无效".into());
    }
    let Some(task) = validate_identity(
        data_dir,
        &workspace.dir_id,
        &handle.branch,
        &handle.cwd,
        &handle.git_root,
    )?
    else {
        return Ok(None);
    };
    let root = canonical(Path::new(&handle.git_root))?;
    if path_text(&task)? != handle.worktree_path
        || path_text(&root)? != handle.git_root
        || !task
            .join(".git")
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file())
        || top(&task)? != task
        || top(&root)? != root
        || root == task
    {
        return Err("任务工作区路径与原仓库不匹配".into());
    }
    let listing = git(&root, &["worktree", "list", "--porcelain", "-z"])?;
    let branch = format!("branch refs/heads/{}", handle.branch);
    if !listing.split("\0\0").any(|record| {
        let mut fields = record.split('\0');
        fields
            .next()
            .and_then(|line| line.strip_prefix("worktree "))
            .is_some_and(|path| Path::new(path) == Path::new(&handle.worktree_path))
            && fields.any(|field| field == branch)
    }) || !ancestor(&task, &handle.base_commit, "HEAD")?
    {
        return Err("任务工作区未在原仓库登记或已偏离任务基线".into());
    }
    Ok(Some(task))
}

/// Project removal must preflight every task before removing the first one.
/// Only the explicit confirmation for deleting a single task permits discard.
pub fn check_removable(
    data_dir: &Path,
    workspace: &TaskWorkspace,
    discard: bool,
) -> Result<Option<PathBuf>, String> {
    let task = validate(data_dir, workspace)?;
    if !discard && let Some(path) = &task {
        let root = Path::new(&workspace.handle.git_root);
        let target = local_branch_tip(root, &workspace.target_branch)?;
        if dirty(path)? || operation(path)?.is_some() || !ancestor(path, "HEAD", &target)? {
            return Err("任务工作区有未提交或未合并的更改，请先完成合并或确认删除任务".into());
        }
    }
    Ok(task)
}

fn dirty(root: &Path) -> Result<bool, String> {
    Ok(!git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )?
    .is_empty())
}

fn operation(root: &Path) -> Result<Option<&'static str>, String> {
    let directory = git(root, &["rev-parse", "--absolute-git-dir"])?;
    let directory = Path::new(directory.trim_end_matches(['\r', '\n']));
    for name in [
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
        "MERGE_HEAD",
    ] {
        if directory
            .join(name)
            .try_exists()
            .map_err(|error| error.to_string())?
        {
            return Ok(Some(name));
        }
    }
    Ok(None)
}

fn conflicts(task: &Path) -> Result<Vec<String>, String> {
    Ok(
        git(task, &["diff", "--name-only", "--diff-filter=U", "-z"])?
            .split_terminator('\0')
            .map(str::to_owned)
            .collect(),
    )
}

fn waiting(reason: &str) -> TaskMerge {
    TaskMerge::Waiting {
        reason: reason.to_owned(),
    }
}

fn target_ready(root: &Path, target: &str) -> Result<Option<TaskMerge>, String> {
    if branch(root)?.as_deref() != Some(target) {
        return Ok(Some(waiting(&format!("请将项目切回任务目标分支 {target}"))));
    }
    if operation(root)?.is_some() || dirty(root)? {
        return Ok(Some(waiting(
            "项目工作区有未提交更改或未完成的 Git 操作，请处理后重试",
        )));
    }
    Ok(None)
}

pub fn verified_cwd(
    project_path: &Path,
    data_dir: &Path,
    workspace: &TaskWorkspace,
) -> Result<PathBuf, String> {
    let task = validate(data_dir, workspace)?.ok_or("任务工作区不存在")?;
    let handle = &workspace.handle;
    let root = canonical(Path::new(&handle.git_root))?;
    let project = canonical(project_path)?;
    let prefix = project
        .strip_prefix(&root)
        .map_err(|_| "项目不属于任务原仓库")?;
    let cwd = canonical(Path::new(&handle.cwd))?;
    if task.join(prefix) != cwd
        || path_text(&cwd)? != handle.cwd
        || (!prefix.as_os_str().is_empty() && (top(&project)? != root || top(&cwd)? != task))
    {
        return Err("任务工作区与项目目录不匹配".into());
    }
    Ok(PathBuf::from(&handle.cwd))
}

pub fn integrate(
    project_path: &Path,
    data_dir: &Path,
    workspace: &TaskWorkspace,
    title: &str,
    resolve_conflict: bool,
) -> Result<TaskMerge, String> {
    verified_cwd(project_path, data_dir, workspace)?;
    let handle = &workspace.handle;
    let root = Path::new(&handle.git_root);
    let task = PathBuf::from(&handle.worktree_path);
    let files = conflicts(&task)?;
    if !files.is_empty() {
        return Ok(TaskMerge::Conflict {
            files,
            reason: "任务工作区仍有冲突，请解决并暂存后重试".into(),
        });
    }
    let message = format!("任务：{}", title.trim());
    match operation(&task)? {
        Some("MERGE_HEAD") => {
            commit_with_fallback_identity(&task, &[], &message)?;
        }
        Some(_) => return Ok(waiting("请先完成任务工作区中进行的 Git 操作")),
        None => {}
    }
    crate::commit_worktree_changes(&task, &message)?;
    let mut commit = head(&task)?;
    if commit == handle.base_commit {
        return Ok(TaskMerge::Completed { commit });
    }
    if let Some(blocked) = target_ready(root, &workspace.target_branch)? {
        return Ok(blocked);
    }
    let target = head(root)?;
    if ancestor(root, &commit, &target)? {
        return Ok(TaskMerge::Completed { commit: target });
    }
    if !ancestor(root, &handle.base_commit, &target)? {
        return Ok(waiting("目标分支历史已改变，请手动检查任务基线"));
    }
    if !ancestor(root, &target, &commit)? {
        let result = worktree_git_raw(
            &task,
            &[
                "-c",
                "user.name=Oint",
                "-c",
                "user.email=oint@local",
                "merge",
                "--no-commit",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--no-squash",
                &target,
            ],
        )?;
        if !result.success {
            let files = conflicts(&task)?;
            if files.is_empty() {
                return Err(format!("合入目标分支失败：{}", result.stderr.trim()));
            }
            let reason = if resolve_conflict {
                "请在任务工作区解决冲突并暂存后重试"
            } else {
                worktree_git(&task, &["merge", "--abort"])?;
                "合并冲突，已保留任务提交，请在任务工作区手动合入目标分支"
            };
            return Ok(TaskMerge::Conflict {
                files,
                reason: reason.into(),
            });
        }
        commit_with_fallback_identity(&task, &[], &message)?;
        commit = head(&task)?;
    }
    verified_cwd(project_path, data_dir, workspace)?;
    if dirty(&task)? || head(&task)? != commit {
        return Ok(waiting("任务工作区已发生变化，请检查后重试"));
    }
    if let Some(blocked) = target_ready(root, &workspace.target_branch)? {
        return Ok(blocked);
    }
    if head(root)? != target {
        return Ok(waiting("目标分支已更新，请重新合并"));
    }
    let result = worktree_git_raw(
        root,
        &[
            "merge",
            "--ff-only",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-squash",
            &commit,
        ],
    )?;
    if !result.success {
        return Ok(waiting(&format!(
            "项目无法快进合并：{}",
            result.stderr.trim()
        )));
    }
    if head(root)? != commit || branch(root)?.as_deref() != Some(&workspace.target_branch) {
        return Ok(waiting("目标分支已发生变化，请确认合并结果"));
    }
    Ok(TaskMerge::Completed { commit })
}

pub fn remove(data_dir: &Path, workspace: &TaskWorkspace, discard: bool) -> Result<(), String> {
    let Some(task) = check_removable(data_dir, workspace, discard)? else {
        return Ok(());
    };
    let handle = &workspace.handle;
    let root = Path::new(&handle.git_root);
    let path = path_text(&task)?;
    if discard {
        worktree_git(root, &["worktree", "remove", "--force", &path])?;
        worktree_git(root, &["branch", "-D", &handle.branch])?;
    } else {
        worktree_git(root, &["worktree", "remove", &path])?;
        let remote = format!("branch.{}.remote=.", handle.branch);
        let upstream = format!(
            "branch.{}.merge=refs/heads/{}",
            handle.branch, workspace.target_branch
        );
        worktree_git(
            root,
            &[
                "-c",
                &remote,
                "-c",
                &upstream,
                "branch",
                "-d",
                "--",
                &handle.branch,
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    mod candidate;

    struct Repo {
        project: PathBuf,
        data: PathBuf,
    }

    impl Repo {
        fn new() -> Self {
            let data = std::env::temp_dir().join(format!(
                "oint-task-{:016x}",
                RandomState::new().hash_one(())
            ));
            let project = data.join("project");
            fs::create_dir(&data).unwrap();
            fs::create_dir(&project).unwrap();
            Self { project, data }
        }

        fn start(&self) -> TaskWorkspace {
            fs::write(self.project.join("shared.txt"), "base").unwrap();
            crate::init_repository(&self.project, true).unwrap();
            create(&self.project, &self.data, "task-1").unwrap()
        }

        fn integrate(&self, workspace: &TaskWorkspace, resolve: bool) -> TaskMerge {
            integrate(&self.project, &self.data, workspace, "测试任务", resolve).unwrap()
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.data);
        }
    }

    #[test]
    fn requires_attached_committed_head_and_isolates_repeated_tasks() {
        let repo = Repo::new();
        let root = &repo.project;
        let start = || create(root, &repo.data, "task-1");
        assert!(start().is_err());
        assert!(!root.join(".git").exists());
        crate::init_repository(root, false).unwrap();
        assert!(start().is_err());
        let workspace = repo.start();
        let another = start().unwrap();
        assert_ne!(workspace.handle.branch, another.handle.branch);
        assert_ne!(workspace.dir_id, another.dir_id);
        fs::write(root.join("shared.txt"), "uncommitted").unwrap();
        assert!(
            matches!(repo.integrate(&workspace, false), TaskMerge::Completed { commit } if commit == workspace.handle.base_commit)
        );
        assert_eq!(
            fs::read_to_string(root.join("shared.txt")).unwrap(),
            "uncommitted"
        );
        worktree_git(root, &["checkout", "--detach"]).unwrap();
        assert!(start().is_err());
    }

    #[test]
    fn reopen_pins_latest_local_target_without_switching_project_branch() {
        let repo = Repo::new();
        let root = &repo.project;
        let first = repo.start();
        remove(&repo.data, &first, false).unwrap();
        assert!(verified_cwd(root, &repo.data, &first).is_err());
        worktree_git(root, &["branch", "other"]).unwrap();
        fs::write(root.join("shared.txt"), "latest").unwrap();
        crate::commit_worktree_changes(root, "new target tip").unwrap();
        let latest = head(root).unwrap();
        worktree_git(root, &["checkout", "other"]).unwrap();
        worktree_git(root, &["tag", "refs/heads/missing"]).unwrap();
        let reopen = |target| create_on_branch(root, &repo.data, "task-1", target);
        assert!(reopen("missing").is_err());
        assert!(reopen("@{-1}").is_err());
        assert!(reopen("HEAD").is_err());
        let workspace = reopen(&first.target_branch).unwrap();
        assert_ne!(workspace.dir_id, first.dir_id);
        assert_eq!(workspace.target_branch, first.target_branch);
        assert_eq!(workspace.handle.base_commit, latest);
        let cwd = verified_cwd(root, &repo.data, &workspace).unwrap();
        assert_eq!(
            fs::read_to_string(cwd.join("shared.txt")).unwrap(),
            "latest"
        );
        fs::write(cwd.join("reopened.txt"), "pending").unwrap();
        assert!(matches!(
            repo.integrate(&workspace, false),
            TaskMerge::Waiting { .. }
        ));
        assert_eq!(branch(root).unwrap().as_deref(), Some("other"));
        assert_eq!(head(root).unwrap(), first.handle.base_commit);
        assert!(!root.join("reopened.txt").exists());
    }

    #[test]
    fn no_change_cleanup_uses_fixed_target_not_older_checkout() {
        let repo = Repo::new();
        let root = &repo.project;
        let older = crate::init_repository(root, true).unwrap();
        worktree_git(root, &["branch", "older"]).unwrap();
        commit_with_fallback_identity(root, &["--allow-empty"], "advance target").unwrap();
        let workspace = create(root, &repo.data, "empty").unwrap();
        let task = Path::new(&workspace.handle.worktree_path);
        worktree_git(root, &["checkout", "older"]).unwrap();
        fs::write(root.join("local.txt"), "user work").unwrap();

        assert!(matches!(
            repo.integrate(&workspace, false),
            TaskMerge::Completed { commit } if commit == workspace.handle.base_commit
        ));
        remove(&repo.data, &workspace, false).unwrap();
        assert!(!task.exists());
        let reference = format!("refs/heads/{}", workspace.handle.branch);
        assert_eq!(
            git_raw(root, &["show-ref", "--verify", "--quiet", &reference])
                .unwrap()
                .status_code,
            Some(1)
        );
        assert_eq!(branch(root).unwrap().as_deref(), Some("older"));
        assert_eq!(head(root).unwrap(), older.head_commit);
        assert_eq!(
            local_branch_tip(root, &workspace.target_branch).unwrap(),
            workspace.handle.base_commit
        );
        assert_eq!(
            fs::read_to_string(root.join("local.txt")).unwrap(),
            "user work"
        );
    }

    #[test]
    fn verified_cwd_checks_persisted_subproject_and_rejects_nested_repository() {
        let repo = Repo::new();
        let nested = repo.project.join("nested");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join("file.txt"), "base").unwrap();
        crate::init_repository(&repo.project, true).unwrap();
        let workspace = create(&nested, &repo.data, "nested").unwrap();
        let cwd = verified_cwd(&nested, &repo.data, &workspace).unwrap();
        assert_eq!(cwd, Path::new(&workspace.handle.cwd));
        assert!(verified_cwd(&repo.project, &repo.data, &workspace).is_err());
        let mut tampered = workspace.clone();
        tampered.handle.cwd = workspace.handle.worktree_path.clone();
        assert!(verified_cwd(&nested, &repo.data, &tampered).is_err());
        worktree_git(&cwd, &["init", "--quiet"]).unwrap();
        assert!(verified_cwd(&nested, &repo.data, &workspace).is_err());
    }

    #[test]
    fn review_covers_entire_verified_task_not_registered_subdirectory_or_main_checkout() {
        let repo = Repo::new();
        let nested = repo.project.join("nested");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join("file.txt"), "base").unwrap();
        crate::init_repository(&repo.project, true).unwrap();
        let workspace = create(&nested, &repo.data, "nested").unwrap();
        let task = Path::new(&workspace.handle.worktree_path);
        fs::write(task.join("outside.txt"), "task only").unwrap();
        fs::write(task.join("nested/file.txt"), "task change").unwrap();
        fs::write(repo.project.join("outside.txt"), "project only").unwrap();
        fs::write(nested.join("file.txt"), "project change").unwrap();
        let review = || TaskReview::new(&nested, &repo.data, &workspace).unwrap();
        let (snapshot, committed) = review().overview().unwrap();
        assert_eq!(snapshot.branch, workspace.handle.branch);
        assert!(committed.is_empty());
        assert_eq!(snapshot.files.len(), 2);
        for (path, expected) in [
            ("nested/file.txt", "+task change"),
            ("outside.txt", "+task only"),
        ] {
            assert!(snapshot.files.iter().any(|file| file.path == path));
            let patch = review().patch(path.into(), "changes".into()).unwrap();
            assert!(patch.contains(expected) && !patch.contains("project"));
        }
        assert!(
            review()
                .patch("../outside.txt".into(), "changes".into())
                .is_err()
        );
        assert!(TaskReview::new(&repo.project, &repo.data, &workspace).is_err());
        let mut tampered = workspace.clone();
        tampered.handle.worktree_path = workspace.handle.git_root.clone();
        assert!(TaskReview::new(&nested, &repo.data, &tampered).is_err());
        let ordinary = crate::overview(nested.clone()).unwrap();
        assert_eq!(ordinary.files.len(), 1);
        assert_eq!(ordinary.files[0].path, "file.txt");
        assert!(crate::patch(nested.clone(), "file.txt".into(), "committed".into()).is_err());

        let result = integrate(&nested, &repo.data, &workspace, "task", false);
        assert!(matches!(result.unwrap(), TaskMerge::Waiting { .. }));
        let (snapshot, committed) = review().overview().unwrap();
        assert!(snapshot.files.is_empty());
        assert_eq!(committed.len(), 2);
        let patch = review()
            .patch("outside.txt".into(), "committed".into())
            .unwrap();
        assert!(patch.contains("+task only") && !patch.contains("project only"));
        assert_eq!(head(&repo.project).unwrap(), workspace.handle.base_commit);
    }

    #[test]
    fn review_separates_agent_commits_from_later_edits_and_target_commits() {
        let repo = Repo::new();
        let workspace = repo.start();
        let task = Path::new(&workspace.handle.worktree_path);
        let review = || TaskReview::new(&repo.project, &repo.data, &workspace).unwrap();
        fs::write(task.join("shared.txt"), "committed").unwrap();
        crate::commit_worktree_changes(task, "agent").unwrap();
        fs::write(repo.project.join("parallel.txt"), "parallel").unwrap();
        crate::commit_worktree_changes(&repo.project, "parallel").unwrap();
        let target = head(&repo.project).unwrap();
        worktree_git(
            task,
            &[
                "-c",
                "user.name=Oint",
                "-c",
                "user.email=oint@local",
                "merge",
                "--no-commit",
                &target,
            ],
        )
        .unwrap();
        commit_with_fallback_identity(task, &[], "merge target").unwrap();
        let tip = head(task).unwrap();
        fs::write(task.join("shared.txt"), "staged").unwrap();
        worktree_git(task, &["add", "shared.txt"]).unwrap();
        fs::write(task.join("shared.txt"), "unstaged").unwrap();
        let before = git(task, &["ls-files", "--stage"]).unwrap();
        let (snapshot, committed) = review().overview().unwrap();
        assert_eq!(snapshot.files.len(), 1);
        assert_eq!(committed.len(), 1);
        assert_eq!(committed[0].path, "shared.txt");
        assert_eq!(committed[0].combined.as_ref().unwrap().added, 1);
        for (mode, removed, added) in [
            ("committed", "-base", "+committed"),
            ("staged", "-committed", "+staged"),
            ("changes", "-staged", "+unstaged"),
            ("combined", "-committed", "+unstaged"),
        ] {
            let patch = review().patch("shared.txt".into(), mode.into()).unwrap();
            assert!(patch.contains(removed) && patch.contains(added), "{patch}");
        }
        assert!(
            review()
                .patch("parallel.txt".into(), "committed".into())
                .is_err()
        );
        assert_eq!(git(task, &["ls-files", "--stage"]).unwrap(), before);
        assert_eq!(head(task).unwrap(), tip);
        assert_eq!(head(&repo.project).unwrap(), target);
        assert_eq!(
            fs::read_to_string(task.join("shared.txt")).unwrap(),
            "unstaged"
        );
    }

    #[test]
    fn waits_for_clean_fixed_branch_then_merges_target_into_task_and_fast_forwards() {
        let repo = Repo::new();
        let workspace = repo.start();
        let root = &repo.project;
        let task = Path::new(&workspace.handle.cwd);
        fs::write(task.join("task.txt"), "task").unwrap();
        fs::write(root.join("local.txt"), "local").unwrap();
        assert!(matches!(
            repo.integrate(&workspace, false),
            TaskMerge::Waiting { .. }
        ));
        assert_eq!(head(root).unwrap(), workspace.handle.base_commit);
        assert_eq!(fs::read_to_string(root.join("local.txt")).unwrap(), "local");
        assert!(!root.join("task.txt").exists());
        assert!(!dirty(task).unwrap());
        let task_commit = head(task).unwrap();
        assert!(remove(&repo.data, &workspace, false).is_err());
        crate::commit_worktree_changes(root, "parallel work").unwrap();
        let target = head(root).unwrap();
        worktree_git(root, &["checkout", "-b", "other"]).unwrap();
        assert!(matches!(
            repo.integrate(&workspace, false),
            TaskMerge::Waiting { .. }
        ));
        assert_eq!(head(root).unwrap(), target);
        worktree_git(root, &["checkout", &workspace.target_branch]).unwrap();
        let TaskMerge::Completed { commit } = repo.integrate(&workspace, false) else {
            panic!("expected fast-forward");
        };
        assert_eq!(commit, head(root).unwrap());
        assert_eq!(commit, head(task).unwrap());
        assert_eq!(
            git(root, &["rev-parse", "HEAD^1"]).unwrap().trim(),
            task_commit
        );
        assert_eq!(git(root, &["rev-parse", "HEAD^2"]).unwrap().trim(), target);
        assert_eq!(fs::read_to_string(root.join("task.txt")).unwrap(), "task");
        assert_eq!(fs::read_to_string(root.join("local.txt")).unwrap(), "local");
        remove(&repo.data, &workspace, false).unwrap();
        assert!(!task.exists());
        assert!(git(root, &["rev-parse", "--verify", &workspace.handle.branch]).is_err());
        remove(&repo.data, &workspace, false).unwrap();
    }

    #[test]
    fn conflict_stays_in_task_only_when_requested_and_retries_require_resolution() {
        let repo = Repo::new();
        let workspace = repo.start();
        let root = &repo.project;
        let task = Path::new(&workspace.handle.cwd);
        fs::write(task.join("shared.txt"), "task").unwrap();
        fs::write(root.join("shared.txt"), "project").unwrap();
        crate::commit_worktree_changes(root, "parallel work").unwrap();
        let target = head(root).unwrap();
        assert!(
            matches!(repo.integrate(&workspace, false), TaskMerge::Conflict { files, .. } if files == ["shared.txt"])
        );
        assert_eq!(operation(task).unwrap(), None);
        assert_eq!(fs::read_to_string(task.join("shared.txt")).unwrap(), "task");
        let saved = head(task).unwrap();
        for _ in 0..2 {
            assert!(
                matches!(repo.integrate(&workspace, true), TaskMerge::Conflict { files, .. } if files == ["shared.txt"])
            );
            assert_eq!(head(task).unwrap(), saved);
            assert_eq!(operation(task).unwrap(), Some("MERGE_HEAD"));
            assert_eq!(operation(root).unwrap(), None);
            assert!(!dirty(root).unwrap());
            assert_eq!(head(root).unwrap(), target);
            assert_eq!(
                fs::read_to_string(root.join("shared.txt")).unwrap(),
                "project"
            );
        }
        fs::write(task.join("shared.txt"), "task").unwrap();
        worktree_git(task, &["add", "--", "shared.txt"]).unwrap();
        assert!(matches!(
            repo.integrate(&workspace, true),
            TaskMerge::Completed { .. }
        ));
        assert_eq!(fs::read_to_string(root.join("shared.txt")).unwrap(), "task");
        assert!(ancestor(root, &target, "HEAD").unwrap());
    }

    #[test]
    fn subproject_rejects_wrong_root_and_does_not_overwrite_ignored_files() {
        let repo = Repo::new();
        let root = &repo.project;
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join(".gitignore"), "local.txt\n").unwrap();
        crate::init_repository(root, true).unwrap();
        let workspace = create(&nested, &repo.data, "nested").unwrap();
        let task = Path::new(&workspace.handle.cwd);
        fs::write(task.join("local.txt"), "task").unwrap();
        worktree_git(task, &["add", "-f", "--", "local.txt"]).unwrap();
        fs::write(nested.join("local.txt"), "private").unwrap();
        assert!(integrate(root, &repo.data, &workspace, "task", false).is_err());
        let result = integrate(&nested, &repo.data, &workspace, "task", false).unwrap();
        assert!(matches!(result, TaskMerge::Waiting { .. }), "{result:?}");
        assert_eq!(
            fs::read_to_string(nested.join("local.txt")).unwrap(),
            "private"
        );
        assert_eq!(head(root).unwrap(), workspace.handle.base_commit);
    }

    #[test]
    fn discard_requires_verified_generated_workspace_even_with_dirty_files() {
        let repo = Repo::new();
        let workspace = repo.start();
        let task = Path::new(&workspace.handle.cwd);
        fs::write(task.join("pending.txt"), "pending").unwrap();
        assert!(remove(&repo.data, &workspace, false).is_err());
        let mut tampered = workspace.clone();
        tampered.handle.worktree_path = workspace.handle.git_root.clone();
        assert!(remove(&repo.data, &tampered, true).is_err());
        assert!(integrate(&repo.project, &repo.data, &tampered, "test", false).is_err());
        worktree_git(task, &["checkout", "-b", "other"]).unwrap();
        assert!(remove(&repo.data, &workspace, true).is_err());
        assert!(task.join("pending.txt").exists());
        worktree_git(task, &["checkout", &workspace.handle.branch]).unwrap();
        remove(&repo.data, &workspace, true).unwrap();
        assert!(!task.exists());
        assert_eq!(
            fs::read_to_string(repo.project.join("shared.txt")).unwrap(),
            "base"
        );
    }
}
