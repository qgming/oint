//! Invalidate Git views without polling, running status, or sending paths to JS.
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
        mpsc as std_mpsc,
    },
    time::Duration,
};

use notify::{
    Config, Event, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher,
    event::{ModifyKind, RenameMode},
};
use nsh_core::prelude::*;
use tokio::sync::mpsc;

use crate::git::{ReviewRoot, review_root};

const DIRTY: u8 = 1;
const FAILED: u8 = 2;
const DEBOUNCE: Duration = Duration::from_millis(200);

/// Returns false on failure so callers can fall back to on-demand refresh.
pub(super) async fn listen(sys: &System, project_id: &str, listener: &Callback<String>) -> bool {
    // The file browser accepts an empty ID for the user's home. Never watch it.
    if project_id.is_empty() {
        return false;
    }
    let Ok(root) = review_root(sys, project_id).await else {
        return false;
    };
    let Ok((mut events, wake, _stopped)) = start(root).await else {
        return false;
    };
    // Dropping this signal wakes the worker, which owns and drops the native
    // watcher. In particular, cancellation of listen never drops it here.
    // Subscribe first, then notify. Any event racing setup is already queued.
    listener.post(project_id.to_owned());
    loop {
        if events.recv().await.is_none() {
            return false;
        }
        timer(DEBOUNCE).await;
        let state = wake_flags(&wake);
        if state & FAILED != 0 {
            return false;
        }
        if state & DIRTY != 0 {
            listener.post(project_id.to_owned());
        }
    }
}

struct Wake {
    flags: AtomicU8,
    events: mpsc::Sender<()>,
}

struct StopWorker(std_mpsc::Sender<()>);

impl Drop for StopWorker {
    fn drop(&mut self) {
        // This only signals. The worker owns the watcher and performs its Drop.
        let _ = self.0.send(());
    }
}

fn signal(wake: &Wake, state: u8) {
    wake.flags.fetch_or(state, Ordering::AcqRel);
    // Coalesce storms into at most one queued wakeup; this callback never waits.
    let _ = wake.events.try_send(());
}

fn wake_flags(wake: &Wake) -> u8 {
    wake.flags.swap(0, Ordering::AcqRel)
}

/// The worker owns the watcher for its entire lifetime; cancelling registration
/// signals the worker to release it without dropping it on the engine thread.
async fn start(root: ReviewRoot) -> Result<(mpsc::Receiver<()>, Arc<Wake>, StopWorker), ()> {
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let (events_tx, events) = mpsc::channel(1);
    let wake = Arc::new(Wake {
        flags: AtomicU8::new(0),
        events: events_tx,
    });
    let worker_wake = wake.clone();
    let (stop_tx, stop_rx) = std_mpsc::channel();
    let stopped = StopWorker(stop_tx);
    let _worker = blocking(move || {
        let setup = start_watcher(root, worker_wake);
        match setup {
            Ok(watcher) => {
                if ready_tx.send(Ok(())).is_ok() {
                    let _ = stop_rx.recv();
                }
                drop(watcher);
            }
            Err(()) => {
                let _ = ready_tx.send(Err(()));
            }
        }
    });
    match ready_rx.await {
        Ok(Ok(())) => Ok((events, wake, stopped)),
        _ => Err(()),
    }
}

fn start_watcher(root: ReviewRoot, wake: Arc<Wake>) -> Result<RecommendedWatcher, ()> {
    let project = match root {
        ReviewRoot::Project(path) => path,
        ReviewRoot::Task(project, data, workspace) => {
            // TaskReview covers the whole worktree, even for a subproject.
            oint_git::project_task::verified_cwd(&project, &data, &workspace).map_err(|_| ())?;
            PathBuf::from(workspace.handle.worktree_path)
        }
    };
    let paths = Paths::discover(&project).map_err(|_| ())?;
    let filter = paths.clone();
    let mut watcher = RecommendedWatcher::new(
        move |result: notify::Result<Event>| {
            let state = match result {
                Ok(event) if filter.lost_root(&event) => FAILED,
                Ok(event) if filter.relevant(&event) => DIRTY,
                Ok(_) => return,
                Err(_) => FAILED,
            };
            signal(&wake, state);
        },
        Config::default()
            .with_follow_symlinks(false)
            .with_event_kinds(EventKindMask::CORE),
    )
    .map_err(|_| ())?;
    paths.register(&mut watcher).map_err(|_| ())?;
    Ok(watcher)
}

#[derive(Clone)]
struct Paths {
    project: PathBuf,
    git: PathBuf,
    common: PathBuf,
}

