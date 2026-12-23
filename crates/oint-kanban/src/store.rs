use crate::state::{KanbanBoard, MAX_BOARD_STATE_BYTES, board_needs_pump};
use oint_core::{KanbanSessionSpec, Workbench};
use std::collections::HashMap;
use std::time::Instant;

pub struct KanbanStore {
    boards: HashMap<String, KanbanBoard>,
    pub next_tick: Instant,
}

impl KanbanStore {
    pub fn load(workbench: &Workbench) -> Result<Self, String> {
        let mut boards = HashMap::new();
        for (id, project_id, orchestrator_session_id, raw) in workbench
            .kanban_boards()
            .map_err(|error| error.to_string())?
        {
            let mut board: KanbanBoard = serde_json::from_str(&raw)
                .map_err(|error| format!("看板状态损坏（{id}）：{error}"))?;
            board.id = id.clone();
            board.project_id = project_id;
            board.orchestrator_session_id = orchestrator_session_id;
            let was_running = board.status == "running";
            board.restore_after_restart();
            if was_running {
                let encoded = serde_json::to_string(&board).map_err(|error| error.to_string())?;
                workbench
                    .save_kanban_board(&id, &encoded, &[])
                    .map_err(|error| error.to_string())?;
            }
            boards.insert(id, board);
        }
        Ok(Self {
            boards,
            next_tick: Instant::now(),
        })
    }

    pub fn get(&self, board_id: &str) -> Option<&KanbanBoard> {
        self.boards.get(board_id)
    }

    pub fn values(&self) -> impl Iterator<Item = &KanbanBoard> {
        self.boards.values()
    }

    pub fn insert(&mut self, board: KanbanBoard) {
        self.boards.insert(board.id.clone(), board);
    }

    pub fn snapshot(&self, board_id: &str) -> Option<KanbanBoard> {
        self.boards.get(board_id).cloned()
    }

    pub fn board_ids(&self) -> Vec<String> {
        self.boards.keys().cloned().collect()
    }

    pub fn has_active_work(&self) -> bool {
        self.boards.values().any(board_needs_pump)
    }

    pub fn active_board_ids(&self) -> Vec<String> {
        self.boards
            .iter()
            .filter(|(_, board)| board_needs_pump(board))
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub fn board_for_session(&self, session_id: &str) -> Option<&KanbanBoard> {
        self.boards
            .values()
            .find(|board| board.owns_session(session_id))
    }

    pub fn session_cwd(&self, session_id: &str) -> Option<&str> {
        self.boards
            .values()
            .find_map(|board| board.module_cwd(session_id))
    }

    pub fn owns_session(&self, session_id: &str) -> bool {
        self.board_for_session(session_id).is_some()
    }

    pub fn remove(&mut self, board_id: &str) {
        self.boards.remove(board_id);
    }

    pub fn prune_for_project(&mut self, project_id: &str) {
        self.boards
            .retain(|_, board| board.project_id != project_id);
    }

    pub fn commit(
        &mut self,
        workbench: &Workbench,
        board: KanbanBoard,
        new_modules: &[KanbanSessionSpec],
    ) -> Result<(), String> {
        let state = serde_json::to_string(&board).map_err(|error| error.to_string())?;
        if state.len() > MAX_BOARD_STATE_BYTES {
            return Err("看板状态已达到容量上限".into());
        }
        workbench
            .save_kanban_board(&board.id, &state, new_modules)
            .map_err(|error| error.to_string())?;
        self.boards.insert(board.id.clone(), board);
        Ok(())
    }
}
