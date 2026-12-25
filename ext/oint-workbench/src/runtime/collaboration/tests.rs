use super::dispatch::include_failure_detail;
use super::state::{Agent, Delegation, Group, Letter, Swarm, extract_mentions};
use serde_json::{Value, json};

pub(super) mod support;

fn agent(id: &str, parent: &str, member: bool) -> Agent {
    Agent {
        id: id.into(),
        parent: parent.into(),
        name: id.into(),
        backend: "claude".into(),
        model: String::new(),
        member,
        stopped: false,
        cwd: String::new(),
        workspace: None,
        status: if member { "waiting" } else { "running" }.into(),
        role: if member { "worker" } else { "" }.into(),
        group: String::new(),
        last_read_seq: 0,
        last_woken_seq: 0,
        last_activity_at: 0,
        failed_notified: false,
        stalled_notified: false,
    }
}

fn task(status: &str) -> Delegation {
    Delegation {
        task_id: format!("task-{status}"),
        parent: "lead".into(),
        child_session_id: "child".into(),
        request_id: String::new(),
        task: "Review permission state".into(),
        status: status.into(),
        result: String::new(),
        turn: "turn".into(),
        created_at: 1,
        finished_at: None,
        notify: true,
        prompt: String::new(),
        fingerprint: String::new(),
        fresh_context: false,
        restart: false,
    }
}

fn letter(delivered: bool, turn: &str) -> Letter {
    Letter {
        id: format!("letter-{delivered}-{turn}"),
        from: "child".into(),
        to: "lead".into(),
        text: "Review complete".into(),
        kind: "receipt".into(),
        created_at: 1,
        delivered,
        turn: turn.into(),
        error: String::new(),
    }
}

#[test]
fn collaboration_state_rpc_and_session_page_use_typed_objects() {
    let mut case = support::setup();
    let empty = case.actor.collaboration_state(&case.root).unwrap();
    assert_eq!(empty.root, case.root);
    assert!(empty.agents.is_empty());
    let project = case.actor.store.overview().unwrap().projects[0].id.clone();
    let child = case
        .actor
        .store
        .create_session(&project, "fixture", "Typed bridge child")
        .unwrap();
    let group = Group {
        root: case.root.clone(),
        agents: vec![agent(&child.id, &case.root, false)],
        ..Group::default()
    };
    case.actor
        .groups
        .commit(&case.actor.store, group, None)
        .unwrap();
    let state = case.actor.collaboration_state(&case.root).unwrap();
    let page = case.actor.page(&case.root, None).unwrap();
    let snapshot = page.collaboration_state.unwrap();
    assert_eq!(state.root, case.root);
    assert_eq!(state.agents[0].id, child.id);
    assert_eq!(snapshot.root, state.root);
    assert_eq!(snapshot.agents[0].id, state.agents[0].id);
    assert!(snapshot.native_agents.is_empty());
}

#[test]
fn restart_settles_every_unfinished_task_without_replay() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("child", "lead", false)],
        tasks: ["queued", "dispatching", "running", "waiting", "completed"]
            .into_iter()
            .map(task)
            .collect(),
        ..Group::default()
    };
    group.validate().expect("valid collaboration");
    group.restore();
    for task in &group.tasks[..4] {
        assert_eq!(task.status, "interrupted");
        assert!(task.finished_at.is_some());
        assert!(!task.notify);
    }
    assert_eq!(group.tasks[4].status, "completed");
    assert_eq!(group.agents[0].status, "idle");
}

#[test]
fn delegated_partial_output_keeps_the_recovery_reason() {
    let result = include_failure_detail(
        "The child completed the first part.".into(),
        Some("Incomplete response returned, reason: max_output_tokens"),
    );

    assert!(result.starts_with("The child completed the first part."));
    assert!(result.contains("max_output_tokens"));
}

#[test]
fn delegated_failure_reason_is_not_duplicated_when_already_in_output() {
    let result = include_failure_detail(
        "Incomplete response returned, reason: max_output_tokens".into(),
        Some("Incomplete response returned, reason: max_output_tokens"),
    );

    assert_eq!(
        result,
        "Incomplete response returned, reason: max_output_tokens"
    );
}

