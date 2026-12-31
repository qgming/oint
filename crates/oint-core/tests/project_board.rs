use oint_core::{
    BackendId, BoardTask, BoardTaskRunPatch, BoardTaskWorkspace, Error, OwnedSessionSpec,
    PermissionMode, ProjectBoard, ProjectBoardAction as Action, ProjectBoardTaskPatch,
    ProjectBoardTaskSpec, SessionMode, TurnStatus, Workbench,
};
use rusqlite::{Connection, params};
use std::{fs, path::PathBuf};
use uuid::Uuid;

struct TestDirectory(PathBuf);

impl TestDirectory {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("oint-board-test-{}", Uuid::new_v4())))
    }

    fn open(&self) -> Workbench {
        Workbench::open(&self.0).unwrap()
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_task<'spec>(
    id: &'spec str,
    status_id: &'spec str,
    agent: Option<&'spec str>,
) -> Action<'spec> {
    Action::CreateTask(task_spec(id, status_id, agent))
}

fn task_spec<'spec>(
    id: &'spec str,
    status_id: &'spec str,
    agent: Option<&'spec str>,
) -> ProjectBoardTaskSpec<'spec> {
    ProjectBoardTaskSpec {
        id,
        title: id,
        description: "",
        status_id,
        priority: "none",
        agent,
        deadline: "",
        tags: &[],
    }
}

fn task<'board>(board: &'board ProjectBoard, id: &str) -> &'board BoardTask {
    board.tasks.iter().find(|task| task.id == id).unwrap()
}

fn owned_session(id: &str, project_id: &str) -> OwnedSessionSpec {
    OwnedSessionSpec {
        id: id.into(),
        project_id: project_id.into(),
        title: id.into(),
        backend: BackendId::Fixture,
        model: "side-model".into(),
        reasoning_effort: "high".into(),
        permission_mode: PermissionMode::FullAccess,
    }
}

// cargo test -p oint-core --release --test project_board bench_board_reads -- --ignored --nocapture
#[test]
#[ignore = "benchmark"]
fn bench_board_reads() -> oint_core::Result<()> {
    fn median(mut read: impl FnMut()) -> std::time::Duration {
        read(); // Warm the statement and page caches.
        let mut samples = [std::time::Duration::ZERO; 21];
        for sample in &mut samples {
            let start = std::time::Instant::now();
            read();
            *sample = start.elapsed();
        }
        samples.sort_unstable();
        samples[samples.len() / 2]
    }

    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-bench", "Bench")?.id;
    store.ensure_project_board(&project)?;
    let connection = Connection::open(directory.0.join("workbench.sqlite3"))?;
    connection.execute(
        "WITH RECURSIVE cards(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM cards WHERE n < 256)
         INSERT INTO project_board_tasks(project_id, id, number, status_id, ordinal, title,
                                         description, agent, run_status, created_at, updated_at)
         SELECT ?1, 'task-'||n, n, 'todo', n, 'Task', '', 'fixture', 'queued', 0, 0 FROM cards",
        [&project],
    )?;
    let mut previous = 0;
    for depth in [1, 64, 1024] {
        connection.execute(
            "WITH RECURSIVE events(n) AS (VALUES(?2+1) UNION ALL SELECT n+1 FROM events WHERE n < ?3)
             INSERT INTO project_board_activities(id, project_id, task_id, kind, message, at)
             SELECT id||':'||n, project_id, id, 'note', 'Activity '||n, n
             FROM events CROSS JOIN project_board_tasks WHERE project_id = ?1",
            params![project, previous, depth],
        )?;
        previous = depth;
        let board = median(|| {
            let board = store.project_board(&project).unwrap();
            assert_eq!(board.tasks.len(), 256);
            assert_eq!(board.tasks[0].activities.len(), depth.min(64) as usize);
        });
        let status = median(|| {
            let tasks = store.project_board_tasks_with_status(&["queued"]).unwrap();
            assert_eq!(tasks.len(), 256);
        });
        // Reproduce the former Actor::task lookup on the same database and
        // compare every field consumed by the scheduler (no activity history).
        let via_board = || {
            let mut selected = store
                .project_board(&project)
                .unwrap()
                .tasks
                .into_iter()
                .find(|task| task.id == "task-128")
                .unwrap();
            selected.activities.clear();
            selected
        };
        assert_eq!(via_board(), store.project_board_task(&project, "task-128")?);
        let scan = median(|| assert_eq!(via_board().number, 128));
        let point = median(|| {
            let task = store.project_board_task(&project, "task-128").unwrap();
            assert_eq!(task.number, 128);
        });
        println!(
            "256 tasks x {depth} events: board={board:?}, status={status:?}, scan={scan:?}, id={point:?}, lookup={:.1}x",
            scan.as_secs_f64() / point.as_secs_f64()
        );
    }
    Ok(())
}

