//! Synchronous worker entry point; never run this on the board Actor's event loop.
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug)]
struct Check {
    exe: &'static str,
    args: &'static str,
}

impl Check {
    fn parse(value: &str) -> Result<Self, String> {
        let (exe, args) = match value {
            "cargo" => ("cargo.exe", "test --locked --offline"),
            "nsh" => ("nsh.exe", "test --offline"),
            _ => return Err("未选择支持的测试方式".into()),
        };
        Ok(Self { exe, args })
    }

    #[cfg(any(windows, test))]
    fn summary(self, code: u32, diagnostic: &str) -> Result<String, String> {
        let command = format!("{} {}", self.exe.trim_end_matches(".exe"), self.args);
        if code == 0 {
            Ok(format!("{command} 通过"))
        } else {
            let diagnostic = if diagnostic.trim().is_empty() {
                "（无标准输出/错误诊断）".to_owned()
            } else {
                diagnostic.trim().to_owned()
            };
            Err(format!("{command} 失败（退出码 {code}）\n{diagnostic}"))
        }
    }
}

fn remaining(cancelled: &AtomicBool, deadline: Instant) -> Result<Duration, String> {
    if cancelled.load(Ordering::Acquire) {
        return Err("测试已取消".into());
    }
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err("测试超时".into());
    }
    Ok(left.min(Duration::from_millis(50)))
}

