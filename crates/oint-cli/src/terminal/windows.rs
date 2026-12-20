use super::{Attributes, Owner, ProcessError, launch, non_inherit, pipe, raw};
use std::{
    fs::File,
    io::{Read, Write},
    mem::{size_of, zeroed},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows_sys::Win32::System::{
    Console::{COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole},
    Threading::{PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTUPINFOEXW},
};

struct Console(HPCON);
impl Drop for Console {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.0) };
    }
}
impl Console {
    fn resize(&self, size: COORD) -> bool {
        unsafe { ResizePseudoConsole(self.0, size) >= 0 }
    }
}

fn dimensions(cols: u32, rows: u32) -> COORD {
    COORD {
        X: cols.clamp(2, 500) as i16,
        Y: rows.clamp(1, 250) as i16,
    }
}

pub struct Terminal {
    input: Option<SyncSender<String>>,
    sizes: SyncSender<COORD>,
    closed: Arc<AtomicBool>,
    workers: Vec<JoinHandle<()>>,
    owner: Arc<Mutex<Owner>>,
}

impl Terminal {
    pub fn open(
        root: &Path,
        cols: u32,
        rows: u32,
    ) -> Result<(Self, Receiver<String>), ProcessError> {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|root| root.is_absolute())
            .ok_or_else(|| ProcessError::InvalidInput("SystemRoot".into()))?;
        let shell = system.join("System32/WindowsPowerShell/v1.0/powershell.exe");
        if !root.is_absolute() || !root.is_dir() {
            return Err(ProcessError::InvalidInput("项目目录不可用".into()));
        }
        let (stdin_read, stdin_write) = pipe()?;
        let (stdout_read, stdout_write) = pipe()?;
        for handle in [&stdin_read, &stdin_write, &stdout_read, &stdout_write] {
            non_inherit(handle)?;
        }
        let mut handle = 0;
        let status = unsafe {
            CreatePseudoConsole(
                dimensions(cols, rows),
                raw(&stdin_read),
                raw(&stdout_write),
                0,
                &mut handle,
            )
        };
        if status < 0 {
            return Err(ProcessError::Io {
                operation: "CreatePseudoConsole",
                code: Some(status),
            });
        }
        let console = Console(handle);
        drop((stdin_read, stdout_write));
        let mut attributes = Attributes::allocate()?;
        attributes.update(
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            handle as *const _,
            size_of::<HPCON>(),
        )?;
        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = windows_sys::Win32::System::Threading::STARTF_USESTDHANDLES;
        startup.lpAttributeList = attributes.ptr();
        let owner = Arc::new(Mutex::new(launch(
            &shell,
            &["-NoLogo".into(), "-NoProfile".into()],
            root,
            &startup,
            false,
            &[],
        )?));
        let closed = Arc::new(AtomicBool::new(false));
        let (output, events) = sync_channel(64);
        let stop = closed.clone();
        let reader = thread::spawn(move || read_output(File::from(stdout_read), output, &stop));
        let (input, writes) = sync_channel::<String>(64);
        let writer = thread::spawn(move || {
            let mut input = File::from(stdin_write);
            while let Ok(text) = writes.recv() {
                if input.write_all(text.as_bytes()).is_err() {
                    break;
                }
            }
        });
        let (sizes, changes) = sync_channel(32);
        let stop = closed.clone();
        let process = owner.clone();
        let supervisor = thread::spawn(move || {
            while !stop.load(Ordering::Acquire)
                && matches!(
                    process
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .poll_exit(),
                    Ok(None)
                )
            {
                match changes.recv_timeout(Duration::from_millis(100)) {
                    Ok(size) => {
                        let latest = changes.try_iter().last().unwrap_or(size);
                        if !console.resize(latest) {
                            break;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => (),
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            {
                let mut owner = process.lock().unwrap_or_else(|error| error.into_inner());
                let _ = owner.terminate();
                owner.release();
            }
            drop(console);
        });
        Ok((
            Self {
                input: Some(input),
                sizes,
                closed,
                workers: vec![supervisor, writer, reader],
                owner,
            },
            events,
        ))
    }

    pub fn write(&self, data: String) -> Result<(), ProcessError> {
        if data.len() > 65536 {
            return Err(ProcessError::FrameTooLarge { limit: 65536 });
        }
        self.input
            .as_ref()
            .ok_or(ProcessError::Closed)?
            .try_send(data)
            .map_err(queue_error)
    }

    pub fn resize(&self, cols: u32, rows: u32) -> Result<(), ProcessError> {
        self.sizes
            .try_send(dimensions(cols, rows))
            .map_err(queue_error)
    }
}

fn queue_error<T>(reason: TrySendError<T>) -> ProcessError {
    match reason {
        TrySendError::Full(_) => ProcessError::QueueTimeout,
        TrySendError::Disconnected(_) => ProcessError::Closed,
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
        self.input.take();
        {
            let mut owner = self.owner.lock().unwrap_or_else(|error| error.into_inner());
            let _ = owner.terminate();
        }
        let deadline = Instant::now() + Duration::from_millis(500);
        for worker in self.workers.drain(..) {
            while !worker.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(2));
            }
            if worker.is_finished() {
                let _ = worker.join();
            }
        }
    }
}

fn read_output(mut pipe: File, output: SyncSender<String>, closed: &AtomicBool) {
    let mut bytes = [0_u8; 8192];
    let mut pending = 0;
    while let Ok(count) = pipe.read(&mut bytes[pending..]) {
        if count == 0 {
            break;
        }
        let length = pending + count;
        let end = match std::str::from_utf8(&bytes[..length]) {
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            _ => length,
        };
        let mut text = String::from_utf8_lossy(&bytes[..end]).into_owned();
        bytes.copy_within(end..length, 0);
        pending = length - end;
        while !text.is_empty() && !closed.load(Ordering::Acquire) {
            match output.try_send(text) {
                Ok(()) | Err(TrySendError::Disconnected(_)) => break,
                Err(TrySendError::Full(chunk)) => {
                    text = chunk;
                    thread::sleep(Duration::from_millis(5));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn project_shell_resizes_round_trips_and_closes() {
        let (shell, stream) = Terminal::open(&std::env::temp_dir(), 80, 24).unwrap();
        shell.resize(90, 28).unwrap();
        shell
            .write("[Console]::WriteLine(('oint-' + 'pty-ok'))\r".into())
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut buffer = String::new();
        while Instant::now() < deadline && !buffer.contains("oint-pty-ok") {
            match stream.recv_timeout(Duration::from_millis(500)) {
                Ok(chunk) => buffer.push_str(&chunk),
                Err(RecvTimeoutError::Timeout) => (),
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        assert!(buffer.contains("oint-pty-ok"), "{buffer:?}");
        let started = Instant::now();
        drop(shell);
        assert!(started.elapsed() < Duration::from_secs(1));
        while stream.try_recv().is_ok() {}
        assert_eq!(
            stream.recv_timeout(Duration::from_secs(1)),
            Err(RecvTimeoutError::Disconnected)
        );
    }
}