#[test]
fn board_initialization_preserves_lane_edits_and_project_local_numbers() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let first = store.add_project("C:/board-first", "First")?.id;
    let second = store.add_project("C:/board-second", "Second")?.id;
    store.ensure_project_board(&first)?;
    store.ensure_project_board(&second)?;

    let first_board = store.project_board_action(
        &first,
        Action::UpdateStatus {
            id: "review",
            title: Some("Peer review"),
            color: None,
            hidden: Some(true),
            auto_start: None,
            position: Some(0),
        },
    )?;
    assert_eq!(first_board.lanes[0].id, "review");
    assert_eq!(first_board.lanes[0].kind, "review");
    assert!(first_board.lanes[0].hidden);
    assert_eq!(store.ensure_project_board(&first)?, first_board);
    assert_eq!(store.project_board(&second)?.lanes[0].id, "backlog");
    assert!(
        store
            .project_board_action(
                &first,
                Action::DeleteStatus {
                    id: "review",
                    move_to_status_id: None,
                }
            )
            .is_err()
    );

    for (id, number) in [("one", 1), ("two", 2)] {
        let board = store.project_board_action(&first, create_task(id, "backlog", None))?;
        assert_eq!(task(&board, id).number, number);
    }
    let board = store.project_board_action(&second, create_task("two", "backlog", None))?;
    assert_eq!(task(&board, "two").number, 1);
    store.project_board_action(&first, Action::DeleteTask { id: "two" })?;
    drop(store);

    let reopened = directory.open();
    let board = reopened.project_board_action(&first, create_task("three", "backlog", None))?;
    assert_eq!(task(&board, "three").number, 3);
    assert_eq!(board.lanes, first_board.lanes);
    let other_board = reopened.project_board(&second)?;
    assert_eq!(other_board.tasks.len(), 1);
    assert_eq!(task(&other_board, "two").number, 1);
    Ok(())
}

#[test]
fn deleting_custom_lane_preserves_order_and_validates_the_destination() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/lane-order", "Order")?.id;
    store.ensure_project_board(&project)?;
    for id in ["custom", "empty"] {
        store.project_board_action(
            &project,
            Action::AddStatus {
                id,
                title: id,
                color: "#102030",
                auto_start: false,
            },
        )?;
    }
    store.project_board_action(
        &project,
        Action::DeleteStatus {
            id: "empty",
            move_to_status_id: None,
        },
    )?;
    for (id, status) in [
        ("existing", "backlog"),
        ("alpha", "custom"),
        ("beta", "custom"),
    ] {
        store.project_board_action(&project, create_task(id, status, None))?;
    }
    store.project_board_action(
        &project,
        Action::MoveTask {
            id: "beta",
            status_id: "custom",
            before_task_id: Some("alpha"),
        },
    )?;
    for destination in [None, Some("custom"), Some("completed")] {
        assert!(
            store
                .project_board_action(
                    &project,
                    Action::DeleteStatus {
                        id: "custom",
                        move_to_status_id: destination,
                    }
                )
                .is_err()
        );
    }
    let board = store.project_board_action(
        &project,
        Action::DeleteStatus {
            id: "custom",
            move_to_status_id: Some("backlog"),
        },
    )?;
    assert_eq!(
        board
            .tasks
            .iter()
            .map(|task| (task.id.as_str(), task.status_id.as_str()))
            .collect::<Vec<_>>(),
        [
            ("existing", "backlog"),
            ("beta", "backlog"),
            ("alpha", "backlog")
        ]
    );
    assert_eq!(store.ensure_project_board(&project)?, board);
    Ok(())
}

#[test]
fn same_lane_reordering_keeps_relative_order_and_places_at_end() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/lane-reorder", "Reorder")?.id;
    store.ensure_project_board(&project)?;
    for id in ["alpha", "beta", "gamma"] {
        store.project_board_action(&project, create_task(id, "backlog", None))?;
    }
    let board = store.project_board_action(
        &project,
        Action::MoveTask {
            id: "alpha",
            status_id: "backlog",
            before_task_id: Some("gamma"),
        },
    )?;
    assert_eq!(
        board
            .tasks
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        ["beta", "alpha", "gamma"]
    );
    let board = store.project_board_action(
        &project,
        Action::MoveTask {
            id: "alpha",
            status_id: "backlog",
            before_task_id: None,
        },
    )?;
    assert_eq!(
        board
            .tasks
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        ["beta", "gamma", "alpha"]
    );
    Ok(())
}

