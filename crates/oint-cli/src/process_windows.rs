//! Win32 ownership boundary, checked before the first user instruction executes.
use super::ProcessError;
use std::{
    ffi::OsStr,
    fs::File,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    },
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, GetLastError, HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    },
    Security::SECURITY_ATTRIBUTES,
    System::{
        Diagnostics::Debug::{GetThreadErrorMode, SEM_FAILCRITICALERRORS, SetThreadErrorMode},
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
            QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
        },
        Pipes::CreatePipe,
        Threading::{
            CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
            DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess,
            InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_INFORMATION, ResumeThread,
            STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute,
            WaitForSingleObject,
        },
    },
};

#[path = "terminal/windows.rs"]
mod terminal;
pub use terminal::Terminal;

pub(super) struct Spawned {
    pub owner: Owner,
    pub stdin: File,
    pub stdout: File,
    pub stderr: File,
}
pub(super) struct Owner {
    process: Option<OwnedHandle>,
    job: Option<OwnedHandle>,
}
fn last_error(operation: &'static str) -> ProcessError {
    ProcessError::Io {
        operation,
        code: Some(unsafe { GetLastError() } as i32),
    }
}
fn raw(handle: &OwnedHandle) -> HANDLE {
    handle.as_raw_handle() as HANDLE
}
unsafe fn owned(handle: HANDLE) -> OwnedHandle {
    // SAFETY: Called only after a successful API returning a new unique handle.
    unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) }
}
fn wide(value: &OsStr) -> Result<Vec<u16>, ProcessError> {
    let mut value: Vec<_> = value.encode_wide().collect();
    if value.contains(&0) {
        return Err(ProcessError::InvalidInput(
            "path/argument contains NUL".into(),
        ));
    }
    value.push(0);
    Ok(value)
}
fn pipe() -> Result<(OwnedHandle, OwnedHandle), ProcessError> {
    let mut read = null_mut();
    let mut write = null_mut();
    let attrs = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    if unsafe { CreatePipe(&mut read, &mut write, &attrs, 0) } == 0 {
        return Err(last_error("CreatePipe"));
    }
    Ok(unsafe { (owned(read), owned(write)) })
}
fn non_inherit(handle: &OwnedHandle) -> Result<(), ProcessError> {
    if unsafe { SetHandleInformation(raw(handle), HANDLE_FLAG_INHERIT, 0) } == 0 {
        Err(last_error("SetHandleInformation"))
    } else {
        Ok(())
    }
}

/// An aligned attribute-list allocation, with Delete called only after Init.
struct Attributes {
    storage: Vec<usize>,
    initialized: bool,
}
impl Attributes {
    fn allocate() -> Result<Self, ProcessError> {
        let mut bytes = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut bytes);
        }
        if bytes == 0 {
            return Err(last_error("InitializeProcThreadAttributeList size"));
        }
        let mut value = Self {
            storage: vec![0; bytes.div_ceil(size_of::<usize>())],
            initialized: false,
        };
        if unsafe { InitializeProcThreadAttributeList(value.ptr(), 1, 0, &mut bytes) } == 0 {
            return Err(last_error("InitializeProcThreadAttributeList"));
        }
        value.initialized = true;
        Ok(value)
    }
    fn new(handles: &[HANDLE]) -> Result<Self, ProcessError> {
        let mut value = Self::allocate()?;
        value.update(
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(handles),
        )?;
        Ok(value)
    }
    fn update(
        &mut self,
        kind: usize,
        data: *const std::ffi::c_void,
        length: usize,
    ) -> Result<(), ProcessError> {
        if unsafe {
            UpdateProcThreadAttribute(self.ptr(), 0, kind, data, length, null_mut(), null_mut())
        } == 0
        {
            return Err(last_error("UpdateProcThreadAttribute"));
        }
        Ok(())
    }
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.storage.as_mut_ptr() as _
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        if self.initialized {
            unsafe {
                DeleteProcThreadAttributeList(self.ptr());
            }
        }
    }
}

