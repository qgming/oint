use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const OUTPUT_LIMIT: usize = 2 * 1024 * 1024;
const STDERR_LIMIT: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);
const PROFILE_ENV: &str = "OINT_PROFILE_GIT";
const PROFILE_OPERATIONS: &[&str] = &[
    "add",
    "branch",
    "cat-file",
    "checkout",
    "commit",
    "config",
    "diff",
    "fetch",
    "for-each-ref",
    "init",
    "log",
    "ls-files",
    "merge",
    "pull",
    "push",
    "reset",
    "restore",
    "rev-parse",
    "rm",
    "show",
    "status",
    "symbolic-ref",
    "update-ref",
    "worktree",
];

#[derive(Clone, Debug)]
pub struct CommandOutput {
    pub stdout: String,
    pub stderr: String,
    pub status_code: Option<i32>,
    pub success: bool,
}

fn profile_enabled() -> bool {
    std::env::var_os(PROFILE_ENV).is_some_and(|value| {
        let value = value.to_string_lossy();
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

fn profile_operation(args: &[&str]) -> &'static str {
    let mut parameters = args.iter().copied();
    while let Some(argument) = parameters.next() {
        if argument == "-c" {
            parameters.next();
            continue;
        }
        if argument.starts_with('-') {
            continue;
        }
        return PROFILE_OPERATIONS
            .iter()
            .copied()
            .find(|operation| *operation == argument)
            .unwrap_or("other");
    }
    "other"
}

fn profile_command(args: &[&str], elapsed: Duration, result: &Result<CommandOutput, String>) {
    if !profile_enabled() {
        return;
    }
    let outcome = match result {
        Ok(output) => format!(
            "status={} success={}",
            output
                .status_code
                .map_or_else(|| "signal".to_owned(), |code| code.to_string()),
            output.success
        ),
        Err(_) => "error=true".to_owned(),
    };
    let _ = writeln!(
        std::io::stderr().lock(),
        "[oint-git] operation={} arg_count={} elapsed_ms={:.1} {}",
        profile_operation(args),
        args.len(),
        elapsed.as_secs_f64() * 1000.0,
        outcome
    );
}

pub fn git_raw(root: &Path, args: &[&str]) -> Result<CommandOutput, String> {
    let started = Instant::now();
    let result = run_git_raw(root, args);
    profile_command(args, started.elapsed(), &result);
    result
}

fn run_git_raw(root: &Path, args: &[&str]) -> Result<CommandOutput, String> {
    let mut command = Command::new("git");
    command
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--literal-pathspecs",
            "-C",
        ])
        .arg(root)
        .args(["-c", "core.fsmonitor=false", "-c", "color.ui=false"])
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_PREFIX",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 Git，请检查安装与 PATH。{error}"))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let (stdout_tx, stdout_rx) = mpsc::sync_channel(1);
    let (stderr_tx, stderr_rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(OUTPUT_LIMIT as u64 + 1).read_to_end(&mut bytes);
        let _ = stdout_tx.send(result.map(|_| bytes));
    });
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stderr.take(STDERR_LIMIT as u64).read_to_end(&mut bytes);
        let _ = stderr_tx.send(result.map(|_| bytes));
    });

    let deadline = Instant::now() + TIMEOUT;
    let result = (|| {
        let bytes = stdout_rx
            .recv_timeout(TIMEOUT)
            .map_err(|_| "Git 读取超时")?
            .map_err(|error| format!("无法读取 Git 输出。{error}"))?;
        if bytes.len() > OUTPUT_LIMIT {
            return Err("Git 输出超过 2 MiB，请缩小项目范围后重试。".into());
        }
        let err_bytes = stderr_rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap_or(Ok(Vec::new()))
            .unwrap_or_default();
        loop {
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                let stdout = String::from_utf8(bytes)
                    .map_err(|_| "Git 输出含有非 UTF-8 路径或内容。".to_owned())?;
                let stderr = String::from_utf8_lossy(&err_bytes).into_owned();
                return Ok(CommandOutput {
                    stdout,
                    stderr,
                    status_code: status.code(),
                    success: status.success(),
                });
            }
            if Instant::now() >= deadline {
                return Err("Git 操作超时".into());
            }
            thread::sleep(Duration::from_millis(5));
        }
    })();

    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

pub fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_raw(root, args)?;
    if !output.success {
        return Err(if args.first().copied() == Some("rev-parse") {
            "无法打开 Git 仓库，请检查项目目录和访问权限。".into()
        } else {
            let detail = output.stderr.trim();
            if detail.is_empty() {
                "Git 操作失败，请检查仓库状态后刷新。".into()
            } else {
                format!("Git 操作失败：{detail}")
            }
        });
    }
    Ok(output.stdout)
}

pub fn worktree_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let null = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let mut parameters = vec!["-c", null, "-c", "submodule.recurse=false"];
    parameters.extend_from_slice(args);
    git(root, &parameters)
}

pub fn worktree_git_raw(root: &Path, args: &[&str]) -> Result<CommandOutput, String> {
    let null = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let mut parameters = vec!["-c", null, "-c", "submodule.recurse=false"];
    parameters.extend_from_slice(args);
    git_raw(root, &parameters)
}

#[cfg(test)]
mod profile_tests {
    use super::profile_operation;

    #[test]
    fn profile_labels_ignore_worktree_configuration_and_commit_text() {
        assert_eq!(
            profile_operation(&[
                "-c",
                "core.hooksPath=NUL",
                "-c",
                "submodule.recurse=false",
                "commit",
                "-m",
                "private message",
            ]),
            "commit"
        );
        assert_eq!(
            profile_operation(&["worktree", "add", "private path"]),
            "worktree"
        );
        assert_eq!(profile_operation(&["unexpected-private-value"]), "other");
        assert_eq!(profile_operation(&[]), "other");
    }
}