#[test]
fn board_batches_recent_events_and_lightweight_reads_skip_them() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-events", "Events")?.id;
    let other = store.add_project("C:/board-other", "Other")?.id;
    store.project_board_action(&other, create_task("one", "backlog", None))?;
    for id in ["two", "one", "short"] {
        store.project_board_action(&project, create_task(id, "todo", Some("fixture")))?;
    }
    store.create_project_board_task_session(&project, "one", &owned_session("worker", &project))?;
    let connection = Connection::open(directory.0.join("workbench.sqlite3"))?;
    // Interleaved events, with timestamps going backwards: insertion order wins.
    connection.execute(
        "WITH RECURSIVE events(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM events WHERE n < 70)
         INSERT INTO project_board_activities(id, project_id, task_id, kind, message, at)
         SELECT id||n, project_id, id, 'note', id||n, 100-n
         FROM events CROSS JOIN project_board_tasks WHERE project_id = ?1 AND id != 'short'",
        [&project],
    )?;
    let board = store.project_board(&project)?;
    assert_eq!(board.tasks[0].id, "two");
    for id in ["one", "two"] {
        assert_eq!(
            &store.project_board_task_detail(&project, id)?,
            task(&board, id)
        );
        let events = &task(&board, id).activities;
        assert_eq!(events.len(), 64);
        for (event, n) in events.iter().zip(7..=70) {
            assert_eq!(event.message, format!("{id}{n}"));
        }
    }
    assert_eq!(task(&board, "short").activities.len(), 1);
    assert_eq!(store.project_board(&other)?.tasks[0].activities.len(), 1);
    // Neither lightweight path should even prepare a query against the activity table.
    connection.execute("DROP TABLE project_board_activities", [])?;
    let queued = store.project_board_tasks_with_status(&["queued"])?;
    assert_eq!(queued.len(), 3);
    for ((owner, item), mut expected) in queued.into_iter().zip(board.tasks) {
        expected.activities.clear();
        assert_eq!(owner, project);
        assert_eq!(item, expected);
        assert_eq!(store.project_board_task(&project, &item.id)?, expected);
    }
    assert!(matches!(
        store.project_board_task(&other, "two"),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        store.project_board_task("", "one"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        store.project_board_task(&project, ""),
        Err(Error::InvalidInput(_))
    ));
    Ok(())
}

#[test]
fn failed_or_waiting_tasks_do_not_restart_on_metadata_edits_or_runtime_moves()
-> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-queue", "Queue")?.id;
    store.ensure_project_board(&project)?;
    let apply = |action| store.project_board_action(&project, action);
    let board = apply(create_task("task", "backlog", Some("fixture")))?;
    assert_eq!(task(&board, "task").run_status, "idle");
    let board = apply(Action::MoveTask {
        id: "task",
        status_id: "todo",
        before_task_id: None,
    })?;
    assert_eq!(task(&board, "task").run_status, "queued");
    for status in [
        "failed",
        "stopped",
        "interrupted",
        "waitingMerge",
        "mergeConflict",
    ] {
        store.update_project_board_task_run(
            &project,
            "task",
            BoardTaskRunPatch {
                run_status: status,
                run_message: status,
                workspace: None,
                merged_commit: None,
                move_to_status: Some("inProgress"),
                expected_status_revision: None,
            },
        )?;
        let board = apply(Action::UpdateTask {
            id: "task",
            patch: ProjectBoardTaskPatch {
                title: Some(status),
                agent: Some("fixture"),
                status_id: Some("inProgress"),
                ..Default::default()
            },
        })?;
        assert_eq!(task(&board, "task").run_status, status);
    }
    assert!(
        store
            .project_board_tasks_with_status(&["queued"])?
            .is_empty()
    );
    Ok(())
}