pub(super) fn verify(cwd: &Path, check: &str, cancelled: &AtomicBool) -> Result<String, String> {
    let check = Check::parse(check)?;
    let deadline = Instant::now() + TIMEOUT;
    remaining(cancelled, deadline)?;
    if !cwd.is_absolute() {
        return Err("测试工作目录无效".into());
    }
    #[cfg(windows)]
    {
        let mut process = windows::prepare(cwd, check, cancelled, deadline)?;
        let (code, diagnostic) = process.run(cancelled, deadline)?;
        check.summary(code, &diagnostic)
    }
    #[cfg(not(windows))]
    {
        // Never silently fall back to killing just the root process.
        Err(format!("当前平台不支持受管测试：{}", check.exe))
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        env,
        ffi::OsStr,
        fs::{File, OpenOptions},
        io::{Read, Seek, SeekFrom},
        mem::{size_of, size_of_val},
        os::windows::{
            ffi::OsStrExt,
            fs::OpenOptionsExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
        },
        ptr::{null, null_mut},
        sync::{
            atomic::AtomicU64,
            mpsc::{self, RecvTimeoutError},
        },
        thread,
    };
    use windows_sys::Win32::{
        Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE,
        System::{
            Diagnostics::Debug::{GetThreadErrorMode, SEM_FAILCRITICALERRORS, SetThreadErrorMode},
            JobObjects::{
                CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject, TerminateJobObject,
            },
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
                DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess,
                InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                PROC_THREAD_ATTRIBUTE_JOB_LIST, PROCESS_INFORMATION, ResumeThread,
                STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute,
                WaitForSingleObject,
            },
        },
    };

    const START_FAILED: &str = "无法启动受管测试";

    const MAX_LOG_SIZE: u64 = 4 * 1024 * 1024;
    const DIAGNOSTIC_TAIL: usize = 16 * 1024;
    static LOG_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn utf8_lossless(bytes: &[u8]) -> String {
        let mut output = String::new();
        for chunk in bytes.utf8_chunks() {
            output.push_str(chunk.valid());
            for byte in chunk.invalid() {
                use std::fmt::Write as _;
                let _ = write!(output, "\\x{byte:02X}");
            }
        }
        output
    }

    struct LogFile {
        file: File,
    }

    impl LogFile {
        fn create() -> Result<Self, String> {
            for _ in 0..128 {
                let id = LOG_COUNTER.fetch_add(1, Ordering::Relaxed);
                let path = env::temp_dir().join(format!(
                    "oint-workbench-verification-{}-{id}.log",
                    std::process::id()
                ));
                match OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create_new(true)
                    // Only inherited handles can access the log. The kernel
                    // deletes it on last close even if the host exits abruptly.
                    .share_mode(0)
                    .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
                    .open(&path)
                {
                    Ok(file) => return Ok(Self { file }),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(format!("无法创建测试诊断日志：{error}")),
                }
            }
            Err("无法创建唯一测试诊断日志".into())
        }

        fn diagnostic(&mut self) -> Result<String, String> {
            let file = &mut self.file;
            file.sync_data()
                .map_err(|error| format!("无法同步测试诊断日志：{error}"))?;
            let size = file
                .metadata()
                .map_err(|error| format!("无法读取测试诊断日志：{error}"))?
                .len();
            if size > MAX_LOG_SIZE {
                return Err("测试诊断日志超过 4 MiB，测试已终止".into());
            }
            let length = size.min(DIAGNOSTIC_TAIL as u64) as usize;
            file.seek(SeekFrom::End(-(length as i64)))
                .map_err(|error| format!("无法定位测试诊断日志：{error}"))?;
            let mut bytes = vec![0; length];
            file.read_exact(&mut bytes)
                .map_err(|error| format!("无法读取测试诊断日志：{error}"))?;
            Ok(utf8_lossless(&bytes))
        }
    }

    // Redirect to a file rather than pipes so no reader thread can outlive
    // process cleanup or block while descendants hold inherited handles.
    pub(super) struct Process {
        job: OwnedHandle,
        root: OwnedHandle,
        thread: OwnedHandle,
        log: LogFile,
    }

    pub(super) fn prepare(
        cwd: &Path,
        check: Check,
        cancelled: &AtomicBool,
        deadline: Instant,
    ) -> Result<Process, String> {
        // PATH and CreateProcessW can block on network drives. Only the
        // receiving worker can resume the child, never a late loader.
        let deadline = deadline.min(Instant::now() + Duration::from_secs(15));
        let cwd = cwd.to_owned();
        let (tx, rx) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("board-test-launch".into())
            .spawn(move || {
                let _ = tx.send(Process::prepare(&cwd, check));
            })
            .map_err(|_| START_FAILED)?;
        loop {
            match rx.recv_timeout(remaining(cancelled, deadline)?) {
                Ok(result) => {
                    remaining(cancelled, deadline)?;
                    return result;
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(START_FAILED.into()),
            }
        }
    }

    fn environment() -> Vec<u16> {
        // --offline alone does not prevent a rustup proxy installing a toolchain.
        let overrides = [
            ("RUSTUP_AUTO_INSTALL", "0"),
            ("CARGO_NET_OFFLINE", "true"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("CI", "true"),
        ];
        let mut vars: Vec<_> = env::vars_os()
            .filter(|(name, _)| {
                !overrides
                    .iter()
                    .any(|(key, _)| name.eq_ignore_ascii_case(OsStr::new(key)))
            })
            .collect();
        vars.extend(overrides.map(|(key, value)| (key.into(), value.into())));
        vars.sort_by_cached_key(|(key, _)| key.to_string_lossy().to_uppercase());
        let mut block = Vec::new();
        for (key, value) in vars {
            block.extend(key.encode_wide());
            block.push(b'=' as u16);
            block.extend(value.encode_wide());
            block.push(0);
        }
        block.push(0);
        block
    }

    impl Process {
        fn prepare(cwd: &Path, check: Check) -> Result<Self, String> {
            if !cwd.is_dir() {
                return Err("测试工作目录无效".into());
            }
            let path = env::var_os("PATH").unwrap_or_default();
            let exe = env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(check.exe))
                .find(|exe| exe.is_file())
                .ok_or_else(|| format!("未找到已安装的 {}", check.exe))?;
            Self::suspended(&exe, check.args, cwd)
        }

        fn suspended(exe: &Path, args: &'static str, cwd: &Path) -> Result<Self, String> {
            let mut app: Vec<_> = exe.as_os_str().encode_wide().collect();
            let mut dir: Vec<_> = cwd.as_os_str().encode_wide().collect();
            if app.contains(&0) || app.contains(&(b'"' as u16)) || dir.contains(&0) {
                return Err(START_FAILED.into());
            }
            let mut command = vec![b'"' as u16];
            command.extend_from_slice(&app);
            command.extend("\" ".encode_utf16());
            command.extend(args.encode_utf16());
            command.push(0);
            app.push(0);
            dir.push(0);
            let block = environment();
            let log = LogFile::create()?;
            let nul = OpenOptions::new()
                .read(true)
                .write(true)
                .open(r"\\.\NUL")
                .map_err(|error| format!("无法打开测试 NUL 流：{error}"))?;
            let raw_nul = nul.as_raw_handle();
            let raw_log = log.file.as_raw_handle();
            // SAFETY: new unnamed non-inheritable Job. Only NUL and log handles
            // are inherited; the Job and all buffers outlive CreateProcessW.
            let raw_job = unsafe { CreateJobObjectW(null(), null()) };
            if raw_job.is_null() {
                return Err(format!(
                    "无法创建测试 Job：{}",
                    std::io::Error::last_os_error()
                ));
            }
            let job = unsafe { OwnedHandle::from_raw_handle(raw_job) };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if unsafe {
                SetInformationJobObject(
                    raw_job,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of_val(&limits) as u32,
                ) == 0
            } {
                return Err(format!(
                    "无法配置测试 Job：{}",
                    std::io::Error::last_os_error()
                ));
            }
            if unsafe { SetHandleInformation(raw_nul, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) }
                == 0
                || unsafe {
                    SetHandleInformation(raw_log, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
                } == 0
            {
                return Err(format!(
                    "无法配置测试标准流：{}",
                    std::io::Error::last_os_error()
                ));
            }

            // Win10+ atomic Job assignment: even a failed launch or a receiver
            // that has already cancelled cannot leave an unowned suspended root.
            let mut bytes = 0;
            unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes) };
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let attrs = storage.as_mut_ptr().cast();
            if bytes == 0
                || unsafe { InitializeProcThreadAttributeList(attrs, 2, 0, &mut bytes) } == 0
            {
                return Err(START_FAILED.into());
            }
            let mut startup = STARTUPINFOEXW::default();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = raw_nul;
            startup.StartupInfo.hStdOutput = raw_log;
            startup.StartupInfo.hStdError = raw_log;
            startup.lpAttributeList = attrs;
            let mut info = PROCESS_INFORMATION::default();
            // SAFETY: aligned, initialized attribute list, two stable handle
            // slots, NUL-terminated UTF-16 strings and writable command buffer.
            let created = unsafe {
                let mode = GetThreadErrorMode();
                let handles = [raw_nul, raw_log];
                let ready = UpdateProcThreadAttribute(
                    attrs,
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    handles.as_ptr().cast(),
                    size_of_val(&handles),
                    null_mut(),
                    null_mut(),
                ) != 0
                    && UpdateProcThreadAttribute(
                        attrs,
                        0,
                        PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                        std::ptr::from_ref(&raw_job).cast(),
                        size_of_val(&raw_job),
                        null_mut(),
                        null_mut(),
                    ) != 0;
                let created = ready
                    && SetThreadErrorMode(mode | SEM_FAILCRITICALERRORS, null_mut()) != 0
                    && CreateProcessW(
                        app.as_ptr(),
                        command.as_mut_ptr(),
                        null(),
                        null(),
                        1,
                        CREATE_NO_WINDOW
                            | CREATE_SUSPENDED
                            | CREATE_UNICODE_ENVIRONMENT
                            | EXTENDED_STARTUPINFO_PRESENT,
                        block.as_ptr().cast(),
                        dir.as_ptr(),
                        (&raw const startup).cast(),
                        &mut info,
                    ) != 0;
                let error = (!created).then(std::io::Error::last_os_error);
                SetHandleInformation(raw_nul, HANDLE_FLAG_INHERIT, 0);
                SetHandleInformation(raw_log, HANDLE_FLAG_INHERIT, 0);
                SetThreadErrorMode(mode, null_mut());
                DeleteProcThreadAttributeList(attrs);
                (created, error)
            };
            let (created, error) = created;
            if !created {
                return Err(format!(
                    "无法启动受管测试：{}",
                    error.expect("failed launch has an OS error")
                ));
            }
            Ok(Self {
                job,
                // SAFETY: CreateProcessW transferred both handles to this owner.
                root: unsafe { OwnedHandle::from_raw_handle(info.hProcess) },
                thread: unsafe { OwnedHandle::from_raw_handle(info.hThread) },
                log,
            })
        }

        pub(super) fn run(
            &mut self,
            cancelled: &AtomicBool,
            deadline: Instant,
        ) -> Result<(u32, String), String> {
            let result = self.run_inner(cancelled, deadline);
            if result.is_err() {
                self.terminate_job_bounded();
            }
            result
        }

        fn terminate_job_bounded(&self) {
            unsafe {
                TerminateJobObject(self.job.as_raw_handle(), 1);
                WaitForSingleObject(self.root.as_raw_handle(), 500);
            }
        }

        fn run_inner(
            &mut self,
            cancelled: &AtomicBool,
            deadline: Instant,
        ) -> Result<(u32, String), String> {
            remaining(cancelled, deadline)?;
            if unsafe { ResumeThread(self.thread.as_raw_handle()) } != 1 {
                return Err(format!(
                    "无法恢复测试进程：{}",
                    std::io::Error::last_os_error()
                ));
            }
            let root = self.root.as_raw_handle();
            loop {
                let wait = remaining(cancelled, deadline)?;
                let size = self
                    .log
                    .file
                    .metadata()
                    .map_err(|error| format!("无法读取测试诊断日志：{error}"))?
                    .len();
                if size > MAX_LOG_SIZE {
                    return Err("测试诊断日志超过 4 MiB，测试已终止".into());
                }
                match unsafe { WaitForSingleObject(root, wait.as_millis() as u32) } {
                    WAIT_TIMEOUT => continue,
                    WAIT_OBJECT_0 => {
                        remaining(cancelled, deadline)?;
                        // The root may leave grandchildren holding or writing the
                        // log. Stop the whole Job before syncing and reading it.
                        unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) };
                        let mut code = 0;
                        if unsafe { GetExitCodeProcess(root, &mut code) } == 0 {
                            return Err(format!(
                                "无法读取测试进程退出码：{}",
                                std::io::Error::last_os_error()
                            ));
                        }
                        let diagnostic = self.log.diagnostic()?;
                        return Ok((code, diagnostic));
                    }
                    _ => {
                        return Err(format!(
                            "无法等待测试进程：{}",
                            std::io::Error::last_os_error()
                        ));
                    }
                }
            }
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // Also dispose descendants left behind after a successful root exit.
            // Kill-on-close is the fallback; never wait indefinitely for cleanup.
            self.terminate_job_bounded();
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::Write;

        fn fixture(args: &'static str) -> Process {
            Process::suspended(
                &env::current_exe().unwrap(),
                args,
                &env::current_dir().unwrap(),
            )
            .unwrap()
        }

        #[test]
        fn failure_diagnostic_is_returned_and_summarized() {
            let stop = AtomicBool::new(false);
            let deadline = Instant::now() + Duration::from_secs(10);
            let mut process = fixture("--invalid-option");
            let (code, diagnostic) = process.run(&stop, deadline).unwrap();
            assert_ne!(code, 0);
            assert!(!diagnostic.trim().is_empty());
            assert!(
                Check::parse("cargo")
                    .unwrap()
                    .summary(code, &diagnostic)
                    .unwrap_err()
                    .contains(diagnostic.trim())
            );
        }

        #[test]
        fn diagnostic_tail_is_bounded_and_lossless() {
            let mut log = LogFile::create().unwrap();
            let mut bytes = vec![b'x'; DIAGNOSTIC_TAIL + 10];
            bytes[DIAGNOSTIC_TAIL + 5] = 0xFF;
            log.file.write_all(&bytes).unwrap();
            let tail = log.diagnostic().unwrap();
            assert_eq!(tail.len(), DIAGNOSTIC_TAIL + 3);
            assert!(tail.ends_with("\\xFFxxxx"), "tail: {tail:?}");
        }

        #[test]
        fn diagnostic_log_limit_is_four_mib() {
            let mut log = LogFile::create().unwrap();
            log.file
                .write_all(&vec![b'x'; MAX_LOG_SIZE as usize])
                .unwrap();
            assert_eq!(log.diagnostic().unwrap().len(), DIAGNOSTIC_TAIL);
            log.file.write_all(b"x").unwrap();
            assert_eq!(
                log.diagnostic().unwrap_err(),
                "测试诊断日志超过 4 MiB，测试已终止"
            );
        }

        // Only this test runs in the child binary. The skip filter distinguishes roles.
        #[test]
        fn board_verification_tree_fixture() {
            use std::io::Read;
            if env::args_os().any(|arg| arg == "--skip=fixture-leaf") {
                thread::sleep(Duration::from_secs(15));
            } else if env::args_os().any(|arg| arg == "--skip=fixture-root") {
                assert_eq!(std::io::stdin().read(&mut [0]).unwrap(), 0);
                let _ = std::process::Command::new(env::current_exe().unwrap())
                    .args(["board_verification_tree_fixture", "--skip=fixture-leaf"])
                    .status()
                    .unwrap();
            }
        }

        #[test]
        fn running_cancellation_terminates_descendants() {
            use windows_sys::Win32::System::JobObjects::{
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JobObjectBasicAccountingInformation,
                QueryInformationJobObject,
            };
            let mut process = fixture("board_verification_tree_fixture --skip=fixture-root");
            // Keeping a handle open tests explicit termination rather than last-close.
            let job = process.job.try_clone().unwrap();
            let active = || {
                let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
                assert_ne!(
                    unsafe {
                        QueryInformationJobObject(
                            job.as_raw_handle(),
                            JobObjectBasicAccountingInformation,
                            (&raw mut info).cast(),
                            size_of_val(&info) as u32,
                            null_mut(),
                        )
                    },
                    0
                );
                info.ActiveProcesses
            };
            let stop = AtomicBool::new(false);
            let deadline = Instant::now() + Duration::from_secs(10);
            thread::scope(|scope| {
                let worker = scope.spawn(|| process.run(&stop, deadline));
                while active() < 2 && !worker.is_finished() && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(10));
                }
                let count = active();
                stop.store(true, Ordering::Release);
                assert_eq!(worker.join().unwrap().unwrap_err(), "测试已取消");
                assert!(count >= 2);
            });
            let deadline = Instant::now() + Duration::from_secs(2);
            while active() != 0 && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(active(), 0);
        }

        #[test]
        fn cancellation_and_timeout_dispose_even_before_resume() {
            for (cancel, reason) in [(true, "测试已取消"), (false, "测试超时")] {
                let mut process = fixture("--list");
                let handle = process.root.try_clone().unwrap();
                let result = process.run(&AtomicBool::new(cancel), Instant::now());
                assert_eq!(result.unwrap_err(), reason);
                assert_eq!(
                    unsafe { WaitForSingleObject(handle.as_raw_handle(), 1000) },
                    WAIT_OBJECT_0
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_presets_are_accepted() {
        let cargo = Check::parse("cargo").unwrap();
        let nsh = Check::parse("nsh").unwrap();
        assert_eq!(
            (cargo.exe, cargo.args),
            ("cargo.exe", "test --locked --offline")
        );
        assert_eq!((nsh.exe, nsh.args), ("nsh.exe", "test --offline"));
        for invalid in [
            "",
            "Cargo",
            "cargo ",
            "cargo test",
            "nsh;whoami",
            "../cargo",
            "nsh\0",
        ] {
            assert_eq!(Check::parse(invalid).unwrap_err(), "未选择支持的测试方式");
        }
        assert_eq!(
            cargo.summary(0, "").unwrap(),
            "cargo test --locked --offline 通过"
        );
        assert_eq!(
            cargo.summary(101, "failure detail").unwrap_err(),
            "cargo test --locked --offline 失败（退出码 101）\nfailure detail"
        );
        assert_eq!(
            nsh.summary(101, "").unwrap_err(),
            "nsh test --offline 失败（退出码 101）\n（无标准输出/错误诊断）"
        );
    }

    #[test]
    fn cancellation_precedes_any_filesystem_access() {
        let result = verify(Path::new("."), "cargo", &AtomicBool::new(true));
        assert_eq!(result.unwrap_err(), "测试已取消");
        assert_eq!(
            remaining(&AtomicBool::new(false), Instant::now()).unwrap_err(),
            "测试超时"
        );
    }
}
