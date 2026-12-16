<div align="center">

<img src="assets/branding/oint.png" alt="Oint 标志" width="112" height="112" />

# Oint

**让不同 Agent 在同一个桌面工作台中协作**

连接本机 CLI，统一管理项目、对话、工具与子代理。

<p>
  <img alt="Version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-171717?style=flat-square" />
  <img alt="NSH" src="https://img.shields.io/badge/Native%20Shell-NSH-171717?style=flat-square" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-native-CE412B?style=flat-square&logo=rust&logoColor=white" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows&logoColor=white" />
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-62666D?style=flat-square" />
</p>

<p>
  <a href="#为什么是-oint">为什么是 Oint</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#架构">架构</a> ·
  <a href="#开发与验证">开发与验证</a>
</p>

</div>

---

Oint 是一个面向 Windows 的本地 Agent CLI 工作台。当前新版以 **Native Shell (NSH) + Rust** 构建，目标是连接本机已安装的 Agent CLI，以统一的工作台管理项目、会话、执行过程和跨 CLI 协作。各 CLI 继续使用自己的模型、登录、工具与配置。

## 为什么是 Oint

- **沿用已有 CLI 环境**：接入本机安装并配置的 Agent，认证和模型仍由各 CLI 管理。
- **在一个项目里组织工作**：统一查看不同 CLI 的会话、工具执行、项目文件与 Git 状态。
- **让 Agent 分工协作**：支持可用 CLI 的子会话、委派结果、团队成员与任务消息。
- **执行过程可见、可控**：展示流式回复、思考与工具事件；按 CLI 实际能力处理权限、审批、取消和会话恢复。
- **使用原生桌面运行层**：TSX 负责工作台界面，Rust 负责持久状态、协议进程、权限策略与 Windows 进程生命周期。

## 核心能力

| 分区 | 能力 |
| --- | --- |
| 项目与会话 | 管理本地项目、会话与偏好；按页读取会话时间线 |
| 对话与模型 | 展示消息、思考、工具执行及错误；从 CLI 查询真实模型与思考选项 |
| Agent CLI | 接入 Claude Code、Codex、Pi、Antigravity 和 OpenCode 的原生或 ACP 协议 |
| 工具与审批 | 关联真实工具调用、权限请求、表单输入和处理结果 |
| 子代理与团队 | 展示 CLI 子会话、委派、团队任务与成员消息 |
| 文件与 Git | 浏览项目文件、查看 Git 状态与差异 |
| Windows 工作台 | 原生可调整面板、主题、设置及 PTY 终端 |

具体 CLI 能力受各 CLI 的当前协议、安装版本和本机认证状态限制。未接入的附件上传、用量统计和自动更新等能力不会被伪装成已完成。

## 快速开始

### 准备工具链

- Windows 10/11 x64
- NSH CLI 0.9.0
- Rust / Cargo 与 Windows MSVC 工具链
- 需要连接的本机 Agent CLI，以及其官方要求的认证或 runtime

### 检查、测试与运行

在仓库根目录执行：

```powershell
nsh --version
cargo fmt --all -- --check
cargo test --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
nsh check
nsh test
nsh run --target windows
```

创建 Windows 打包并在新目录运行：

```powershell
nsh package --target windows --out .nsh/out/manual-acceptance --run
```

新工程使用应用标识 `com.qgming.oint`，状态写入 NSH 独立管理的数据目录。

## 架构

```text
App.tsx + src/                 NSH 原生 TSX 工作台
          ↓ typed native bridge
ext/oint-workbench             Rust 工作台、状态、权限与执行编排
          ├── crates/oint-core 持久化领域库与 SQLite
          └── crates/oint-cli  CLI 协议、进程与 Windows 生命周期
                    ↓ argv + stdio / ACP
          本机 Agent CLI 进程
```

第三方 CLI 自身需要 Node 或其他 runtime 时，仍按其官方方式安装和运行。

## 数据与恢复

新版使用应用标识 `com.qgming.oint` 对应的 NSH 数据目录及当前 schema。开发或隔离测试时可以设置绝对路径环境变量 `OINT_NSH_DATA_HOME` 覆盖工作台数据根目录。项目、会话和 CLI 原生上下文按各自协议恢复；中断的工作不会被静默重发，过期审批必须重新确认。未知 schema、损坏数据库及写入失败会明确报错并保留诊断，不静默清空数据。

## 开发与验证

- 所有新版代码、配置、资源、依赖锁与测试都位于本仓库根目录。
- 修改前先确认对应范围和测试；报告实际运行过的命令，不把历史记录说成当前验证结果。
- 回归覆盖协议、领域存储、工作台视图与协作行为；真实 CLI、UI 细节和打包窗口需要在本机验证。

## 许可

本项目使用 [MIT License](LICENSE)。第三方素材授权见 `assets/icons/` 中的许可文件。