#[test]
fn verification_configuration_is_validated_and_idempotent() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-check", "Check")?.id;
    let apply = |action| store.project_board_action(&project, action);
    let agent = Some("fixture");
    for (lane, owner, check) in [
        ("todo", agent, ""),
        ("todo", agent, "other"),
        ("todo", None, "cargo"),
        ("todo", Some(""), "nsh"),
        ("completed", agent, "cargo"),
        ("cancelled", agent, "nsh"),
    ] {
        assert!(
            apply(Action::CreateVerifiedTask(
                task_spec("task", lane, owner),
                check
            ))
            .is_err()
        );
    }
    let board = apply(create_task("task", "backlog", agent))?;
    assert_eq!(board.tasks[0].number, 1);
    assert!(board.tasks[0].verification.is_empty());
    apply(create_task("unowned", "todo", None))?;
    apply(create_task("cancelled", "cancelled", agent))?;
    let configure =
        |id, check| store.configure_project_board_task_verification(&project, id, check);
    assert!(configure("unowned", "cargo").is_err());
    assert!(configure("cancelled", "nsh").is_err());
    assert!(configure("task", "other").is_err());
    configure("task", "nsh")?;
    let revision = store.overview()?.revision;
    configure("task", "nsh")?;
    assert_eq!(store.overview()?.revision, revision);
    let task = store.project_board_task(&project, "task")?;
    assert_eq!(task.verification, "nsh");
    assert_eq!(task.run_status, "idle");
    apply(create_task("queued", "todo", agent))?;
    configure("queued", "cargo")?;
    configure("queued", "cargo")?;
    assert!(configure("queued", "nsh").is_err());
    assert_eq!(
        store.project_board_tasks_with_status(&["queued"])?[0]
            .1
            .verification,
        "cargo"
    );
    Ok(())
}

#[test]
fn migrating_a_stopped_verified_task_does_not_restart_host_tests() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-migration", "Migration")?.id;
    let apply = |action| store.project_board_action(&project, action);
    apply(Action::AddStatus {
        id: "custom",
        title: "Custom",
        color: "#123456",
        auto_start: false,
    })?;
    apply(Action::CreateVerifiedTask(
        task_spec("task", "custom", Some("fixture")),
        "cargo",
    ))?;
    store.update_project_board_task_run(
        &project,
        "task",
        BoardTaskRunPatch {
            run_status: "stopped",
            run_message: "stopped",
            workspace: None,
            merged_commit: None,
            move_to_status: None,
            expected_status_revision: None,
        },
    )?;
    let board = apply(Action::DeleteStatus {
        id: "custom",
        move_to_status_id: Some("todo"),
    })?;
    assert_eq!(task(&board, "task").status_id, "todo");
    assert_eq!(task(&board, "task").run_status, "stopped");
    Ok(())
}

#[test]
fn verified_tasks_allow_runtime_transitions_but_not_manual_restarts() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-verified", "Verified")?.id;
    let apply = |action| store.project_board_action(&project, action);
    apply(Action::AddStatus {
        id: "custom",
        title: "Custom",
        color: "#123456",
        auto_start: false,
    })?;
    apply(create_task("other", "custom", None))?;
    let board = apply(Action::CreateVerifiedTask(
        task_spec("task", "custom", Some("fixture")),
        "cargo",
    ))?;
    let initial = task(&board, "task");
    assert_eq!(initial.verification, "cargo");
    assert_eq!(initial.run_status, "queued");
    let transition = |run_status, move_to_status| {
        store.update_project_board_task_run(
            &project,
            "task",
            BoardTaskRunPatch {
                run_status,
                run_message: run_status,
                workspace: None,
                merged_commit: None,
                move_to_status,
                expected_status_revision: Some(initial.status_revision),
            },
        )
    };
    for status in ["queued", "running", "verifying", "published"] {
        if status != "queued" {
            transition(status, (status == "published").then_some("completed"))?;
            assert!(
                store
                    .configure_project_board_task_verification(&project, "task", "nsh")
                    .is_err()
            );
        }
        let current = store.project_board_task(&project, "task")?;
        assert_eq!(
            store.project_board_tasks_with_status(&[status])?[0].1,
            current
        );
        let same_lane = if status == "published" {
            "completed"
        } else {
            assert!(
                apply(Action::DeleteStatus {
                    id: "custom",
                    move_to_status_id: Some("backlog"),
                })
                .is_err()
            );
            "custom"
        };
        assert_eq!(current.status_id, same_lane);
        if status == "verifying" {
            assert!(apply(Action::DeleteTask { id: "task" }).is_err());
            assert!(transition("verifying", Some("completed")).is_err());
        }
        assert!(
            apply(Action::UpdateTask {
                id: "task",
                patch: ProjectBoardTaskPatch {
                    title: Some("changed"),
                    ..Default::default()
                },
            })
            .is_err()
        );
        assert!(
            apply(Action::MoveTask {
                id: "task",
                status_id: "todo",
                before_task_id: None
            })
            .is_err()
        );
        let board = apply(Action::MoveTask {
            id: "task",
            status_id: same_lane,
            before_task_id: None,
        })?;
        assert_eq!(task(&board, "other").status_id, "custom");
        assert_eq!(store.project_board_task(&project, "task")?, current);
    }
    Ok(())
}

