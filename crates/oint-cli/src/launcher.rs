use serde_json::json;
use std::path::{Path, PathBuf};

use crate::{Backend, ManagedProcess, ProcessOptions, Protocol, ProtocolOptions, magpie, process};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launcher {
    pub executable: PathBuf,
    pub script: Option<PathBuf>,
    pub backend: Backend,
    magpie_executable: Option<PathBuf>,
}

fn parse_shim_entry(shim_path: &Path) -> Option<PathBuf> {
    let dir = shim_path.parent()?;
    let content = std::fs::read_to_string(shim_path).ok()?;
    let mut fallback_js = None;
    for line in content.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("node_modules") {
            continue;
        }
        // Extract quoted or space-delimited tokens referencing %dp0% or $basedir
        for raw in line.split('"') {
            let trimmed = raw.trim();
            let rest = trimmed
                .strip_prefix("%dp0%\\")
                .or_else(|| trimmed.strip_prefix("%dp0%/"))
                .or_else(|| trimmed.strip_prefix("$basedir/"))
                .or_else(|| trimmed.strip_prefix("$basedir\\"))
                .or_else(|| trimmed.strip_prefix("%~dp0"));
            let Some(rel) = rest else {
                continue;
            };
            let rel = rel.trim_start_matches(['\\', '/']);
            if !rel.to_ascii_lowercase().starts_with("node_modules") {
                continue;
            }
            let candidate = dir.join(rel.replace('/', "\\"));
            if !candidate.is_file() {
                continue;
            }
            if candidate
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            {
                return Some(candidate);
            }
            if candidate.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("js")
                    || ext.eq_ignore_ascii_case("mjs")
                    || ext.eq_ignore_ascii_case("cjs")
            }) && fallback_js.is_none()
            {
                fallback_js = Some(candidate);
            }
        }
    }
    fallback_js
}