#[test]
fn restore_recovers_terminal_child_turn_result_before_marking_tasks_interrupted() {
    let case = support::setup();
    let project = case.actor.store.overview().unwrap().projects[0].id.clone();
    let child = case
        .actor
        .store
        .create_session(&project, "fixture", "Delegated child")
        .unwrap();
    let turn = case
        .actor
        .store
        .start_turn(&child.id, "child-completed-turn", "Work")
        .unwrap();
    let text = format!("{}PERSISTED-TAIL", "r".repeat(20 * 1024));
    case.actor.store.append_text(&turn.id, &text).unwrap();
    case.actor
        .store
        .finish_turn(&turn.id, oint_core::TurnStatus::Completed)
        .unwrap();

    let mut delegated = task("running");
    delegated.parent = case.root.clone();
    delegated.child_session_id = child.id;
    delegated.turn = turn.id;
    let group = Group {
        root: case.root.clone(),
        agents: vec![agent(&delegated.child_session_id, &case.root, false)],
        tasks: vec![delegated],
        ..Group::default()
    };
    let state = serde_json::to_string(&group).unwrap();
    case.actor
        .store
        .save_collaboration(&case.root, &state, None)
        .unwrap();

    let recovered = super::GroupStore::load(&case.actor.store).unwrap();
    let task = &recovered.get(&case.root).unwrap().tasks[0];
    assert_eq!(task.status, "completed");
    assert!(task.result.ends_with("PERSISTED-TAIL"));
    assert!(task.result.len() > oint_core::MAX_PREVIEW_BYTES);
    assert!(!task.notify);

    let reopened = super::GroupStore::load(&case.actor.store).unwrap();
    let persisted_task = &reopened.get(&case.root).unwrap().tasks[0];
    assert_eq!(persisted_task.status, "completed");
    assert_eq!(persisted_task.result, task.result);
    assert!(!persisted_task.notify);
}

#[test]
fn completed_delegation_pump_preserves_wait_mode_without_an_extra_receipt() {
    for mode in ["wait", "async"] {
        let mut case = support::setup();
        let delegated: Value = serde_json::from_str(
            &case
                .actor
                .collaboration_action(
                    &case.root,
                    "oint_delegate",
                    json!({"action":"delegate", "backend":"codex", "task":"Review output", "mode":mode}),
                )
                .unwrap(),
        )
        .unwrap();
        let child = delegated["childSessionId"].as_str().unwrap();
        let turn = case
            .actor
            .store
            .start_turn(child, "completed-child", "Review output")
            .unwrap();
        case.actor
            .store
            .append_text(&turn.id, "Saved review result.")
            .unwrap();
        case.actor
            .store
            .finish_turn(&turn.id, oint_core::TurnStatus::Completed)
            .unwrap();
        let mut group = case.actor.groups.snapshot(&case.root).unwrap();
        let project = case.actor.store.overview().unwrap().projects[0].id.clone();
        let parent = case
            .actor
            .store
            .create_session(&project, "fixture", "Paused caller")
            .unwrap();
        let mut caller = agent(&parent.id, &case.root, false);
        caller.stopped = true;
        group.agents[0].parent.clone_from(&parent.id);
        group.agents.push(caller);
        group.tasks[0].parent = parent.id;
        group.tasks[0].turn = turn.id;
        group.tasks[0].status = "running".into();
        case.actor
            .groups
            .commit(&case.actor.store, group, None)
            .unwrap();
        // The stopped caller leaves receipts queued without launching a CLI.
        case.actor.groups.next_tick = std::time::Instant::now();
        case.actor.pump_collaboration();

        let group = case.actor.groups.get(&case.root).unwrap();
        assert_eq!(group.tasks[0].status, "completed");
        assert_eq!(group.tasks[0].result, "Saved review result.");
        assert!(!group.tasks[0].notify);
        assert_eq!(group.mailbox.len(), usize::from(mode == "async"));
        if mode == "async" {
            assert_eq!(group.mailbox[0].kind, "receipt");
            assert!(group.mailbox[0].text.contains("Saved review result."));
        }
    }
}

#[test]
fn restart_preserves_confirmed_mail_and_blocks_uncertain_delivery() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("child", "lead", false)],
        mailbox: vec![
            letter(true, "confirmed"),
            letter(false, "dispatching"),
            letter(false, ""),
        ],
        ..Group::default()
    };
    group.restore();
    assert!(group.mailbox[0].delivered);
    assert_eq!(group.mailbox[0].turn, "confirmed");
    assert!(group.mailbox[0].error.is_empty());
    assert_eq!(group.mailbox[1].turn, "dispatching");
    assert!(!group.mailbox[1].error.is_empty());
    assert!(group.mailbox[2].turn.is_empty());
    assert!(group.mailbox[2].error.is_empty());
}

#[test]
fn paused_or_stopped_ancestors_block_all_descendants() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![
            agent("member", "lead", true),
            agent("child", "member", false),
        ],
        swarm: Some(Swarm {
            status: "active".into(),
            ..Swarm::default()
        }),
        ..Group::default()
    };
    group.validate().expect("valid hierarchy");
    assert!(group.allowed("child"));
    group.restore();
    assert!(!group.allowed("member"));
    assert!(!group.allowed("child"));
    assert!(group.allowed("lead"));
    group.swarm.as_mut().expect("swarm").status = "active".into();
    group.agents[0].stopped = true;
    assert!(!group.allowed("child"));
}