impl Paths {
    fn discover(project: &Path) -> Result<Self, String> {
        // Resolve both dirs with one read-only invocation. It handles `.git`
        // files, subprojects, linked worktrees and absolute common-dir paths.
        let output = oint_git::command::git(
            project,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--absolute-git-dir",
                "--git-common-dir",
            ],
        )?;
        let mut lines = output.lines();
        let (Some(git), Some(common), None) = (lines.next(), lines.next(), lines.next()) else {
            return Err("Git 目录无效".into());
        };
        let canonical = |path: &Path| path.canonicalize().map_err(|error| error.to_string());
        Ok(Self {
            project: canonical(project)?,
            git: canonical(Path::new(git))?,
            common: canonical(Path::new(common))?,
        })
    }

    fn register(&self, watcher: &mut RecommendedWatcher) -> notify::Result<()> {
        use RecursiveMode::{NonRecursive, Recursive};
        watcher.watch(&self.project, Recursive)?;
        // Watch dirs rather than files: Git replaces index, HEAD and refs
        // atomically. Don't recursively watch an external object database.
        if self.git != self.common && !self.git.starts_with(&self.project) {
            watcher.watch(&self.git, NonRecursive)?;
        }
        if !self.common.starts_with(&self.project) {
            watcher.watch(&self.common, NonRecursive)?;
            let refs = self.common.join("refs");
            if refs.is_dir() {
                watcher.watch(&refs, Recursive)?;
            }
            let reftable = self.common.join("reftable");
            if reftable.is_dir() {
                watcher.watch(&reftable, NonRecursive)?;
            }
        }
        Ok(())
    }

    fn lost_root(&self, event: &Event) -> bool {
        matches!(
            event.kind,
            EventKind::Remove(_)
                | EventKind::Modify(ModifyKind::Name(RenameMode::From | RenameMode::Both))
        ) && event.paths.iter().any(|path| {
            path == &self.project
                || path.strip_prefix(&self.project).ok() == Some(Path::new(".git"))
                || path == &self.git
                || path == &self.common
        })
    }

    fn relevant(&self, event: &Event) -> bool {
        event.need_rescan()
            || (!matches!(event.kind, EventKind::Access(_))
                && event.paths.iter().any(|path| self.changed(path)))
    }

    fn changed(&self, path: &Path) -> bool {
        // Shared refs can change independently of a worktree's private index.
        // Ignore lock churn, objects and reflogs. Our Git reads use
        // --no-optional-locks, so status won't write the index and loop back.
        let project_path = path.strip_prefix(&self.project).ok();
        if project_path == Some(Path::new(".git")) {
            return true;
        }
        if let Ok(private) = path.strip_prefix(&self.git)
            && matches!(
                private.to_str(),
                Some(
                    "HEAD"
                        | "index"
                        | "config.worktree"
                        | "MERGE_HEAD"
                        | "CHERRY_PICK_HEAD"
                        | "REVERT_HEAD"
                )
            )
        {
            return true;
        }
        if let Ok(shared) = path.strip_prefix(&self.common) {
            return matches!(shared.to_str(), Some("packed-refs" | "config"))
                || ((shared.starts_with("refs") || shared.starts_with("reftable"))
                    && shared.extension().is_none_or(|ext| ext != "lock"));
        }
        if path.starts_with(&self.git) {
            return false;
        }
        let Some(relative) = project_path else {
            return false;
        };
        !relative.as_os_str().is_empty()
            && !relative.iter().any(|part| {
                matches!(
                    part.to_str(),
                    Some(
                        ".git"
                            | ".nsh"
                            | ".cache"
                            | ".next"
                            | ".nuxt"
                            | ".svelte-kit"
                            | ".turbo"
                            | ".venv"
                            | "__pycache__"
                            | "build"
                            | "coverage"
                            | "dist"
                            | "node_modules"
                            | "obj"
                            | "out"
                            | "target"
                    )
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ordinary() -> Paths {
        Paths {
            project: "repo".into(),
            git: "repo/.git".into(),
            common: "repo/.git".into(),
        }
    }

    #[test]
    fn dropping_stop_worker_signals_the_watcher_thread() {
        let (stop_tx, stop_rx) = std_mpsc::channel();
        let stopped = StopWorker(stop_tx);

        drop(stopped);

        assert!(stop_rx.try_recv().is_ok());
    }

    #[test]
    fn ignores_build_churn_and_git_locks_but_not_source_lockfiles() {
        let paths = ordinary();
        for path in [
            "repo/pkg/node_modules/pkg/main.js",
            "repo/target/debug/app.exe",
            "repo/.nsh/dev-data/db.sqlite-wal",
            "repo/.git/index.lock",
            "repo/.git/HEAD.lock",
            "repo/.git/refs/heads/main.lock",
            "repo/.git/logs/HEAD",
            "repo/.git/objects/ab/cdef",
            "other/src/lib.rs",
        ] {
            assert!(!paths.changed(Path::new(path)), "{path}");
        }
        for path in [
            "repo/src/main.rs",
            "repo/Cargo.lock",
            "repo/.gitignore",
            "repo/.git/index",
            "repo/.git/HEAD",
            "repo/.git/packed-refs",
            "repo/.git/refs/remotes/origin/main",
        ] {
            assert!(paths.changed(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn linked_worktree_uses_private_index_and_shared_refs() {
        let paths = Paths {
            project: "tasks/task".into(),
            git: "repo/.git/worktrees/task".into(),
            common: "repo/.git".into(),
        };
        assert!(paths.changed(Path::new("tasks/task/src/main.rs")));
        assert!(paths.changed(Path::new("repo/.git/worktrees/task/HEAD")));
        assert!(paths.changed(Path::new("repo/.git/worktrees/task/index")));
        assert!(paths.changed(Path::new("repo/.git/refs/heads/main")));
        assert!(!paths.changed(Path::new("repo/.git/index")));
        assert!(!paths.changed(Path::new("repo/.git/worktrees/other/index")));
    }

    #[test]
    fn atomic_index_rename_invalidates_but_reads_do_not() {
        let paths = ordinary();
        let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(paths.git.join("index.lock"))
            .add_path(paths.git.join("index"));
        assert!(paths.relevant(&rename));
        let read = Event::new(EventKind::Access(notify::event::AccessKind::Read))
            .add_path(paths.git.join("index"));
        assert!(!paths.relevant(&read));
    }
}