fn find_node_executable(near: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = near {
        let sibling = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    let search = std::env::var_os("PATH").unwrap_or_default();
    let binary = if cfg!(windows) { "node.exe" } else { "node" };
    if let Some(found) = std::env::split_paths(&search)
        .filter(|entry| entry.is_absolute())
        .map(|dir| dir.join(binary))
        .find(|file| file.is_file())
    {
        return Some(found);
    }
    if cfg!(windows) {
        let mut extras = Vec::new();
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            extras.push(PathBuf::from(pf).join("nodejs").join("node.exe"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            extras.push(PathBuf::from(local).join("Programs/nodejs/node.exe"));
        }
        if let Some(found) = extras.into_iter().find(|file| file.is_file()) {
            return Some(found);
        }
    }
    None
}

fn npm_entry(backend: Backend, bin: &Path, shim_path: Option<&Path>) -> Option<PathBuf> {
    let modules = bin.join("node_modules");
    let platform = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    let target = if platform == "arm64" {
        "aarch64"
    } else {
        "x86_64"
    };
    let candidates = match backend {
        Backend::Claude => vec![
            "@anthropic-ai/claude-code/bin/claude.exe".to_owned(),
            "@anthropic-ai/claude-code/cli.js".to_owned(),
        ],
        Backend::OpenCode => vec![
            "@opencode/cli/bin/opencode.exe".to_owned(),
            format!("@opencode/cli/node_modules/@opencode/cli-windows-{platform}/bin/opencode.exe"),
            format!("opencode-ai/node_modules/opencode-windows-{platform}/bin/opencode.exe"),
        ],
        Backend::Codex => {
            let package = format!("@openai/codex-win32-{platform}/vendor/{target}-pc-windows-msvc");
            ["@openai/codex/node_modules/", ""]
                .iter()
                .flat_map(|prefix| {
                    [
                        format!("{prefix}{package}/bin/codex.exe"),
                        format!("{prefix}{package}/codex/codex.exe"),
                    ]
                })
                .chain(std::iter::once("@openai/codex/bin/codex.js".to_owned()))
                .collect()
        }
        Backend::Pi => vec![
            "@earendil-works/pi-coding-agent/dist/bundle/cli.js".to_owned(),
            "@mariozechner/pi-coding-agent/dist/cli.js".to_owned(),
        ],
        Backend::Antigravity | Backend::Omp => return None,
    };
    candidates
        .into_iter()
        .map(|file| modules.join(file))
        .find(|file| file.is_file())
        .or_else(|| shim_path.and_then(parse_shim_entry))
}

impl Launcher {
    pub fn resolve(backend: Backend, path: &Path) -> Result<Self, String> {
        if !path.is_absolute() || !path.is_file() {
            return Err("CLI 入口必须是已存在的绝对路径".into());
        }
        let extension = path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let entry = match extension.as_str() {
            "exe" | "com" => path.to_owned(),
            "" if !cfg!(windows) => path.to_owned(),
            "js" | "mjs" | "cjs" => path.to_owned(),
            "cmd" | "bat" | "ps1" | "" => {
                npm_entry(backend, path.parent().ok_or("缺少安装目录")?, Some(path))
                    .ok_or("未找到对应的 npm 平台包，请指定真实的 .exe 或 CLI 入口脚本")?
            }
            _ => return Err("不支持该入口，请指定 CLI 可执行文件".into()),
        };
        let (executable, script) = if entry
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("com"))
        {
            (entry, None)
        } else {
            let node = find_node_executable(path.parent())
                .ok_or("此 CLI 需要 Node.js，请确保 node.exe 在 PATH 或默认安装目录中")?;
            (node, Some(entry))
        };
        Ok(Self {
            executable,
            script,
            backend,
            magpie_executable: None,
        })
    }

    pub fn with_magpie(mut self, configured: &str) -> Result<Self, String> {
        if self.backend != Backend::Antigravity {
            return Err("只有 Antigravity 支持通过 Magpie 启动。".into());
        }
        self.magpie_executable = Some(magpie::find_executable(configured)?);
        Ok(self)
    }

    pub fn version(&self) -> Result<String, String> {
        let cwd = self.executable.parent().ok_or("CLI 安装路径无效")?;
        let mut args = Vec::new();
        if let Some(script) = &self.script {
            args.push(script.to_string_lossy().into_owned());
        }
        args.push("--version".into());
        let output = process::capture(
            &self.executable,
            &args,
            cwd,
            std::time::Duration::from_secs(3),
        )
        .map_err(|error| match error {
            crate::ProcessError::Timeout => "读取 CLI 版本超时".to_owned(),
            _ => format!("读取 CLI 版本失败：{error}"),
        })?;
        output
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map(|line| line.chars().take(80).collect())
            .ok_or_else(|| "CLI 未返回版本信息".into())
    }

    pub fn magpie_executable(&self) -> Option<&Path> {
        self.magpie_executable.as_deref()
    }

    pub fn launch(
        &self,
        cwd: &Path,
        options: ProtocolOptions,
        native_dir: &Path,
    ) -> Result<(ManagedProcess, Protocol), String> {
        self.launch_inner(cwd, options, Some(native_dir), false)
    }

    pub fn launch_pi_without_extensions(
        &self,
        cwd: &Path,
        options: ProtocolOptions,
        native_dir: &Path,
    ) -> Result<(ManagedProcess, Protocol), String> {
        if self.backend != Backend::Pi || !options.restricted || options.bridge.is_none() {
            return Err("Pi 扩展恢复必须保留 Oint 统一权限门控。".into());
        }
        self.launch_inner(cwd, options, Some(native_dir), true)
    }

    pub(crate) fn launch_catalog(
        &self,
        cwd: &Path,
        model: String,
    ) -> Result<(ManagedProcess, Protocol), String> {
        let native_cli_version = (self.backend == Backend::Codex)
            .then(|| process::codex_version(&self.executable))
            .transpose()?;
        self.launch_inner(
            cwd,
            ProtocolOptions {
                model,
                native_cli_version,
                ..ProtocolOptions::default()
            },
            None,
            false,
        )
    }

    fn launch_inner(
        &self,
        cwd: &Path,
        mut options: ProtocolOptions,
        native_dir: Option<&Path>,
        without_extensions: bool,
    ) -> Result<(ManagedProcess, Protocol), String> {
        let mut args = Vec::new();
        if let Some(script) = &self.script {
            args.push(script.to_str().ok_or("Pi 入口路径无效")?.to_owned());
        }
        if without_extensions {
            if self.backend != Backend::Pi {
                return Err("只有 Pi 支持扩展恢复。".into());
            }
            args.push("--no-extensions".into());
        }
        if options.model.starts_with('-') || options.model.chars().any(char::is_control) {
            return Err("模型 ID 无效".into());
        }
        if options.reasoning_effort.starts_with('-')
            || options.reasoning_effort.chars().any(char::is_control)
        {
            return Err("思考强度无效".into());
        }
        if options.session_id.as_ref().is_some_and(|id| {
            id.is_empty() || id.starts_with('-') || id.chars().any(char::is_control)
        }) {
            return Err("原生会话 ID 无效".into());
        }
        if self.backend == Backend::Antigravity
            && options.model.starts_with("magpie/") != self.magpie_executable.is_some()
        {
            options.model.clear();
        }
        let magpie = self
            .magpie_executable
            .as_deref()
            .map(|path| magpie::Configuration::read(path, cwd, &options.model))
            .transpose()?;
        if let Some(config) = &magpie {
            args.extend_from_slice(&config.args);
            options.model.clone_from(&config.gateway.name);
            options.reasoning_effort.clear();
        }
        let permission = match (native_dir, options.bridge.as_ref()) {
            (Some(directory), Some(bridge))
                if (options.restricted || self.backend == Backend::Pi)
                    && !matches!(
                        self.backend,
                        Backend::Codex | Backend::Antigravity | Backend::Omp
                    ) =>
            {
                let prepared = crate::permissions::prepare(
                    self.backend,
                    directory,
                    bridge,
                    options.restricted,
                    options.persistent_mode,
                    &options.enabled_backends,
                    &options.disabled_tools,
                )?;
                args.extend(prepared.args.iter().cloned());
                Some(prepared)
            }
            _ => None,
        };
        if let (Some(directory), Some(bridge)) = (native_dir, options.bridge.as_ref())
            && matches!(
                self.backend,
                Backend::Claude | Backend::Antigravity | Backend::OpenCode | Backend::Omp
            )
        {
            let server = crate::bridge::install_filtered_mcp(
                directory,
                bridge,
                options.persistent_mode,
                &options.enabled_backends,
                &options.disabled_tools,
            )?;
            if self.backend == Backend::Claude {
                let mut environment = json!({});
                for entry in server["env"].as_array().into_iter().flatten() {
                    let name = entry["name"].as_str().ok_or("协作工具环境名称无效。")?;
                    environment[name] = entry["value"].clone();
                }
                let config = json!({"mcpServers":{"oint":{"command":server["command"],"args":server["args"],"env":environment}}});
                let entry = directory.join("oint-mcp.json");
                std::fs::write(
                    &entry,
                    serde_json::to_vec(&config).map_err(|error| error.to_string())?,
                )
                .map_err(|error| format!("无法写入 Claude 协作配置：{error}"))?;
                args.extend([
                    "--mcp-config".into(),
                    entry
                        .to_str()
                        .ok_or("Claude 协作配置路径无效。")?
                        .to_owned(),
                ]);
            } else {
                options.mcp_servers.push(server);
            }
        }
        let flags: &[&str] = match self.backend {
            Backend::Claude => &[
                "--print",
                "--verbose",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--include-partial-messages",
                "--permission-prompts",
                "host",
            ],
            Backend::Codex => {
                options.native_cli_version = Some(process::codex_version(&self.executable)?);
                &["app-server", "--listen", "stdio://"]
            }
            Backend::Pi => &["--mode", "rpc"],
            Backend::Antigravity | Backend::OpenCode => &["acp"],
            Backend::Omp => &[],
        };
        args.extend(flags.iter().map(|flag| flag.to_string()));
        if self.backend == Backend::Omp {
            args.extend(omp_launch_arguments(options.permission_mode.as_deref()));
        }
        if native_dir.is_none() {
            let catalog_flags: &[&str] = match self.backend {
                Backend::Claude => &["--no-session-persistence", "--strict-mcp-config"],
                Backend::Pi => &[
                    "--no-session",
                    "--no-mcp",
                    "--no-themes",
                    "--no-context-files",
                ],
                _ => &[],
            };
            args.extend(catalog_flags.iter().map(|flag| flag.to_string()));
        }
        if self.backend == Backend::Pi
            && let Some(native_dir) = native_dir
        {
            if !native_dir.is_absolute() {
                return Err("Pi 会话目录必须是绝对路径".into());
            }
            std::fs::create_dir_all(native_dir)
                .map_err(|error| format!("无法创建 Pi 会话目录: {error}"))?;
            let directory = native_dir.to_str().ok_or("Pi 会话目录无效")?;
            let directory = directory
                .strip_prefix(r"\\?\")
                .filter(|path| Path::new(path).is_absolute())
                .unwrap_or(directory);
            args.extend(["--session-dir".into(), directory.to_owned()]);
        }
        if matches!(self.backend, Backend::Claude | Backend::Pi) {
            if !options.reasoning_effort.is_empty() {
                let flag = if self.backend == Backend::Claude {
                    "--effort"
                } else {
                    "--thinking"
                };
                args.extend([flag.into(), options.reasoning_effort.clone()]);
            }
            if !options.model.is_empty() {
                args.extend(["--model".into(), options.model.clone()]);
            }
            if let Some(context) = &options.session_id {
                let flag = if self.backend == Backend::Claude {
                    "--resume"
                } else {
                    "--session"
                };
                args.extend([flag.into(), context.clone()]);
            }
            if native_dir.is_some()
                && let Some(system_prompt) = options
                    .system_prompt
                    .as_deref()
                    .filter(|prompt| !prompt.trim().is_empty())
            {
                args.extend(["--append-system-prompt".into(), system_prompt.to_owned()]);
            }
        }
        let mut limits = ProcessOptions {
            max_frame_bytes: 32 * 1024 * 1024,
            ..ProcessOptions::default()
        };
        let mut environment: Vec<_> = magpie
            .as_ref()
            .into_iter()
            .flat_map(magpie::Configuration::environment)
            .collect();
        if let Some(prepared) = &permission {
            environment.extend(
                prepared
                    .environment
                    .iter()
                    .map(|(name, value)| (name.as_str(), value.as_str())),
            );
        }
        if let Some(bridge) = options.bridge.as_ref() {
            limits.redact.push(bridge.token.clone());
            if self.backend == Backend::Codex && bridge.is_sleep_mcp() {
                environment.push((crate::bridge::SLEEP_MCP_TOKEN_ENV, &bridge.token));
            }
        }
        if magpie.is_some() {
            limits.stderr_tail_bytes = 0;
        }
        let process = ManagedProcess::spawn_with_environment(
            &self.executable,
            &args,
            cwd,
            limits,
            &environment,
        )
        .map_err(|error| format!("无法启动 {}: {error}", self.backend.as_str()))?;
        let restricted = options.restricted;
        let mut protocol = Protocol::new(self.backend, options);
        protocol.gateway = magpie.map(|config| config.gateway);
        if restricted {
            protocol.permission_gate = permission.map(|prepared| prepared.gate);
        }
        Ok((process, protocol))
    }
}

fn omp_approval_mode(permission_mode: Option<&str>) -> Option<&'static str> {
    match permission_mode {
        Some("ask-for-approval") => Some("always-ask"),
        Some("auto-edit") => Some("write"),
        Some("full-access") => Some("yolo"),
        _ => None,
    }
}

fn omp_launch_arguments(permission_mode: Option<&str>) -> Vec<String> {
    let mut args = vec!["acp".into()];
    if let Some(mode) = omp_approval_mode(permission_mode) {
        args.extend(["--approval-mode".into(), mode.into()]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn omp_approval_mode_uses_the_session_permission_selection() {
        assert_eq!(
            omp_approval_mode(Some("ask-for-approval")),
            Some("always-ask")
        );
        assert_eq!(omp_approval_mode(Some("auto-edit")), Some("write"));
        assert_eq!(omp_approval_mode(Some("full-access")), Some("yolo"));
        assert_eq!(omp_approval_mode(None), None);
    }

    #[test]
    fn omp_launch_arguments_include_acp_once_and_the_selected_approval_mode() {
        for (permission, approval) in [
            ("ask-for-approval", "always-ask"),
            ("auto-edit", "write"),
            ("full-access", "yolo"),
        ] {
            assert_eq!(
                omp_launch_arguments(Some(permission)),
                vec!["acp", "--approval-mode", approval]
            );
        }
        let mut args = Vec::new();
        args.extend(omp_launch_arguments(Some("ask-for-approval")));
        assert_eq!(
            args.iter()
                .filter(|argument| argument.as_str() == "acp")
                .count(),
            1
        );
    }
}