#[test]
fn invalid_task_inputs_do_not_commit_partial_changes_or_activity() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-validation", "Validation")?.id;
    store.ensure_project_board(&project)?;
    let apply = |action| store.project_board_action(&project, action);
    assert!(apply(create_task("invalid", "todo", Some("unknown"))).is_err());
    assert!(apply(create_task("invalid", "completed", None)).is_err());
    let board = apply(create_task("task", "backlog", None))?;
    for (priority, deadline) in [("invalid", ""), ("medium", "2024-02-30")] {
        let action = Action::UpdateTask {
            id: "task",
            patch: ProjectBoardTaskPatch {
                title: Some("must not commit"),
                priority: Some(priority),
                deadline: Some(deadline),
                ..Default::default()
            },
        };
        assert!(apply(action).is_err());
        assert_eq!(store.project_board(&project)?, board);
    }
    Ok(())
}

#[test]
fn runtime_result_updates_are_atomic_and_cannot_move_a_newer_lane_choice() -> oint_core::Result<()>
{
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-run", "Runs")?.id;
    store.ensure_project_board(&project)?;
    let board = store.project_board_action(&project, create_task("task", "todo", None))?;
    assert_eq!(task(&board, "task").run_status, "idle");
    let board = store.project_board_action(
        &project,
        Action::UpdateTask {
            id: "task",
            patch: ProjectBoardTaskPatch {
                agent: Some("fixture"),
                ..Default::default()
            },
        },
    )?;
    assert_eq!(task(&board, "task").run_status, "queued");
    assert_eq!(
        store.project_board_tasks_with_status(&["queued"])?[0].0,
        project
    );
    let initial_revision = task(&board, "task").status_revision;
    store.update_project_board_task_run(
        &project,
        "task",
        BoardTaskRunPatch {
            run_status: "running",
            run_message: "Started",
            workspace: Some(BoardTaskWorkspace {
                json: r#"{"path":"worktree"}"#,
                path: "worktree",
                target_branch: "main",
            }),
            merged_commit: None,
            move_to_status: None,
            expected_status_revision: None,
        },
    )?;
    let board = store.project_board_action(
        &project,
        Action::MoveTask {
            id: "task",
            status_id: "inProgress",
            before_task_id: None,
        },
    )?;
    let active = task(&board, "task");
    assert_eq!(active.run_status, "running");
    assert!(active.status_revision > initial_revision);
    assert_eq!(active.worktree_path, "worktree");
    assert_eq!(active.target_branch, "main");
    let wire = serde_json::to_value(active).expect("serialize task");
    assert!(wire.get("workspaceJson").is_none());
    assert!(wire.get("statusRevision").is_none());

    store.update_project_board_task_run(
        &project,
        "task",
        BoardTaskRunPatch {
            run_status: "waitingMerge",
            run_message: "Ready for review",
            workspace: None,
            merged_commit: None,
            move_to_status: Some("review"),
            expected_status_revision: Some(initial_revision),
        },
    )?;
    let board = store.project_board(&project)?;
    let waiting = task(&board, "task");
    assert_eq!(waiting.run_status, "waitingMerge");
    assert_eq!(waiting.status_id, "inProgress");
    assert_eq!(waiting.status_revision, active.status_revision);
    assert_eq!(waiting.worktree_path, "worktree");
    assert!(
        store
            .project_board_action(
                &project,
                Action::MoveTask {
                    id: "task",
                    status_id: "completed",
                    before_task_id: None,
                }
            )
            .is_err()
    );
    assert!(
        store
            .update_project_board_task_run(
                &project,
                "task",
                BoardTaskRunPatch {
                    run_status: "mergeConflict",
                    run_message: "Must roll back",
                    workspace: None,
                    merged_commit: None,
                    move_to_status: Some("unknown"),
                    expected_status_revision: Some(waiting.status_revision),
                }
            )
            .is_err()
    );
    assert_eq!(store.project_board(&project)?, board);

    store.update_project_board_task_run(
        &project,
        "task",
        BoardTaskRunPatch {
            run_status: "merged",
            run_message: "Merged",
            workspace: None,
            merged_commit: Some("5a6b7c8d"),
            move_to_status: Some("completed"),
            expected_status_revision: Some(waiting.status_revision),
        },
    )?;
    store.append_project_board_task_activity(&project, "task", "reminder", "Manual note")?;
    let board = store.project_board(&project)?;
    let merged = task(&board, "task");
    assert_eq!(merged.status_id, "completed");
    assert_eq!(merged.run_status, "merged");
    assert_eq!(merged.merged_commit, "5a6b7c8d");
    assert!(
        merged
            .activities
            .iter()
            .any(|event| event.kind == "reminder" && event.message == "Manual note")
    );
    Ok(())
}

