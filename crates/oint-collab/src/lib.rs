//! Pure-Rust multi-agent collaboration domain model, @mention routing,
//! isolated worktree management, and native sub-agent transcript recording.

pub mod native;
pub mod state;
pub mod swarm;
pub mod workspace;

pub use native::{LegacyNativeMessage, MAX_NATIVE_AGENTS, NativeAgent};
pub use state::{
    ActionReceipt, Agent, BoardPost, Card, Delegation, Group, Letter, Swarm, extract_mentions, now,
    uid,
};
pub use workspace::{
    Workspace, cleanup_group_in, cleanup_in, create_in, validate_cleanup, validate_group_cleanup_in,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_agent(id: &str, name: &str, role: &str, group: &str) -> Agent {
        Agent {
            id: id.into(),
            parent: "root".into(),
            name: name.into(),
            backend: "claude".into(),
            model: String::new(),
            member: true,
            stopped: false,
            cwd: ".".into(),
            workspace: None,
            status: "idle".into(),
            role: role.into(),
            group: group.into(),
            last_read_seq: 0,
            last_woken_seq: 0,
            last_activity_at: 0,
            failed_notified: false,
            stalled_notified: false,
        }
    }

    #[test]
    fn extract_mentions_splits_wake_and_fyi_and_ignores_emails() {
        let (wake, fyi) = extract_mentions("Ping @reviewer and @backend (ignore foo@alice.com)");
        assert_eq!(wake, vec!["reviewer".to_string(), "backend".to_string()]);
        assert!(fyi.is_empty());

        let (wake2, fyi2) = extract_mentions("@all review this; fyi @Alice, @Bob");
        assert_eq!(wake2, vec!["all".to_string()]);
        assert_eq!(fyi2, vec!["Alice".to_string(), "Bob".to_string()]);
    }

    #[test]
    fn validate_cleanup_rejects_mismatched_branch_or_escaped_path() {
        let tmp = std::env::temp_dir().join(format!("oint-collab-test-{}", now()));
        std::fs::create_dir_all(&tmp).unwrap();

        let mut agent = sample_agent("a1", "Alice", "coder", "core");
        agent.cwd = tmp.join("escaped").to_string_lossy().into_owned();
        agent.workspace = Some(Workspace {
            mode: "worktree".into(),
            branch: "oint/wrong-branch".into(),
            base_commit: "HEAD".into(),
            git_root: tmp.to_string_lossy().into_owned(),
        });
        assert!(validate_cleanup(&tmp.join("worktrees"), &agent).is_err());

        agent.workspace.as_mut().unwrap().branch = "oint/agent-a1".into();
        assert!(validate_cleanup(&tmp.join("worktrees"), &agent).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn native_agent_interrupts_only_running_states() {
        let mut running = NativeAgent {
            id: "n-1".into(),
            owner: "root".into(),
            backend: "claude".into(),
            name: "Worker".into(),
            status: "running".into(),
            ..Default::default()
        };
        assert!(running.running());
        assert!(running.interrupt());
        assert_eq!(running.status, "interrupted");
        assert!(!running.interrupt());
    }
}
