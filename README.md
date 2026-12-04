<div align="center">

<img src="public/oint.png" alt="Oint" width="100" height="100" />

# Oint

**Claude Code、Codex、Pi 的统一桌面工作台**

Windows · Electron · React · TypeScript

</div>

Oint 连接本机已安装的 Agent CLI，提供统一的项目、对话、工具和审批页面。各 CLI 保留自己的模型、登录、工具和配置；Oint 负责会话管理、进程管理和跨 CLI 子代理通信。

你可以在 Claude Code 会话中要求“派遣 Codex 检查这段代码”，查看子代理的执行过程和审批，再由 Claude Code 读取子代理的真实结果继续工作。三种后端都可作为父会话或子会话。

## 使用

本次支持 Windows x64。先安装并在终端中配置好至少一个 CLI：

| 后端 | 连接方式 | 当前支持基线 |
| --- | --- | --- |
| Claude Code | Claude Agent SDK，指定本机 CLI | ≥ 2.1.336 稳定版 |
| Codex | `codex app-server` | ≥ 0.174.0 稳定版 |
| Pi | `pi --mode rpc`，临时加载派遣桥接工具 | ≥ 1.8.0 稳定版 |

在 Oint 中添加项目文件夹，选择一个已检测到的 CLI，创建会话并发送消息。设置中的 **Agent CLI** 统一管理三个后端：从 CLI 实时读取模型和权限，使用下拉框选择；选择“默认”时沿用该 CLI 的配置。模型列表会按当前项目读取，也可以重新检测刷新。Oint 不负责安装 CLI、登录或保存模型服务凭据。

- **对话**：使用 assistant-ui 的线程、消息、Markdown、输入框和附件组件，展示按原生顺序交错的文本、思考和工具调用；支持停止、复制及回到最新消息。图片可选择、粘贴、拖放和预览，作为原生输入；其他文件以本地附件路径提供给 CLI。每个附件最多 20 MB，每条消息最多 12 个。
- **输入配置与上下文**：输入框直接选择当前 CLI 的模型、该模型支持的思考强度和权限。修改自动保存、下一轮生效，执行中锁定；“默认”使用 CLI 当前默认设置。上下文显示最近的原生读数，CLI 未提供窗口容量时不显示百分比。
- **子代理**：使用 `oint_delegate` 工具，明确传递任务、背景、文件和预期结果；结果返回父 Agent 上下文。可继续派遣给已有子会话，每个父会话同一时间只运行一个子代理，子代理不能继续派遣。
- **执行顺序**：同一规范项目目录中的 Oint 任务按序执行，父会话派遣时暂停其受管进程，再运行子会话。不同项目目录可以独立执行。Oint 不管理外部终端或远端服务的写入。
- **权限**：各 CLI 使用自己的权限与审批。Claude plan 和 Codex read-only 会话禁用派遣，防止借子代理绕过限制。Pi 按当前用户权限执行，没有默认逐工具审批或系统沙箱。
- **设置**：主题、语言、默认模型和权限模式选择后立即保存；可执行文件路径编辑后点击“保存并检测”。权限名称随中英文切换，底层使用 CLI 的原生值。Pi 没有内建权限模式，提供跟随 CLI 的默认选项。
- **关闭与恢复**：关闭窗口进入托盘，任务继续运行。托盘明确退出会在有任务时确认并停止受管进程。异常中断后手动发送消息继续，不自动重跑。

新数据保存在 `~/.oint/cli-workbench`。可通过绝对路径环境变量 `OINT_HOME` 更换其父目录。只恢复从 Oint 创建的原生会话。0.1 的数据库与凭据不会被读取、迁移或删除。

## 开发与验证

需要 Node.js 22.19.0+、npm 10+。

日常开发使用 `npm run dev`。`src/`、`scripts/`、`docs/`、`public/` 和 `build/` 是维护中的源码与资源；`dist/`、`dist-electron/`、`release/`、`.vitest/`、`logs/` 是可重新生成的产物或临时数据。`build/` 保存打包图标，属于源码资源。

```powershell
npm ci
npm run dev
```

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npm run start
npm run pack
```

真实 CLI 验证使用单独的临时项目和新数据，不触碰已有会话，但会使用 CLI 已配置账户的模型额度：

```powershell
npm run probe:workbench -- --detect-only
npm run probe:workbench
npm run probe:workbench -- --delegation claude:codex
npm run probe:workbench -- --delegation
```

默认测试使用协议夹具和真实本地进程，不调用模型。若只验证本机三种协议初始化：

```powershell
$env:OINT_NATIVE_SMOKE = "1"
npx vitest run src/main/workbench/adapters/native-smoke.test.ts
```

具体通过项、运行条件与限制见 [验证记录](docs/verification.md)。

## 架构

```mermaid
flowchart LR
  UI[React 统一对话界面] <--> IPC[白名单 IPC]
  IPC <--> Host[会话 / 目录调度 / 子任务 / 持久化]
  Host <--> Claude[Claude Agent SDK]
  Host <--> Codex[Codex App Server]
  Host <--> Pi[Pi RPC]
  Claude --> Process[Windows 受管进程]
  Codex --> Process
  Pi --> Process
```

- `src/shared/workbench.ts`：产品数据与 IPC 契约。
- `src/main/workbench/host.ts`：会话、审批、派遣、取消和异常恢复。
- `src/main/workbench/adapters/`：三种原生协议及 Windows Job Object 进程管理。
- `src/renderer/workbench/`：项目侧栏、聊天、子代理和设置。

本次未引入 ACP 桥接；原生接口适配器封装在同一宿主契约后，可以继续增加后端。旧内置 Pi durable、Chord、codemode、插件系统和浏览器自动化已移除。

代码职责和 T3 Code、Orca、Herdr 设计参考见 [架构说明](docs/architecture.md)，术语见 [GLOSSARY](GLOSSARY.md)。历史功能与重构过程见 Git 历史和 [更新日志](CHANGELOG.md)。