#[test]
fn unbound_side_conversation_keeps_parent_permission_archive_and_history_lifecycle()
-> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let parent = store.create_session("", "fixture", "Parent")?;
    store.configure_session_with_mode(
        &parent.id,
        "fixture",
        "parent-model",
        "ask-for-approval",
        "low",
        "persistent",
    )?;
    store.set_session_archived(&parent.id, true)?;
    let side = store.create_side_session(&parent.id, &owned_session("side", ""))?;
    assert!(side.project_id.is_empty());
    assert!(side.archived);
    assert_eq!(side.model, "side-model");
    assert_eq!(side.reasoning_effort, "high");
    assert_eq!(side.permission_mode, PermissionMode::AskForApproval);
    assert_eq!(side.session_mode, SessionMode::Default);
    assert_eq!(store.side_session_for(&parent.id)?, Some(side.id.clone()));
    assert_eq!(
        store.parent_session_for_side(&side.id)?,
        Some(parent.id.clone())
    );
    assert!(
        store
            .owned_session_bindings()?
            .iter()
            .any(|binding| binding.session_id == side.id
                && binding.project_id.is_empty()
                && binding.role == "side"
                && binding.owner_id == parent.id)
    );
    assert!(store.delete_session(&side.id).is_err());
    assert!(store.set_session_archived(&side.id, false).is_err());

    store.set_session_archived(&parent.id, false)?;
    store.configure_session(&parent.id, "fixture", "parent-model", "auto-edit")?;
    let side = store.get_session(&side.id)?.expect("record exists");
    assert!(!side.archived);
    assert_eq!(side.permission_mode, PermissionMode::AutoEdit);
    assert_eq!(side.model, "side-model");
    assert_eq!(side.session_mode, SessionMode::Default);
    let configured = store.configure_session_with_mode(
        &side.id,
        "fixture",
        "side-model",
        "full-access",
        "high",
        "persistent",
    )?;
    assert_eq!(configured.permission_mode, PermissionMode::AutoEdit);
    assert_eq!(configured.session_mode, SessionMode::Default);
    assert!(store.latest_turn_for_session(&side.id)?.is_none());
    let previous = store.start_turn(&side.id, "previous", "Older side history")?;
    store.finish_turn(&previous.id, TurnStatus::Completed)?;
    let turn = store.start_turn(&side.id, "side-command", "Side history")?;
    assert_eq!(
        store
            .latest_turn_for_session(&side.id)?
            .expect("record exists")
            .id,
        turn.id
    );
    assert!(store.set_session_archived(&parent.id, true).is_err());
    assert!(store.delete_session(&parent.id).is_err());
    store.finish_turn(&turn.id, TurnStatus::Completed)?;
    store.set_session_archived(&parent.id, true)?;
    assert!(
        store
            .get_session(&side.id)?
            .expect("record exists")
            .archived
    );
    store.delete_session(&parent.id)?;
    assert!(store.get_session(&side.id)?.is_none());
    assert!(store.turn_status(&turn.id)?.is_none());
    assert!(store.owned_session_bindings()?.is_empty());
    Ok(())
}