/// Failures after CreateProcess but before resume must terminate the never-run
/// process. Job close alone is insufficient when assignment itself failed.
struct Suspended {
    process: HANDLE,
    thread: HANDLE,
    armed: bool,
}
impl Drop for Suspended {
    fn drop(&mut self) {
        if self.armed {
            unsafe {
                TerminateProcess(self.process, 1);
                WaitForSingleObject(self.process, 5000);
                CloseHandle(self.thread);
                CloseHandle(self.process);
            }
        }
    }
}
fn command_line(exe: &Path, argv: &[String]) -> Result<Vec<u16>, ProcessError> {
    // CRT quoting without shell interpretation. Preserve non-Unicode executable paths.
    let exe_units: Vec<_> = exe.as_os_str().encode_wide().collect();
    let mut out = vec![b'"' as u16];
    out.extend(exe_units);
    out.push(b'"' as u16);
    for arg in argv {
        out.push(b' ' as u16);
        out.push(b'"' as u16);
        let mut slashes = 0;
        for c in arg.encode_utf16() {
            if c == b'\\' as u16 {
                slashes += 1;
                continue;
            }
            if c == b'"' as u16 {
                out.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2 + 1));
            } else {
                out.extend(std::iter::repeat_n(b'\\' as u16, slashes));
            }
            slashes = 0;
            out.push(c);
        }
        out.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2));
        out.push(b'"' as u16);
    }
    if out.contains(&0) {
        return Err(ProcessError::InvalidInput(
            "path/argument contains NUL".into(),
        ));
    }
    if out.len() >= 32767 {
        return Err(ProcessError::InvalidInput(
            "Windows command line exceeds 32767 UTF-16 units".into(),
        ));
    }
    out.push(0);
    Ok(out)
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
    if !exe
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return Err(ProcessError::InvalidInput(
            "Windows requires a real .exe, not a shell wrapper".into(),
        ));
    }
    let (stdin_read, stdin_write) = pipe()?;
    let (stdout_read, stdout_write) = pipe()?;
    let (stderr_read, stderr_write) = pipe()?;
    for handle in [&stdin_write, &stdout_read, &stderr_read] {
        non_inherit(handle)?;
    }
    let inherited = [raw(&stdin_read), raw(&stdout_write), raw(&stderr_write)];
    let mut attributes = Attributes::new(&inherited)?;
    let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = inherited[0];
    startup.StartupInfo.hStdOutput = inherited[1];
    startup.StartupInfo.hStdError = inherited[2];
    startup.lpAttributeList = attributes.ptr();
    let owner = launch(exe, argv, cwd, &startup, true, environment)?;
    // Closing these exact parent copies is essential for stdin EOF and stdout EOF.
    drop(stdin_read);
    drop(stdout_write);
    drop(stderr_write);
    Ok(Spawned {
        owner,
        stdin: File::from(stdin_write),
        stdout: File::from(stdout_read),
        stderr: File::from(stderr_read),
    })
}
fn environment_block(overrides: &[(&str, &str)]) -> Result<Vec<u16>, ProcessError> {
    if overrides.is_empty() {
        return Ok(Vec::new());
    }
    let mut entries: Vec<_> = std::env::vars_os()
        .filter(|(name, _)| {
            !overrides
                .iter()
                .any(|(key, _)| name.eq_ignore_ascii_case(OsStr::new(key)))
        })
        .collect();
    entries.extend(
        overrides
            .iter()
            .map(|(name, value)| ((*name).into(), (*value).into())),
    );
    entries.sort_by_cached_key(|(name, _)| name.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (name, value) in entries {
        block.extend(name.encode_wide());
        block.push(b'=' as u16);
        block.extend(wide(&value)?);
    }
    block.push(0);
    Ok(block)
}

fn launch(
    exe: &Path,
    argv: &[String],
    cwd: &Path,
    startup: &STARTUPINFOEXW,
    inherit: bool,
    environment: &[(&str, &str)],
) -> Result<Owner, ProcessError> {
    let block = environment_block(environment)?;
    let app = wide(exe.as_os_str())?;
    let cwd = wide(cwd.as_os_str())?;
    let mut command = command_line(exe, argv)?;
    let job_raw = unsafe { CreateJobObjectW(null(), null()) };
    if job_raw.is_null() {
        return Err(last_error("CreateJobObjectW"));
    }
    let job = unsafe { owned(job_raw) };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            raw(&job),
            JobObjectExtendedLimitInformation,
            &limits as *const _ as _,
            size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(last_error("SetInformationJobObject"));
    }
    let mut pi: PROCESS_INFORMATION = unsafe { zeroed() };
    // An invalid executable can open a modal dialog inside CreateProcessW.
    // Return the launch error to Oint without changing the host's error mode.
    let error_mode = unsafe { GetThreadErrorMode() };
    if unsafe { SetThreadErrorMode(error_mode | SEM_FAILCRITICALERRORS, null_mut()) } == 0 {
        return Err(last_error("SetThreadErrorMode"));
    }
    let created = unsafe {
        CreateProcessW(
            app.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            i32::from(inherit),
            CREATE_SUSPENDED
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT
                | if inherit { CREATE_NO_WINDOW } else { 0 },
            if block.is_empty() {
                null()
            } else {
                block.as_ptr().cast()
            },
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut pi,
        )
    };
    let error = (created == 0).then(|| last_error("CreateProcessW"));
    unsafe { SetThreadErrorMode(error_mode, null_mut()) };
    if let Some(error) = error {
        return Err(error);
    }
    let mut suspended = Suspended {
        process: pi.hProcess,
        thread: pi.hThread,
        armed: true,
    };
    // Fail closed, including incompatible outer Jobs: never resume on failure.
    if unsafe { AssignProcessToJobObject(raw(&job), pi.hProcess) } == 0 {
        return Err(last_error("AssignProcessToJobObject (never resumed)"));
    }
    if unsafe { ResumeThread(pi.hThread) } == u32::MAX {
        return Err(last_error("ResumeThread"));
    }
    suspended.armed = false;
    unsafe {
        CloseHandle(pi.hThread);
    }
    Ok(Owner {
        process: Some(unsafe { owned(pi.hProcess) }),
        job: Some(job),
    })
}

