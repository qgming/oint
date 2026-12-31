use super::{
    TaskWorkspace, branch, conflicts, dirty, git_raw, head, local_branch_tip, operation,
    verified_cwd, worktree_git,
};
use std::path::Path;

fn candidate_task<'a>(
    project_path: &Path,
    data_dir: &Path,
    workspace: &'a TaskWorkspace,
) -> Result<&'a Path, String> {
    verified_cwd(project_path, data_dir, workspace)?;
    // A registered project can be a subdirectory; snapshot the whole verified worktree.
    let task = Path::new(&workspace.handle.worktree_path);
    if !conflicts(task)?.is_empty() {
        return Err("任务工作区仍有未解决的冲突".into());
    }
    if operation(task)?.is_some() {
        return Err("请先完成任务工作区中进行的 Git 操作".into());
    }
    Ok(task)
}

fn candidate_head(task: &Path, base: &str) -> Result<String, String> {
    if dirty(task)? {
        return Err("任务工作区有未提交的更改，请重新生成候选提交".into());
    }
    let tip = head(task)?;
    // Empty commits and changes reverted back to the baseline are not deliverables.
    let diff = git_raw(
        task,
        &[
            "diff",
            "--quiet",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            base,
            &tip,
            "--",
        ],
    )?;
    match diff.status_code {
        Some(1) => Ok(tip),
        Some(0) => Err("任务工作区与任务基线没有差异".into()),
        _ => Err(format!("无法验证候选提交差异：{}", diff.stderr.trim())),
    }
}

/// Save the task's changes without merging, switching branches or removing the worktree.
pub fn snapshot_candidate(
    project_path: &Path,
    data_dir: &Path,
    workspace: &TaskWorkspace,
    title: &str,
) -> Result<String, String> {
    let task = candidate_task(project_path, data_dir, workspace)?;
    crate::commit_worktree_changes(task, &format!("任务：{}", title.trim()))?;
    candidate_head(task, &workspace.handle.base_commit)
}

/// Pin the exact reviewed task HEAD to an independent local branch. Never move an existing ref.
pub fn publish_candidate(
    project_path: &Path,
    data_dir: &Path,
    workspace: &TaskWorkspace,
    commit: &str,
) -> Result<String, String> {
    let task = candidate_task(project_path, data_dir, workspace)?;
    // Compare against Git's full object ID, never resolve caller input as a revision.
    let tip = candidate_head(task, &workspace.handle.base_commit)?;
    if tip != commit {
        return Err("候选提交无效或已过期，请重新生成候选提交".into());
    }
    let name = format!("oint/result-{}-{tip:.12}", workspace.dir_id);
    let reference = format!("refs/heads/{name}");
    if git_raw(task, &["symbolic-ref", "--quiet", &reference])?.status_code != Some(1) {
        return Err("成果分支不能是符号引用".into());
    }
    // Never create a ref under the project's unborn HEAD. An empty old OID
    // makes creation atomic; a concurrent retry may already have pinned this tip.
    let root = Path::new(&workspace.handle.git_root);
    let result = if name == workspace.target_branch || branch(root)?.as_deref() == Some(&name) {
        Err("成果分支与项目分支同名".to_owned())
    } else {
        worktree_git(task, &["update-ref", "--no-deref", &reference, &tip, ""])
    };
    if let Err(error) = result {
        match local_branch_tip(task, &name) {
            Ok(existing) if existing == tip => {}
            Ok(_) => return Err(format!("成果分支 {name} 已指向其他提交，不会覆盖")),
            Err(_) => return Err(error),
        }
    }
    Ok(name)
}