#[test]
fn board_session_bindings_reject_cross_project_use_and_delete_owned_histories()
-> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/board-history", "History")?.id;
    let other = store.add_project("C:/other-history", "Other")?.id;
    let board = store.create_project_board_session(&owned_session("board", &project))?;
    assert_eq!(board.session_id.as_deref(), Some("board"));
    assert!(!board.lanes.is_empty());
    assert_eq!(
        store.project_board_for_session("board")?,
        Some(project.clone())
    );
    assert!(store.delete_session("board").is_err());
    assert!(
        store
            .create_side_session("board", &owned_session("wrong-side", &other))
            .is_err()
    );
    assert!(store.get_session("wrong-side")?.is_none());
    store.project_board_action(&project, create_task("task", "backlog", None))?;
    assert!(
        store
            .create_project_board_task_session(&project, "task", &owned_session("wrong", &other))
            .is_err()
    );
    assert!(store.get_session("wrong")?.is_none());
    store.create_project_board_task_session(
        &project,
        "task",
        &owned_session("worker", &project),
    )?;
    assert_eq!(
        store.project_board_task_for_session("worker")?,
        Some((project.clone(), "task".into()))
    );
    assert!(
        store
            .owned_session_bindings()?
            .iter()
            .any(|binding| binding.session_id == "worker"
                && binding.project_id == project
                && binding.role == "task"
                && binding.owner_id == "task")
    );
    assert!(store.delete_session("worker").is_err());
    let side = store.create_side_session("worker", &owned_session("task-side", &project))?;
    assert!(
        store
            .create_side_session(&side.id, &owned_session("nested", &project))
            .is_err()
    );
    assert!(
        store
            .create_side_session("worker", &owned_session("sibling", &project))
            .is_err()
    );
    assert!(store.get_session("sibling")?.is_none());
    let turn = store.start_turn("worker", "task-command", "Task history")?;
    assert!(
        store
            .project_board_action(&project, Action::DeleteTask { id: "task" })
            .is_err()
    );
    store.finish_turn(&turn.id, TurnStatus::Completed)?;
    let side_turn = store.start_turn(&side.id, "side-command", "Side history")?;
    assert!(
        store
            .project_board_action(&project, Action::DeleteTask { id: "task" })
            .is_err()
    );
    store.finish_turn(&side_turn.id, TurnStatus::Completed)?;
    store.project_board_action(&project, Action::DeleteTask { id: "task" })?;
    assert!(store.get_session("worker")?.is_none());
    assert!(store.get_session(&side.id)?.is_none());
    assert!(store.turn_status(&side_turn.id)?.is_none());
    assert!(store.turn_status(&turn.id)?.is_none());
    assert!(store.project_board_task_for_session("worker")?.is_none());
    let board_turn = store.start_turn("board", "board-command", "Board history")?;
    store.finish_turn(&board_turn.id, TurnStatus::Completed)?;
    store.project_board_action(&project, create_task("remaining", "backlog", None))?;
    store.create_project_board_task_session(
        &project,
        "remaining",
        &owned_session("remaining-worker", &project),
    )?;
    store.remove_project(&project)?;
    assert!(store.get_session("remaining-worker")?.is_none());
    assert!(store.turn_status(&board_turn.id)?.is_none());
    assert!(store.owned_session_bindings()?.is_empty());
    assert!(matches!(
        store.project_board(&project),
        Err(Error::NotFound(_))
    ));
    assert!(store.get_project(&other)?.is_some());
    Ok(())
}

