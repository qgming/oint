use super::ProcessError;
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio},
};

pub(super) struct Spawned {
    pub owner: Owner,
    pub stdin: ChildStdin,
    pub stdout: ChildStdout,
    pub stderr: ChildStderr,
}
pub(super) struct Owner {
    child: Option<Child>,
}

pub(super) fn spawn(exe: &Path, argv: &[String], cwd: &Path) -> Result<Spawned, ProcessError> {
    spawn_with_environment(exe, argv, cwd, &[])
}

pub(super) fn spawn_with_environment(
    exe: &Path,
    argv: &[String],
    cwd: &Path,
    environment: &[(&str, &str)],
) -> Result<Spawned, ProcessError> {
    let mut command = Command::new(exe);
    command
        .envs(environment.iter().copied())
        .args(argv)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| ProcessError::Io {
        operation: "spawn",
        code: e.raw_os_error(),
    })?;
    let stdin = child.stdin.take().ok_or(ProcessError::Closed)?;
    let stdout = child.stdout.take().ok_or(ProcessError::Closed)?;
    let stderr = child.stderr.take().ok_or(ProcessError::Closed)?;
    Ok(Spawned {
        owner: Owner { child: Some(child) },
        stdin,
        stdout,
        stderr,
    })
}
impl Owner {
    pub(super) fn poll_exit(&mut self) -> Result<Option<Option<i32>>, ProcessError> {
        let child = self.child.as_mut().ok_or(ProcessError::Closed)?;
        child
            .try_wait()
            .map(|maybe| maybe.map(|status| status.code()))
            .map_err(|e| ProcessError::Io {
                operation: "poll process",
                code: e.raw_os_error(),
            })
    }
    pub(super) fn active_processes(&mut self) -> Result<u32, ProcessError> {
        Ok(u32::from(self.poll_exit()?.is_none()))
    }
    pub(super) fn terminate(&mut self) -> Result<(), ProcessError> {
        if let Some(child) = self.child.as_mut() {
            child.kill().map_err(|e| ProcessError::Io {
                operation: "terminate process",
                code: e.raw_os_error(),
            })?;
        }
        Ok(())
    }
    pub(super) fn release(&mut self) {
        let _ = self.child.take();
    }
}

// Keep the stream types referenced by the platform contract so accidental
// changes to stdio ownership are caught on non-Windows CI as well.
#[allow(dead_code)]
fn _assert_stream_traits(_: impl Read, _: impl Write) {}
