use super::*;

pub(crate) struct PreparedPermission {
    pub gate: PermissionGate,
    pub args: Vec<String>,
    pub environment: Vec<(String, String)>,
}

fn write(directory: &Path, name: &str, source: impl AsRef<[u8]>) -> Result<PathBuf, String> {
    let file = directory.join(name);
    std::fs::write(&file, source).map_err(|error| format!("无法安装原生权限门控：{error}"))?;
    Ok(file)
}

pub(crate) fn prepare(
    backend: Backend,
    directory: &Path,
    bridge: &BridgeConfig,
    restricted: bool,
    persistent: bool,
    enabled_backends: &[String],
    disabled: &[String],
) -> Result<PreparedPermission, String> {
    if !directory.is_absolute()
        || bridge.token.is_empty()
        || !bridge.token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("原生权限桥接配置无效。".into());
    }
    let endpoint = url::Url::parse(&bridge.endpoint).map_err(|_| "权限桥接地址无效。")?;
    if endpoint.scheme() != "http"
        || endpoint.host_str() != Some("127.0.0.1")
        || endpoint.port().is_none()
    {
        return Err("权限桥接必须是本机独立端口。".into());
    }
    let directory = directory.join("permissions").join(&bridge.token);
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("无法创建原生权限目录：{error}"))?;
    write(&directory, "bridge.cjs", include_str!("bridge.cjs"))?;
    let published_tools: Vec<String> =
        crate::bridge::tools::published(persistent, enabled_backends, disabled)
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .map(str::to_owned)
            .collect();
    let available_tools: Vec<String> =
        crate::bridge::tools::catalog(persistent, enabled_backends, disabled)
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .map(str::to_owned)
            .collect();
    let configuration = json!({"endpoint":bridge.endpoint,"token":bridge.token,"backend":backend.as_str(),"restricted":restricted,"publishedTools":published_tools,"availableTools":available_tools});
    let prefix = format!("const configuration = {};", configuration);
    let mut args = Vec::new();
    let mut environment = Vec::new();
    match backend {
        Backend::Codex => return Err("Codex 权限由 app-server 原生策略控制。".into()),
        Backend::Claude => {
            let node = crate::bridge::node_executable()?;
            let entry = write(
                &directory,
                "hook.cjs",
                format!("{}{}", prefix, include_str!("hook.cjs")),
            )?;
            let command = format!(
                "node -e \"require(Buffer.from('{}','base64').toString())\"",
                base64(entry.to_str().ok_or("权限钩子路径无效。")?.as_bytes())
            );
            let mut paths = vec![node.parent().ok_or("Node.js 安装目录无效。")?.to_owned()];
            paths.extend(std::env::split_paths(
                &std::env::var_os("PATH").unwrap_or_default(),
            ));
            let path = std::env::join_paths(paths)
                .map_err(|_| "Node.js 运行路径无效。")?
                .to_string_lossy()
                .into_owned();
            environment.extend([
                ("PATH".into(), path.clone()),
                ("NoDefaultCurrentDirectoryInExePath".into(), "1".into()),
            ]);
            let hook = json!({"type":"command","command":command,"timeout":3600,"onFailure":"block","env":{"PATH":path,"NoDefaultCurrentDirectoryInExePath":"1"}});
            let allowed_tools: Vec<String> = published_tools
                .iter()
                .map(|name| format!("mcp__oint__{name}"))
                .collect();
            let settings = json!({
                "permissions": {
                    "allow": allowed_tools
                },
                "hooks": {
                    "SessionStart": [{"hooks": [hook.clone()]}],
                    "PreToolUse": [{"hooks": [hook.clone()], "onFailure": "block"}],
                    "PermissionRequest": [{"hooks": [hook.clone()], "onFailure": "block"}]
                }
            });
            let entry = write(
                &directory,
                "settings.json",
                serde_json::to_vec(&settings).map_err(|error| error.to_string())?,
            )?;
            args.extend([
                "--settings".into(),
                entry
                    .to_str()
                    .ok_or("Claude 权限设置路径无效。")?
                    .to_owned(),
                "--permission-mode".into(),
                "default".into(),
            ]);
        }
        Backend::Pi => {
            write(
                &directory,
                "tools.json",
                serde_json::to_vec(&crate::bridge::tools::published(
                    persistent,
                    enabled_backends,
                    disabled,
                ))
                .map_err(|error| error.to_string())?,
            )?;
            let entry = write(
                &directory,
                "pi.mjs",
                format!("{}{}", prefix, include_str!("pi.mjs")),
            )?;
            args.extend([
                "--extension".into(),
                entry.to_str().ok_or("Pi 权限扩展路径无效。")?.to_owned(),
            ]);
        }
        Backend::OpenCode => {
            write(&directory, "package.json", serde_json::to_vec(&json!({"name":"oint-permissions","type":"module","exports":{".":"./index.mjs","./server":"./index.mjs"}})).map_err(|error| error.to_string())?)?;
            write(
                &directory,
                "index.mjs",
                format!("{}{}", prefix, include_str!("opencode.mjs")),
            )?;
            let mut config: Value = std::env::var("OPENCODE_CONFIG_CONTENT")
                .ok()
                .map(|value| serde_json::from_str(&value))
                .transpose()
                .map_err(|_| "OpenCode inline configuration is invalid.")?
                .unwrap_or_else(|| json!({}));
            if !config.is_object()
                || (!config["plugins"].is_null() && !config["plugins"].is_array())
            {
                return Err("OpenCode inline configuration is invalid.".into());
            }
            let plugin = url::Url::from_directory_path(&directory)
                .map_err(|_| "OpenCode 权限插件路径无效。")?
                .to_string();
            let mut plugins = config["plugins"].as_array().cloned().unwrap_or_default();
            plugins.push(json!(plugin));
            config["plugins"] = json!(plugins);
            config["permissions"] = json!([{"action":"*","resource":"*","effect":"ask"}]);
            environment.push(("OPENCODE_CONFIG_CONTENT".into(), config.to_string()));
        }
        Backend::Antigravity | Backend::Omp => {}
    }
    Ok(PreparedPermission {
        gate: PermissionGate::new(backend, bridge),
        args,
        environment,
    })
}

fn base64(bytes: &[u8]) -> String {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::new();
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as usize;
        let second = chunk.get(1).copied().unwrap_or_default() as usize;
        let third = chunk.get(2).copied().unwrap_or_default() as usize;
        encoded.push(alphabet[first >> 2] as char);
        encoded.push(alphabet[((first & 3) << 4) | (second >> 4)] as char);
        encoded.push(if chunk.len() > 1 {
            alphabet[((second & 15) << 2) | (third >> 6)] as char
        } else {
            '='
        });
        encoded.push(if chunk.len() > 2 {
            alphabet[third & 63] as char
        } else {
            '='
        });
    }
    encoded
}
