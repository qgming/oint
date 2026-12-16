#![cfg(windows)]

use oint_cli::{Backend, NativeEvent, ProcessEvent, ProtocolOptions, launcher::Launcher};
use std::{
    env,
    path::Path,
    time::{Duration, Instant},
};

#[test]
#[ignore = "requires installed CLIs and an isolated test profile"]
fn installed_cli_handshake() {
    let root = env::var("OINT_PROBE_HOME").expect("isolated profile required");
    assert_eq!(env::var("USERPROFILE").unwrap(), root);
    let mut errors = Vec::new();
    for backend in [
        Backend::Claude,
        Backend::Codex,
        Backend::Pi,
        Backend::Antigravity,
        Backend::OpenCode,
    ] {
        let entry = env::var(format!("OINT_PROBE_{}", backend.as_str())).unwrap();
        let launcher = Launcher::resolve(backend, Path::new(&entry)).unwrap();
        let cwd = Path::new(&root).join(backend.as_str());
        std::fs::create_dir_all(&cwd).unwrap();
        let result = (|| -> Result<(), String> {
            let (mut process, mut protocol) =
                launcher.launch(&cwd, ProtocolOptions::default(), &cwd.join("native"))?;
            for frame in protocol.initialize().unwrap().outbound {
                process.send(frame).map_err(|error| error.to_string())?;
            }
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                let event =
                    process.recv_timeout(deadline.saturating_duration_since(Instant::now()));
                let Ok(ProcessEvent::Frame(frame)) = event else {
                    return Err(format!("{event:?} {}", process.stderr_tail()));
                };
                let output = protocol.ingest(frame).map_err(|error| error.to_string())?;
                for frame in output.outbound {
                    process.send(frame).map_err(|error| error.to_string())?;
                }
                if output
                    .events
                    .iter()
                    .any(|event| matches!(event, NativeEvent::Ready { .. }))
                {
                    println!("{backend:?} handshake ok");
                    if env::var_os("OINT_PROBE_SESSION").is_some() {
                        let start = protocol
                            .start(cwd.to_str().unwrap())
                            .map_err(|error| error.to_string())?;
                        for frame in start.outbound {
                            process.send(frame).map_err(|error| error.to_string())?;
                        }
                    }
                }
                if protocol.started()
                    || env::var_os("OINT_PROBE_SESSION").is_none()
                        && output
                            .events
                            .iter()
                            .any(|event| matches!(event, NativeEvent::Ready { .. }))
                {
                    process.dispose().map_err(|error| error.to_string())?;
                    return Ok(());
                }
            }
        })();
        match result {
            Ok(()) => println!("{backend:?} ready"),
            Err(error) => errors.push(format!("{backend:?} {error}")),
        }
    }
    assert!(errors.is_empty(), "{errors:?}");
}