impl Owner {
    pub(super) fn poll_exit(&mut self) -> Result<Option<Option<i32>>, ProcessError> {
        let process = self.process.as_ref().ok_or(ProcessError::Closed)?;
        match unsafe { WaitForSingleObject(raw(process), 0) } {
            WAIT_TIMEOUT => Ok(None),
            WAIT_OBJECT_0 => {
                let mut code = 0;
                if unsafe { GetExitCodeProcess(raw(process), &mut code) } == 0 {
                    return Err(last_error("GetExitCodeProcess"));
                }
                Ok(Some(Some(code as i32)))
            }
            _ => Err(last_error("WaitForSingleObject")),
        }
    }
    pub(super) fn active_processes(&mut self) -> Result<u32, ProcessError> {
        let job = self.job.as_ref().ok_or(ProcessError::Closed)?;
        // Accounting avoids variable-length PID buffers and cannot mistake a
        // truncated 64-process list for the complete ownership set.
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
        if unsafe {
            QueryInformationJobObject(
                raw(job),
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as _,
                size_of_val(&info) as u32,
                null_mut(),
            )
        } == 0
        {
            return Err(last_error("QueryInformationJobObject"));
        }
        Ok(info.ActiveProcesses)
    }
    pub(super) fn terminate(&mut self) -> Result<(), ProcessError> {
        if let Some(job) = &self.job
            && unsafe { TerminateJobObject(raw(job), 1) } == 0
        {
            return Err(last_error("TerminateJobObject"));
        }
        Ok(())
    }
    pub(super) fn release(&mut self) {
        self.process.take();
        self.job.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quotes_empty_unicode_quotes_and_trailing_backslashes() {
        let command = command_line(
            Path::new("C:/folder/fixture.exe"),
            &[
                "".into(),
                "中文 space".into(),
                "a\"b".into(),
                "C:\\space dir\\".into(),
            ],
        )
        .unwrap();
        assert_eq!(
            String::from_utf16_lossy(&command[..command.len() - 1]),
            "\"C:/folder/fixture.exe\" \"\" \"中文 space\" \"a\\\"b\" \"C:\\space dir\\\\\""
        );
        assert!(command_line(Path::new("C:/test.exe"), &["\0".into()]).is_err());
    }
}
