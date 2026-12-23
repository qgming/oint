use nsh_core::prelude::*;
use std::path::PathBuf;

#[derive(Clone, Debug, JsObject)]
pub struct ChangeStats {
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
}

impl From<oint_git::ChangeStats> for ChangeStats {
    fn from(value: oint_git::ChangeStats) -> Self {
        Self {
            added: value.added,
            removed: value.removed,
            binary: value.binary,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct ChangeFile {
    pub path: String,
    pub old_path: String,
    pub index: String,
    pub worktree: String,
    pub conflicted: bool,
    pub staged: Option<ChangeStats>,
    pub changes: Option<ChangeStats>,
    pub combined: Option<ChangeStats>,
}

impl From<oint_git::ChangeFile> for ChangeFile {
    fn from(value: oint_git::ChangeFile) -> Self {
        Self {
            path: value.path,
            old_path: value.old_path,
            index: value.index,
            worktree: value.worktree,
            conflicted: value.conflicted,
            staged: value.staged.map(Into::into),
            changes: value.changes.map(Into::into),
            combined: value.combined.map(Into::into),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct GitOverview {
    pub branch: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
    pub detached: bool,
    pub unborn: bool,
    pub truncated: bool,
    pub files: Vec<ChangeFile>,
}

impl From<oint_git::GitOverview> for GitOverview {
    fn from(value: oint_git::GitOverview) -> Self {
        Self {
            branch: value.branch,
            upstream: value.upstream,
            ahead: value.ahead,
            behind: value.behind,
            detached: value.detached,
            unborn: value.unborn,
            truncated: value.truncated,
            files: value.files.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct GitBranchItem {
    pub name: String,
    #[prop(ts = "\"local\" | \"remote\" | \"tag\"")]
    pub kind: String,
    pub current: bool,
    pub upstream: String,
    pub updated_at: i64,
}

impl From<oint_git::GitBranchItem> for GitBranchItem {
    fn from(value: oint_git::GitBranchItem) -> Self {
        Self {
            name: value.name,
            kind: value.kind,
            current: value.current,
            upstream: value.upstream,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct GitBranchesView {
    pub local: Vec<GitBranchItem>,
    pub remote: Vec<GitBranchItem>,
    pub tags: Vec<GitBranchItem>,
}

impl From<oint_git::GitBranchesView> for GitBranchesView {
    fn from(value: oint_git::GitBranchesView) -> Self {
        Self {
            local: value.local.into_iter().map(Into::into).collect(),
            remote: value.remote.into_iter().map(Into::into).collect(),
            tags: value.tags.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Debug, JsObject)]
pub struct GitRepoProbe {
    pub is_git_repo: bool,
    pub unborn: bool,
    pub git_root: String,
    pub branch: String,
    pub head_commit: String,
    pub subproject_prefix: String,
}

impl From<oint_git::RepoProbe> for GitRepoProbe {
    fn from(value: oint_git::RepoProbe) -> Self {
        Self {
            is_git_repo: value.is_git_repo,
            unborn: value.unborn,
            git_root: value.git_root,
            branch: value.branch,
            head_commit: value.head_commit,
            subproject_prefix: value.subproject_prefix,
        }
    }
}

pub fn probe(root: PathBuf) -> Result<GitRepoProbe, String> {
    oint_git::probe(&root).map(Into::into)
}

pub fn init_repository(root: PathBuf, create_initial_commit: bool) -> Result<GitRepoProbe, String> {
    oint_git::init_repository(&root, create_initial_commit).map(Into::into)
}

pub fn overview(root: PathBuf) -> Result<GitOverview, String> {
    oint_git::overview(root).map(Into::into)
}

pub fn patch(root: PathBuf, path: String, mode: String) -> Result<String, String> {
    oint_git::patch(root, path, mode)
}

pub fn stage(root: PathBuf, path: String, value: bool) -> Result<GitOverview, String> {
    oint_git::stage(root, path, value).map(Into::into)
}

pub fn stage_all(root: PathBuf, value: bool) -> Result<GitOverview, String> {
    oint_git::stage_all(root, value).map(Into::into)
}

pub fn commit(root: PathBuf, message: String, amend: bool) -> Result<GitOverview, String> {
    oint_git::commit(root, message, amend).map(Into::into)
}

pub fn branches(root: PathBuf) -> Result<GitBranchesView, String> {
    oint_git::branches(root).map(Into::into)
}

pub fn checkout(root: PathBuf, name: String, kind: String) -> Result<GitOverview, String> {
    oint_git::checkout(root, name, kind).map(Into::into)
}

pub fn create_branch(root: PathBuf, name: String) -> Result<GitOverview, String> {
    oint_git::create_branch(root, name).map(Into::into)
}

pub fn sync(root: PathBuf, action: String) -> Result<GitOverview, String> {
    oint_git::sync(root, action).map(Into::into)
}
