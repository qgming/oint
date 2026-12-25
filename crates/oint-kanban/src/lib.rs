//! Pure-Rust Kanban domain model, persistence store, and prompt builders.
//!
//! Owns no CLI processes and has no NSH FFI dependency so state transitions,
//! scheduling predicates, and prompt rendering can be tested independently.

pub mod prompts;
pub mod state;
pub mod store;

pub use prompts::build_prompt_prefix;
pub use state::{
    KanbanBoard, KanbanEvent, KanbanGitState, KanbanModule, KanbanStage, MAX_BOARD_STATE_BYTES,
    MAX_EVENTS, ModuleDiffSummary, ModuleWorktree, PendingOrchestratorNote, board_needs_pump,
    now_ms,
};
pub use store::KanbanStore;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_board(id: &str, status: &str) -> KanbanBoard {
        KanbanBoard {
            id: id.into(),
            project_id: "proj-1".into(),
            orchestrator_session_id: format!("orch-{id}"),
            title: format!("Board {id}"),
            description: "Refactor core".into(),
            status: status.into(),
            auto_flow: true,
            stages: vec![KanbanStage {
                id: "stage-1".into(),
                title: "Build".into(),
                status: "active".into(),
                modules: vec![KanbanModule {
                    id: "mod-1".into(),
                    key: "core".into(),
                    session_id: format!("mod-sess-{id}"),
                    title: "Core module".into(),
                    prompt: "Implement".into(),
                    cli: "claude".into(),
                    workspace: "worktree".into(),
                    status: "queued".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn board_needs_pump_only_for_running_or_pending_notes() {
        let mut board = sample_board("b1", "planning");
        assert!(!board_needs_pump(&board));

        board.status = "running".into();
        assert!(board_needs_pump(&board));

        board.status = "paused".into();
        assert!(!board_needs_pump(&board));

        board.pending_notes.push(PendingOrchestratorNote {
            id: "n1".into(),
            text: "Stage failed".into(),
        });
        assert!(board_needs_pump(&board));
    }

    #[test]
    fn store_tracks_active_boards_sessions_and_prunes_by_project() {
        let dir = std::env::temp_dir().join(format!("oint-kanban-test-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("workbench.db");
        let core = oint_core::Workbench::open(&db).unwrap();

        let mut store = KanbanStore::load(&core).unwrap();
        assert!(!store.has_active_work());

        let running = sample_board("b-run", "running");
        let idle = sample_board("b-idle", "planning");
        store.insert(running);
        store.insert(idle);

        assert!(store.has_active_work());
        assert_eq!(store.active_board_ids(), vec!["b-run".to_string()]);
        assert!(store.owns_session("orch-b-run"));
        assert!(store.owns_session("mod-sess-b-run"));
        assert!(!store.owns_session("unrelated"));
        assert_eq!(
            store
                .board_for_session("mod-sess-b-run")
                .map(|b| b.id.as_str()),
            Some("b-run")
        );
        assert_eq!(store.board_ids().len(), 2);
        assert_eq!(store.snapshot("b-run").unwrap().title, "Board b-run");

        store.prune_for_project("proj-1");
        assert!(!store.has_active_work());
        assert!(store.board_ids().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prompt_prefix_renders_orchestrator_and_module_roles() {
        let board = sample_board("b1", "running");
        let enabled = vec!["claude".to_string(), "codex".to_string()];
        let orch = build_prompt_prefix(&board, "orch-b1", &enabled).unwrap();
        assert!(orch.contains(r#""tool":"oint_kanban""#));
        assert!(orch.contains(r#""input":{"action":"resume_board"}"#));

        let module = build_prompt_prefix(&board, "mod-sess-b1", &enabled).unwrap();
        assert!(module.contains("Core module"));
        assert!(module.contains(
            r#"oint_tools {"op":"call","tool":"oint_kanban","input":{"action":"report_progress""#
        ));

        assert!(build_prompt_prefix(&board, "other", &enabled).is_none());
    }
}
