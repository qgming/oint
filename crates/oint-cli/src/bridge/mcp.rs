use super::{BridgeConfig, tools};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub fn node_executable() -> Result<PathBuf, String> {
    let paths = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&paths)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .find(|path| path.is_file())
        .ok_or_else(|| {
            "Oint 的原生 CLI 协作工具需要本机 Node.js，请安装 Node.js 并加入 PATH。".into()
        })
}

pub fn install_mcp(directory: &Path, config: &BridgeConfig) -> Result<Value, String> {
    install_mcp_with_persistent(directory, config, false)
}

pub fn install_mcp_with_persistent(
    directory: &Path,
    config: &BridgeConfig,
    persistent: bool,
) -> Result<Value, String> {
    install_mcp_with_options(directory, config, persistent, &[])
}

pub fn install_mcp_with_options(
    directory: &Path,
    config: &BridgeConfig,
    persistent: bool,
    enabled_backends: &[String],
) -> Result<Value, String> {
    install_filtered_mcp(directory, config, persistent, enabled_backends, &[])
}

pub(crate) fn install_filtered_mcp(
    directory: &Path,
    config: &BridgeConfig,
    persistent: bool,
    enabled_backends: &[String],
    disabled: &[String],
) -> Result<Value, String> {
    let node = node_executable()?;
    std::fs::create_dir_all(directory).map_err(|error| format!("无法创建协作桥接目录：{error}"))?;
    std::fs::write(
        directory.join("oint-bridge.cjs"),
        include_str!("../permissions/bridge.cjs"),
    )
    .map_err(|error| format!("无法写入协作工具桥接客户端：{error}"))?;
    let entry = directory.join("oint-tools.cjs");
    std::fs::write(&entry, include_str!("mcp.cjs"))
        .map_err(|error| format!("无法写入协作工具入口：{error}"))?;
    std::fs::write(
        directory.join("oint-tools.json"),
        serde_json::to_vec(&tools::published(persistent, enabled_backends, disabled))
            .map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("无法写入协作工具定义：{error}"))?;
    Ok(json!({
        "name":"oint",
        "command":node.to_str().ok_or("Node.js 路径无效")?,
        "args":[entry.to_str().ok_or("协作工具入口路径无效")?],
        "env":[
            {"name":"OINT_BRIDGE_ENDPOINT","value":config.endpoint},
            {"name":"OINT_BRIDGE_TOKEN","value":config.token}
        ]
    }))
}
