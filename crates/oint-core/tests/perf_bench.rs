//! Reproducible performance benchmarks for oint-core storage hot paths.
//! Run with: `cargo test --release -p oint-core --test perf_bench -- --ignored --nocapture`

use oint_core::{TimelineEvent, ToolUpdate, TurnStatus, Workbench};
use std::time::{Duration, Instant};

fn temp_workbench(label: &str) -> (std::path::PathBuf, Workbench) {
    let dir = std::env::temp_dir().join(format!(
        "oint-perf-{label}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let wb = Workbench::open(&dir).expect("open workbench");
    (dir, wb)
}

fn cleanup(dir: &std::path::Path) {
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
#[ignore = "benchmark"]
fn bench_streaming_writes() {
    let (dir, wb) = temp_workbench("stream");
    let project_dir = dir.join("proj");
    std::fs::create_dir_all(&project_dir).unwrap();
    let project = wb
        .add_project(project_dir.to_str().unwrap(), "Bench")
        .unwrap();
    let session = wb.create_session(&project.id, "claude", "Stream").unwrap();
    let turn = wb.start_turn(&session.id, "cmd-1", "hello").unwrap();

    let started = Instant::now();
    for i in 0..300 {
        wb.append_text_from_source(&turn.id, "token chunk ", Some("msg-1"))
            .unwrap();
        if i % 6 == 0 {
            let call_id = format!("call-{}", i / 6);
            wb.update_tool(
                &turn.id,
                ToolUpdate {
                    call_id: &call_id,
                    name: Some("bash"),
                    input: Some(r#"{"command":"echo hi"}"#),
                    output: Some("hi\n"),
                    status: Some("completed"),
                    append_output: false,
                    meta: None,
                },
            )
            .unwrap();
        }
    }
    let elapsed = started.elapsed();
    wb.finish_turn(&turn.id, TurnStatus::Completed).unwrap();
    println!(
        "[BENCH] streaming_writes (300 text + 50 tool = 350 ops): {:.2} ms ({:.1} ops/sec)",
        elapsed.as_secs_f64() * 1000.0,
        350.0 / elapsed.as_secs_f64()
    );

    // Measure batched apply_timeline_events (10 ticks of 35 events each = 350 ops)
    let turn2 = wb.start_turn(&session.id, "cmd-2", "hello batch").unwrap();
    let started_batch = Instant::now();
    for tick in 0..10 {
        let mut call_ids = Vec::with_capacity(5);
        for j in 0..5 {
            call_ids.push(format!("bcall-{tick}-{j}"));
        }
        let mut batch = Vec::with_capacity(35);
        for i in 0..30 {
            batch.push(TimelineEvent::Text {
                delta: "token chunk ",
                source_id: Some("msg-1"),
            });
            if i % 6 == 0 {
                batch.push(TimelineEvent::Tool(ToolUpdate {
                    call_id: &call_ids[i / 6],
                    name: Some("bash"),
                    input: Some(r#"{"command":"echo hi"}"#),
                    output: Some("hi\n"),
                    status: Some("completed"),
                    append_output: false,
                    meta: None,
                }));
            }
        }
        wb.apply_timeline_events(&turn2.id, &batch).unwrap();
    }
    let batch_elapsed = started_batch.elapsed();
    wb.finish_turn(&turn2.id, TurnStatus::Completed).unwrap();
    println!(
        "[BENCH] streaming_writes_batched (300 text + 50 tool in 10 ticks): {:.2} ms ({:.1} ops/sec)",
        batch_elapsed.as_secs_f64() * 1000.0,
        350.0 / batch_elapsed.as_secs_f64()
    );
    drop(wb);
    cleanup(&dir);
}

#[test]
#[ignore = "benchmark"]
fn bench_session_lookup_and_reads() {
    let (dir, wb) = temp_workbench("lookup");
    let mut target_session = String::new();
    for p in 0..20 {
        let pdir = dir.join(format!("p-{p}"));
        std::fs::create_dir_all(&pdir).unwrap();
        let proj = wb
            .add_project(pdir.to_str().unwrap(), &format!("Project {p}"))
            .unwrap();
        for s in 0..10 {
            let sess = wb
                .create_session(&proj.id, "claude", &format!("Session {p}-{s}"))
                .unwrap();
            if p == 10 && s == 5 {
                target_session = sess.id;
            }
        }
    }
    // Seed 120 messages in target_session
    for t in 0..40 {
        let turn = wb
            .start_turn(&target_session, &format!("cmd-{t}"), "question")
            .unwrap();
        wb.append_text(
            &turn.id,
            "Here is a detailed response with markdown and code.",
        )
        .unwrap();
        wb.update_tool(
            &turn.id,
            ToolUpdate {
                call_id: &format!("c-{t}"),
                name: Some("read_file"),
                input: Some(r#"{"path":"src/main.rs"}"#),
                output: Some("fn main() {}\n"),
                status: Some("completed"),
                append_output: false,
                meta: None,
            },
        )
        .unwrap();
        wb.finish_turn(&turn.id, TurnStatus::Completed).unwrap();
    }

    // Measure overview()-based session lookup (current hot-path pattern)
    let start_overview = Instant::now();
    for _ in 0..200 {
        let ov = wb.overview().unwrap();
        let found = ov.sessions.iter().find(|s| s.id == target_session);
        assert!(found.is_some());
    }
    let ov_elapsed = start_overview.elapsed();
    println!(
        "[BENCH] lookup_via_overview (200x over 20 proj / 200 sess): {:.2} ms ({:.1} us/op)",
        ov_elapsed.as_secs_f64() * 1000.0,
        ov_elapsed.as_secs_f64() * 1_000_000.0 / 200.0
    );

    // Measure direct indexed point lookup via get_session()
    let start_point = Instant::now();
    for _ in 0..200 {
        let found = wb.get_session(&target_session).unwrap();
        assert!(found.is_some());
    }
    let point_elapsed = start_point.elapsed();
    println!(
        "[BENCH] lookup_via_get_session (200x over 20 proj / 200 sess): {:.2} ms ({:.1} us/op)",
        point_elapsed.as_secs_f64() * 1000.0,
        point_elapsed.as_secs_f64() * 1_000_000.0 / 200.0
    );

    // Measure read_messages (40 items x 200 reads)
    let start_read = Instant::now();
    for _ in 0..200 {
        let page = wb.read_messages(&target_session, None, 40).unwrap();
        assert_eq!(page.items.len(), 40);
    }
    let read_elapsed = start_read.elapsed();
    println!(
        "[BENCH] read_messages_40 (200x): {:.2} ms ({:.1} us/op)",
        read_elapsed.as_secs_f64() * 1000.0,
        read_elapsed.as_secs_f64() * 1_000_000.0 / 200.0
    );

    drop(wb);
    cleanup(&dir);
}

#[test]
#[ignore = "benchmark"]
fn bench_startup_reopen() {
    let (dir, wb) = temp_workbench("startup");
    let pdir = dir.join("proj");
    std::fs::create_dir_all(&pdir).unwrap();
    let proj = wb.add_project(pdir.to_str().unwrap(), "Startup").unwrap();
    for i in 0..10 {
        let sess = wb
            .create_session(&proj.id, "claude", &format!("Collab {i}"))
            .unwrap();
        let payload = serde_json::json!({
            "root": sess.id,
            "agents": [],
            "tasks": [],
            "mailbox": [],
            "board": vec![serde_json::json!({
                "id": "note-1",
                "author": "lead",
                "text": "x".repeat(50_000),
                "createdAt": 1
            })],
            "nativeAgents": []
        })
        .to_string();
        wb.save_collaboration(&sess.id, &payload, None).unwrap();
    }
    drop(wb);

    let mut samples: Vec<Duration> = Vec::new();
    for _ in 0..5 {
        let t = Instant::now();
        let wb = Workbench::open(&dir).unwrap();
        samples.push(t.elapsed());
        drop(wb);
    }
    let avg_ms = samples
        .iter()
        .map(|d| d.as_secs_f64() * 1000.0)
        .sum::<f64>()
        / samples.len() as f64;
    println!("[BENCH] workbench_open (avg of 5): {:.2} ms", avg_ms);
    cleanup(&dir);
}
