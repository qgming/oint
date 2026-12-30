use super::KanbanStore;
use crate::runtime::{Actor, ChangeStamp, collaboration::GroupStore};
use oint_core::{TimelineEvent, ToolUpdate, TurnStatus, Workbench};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::watch;

fn make_actor(data: &Path) -> Actor {
    let store = Workbench::open(data).unwrap();
    let groups = GroupStore::load(&store).unwrap();
    let runtime_id = Workbench::collaboration_id();
    let (changes, _) = watch::channel(ChangeStamp {
        runtime_id: runtime_id.clone(),
        sequence: 1,
        workspace_sequence: 1,
        catalog_sequence: 1,
        index_sequence: 1,
        global_sequence: 1,
        session_sequences: vec![],
    });
    let kanban = KanbanStore::load(&store).unwrap();
    let skills = crate::runtime::skills::SkillLibrary::open(store.data_dir()).unwrap();
    let wake = Arc::new(crate::runtime::ActorWake::default());
    Actor {
        store,
        fixture: None,
        connections: HashMap::new(),
        attachment_starts: HashMap::new(),
        last: HashMap::new(),
        failures: HashMap::new(),
        catalog: None,
        native_defaults: HashMap::new(),
        model_cache: Arc::new(crate::model_catalog::CatalogCache::open(data)),
        error: None,
        changes,
        runtime_id,
        groups,
        kanban,
        skills,
        code_index: crate::runtime::code_index::CodeIndexRuntime::new(
            data.to_path_buf(),
            wake.clone(),
        ),
        wake,
        user_home: crate::runtime::user_home_directory().unwrap(),
        native_tools: Vec::new(),
        process_stops: Default::default(),
        dirty_sequences: HashMap::new(),
        dirty_revision: 0,
        telemetry: HashMap::new(),
    }
}

fn init_git_repo(root: &Path) {
    let _ = oint_git::init_repository(root, false).unwrap();
    let _ = oint_git::command::git(root, &["config", "user.name", "Oint Test"]).unwrap();
    let _ = oint_git::command::git(root, &["config", "user.email", "test@oint.dev"]).unwrap();
    fs::write(root.join("README.md"), "# demo\n").unwrap();
    let _ = oint_git::command::git(root, &["add", "-A"]).unwrap();
    let _ = oint_git::command::git(root, &["commit", "-m", "init"]).unwrap();
}