#[test]
fn invalid_hierarchies_never_restore_as_owned_children() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("one", "two", false), agent("two", "one", false)],
        ..Group::default()
    };
    assert!(group.validate().is_err());
    group.agents[0].parent = "missing".into();
    assert!(group.validate().is_err());
}

#[test]
fn mention_parser_distinguishes_wake_mentions_fyi_and_emails() {
    let (wake, fyi) = extract_mentions(
        "请 @alice 和 @fix 排查，邮件 foo@bar.com 忽略，fyi @bob, @carol 知会即可。",
    );
    assert_eq!(wake, vec!["alice", "fix"]);
    assert_eq!(fyi, vec!["bob", "carol"]);

    let (wake2, fyi2) = extract_mentions("FYI: @qa-1 已合入，@coordinator 请验收。");
    assert_eq!(wake2, vec!["coordinator"]);
    assert_eq!(fyi2, vec!["qa-1"]);
}

#[test]
fn swarm_batch_spawn_board_post_read_and_coordinator_toggle() {
    let mut case = support::setup();
    let toggled: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_swarm",
                json!({"action": "set_coordinator", "enabled": true}),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(toggled["coordinatorMode"], true);
    assert!(
        case.actor
            .swarm_prompt_prefix(&case.root, &Default::default())
            .is_some()
    );

    let spawned: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_swarm",
                json!({
                    "action": "spawn",
                    "names": ["fix-1", "fix-2"],
                    "group": "fix",
                    "role": "worker",
                    "cli": "codex",
                    "model": "should-be-ignored",
                    "brief": "各自修复独立模块的编译告警"
                }),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(spawned["members"].as_array().unwrap().len(), 2);
    assert_eq!(spawned["members"][0]["model"], "");
    assert_eq!(spawned["members"][1]["model"], "");
    assert_eq!(spawned["members"][0]["group"], "fix");
    assert_eq!(spawned["post"]["seq"], 1);
    assert_eq!(spawned["post"]["mentions"].as_array().unwrap().len(), 2);

    let first_id = spawned["members"][0]["id"].as_str().unwrap().to_owned();
    let second_id = spawned["members"][1]["id"].as_str().unwrap().to_owned();

    // Member posts a handoff mentioning coordinator and fyi the sibling
    let posted: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &first_id,
                "oint_board_post",
                json!({
                    "text": "@coordinator 模块 A 修复完成，fyi @fix-2 接口未变",
                    "channel": "general"
                }),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(posted["post"]["seq"], 2);
    assert_eq!(posted["woken"], json!(["coordinator"]));
    assert_eq!(posted["post"]["fyi"], json!(["fix-2"]));

    // Status kind is accepted and preserved to match tool schema ["post", "verdict", "status"]
    let status_post: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &first_id,
                "oint_board_post",
                json!({
                    "text": "模块 A 进度 100%",
                    "channel": "general",
                    "kind": "status"
                }),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(status_post["post"]["kind"], "status");
    assert_eq!(status_post["post"]["seq"], 3);

    // Human-in-the-loop post wakes @fix group (both fix-1 and fix-2)
    let user_post: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_board_post",
                json!({
                    "text": "@fix 补充边界单测",
                    "asUser": true
                }),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(user_post["post"]["kind"], "user");
    assert_eq!(user_post["post"]["authorName"], "user");
    assert_eq!(user_post["post"]["mentions"].as_array().unwrap().len(), 2);

    // Second member reads board and advances cursor
    let read: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(&second_id, "oint_board_read", json!({"sinceSeq": 0}))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(read["posts"].as_array().unwrap().len(), 4);
    assert_eq!(read["readSeq"], 4);

    // Subsequent read without sinceSeq returns empty delta
    let read_again: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(&second_id, "oint_board_read", json!({}))
            .unwrap(),
    )
    .unwrap();
    assert!(read_again["posts"].as_array().unwrap().is_empty());
}