#[test]
fn opening_v4_adds_project_board_without_loading_stage_module_state() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let project = store.add_project("C:/old-board", "Old board")?;
    let ordinary = store.create_session("", "fixture", "Ordinary")?;
    let historical = store.create_session(&project.id, "fixture", "Historical")?;
    let other = store.create_session(&project.id, "fixture", "Other orchestrator")?;
    let turn = store.start_turn(&historical.id, "historical-command", "Keep this transcript")?;
    store.finish_turn(&turn.id, TurnStatus::Completed)?;
    let worker = store.create_session(&project.id, "fixture", "Old worker")?;
    let other_worker = store.create_session(&project.id, "fixture", "Other old worker")?;
    for module in [&worker, &other_worker] {
        let turn = store.start_turn(&module.id, &module.id, "Legacy request")?;
        store.append_text(&turn.id, "Legacy result")?;
        store.finish_turn(&turn.id, TurnStatus::Completed)?;
    }
    drop(store);

    let connection = Connection::open(directory.0.join("workbench.sqlite3"))?;
    connection.execute_batch(
        "PRAGMA foreign_keys = ON;
         UPDATE meta SET value = '4' WHERE key = 'schema_version';
         DROP TABLE project_board_activities;
         DROP TABLE project_board_task_sessions;
         DROP TABLE project_board_sessions;
         DROP TABLE project_board_tasks;
         DROP TABLE project_board_lanes;
         DROP TABLE project_boards;
         DROP TABLE side_sessions;
         DROP TABLE IF EXISTS internal_session_history;
         CREATE TABLE IF NOT EXISTS kanban_boards (
             id TEXT PRIMARY KEY NOT NULL,
             project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
             orchestrator_session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
             state TEXT NOT NULL,
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS kanban_boards_project_idx
             ON kanban_boards(project_id, updated_at DESC, id ASC);
         CREATE TABLE IF NOT EXISTS kanban_sessions (
             session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
             board_id TEXT NOT NULL REFERENCES kanban_boards(id) ON DELETE CASCADE,
             role TEXT NOT NULL CHECK(role IN ('orchestrator', 'module'))
         );
         CREATE INDEX IF NOT EXISTS kanban_sessions_board_idx ON kanban_sessions(board_id);",
    )?;
    for (id, orchestrator, module) in [
        ("old", &historical, &worker),
        ("other", &other, &other_worker),
    ] {
        connection.execute(
            "INSERT INTO kanban_boards VALUES (?1, ?2, ?3, 'retired board state', 0, 0)",
            params![id, project.id, orchestrator.id],
        )?;
        connection.execute(
            "INSERT INTO kanban_sessions VALUES (?1, ?2, 'orchestrator'), (?3, ?2, 'module')",
            params![orchestrator.id, id, module.id],
        )?;
    }
    connection.execute(
        "CREATE INDEX project_board_task_sessions ON projects(path)",
        [],
    )?;
    assert!(matches!(
        Workbench::open(&directory.0),
        Err(Error::Sqlite(_))
    ));
    let partial_tables: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name GLOB 'project_board*'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(partial_tables, 0);
    connection.execute("DROP INDEX project_board_task_sessions", [])?;
    drop(connection);

    let store = directory.open();
    let board = store.ensure_project_board(&project.id)?;
    assert!(board.session_id.is_none());
    assert!(board.tasks.is_empty());
    assert!(!board.lanes.is_empty());
    assert_eq!(
        store
            .get_session(&historical.id)?
            .expect("record exists")
            .title,
        "Historical"
    );
    assert_eq!(
        store
            .latest_turn_for_session(&historical.id)?
            .expect("record exists")
            .id,
        turn.id
    );
    assert!(store.project_board_for_session(&historical.id)?.is_none());
    assert!(store.owned_session_bindings()?.is_empty());
    let check_history = |store: &Workbench| -> oint_core::Result<()> {
        let sessions = store.overview()?.sessions;
        for visible in [&historical, &ordinary] {
            assert!(sessions.iter().any(|session| session.id == visible.id));
        }
        for module in [&worker, &other_worker] {
            assert!(!sessions.iter().any(|session| session.id == module.id));
            assert!(store.get_session(&module.id)?.is_some());
            let messages = store.read_messages(&module.id, None, 10)?.items;
            assert_eq!(messages.len(), 2);
            assert_eq!(messages[0].text, "Legacy request");
            assert_eq!(messages[1].text, "Legacy result");
        }
        Ok(())
    };
    check_history(&store)?;
    store.delete_session(&other.id)?;
    drop(store);

    let store = directory.open();
    assert!(store.get_session(&other.id)?.is_none());
    check_history(&store)?;
    assert!(store.owned_session_bindings()?.is_empty());
    store.remove_project(&project.id)?;
    for removed in [&historical, &worker, &other_worker] {
        assert!(store.get_session(&removed.id)?.is_none());
    }
    assert_eq!(store.overview()?.sessions, vec![ordinary]);
    drop(store);
    let connection = Connection::open(directory.0.join("workbench.sqlite3"))?;
    let mut check = connection.prepare("PRAGMA foreign_key_check")?;
    assert!(check.query([])?.next()?.is_none());
    let hidden_count: i64 =
        connection.query_row("SELECT COUNT(*) FROM internal_session_history", [], |row| {
            row.get(0)
        })?;
    assert_eq!(hidden_count, 0);
    Ok(())
}

#[test]
fn opening_v5_preserves_side_bindings_and_allows_new_ones() -> oint_core::Result<()> {
    let directory = TestDirectory::new();
    let store = directory.open();
    let parent = store.create_session("", "fixture", "Parent")?;
    let other = store.create_session("", "fixture", "Other")?;
    let side = store.create_side_session(&parent.id, &owned_session("side", ""))?;
    drop(store);
    let connection = Connection::open(directory.0.join("workbench.sqlite3"))?;
    connection.execute_batch(
        "UPDATE meta SET value = '5' WHERE key = 'schema_version';
         ALTER TABLE side_sessions DROP COLUMN created_at;",
    )?;
    drop(connection);

    let store = directory.open();
    assert_eq!(store.side_session_for(&parent.id)?, Some(side.id.clone()));
    store.create_side_session(&other.id, &owned_session("another-side", ""))?;
    drop(store);
    let store = directory.open();
    assert_eq!(
        store.parent_session_for_side("another-side")?,
        Some(other.id)
    );
    store.delete_session(&parent.id)?;
    assert!(store.get_session(&side.id)?.is_none());
    Ok(())
}