struct TempDir(std::path::PathBuf);
impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("oint-kanban-test-{}", Workbench::kanban_id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn kanban_board_lifecycle_set_plan_and_independent_module_sessions() {
    let temp = TempDir::new();
    let data_dir = temp.path().join("data");
    let project_path = temp.path().join("project");
    fs::create_dir_all(&project_path).unwrap();
    init_git_repo(&project_path);

    let mut actor = make_actor(&data_dir);
    let project = actor
        .store
        .add_project(project_path.to_str().unwrap(), "demo")
        .unwrap();
    let project_id = project.id;
    let main_session = actor.new_session(&project_id).unwrap();

    // 1. Create board attached to an existing normal session
    let board = actor
        .create_kanban_board(&main_session.id, "支付系统重构", "分阶段重构支付网关", true)
        .unwrap();
    assert_eq!(board.status, "planning");
    assert!(board.auto_flow);
    assert_eq!(board.orchestrator_session_id, main_session.id);

    // 2. Orchestrator calls oint_kanban(set_plan)
    let plan_result = actor
        .handle_kanban_tool(
            &board.orchestrator_session_id,
            json!({
                "action": "set_plan",
                "stages": [
                    {
                        "title": "阶段一：接口与模型",
                        "summary": "设计支付核心接口",
                        "pauseGate": true,
                        "modules": [
                            {
                                "key": "api",
                                "title": "协议定义",
                                "prompt": "定义支付接口类型",
                                "cli": "claude"
                            },
                            {
                                "key": "db",
                                "title": "数据库迁移",
                                "prompt": "新增支付流水表",
                                "cli": "codex"
                            }
                        ]
                    },
                    {
                        "title": "阶段二：联调验证",
                        "modules": [
                            {
                                "key": "e2e",
                                "title": "端到端测试",
                                "prompt": "补全集成测试",
                                "cli": "claude"
                            }
                        ]
                    }
                ]
            }),
        )
        .unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&plan_result).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["stageCount"], 2);
    assert_eq!(parsed["moduleCount"], 3);

    let updated = actor.get_kanban_board(&board.id).unwrap();
    assert_eq!(updated.status, "awaiting_confirmation");
    assert_eq!(updated.stages.len(), 2);
    assert_eq!(updated.stages[0].modules.len(), 2);

    let mod_session_id = updated.stages[0].modules[0].session_id.clone();
    // Module session must be an independent root session (NOT a participant of any collaboration group)
    assert!(actor.store.read_messages(&mod_session_id, None, 5).is_ok());
    assert!(actor.kanban.owns_session(&mod_session_id));
    assert!(
        actor.store.delete_session(&mod_session_id).is_err(),
        "deleting a kanban-owned session directly via delete_session should be guarded"
    );

    // 3. Permission enforcement between orchestrator and module sessions
    assert!(
        actor
            .handle_kanban_tool(
                &mod_session_id,
                json!({ "action": "pause_board", "summary": "nope" })
            )
            .is_err()
    );
    assert!(
        actor
            .handle_kanban_tool(
                &board.orchestrator_session_id,
                json!({ "action": "report_progress", "summary": "nope" })
            )
            .is_err()
    );

    // Module reporting progress with escalate=true pauses the board
    let report = actor
        .handle_kanban_tool(
            &mod_session_id,
            json!({
                "action": "report_progress",
                "summary": "需要确认手续费舍入策略",
                "escalate": true
            }),
        )
        .unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report).unwrap();
    assert_eq!(report_json["escalated"], true);
    let paused = actor.get_kanban_board(&board.id).unwrap();
    assert_eq!(paused.status, "paused");
    assert!(paused.pause_reason.contains("手续费舍入策略"));

    // 4. Start board -> creates Git integration worktree & activates Stage 1
    let started = actor.kanban_start_board(&board.id).unwrap();
    assert_eq!(started.status, "running");
    assert!(started.git_enabled);
    assert!(started.integration_branch.starts_with("oint/board-"));
    assert_eq!(started.stages[0].status, "active");

    // 5. Pause & Delete board -> cleans up worktree & module sessions, PRESERVING the normal orchestrator session
    let _ = actor.kanban_pause_board(&board.id, "清理测试").unwrap();
    assert!(actor.delete_kanban_board(&board.id).unwrap());
    assert!(actor.get_kanban_board(&board.id).is_err());
    assert!(actor.store.read_messages(&mod_session_id, None, 5).is_err());
    assert!(
        actor.store.read_messages(&main_session.id, None, 5).is_ok(),
        "deleting a kanban board should preserve the user's normal orchestrator session"
    );

    // 6. Agent in any normal project session can call oint_kanban(set_plan) directly to auto-attach a board
    let auto_plan = actor
        .handle_kanban_tool(
            &main_session.id,
            json!({
                "action": "set_plan",
                "title": "自动创建看板",
                "stages": [
                    {
                        "title": "阶段一",
                        "modules": [
                            { "key": "core", "title": "核心实现", "prompt": "实现模块", "cli": "claude" }
                        ]
                    }
                ]
            }),
        )
        .unwrap();
    let auto_parsed: serde_json::Value = serde_json::from_str(&auto_plan).unwrap();
    assert_eq!(auto_parsed["ok"], true);
    let attached = actor
        .kanban
        .board_for_session(&main_session.id)
        .unwrap()
        .clone();
    assert_eq!(attached.status, "awaiting_confirmation");
    let attached_mod_session = attached.stages[0].modules[0].session_id.clone();
    let attached_mod_id = attached.stages[0].modules[0].id.clone();

    // 6b. read_module bounds huge raw tool output so payloads never explode to 100KB+
    let huge_tool_output = "x".repeat(40_000);
    let mod_turn = actor
        .store
        .start_turn(&attached_mod_session, "cmd-mod-1", "实现模块")
        .unwrap();
    actor
        .store
        .apply_timeline_events(
            &mod_turn.id,
            &[
                TimelineEvent::Tool(ToolUpdate {
                    call_id: "call-read-1",
                    name: Some("read_file"),
                    input: Some(r#"{"path":"src/lib.rs"}"#),
                    output: Some(&huge_tool_output),
                    status: Some("completed"),
                    append_output: false,
                    meta: None,
                }),
                TimelineEvent::Text {
                    delta: "模块核心实现已完成，已通过全部本地单测。",
                    source_id: None,
                },
            ],
        )
        .unwrap();
    actor
        .store
        .finish_turn(&mod_turn.id, TurnStatus::Completed)
        .unwrap();
    let read_out = actor
        .handle_kanban_tool(
            &main_session.id,
            json!({
                "action": "read_module",
                "moduleId": attached_mod_id,
                "limit": 10
            }),
        )
        .unwrap();
    assert!(
        read_out.len() < 8_000,
        "read_module output should be bounded, got {} bytes",
        read_out.len()
    );
    let read_parsed: serde_json::Value = serde_json::from_str(&read_out).unwrap();
    let recent = read_parsed["recentMessages"].as_array().unwrap();
    assert_eq!(recent.len(), 3);
    assert_eq!(recent[0]["role"], "user");
    assert_eq!(recent[1]["role"], "tool");
    assert_eq!(recent[1]["toolName"], "read_file");
    assert_eq!(recent[1]["truncated"], true);
    assert_eq!(recent[2]["role"], "assistant");
    assert_eq!(
        recent[2]["preview"],
        "模块核心实现已完成，已通过全部本地单测。"
    );

    // 7. Deleting the normal session cascades cleanup of its attached board and module sessions
    assert!(actor.delete_session(&main_session.id).unwrap());
    assert!(actor.get_kanban_board(&attached.id).is_err());
    assert!(
        actor
            .store
            .read_messages(&attached_mod_session, None, 5)
            .is_err()
    );
}
