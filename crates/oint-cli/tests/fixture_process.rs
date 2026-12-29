use oint_cli::{ManagedProcess, ProcessEvent};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_oint-fixture"))
}

fn frame(process: &ManagedProcess, label: &str) -> Value {
    match process.recv_timeout(Duration::from_secs(2)) {
        Ok(ProcessEvent::Frame(value)) => value,
        Ok(ProcessEvent::Exited { code }) => {
            panic!("{label}: fixture exited before frame: {code:?}")
        }
        Ok(ProcessEvent::StdoutClosed) => panic!("{label}: fixture stdout closed before frame"),
        Err(error) => panic!(
            "{label}: fixture event: {error:?}; stderr={}",
            process.stderr_tail()
        ),
    }
}

#[test]
fn fixture_round_trip_approval_and_async_cancel() {
    let cwd = std::env::current_dir().expect("current directory");
    let mut process = ManagedProcess::spawn(fixture(), &[], &cwd).expect("spawn fixture");

    process.send(json!({"type":"init","id":"i"})).expect("init");
    assert_eq!(frame(&process, "init")["type"], "ready");

    process
        .send(json!({"type":"prompt","id":"plain","text":"hello"}))
        .expect("plain prompt");
    assert_eq!(frame(&process, "plain text 1")["text"], "fixture: ");
    assert_eq!(frame(&process, "plain text 2")["text"], "hello");
    assert_eq!(frame(&process, "plain done")["status"], "completed");

    process
        .send(json!({"type":"prompt","id":"deny-turn","approval":true}))
        .expect("approval prompt");
    let permission = frame(&process, "permission");
    assert_eq!(permission["type"], "permission");
    assert_eq!(permission["id"], "approval-deny-turn");
    process
        .send_control(json!({"type":"approval","id":"approval-deny-turn","allow":false}))
        .expect("deny approval");
    assert_eq!(frame(&process, "fixture")["status"], "denied");

    process
        .send(json!({"type":"prompt","id":"cancel-turn","text":"late","delay_ms":1000}))
        .expect("delayed prompt");
    process
        .send_control(json!({"type":"cancel","id":"cancel-turn"}))
        .expect("cancel prompt");
    let cancelled = frame(&process, "cancelled");
    assert_eq!(cancelled["id"], "cancel-turn");
    assert_eq!(cancelled["status"], "cancelled");

    process
        .send(json!({"type":"dispose"}))
        .expect("dispose command");
    assert_eq!(frame(&process, "fixture")["type"], "disposed");
    let report = process.dispose().expect("process cleanup");
    assert_eq!(report.active_processes, 0);
}

#[cfg(windows)]
#[test]
fn root_exit_does_not_release_job_owned_descendant() {
    let cwd = std::env::current_dir().expect("current directory");
    let mut process = ManagedProcess::spawn(fixture(), &["--fixture-root".to_owned()], &cwd)
        .expect("spawn root fixture");
    assert_eq!(frame(&process, "fixture")["type"], "root_spawned");

    let started = Instant::now();
    match process
        .recv_timeout(Duration::from_secs(1))
        .expect("root exit")
    {
        ProcessEvent::Exited { code } => assert_eq!(code, Some(0)),
        other => panic!("expected root exit, got {other:?}"),
    }
    let elapsed = started.elapsed();
    assert!(
        elapsed >= Duration::from_millis(150),
        "drain grace ended too early: {elapsed:?}"
    );
    assert!(
        elapsed < Duration::from_secs(1),
        "inherited stdout drain exceeded bound: {elapsed:?}"
    );
    assert!(process.active_processes().expect("job accounting") >= 1);
    let report = process.dispose().expect("descendant cleanup");
    assert!(report.forced);
    assert_eq!(report.active_processes, 0);
}

#[cfg(windows)]
#[test]
fn root_exit_drains_final_stdout_frames_before_exited() {
    let cwd = std::env::current_dir().expect("current directory");
    let process =
        ManagedProcess::spawn(fixture(), &["--fixture-exit-with-frames".to_owned()], &cwd)
            .expect("spawn final-frame fixture");

    let mut frames = Vec::new();
    loop {
        match process
            .recv_timeout(Duration::from_secs(2))
            .expect("final-frame fixture event")
        {
            ProcessEvent::Frame(value) => frames.push(value),
            ProcessEvent::StdoutClosed => continue,
            ProcessEvent::Exited { code } => {
                assert_eq!(code, Some(0));
                break;
            }
        }
    }

    assert_eq!(frames.len(), 258);
    assert_eq!(frames[256]["type"], "token_usage");
    assert_eq!(frames[256]["output_tokens"], 7);
    assert_eq!(frames[257]["type"], "turn_completed");
}

#[cfg(windows)]
#[test]
fn retained_stop_handle_terminates_only_its_owned_process_tree() {
    let cwd = std::env::current_dir().expect("current directory");
    let mut process = ManagedProcess::spawn(fixture(), &["--fixture-root".to_owned()], &cwd)
        .expect("spawn owned process tree");
    let mut unrelated =
        ManagedProcess::spawn(fixture(), &[], &cwd).expect("spawn unrelated fixture");
    let stop = process.stop_handle();
    assert_eq!(frame(&process, "owned root")["type"], "root_spawned");
    stop.terminate().expect("terminate exact retained Job");
    let report = process.dispose().expect("confirm owned tree cleanup");
    assert_eq!(report.active_processes, 0);
    unrelated
        .send(json!({"type":"init","id":"unrelated"}))
        .expect("unrelated fixture remains live");
    assert_eq!(frame(&unrelated, "unrelated fixture")["id"], "unrelated");
    unrelated.dispose().expect("release unrelated fixture");
    drop(process);
    stop.terminate().expect("late stop handle is harmless");
}
