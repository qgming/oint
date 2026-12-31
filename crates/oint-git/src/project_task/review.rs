use super::{TaskWorkspace, ancestor, git, head, local_branch_tip, verified_cwd};
use crate::{ChangeFile, GitOverview, parse, status_diff};
use std::path::{Path, PathBuf};

pub struct TaskReview {
    root: PathBuf,
    base: String,
    tip: String,
}

impl TaskReview {
    pub fn new(project: &Path, data: &Path, workspace: &TaskWorkspace) -> Result<Self, String> {
        verified_cwd(project, data, workspace)?;
        let root = PathBuf::from(&workspace.handle.worktree_path);
        let tip = head(&root)?;
        let baseline = &workspace.handle.base_commit;
        let base = if tip != *baseline
            && let Ok(target) = local_branch_tip(&root, &workspace.target_branch)
            && ancestor(&root, baseline, &target)?
        {
            git(&root, &["merge-base", &target, &tip])?
                .trim()
                .to_owned()
        } else {
            baseline.clone()
        };
        Ok(Self { root, base, tip })
    }

    fn diff(&self, options: &[&str], paths: &[&str]) -> Result<String, String> {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            "--ignore-submodules=none",
        ];
        args.extend_from_slice(options);
        args.extend([self.base.as_str(), self.tip.as_str(), "--"]);
        args.extend_from_slice(paths);
        git(&self.root, &args)
    }

    fn committed(&self) -> Result<(Vec<ChangeFile>, bool), String> {
        if self.base == self.tip {
            return Ok((Vec::new(), false));
        }
        let names = self.diff(&["--name-status", "-z"], &[])?;
        let mut records = names.split_terminator('\0');
        let mut files = Vec::new();
        while let Some(status) = records.next() {
            if files.len() == parse::MAX_FILES {
                return Ok((files, true));
            }
            let code = status.get(..1).ok_or("无效的任务提交状态")?;
            let old_path = if matches!(code, "R" | "C") {
                records.next().ok_or("缺少原始 Git 路径")?
            } else {
                ""
            };
            let path = records.next().ok_or("缺少任务提交路径")?;
            files.push(ChangeFile {
                path: path.into(),
                old_path: old_path.into(),
                index: code.into(),
                worktree: " ".into(),
                conflicted: false,
                staged: None,
                changes: None,
                combined: None,
            });
        }
        Ok((files, false))
    }

    pub fn overview(self) -> Result<(GitOverview, Vec<ChangeFile>), String> {
        let (mut files, truncated) = self.committed()?;
        if !files.is_empty() {
            let mut stats = parse::stats(&self.diff(&["--numstat", "-z"], &[])?)?;
            for file in &mut files {
                file.combined = stats.remove(&file.path);
            }
        }
        let mut overview = status_diff::overview(self.root)?;
        overview.truncated |= truncated;
        Ok((overview, files))
    }

    pub fn patch(self, path: String, mode: String) -> Result<String, String> {
        if mode != "committed" {
            return status_diff::patch(self.root, path, mode);
        }
        status_diff::validate_path(&path)?;
        let file = self
            .committed()?
            .0
            .into_iter()
            .find(|file| file.path == path)
            .ok_or("任务提交已更改，请刷新列表。")?;
        let mut paths = vec![file.path.as_str()];
        if !file.old_path.is_empty() {
            paths.push(&file.old_path);
        }
        self.diff(&[], &paths)
    }
}
