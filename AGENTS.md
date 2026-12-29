# AGENTS.md

## 本地开发与桌面验收

- 在仓库根目录启动 NSH 开发版。将 `OINT_NSH_DATA_HOME` 设为当前检出下 `.nsh/dev-data` 的绝对路径，工作台数据库、索引和测试会话都写入这个隔离目录。
- 本机已有 `.nsh/start-dev.ps1` 时，确认脚本指向当前检出，再执行 `& (Resolve-Path '.nsh/start-dev.ps1')`。新检出可以直接从仓库根目录执行以下 PowerShell 命令。

```powershell
$env:OINT_NSH_DATA_HOME = Join-Path (Get-Location).Path '.nsh/dev-data'
New-Item -ItemType Directory -Force -Path $env:OINT_NSH_DATA_HOME | Out-Null
nsh dev --target windows --auto-reload
```

- 在同一个开发实例上用 NSH 热更新验收界面和资源。Rust 原生扩展变更后，等 NSH 重新构建、重启宿主并报告连接成功，再继续手测。
- 交付手测前检查开发宿主已连接、窗口可响应。若出现工作台初始化错误，先检查启动日志、隔离目录设置以及该目录是否正被另一个开发实例使用。