#[test]
fn swarm_supports_numbered_pools_titles_retirement_and_multi_wave_reuse_after_close() {
    let mut case = support::setup();

    // Activate via /swarm slash command path
    case.actor
        .activate_swarm_coordinator(&case.root, Some("Refactor auth"))
        .unwrap();
    let initial = case.actor.collaboration_state(&case.root).unwrap();
    let initial_swarm = initial.swarm.expect("swarm created");
    assert!(initial_swarm.coordinator_mode);
    assert_eq!(initial_swarm.name, "Refactor auth");

    // Wave 1: spawn numbered pool using name + count + explicit title
    let wave1: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_swarm",
                json!({
                    "action": "spawn",
                    "title": "Auth & Billing Wave 1",
                    "name": "fix",
                    "count": 3,
                    "cli": "codex",
                    "brief": "各自修复独立模块"
                }),
            )
            .unwrap(),
    )
    .unwrap();
    let members = wave1["members"].as_array().unwrap();
    assert_eq!(members.len(), 3);
    assert_eq!(members[0]["name"], "fix-1");
    assert_eq!(members[1]["name"], "fix-2");
    assert_eq!(members[2]["name"], "fix-3");
    assert_eq!(members[0]["group"], "fix");
    let fix1_id = members[0]["id"].as_str().unwrap().to_owned();

    // Retire fix-1 permanently
    let shutdown: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_swarm",
                json!({"action": "shutdown", "name": "fix-1"}),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shutdown["status"], "stopped");

    // Mentioning @fix should only wake active members (fix-2, fix-3), never retired fix-1
    let group_post: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_board_post",
                json!({"text": "@fix 同步当前进度"}),
            )
            .unwrap(),
    )
    .unwrap();
    let woken_ids: Vec<&str> = group_post["post"]["mentions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(woken_ids.len(), 2);
    assert!(!woken_ids.contains(&fix1_id.as_str()));

    // Close wave 1
    let closed: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(&case.root, "oint_swarm", json!({"action": "close"}))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(closed["status"], "closed");

    // Wave 2 in the SAME conversation: spawn reactivates swarm & can reuse retired name fix-1
    let wave2: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(
                &case.root,
                "oint_swarm",
                json!({
                    "action": "spawn",
                    "title": "Wave 2 Verification",
                    "name": "fix-1",
                    "role": "verifier",
                    "cli": "codex",
                    "brief": "验证上一轮改动"
                }),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(wave2["member"]["name"], "fix-1");
    assert_ne!(wave2["member"]["id"], fix1_id);
    let state = case.actor.collaboration_state(&case.root).unwrap();
    assert_eq!(state.swarm.as_ref().unwrap().status, "active");
    assert_eq!(state.swarm.as_ref().unwrap().name, "Wave 2 Verification");
    let retired: Vec<_> = state
        .agents
        .iter()
        .filter(|a| a.member && a.stopped)
        .collect();
    let active: Vec<_> = state
        .agents
        .iter()
        .filter(|a| a.member && !a.stopped)
        .collect();
    assert_eq!(retired.len(), 3);
    assert_eq!(active.len(), 1);
}

#[test]
fn collaboration_only_exposes_and_dispatches_enabled_available_clis() {
    let mut case = support::setup();
    if let Some(catalog) = case.actor.catalog.as_mut() {
        for backend in &mut catalog.backends {
            match backend.id.as_str() {
                "codex" | "claude" => {
                    backend.enabled = true;
                    backend.available = true;
                }
                "pi" => {
                    // Detected locally, but disabled ("未启用")
                    backend.enabled = false;
                    backend.available = true;
                }
                _ => {
                    // Supported only, not installed locally ("已支持")
                    backend.enabled = true;
                    backend.available = false;
                }
            }
        }
    }

    case.actor
        .activate_swarm_coordinator(&case.root, Some("Enabled CLI Guard"))
        .unwrap();
    let prefix = case
        .actor
        .swarm_prompt_prefix(&case.root, &Default::default())
        .unwrap();
    assert!(prefix.contains("claude"));
    assert!(prefix.contains("codex"));
    assert!(!prefix.contains("opencode"));
    assert!(!prefix.contains("antigravity"));

    let status: Value = serde_json::from_str(
        &case
            .actor
            .collaboration_action(&case.root, "oint_swarm", json!({"action": "status"}))
            .unwrap(),
    )
    .unwrap();
    let enabled_clis: Vec<&str> = status["enabledClis"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(enabled_clis, vec!["claude", "codex"]);

    // Uninstalled ("已支持") CLI is rejected for both swarm spawn and delegation
    let err_swarm = case
        .actor
        .collaboration_action(
            &case.root,
            "oint_swarm",
            json!({"action": "spawn", "name": "a", "cli": "opencode", "brief": "test"}),
        )
        .unwrap_err();
    assert!(err_swarm.contains("opencode"));
    assert!(err_swarm.contains("claude, codex"));

    // Disabled ("未启用") CLI is also rejected
    let err_delegate = case
        .actor
        .collaboration_action(
            &case.root,
            "oint_delegate",
            json!({"action": "delegate", "backend": "pi", "task": "test"}),
        )
        .unwrap_err();
    assert!(err_delegate.contains("pi"));
    assert!(err_delegate.contains("claude, codex"));
}
