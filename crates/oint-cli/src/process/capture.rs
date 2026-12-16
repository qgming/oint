use super::*;

pub(crate) fn capture(
    exe: &Path,
    args: &[String],
    cwd: &Path,
    timeout: Duration,
) -> Result<String, ProcessError> {
    const LIMIT: u64 = 1024 * 1024;
    let mut child = platform::spawn(exe, args, cwd)?;
    drop(child.stdin);
    let stdout = thread::spawn(move || {
        let mut output = String::new();
        child
            .stdout
            .take(LIMIT + 1)
            .read_to_string(&mut output)
            .map_err(|error| io_error("read launcher output", error))?;
        if output.len() > LIMIT as usize {
            return Err(ProcessError::FrameTooLarge {
                limit: LIMIT as usize,
            });
        }
        Ok(output)
    });
    let stderr = thread::spawn(move || io::copy(&mut child.stderr, &mut io::sink()));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.owner.poll_exit() {
            Ok(Some(Some(0))) => break Ok(()),
            Ok(Some(_)) => break Err(ProcessError::Closed),
            Ok(None) if Instant::now() >= deadline => break Err(ProcessError::Timeout),
            Ok(None) => thread::sleep(Duration::from_millis(8)),
            Err(error) => break Err(error),
        }
    };
    if status.is_err() {
        let _ = child.owner.terminate();
    }
    child.owner.release();
    let _ = stderr.join();
    let output = stdout.join().map_err(|_| ProcessError::Closed)?;
    status?;
    output
}
