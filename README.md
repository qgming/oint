<div align="center">

<img src="public/oint.png" alt="Oint 标志" width="112" height="112" />

# Oint

**让不同 Agent 在同一个桌面工作台中协作**

连接本机 CLI，统一管理项目、对话、工具与子代理。

<p>
  <img alt="Version 0.3.7" src="https://img.shields.io/badge/version-0.3.7-171717?style=flat-square" />
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows-62666D?style=flat-square" />
  <img alt="Electron 44" src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=white" />
  <img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-62666D?style=flat-square" />
</p>

<p>
  <a href="#快速开始">快速开始</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#子代理协作">子代理协作</a> ·
  <a href="#agent-团队">Agent 团队</a> ·
  <a href="#数据与恢复">数据与恢复</a> ·
  <a href="#开发与打包">开发与打包</a> ·
  <a href="#文档">文档</a>
</p>

</div>

---

Oint 是一个面向 **Windows** 的本地 Agent CLI 工作台，支持 **Claude Code、Codex、Pi、Antigravity CLI 和 OpenCode**。各 CLI 继续使用自己的模型、登录、工具与配置，Oint 提供统一的会话界面、进程管理和跨 CLI 子代理协作。

**0.3.7** 将项目移除改为解除 Oint 连接并保留原生 CLI 会话；输入框统一为发送或停止按钮，后台任务只显示运行项，重试、警告和上下文压缩按实际位置保留在会话中。详见 [0.3.7 发布说明](changelogs/0.3.7.md)。当前仅发布 Windows x64 版本，内置工具与 Agent 团队默认开启。

你可以在 Claude Code 会话中要求“派遣 Codex 检查这段代码”，在右侧查看子代理的执行过程、处理审批，再由 Claude Code 读取结果继续工作。**五种 CLI 均可作为父会话或子会话。**

## 为什么是 Oint

- **沿用已有 CLI 环境**：连接本机已安装、已配置的 Agent，保留各自的模型服务、工具、Skills 和 MCP 配置。
- **在一个项目里组织工作**：统一查看不同 CLI 的会话、工具输出、文件与 Git 差异；空闲会话可以切换 CLI，并衔接已有对话。
- **让 Agent 分工协作**：支持同 CLI、跨 CLI、多个并发子代理及嵌套委派；Agent 团队让 lead 组织共享任务板和邮箱的队友，结果回到发起方。
- **执行过程可见、可控**：流式展示思考、计划、工具与真实审批；支持消息排队、插队、停止和中断后手动继续。

## 核心能力

| 分区 | 能力 |
| --- | --- |
| 项目与会话 | 添加本地目录、自定义名称与图标、搜索会话、同步原生标题、手动重命名、归档与恢复会话、恢复上次打开的会话 |
| 对话与附件 | 流式 Markdown、代码高亮、Mermaid 图表、LaTeX 公式、思考与工具过程折叠；图片选择、粘贴、拖放与预览，单个附件最多 20 MB、每条消息最多 12 个 |
| 模型与配置 | 按项目读取原生模型与思考档位；五种 CLI 共用“请求批准 / 自动编辑 / 完全访问”，OpenCode 支持独立 Agent 选择 |
| CLI 命令 | 输入 `/` 自动显示当前 CLI 的命令，Codex 同时支持 `$` 技能选择；后台预加载并在变更后更新，区分内置命令、技能、提示模板、扩展及来源范围，支持搜索和键盘填入 |
| 工具与审批 | 终端输出、计划、搜索来源、代码 diff、工具图片与原始输入输出；按后端能力展示工具审批、MCP 表单和授权链接 |
| 子代理 | 并发与嵌套委派、异步结果回传、继续已有子会话；右侧查看执行、发送消息、处理审批和停止 |
| Agent 团队 | 由 lead 创建最多 10 名跨 CLI 队友，共享任务板与一对一邮箱；支持暂停、恢复、重建、关闭和纪要 |
| 执行控制 | 同一会话串行、多个会话并发；执行中可排队、指定下一轮发送或立即插队；支持共享目录与 Git worktree |
| 文件与差异 | 浏览会话实际工作目录、预览文本和图片，Markdown 文件可切换原始内容与含 Mermaid 图表、LaTeX 公式的渲染预览；查看 Git 工作区变更、增删行数与单文件补丁 |
| 终端 | 在右侧栏按需打开多个本地终端；每个终端占用一个标签，可并行运行并独立关闭 |
| 用量统计 | Token 总量、活动热力图、7 / 30 天趋势，以及按 Agent、项目和模型汇总；可切换工作台会话与本机 CLI 历史统计 |
| 桌面体验 | 中英双语、亮暗主题、可调宽侧栏、多标签子代理详情、后台任务状态、关闭窗口完整退出、检查更新与下载安装 |

用量统计的“全部”范围只读扫描 Claude Code、Codex、Pi 和 OpenCode 的本地历史；Antigravity 的用量来自工作台收到的原生事件。统计外部历史不会将这些会话导入 Oint。

回复、子代理详情和团队消息中的 `mermaid` 代码块使用 [Pele](https://pele.run/) 在本地渲染为图表，支持亮暗配色、尺寸适配、缩放、查看和复制源码。流式输出的围栏闭合后开始渲染；语法错误时显示错误说明与原始源码。

Markdown 公式使用 KaTeX 在本地渲染，支持 `$...$` 行内公式、`$$...$$` 块级公式及 `math` 代码块，字体随应用打包。宽公式可以横向滚动；金额中的字面美元符号可写为 `\$`。右侧文件栏查看 Markdown 时，刷新按钮左侧提供原始内容和预览图标；切换不重新读取文件，刷新保留当前模式。

命令列表由本机 CLI 的 SDK、RPC、app-server 或 ACP 接口读取，选中后填入输入框，由发送操作执行。Codex 技能使用原生 `$技能名` 并携带准确的技能路径，`/review` 和 `/compact` 使用对应 app-server 方法；Pi 模板与扩展由 Pi 自己解析，`/compact` 使用原生 RPC。CLI 未向这些接口开放的终端界面操作不列入可执行菜单，可以在右侧终端直接使用原生 CLI。

## 快速开始

### 下载安装包

前往 [GitHub Releases](https://github.com/qgming/oint/releases/latest) 下载适合本机的安装包：

| 系统 | 架构 | 格式 |
| --- | --- | --- |
| Windows | x64 | NSIS 安装程序 `.exe` |

每天首次启动时，Oint 在后台检查 GitHub 最新稳定版本。也可以进入「设置 → 关于」点击“检查更新”，查看最近检查时间与版本说明。发现新版本后，左侧栏底部右侧显示更新按钮；点击下载，下载完成后提示安装。安装前会确认停止正在执行的任务。

「设置 → 关于」固定提供“查看日志”：优先展示最近检查取得的发布说明，没有在线记录时显示当前版本附带的日志，离线也可阅读。

Oint 目前仅提供 Windows x64 安装包，并通过安装器完成更新。安装包本身包含桌面运行环境，各 Agent CLI 需要自行安装。

### 准备 CLI

先在终端安装并配置至少一个 CLI，确认可以正常使用。当前接入基线：

| CLI | 连接方式 | 最低稳定版本 |
| --- | --- | --- |
| Claude Code | Claude Agent SDK，指定本机 CLI | 2.1.336 |
| Codex | `codex app-server` | 0.174.0 |
| Pi | `pi --mode rpc` | 1.8.0 |
| Antigravity CLI | `agy acp` | 1.5.24 |
| OpenCode | `opencode acp` | 2.4.5 |

Oint 会检测可执行文件和版本。自动检测失败时，在「设置 → 智能体」填写可执行文件或 npm 启动脚本的绝对路径，点击“保存并检测”。模型、登录与服务凭据继续由 CLI 管理。

启动界面复用上次保存的主题和语言，显示主题一致的工作区。CLI 在首屏后逐个识别，优先检查默认 CLI 和最近会话使用的 CLI；未变化的安装复用已确认版本。模型和命令先显示本地缓存，优先处理当前会话，其余按选择加载；配置变化或目录到期时在后台更新。识别期间可以查看历史、输入草稿，发送前核对对应 CLI。原生标题同步和更新检查延后进行，失败不会阻止进入工作台。当前仍在窗口创建前完整读取会话存储，大历史库的分层加载尚未实施。

使用 npm 安装的 CLI、Codex 的统一权限控制，以及让 Antigravity / OpenCode 作为父会话派遣子代理时，需要本机可用的 Node.js。查看 Git 差异或创建独立 worktree 需要 Git。

### 从源码启动

需要 **Windows 10/11、Node.js 22.19.0+、npm 10+**。在终端中执行：

```powershell
git clone https://github.com/qgming/oint.git
cd oint
npm ci
npm run dev
```

开发命令会启动 Vite 和 Electron 桌面窗口。已有本地仓库时，从仓库根目录运行 `npm ci`、`npm run dev` 即可；生成安装包见[开发与打包](#开发与打包)。开发模式不请求应用更新。

### 首次使用

1. 点击侧栏顶部的添加项目按钮，选择本地文件夹，按需设置名称和图标后保存。
2. 点击项目旁的新建会话按钮，选择已检测到的 CLI。
3. 在输入区选择模型、思考等级与权限模式；权限初始为“自动编辑”，可在「设置 → 智能体 → 默认权限」统一修改新会话的默认值。
4. 发送任务，按需添加文件或图片，在对话中查看工具执行并处理审批。
5. 需要分工时，直接要求当前 Agent 派遣子代理；Agent 团队默认开启，可直接让 lead 创建队友，也可以在「设置 → 工具」关闭。

CLI 选项按实际工作目录读取，首次成功获取后保存到本地，后续启动复用；项目根目录与独立 worktree 分开管理。有效目录为 24 小时，来源变化、已加载目录到期或手动刷新时定向更新，重复刷新合并。离线或更新失败保留最后成功结果；已有会话保留所选模型、权限和草稿，模型与权限调整在下一轮生效。

会话的更多菜单提供「归档会话」：归档后从左侧列表及搜索中隐藏，在「设置 → 归档」中可以恢复或删除。归档 lead 时，其团队成员、历史成员和子代理一同归档；正在运行的任务会先停止，历史与待发送消息保留。恢复会话不会自动重跑任务。删除归档会话同样会删除所有关联会话记录，项目文件保留。

项目的更多菜单提供「移除项目」：仅解除项目与 Oint 的关联，清除 Oint 中该项目的普通会话、归档状态及相关团队、子代理记录，不删除磁盘中的项目文件或原生 CLI 会话历史。会话仍可在原 CLI 中使用；以后重新添加同一目录，不会恢复这些 Oint 记录。若项目仍有运行中的任务，需先停止再移除。

任务执行中，输入区只保留一个主按钮：没有待发送内容时用于停止，有文字或附件时切换为发送。执行中发送的消息会进入待发送队列。点击编辑可将消息与附件取回输入框，点击删除可移除待发送消息；“立即插入”会把消息显示在本次执行的对应位置，后续输出接在其后。

原生 CLI 的重连、可恢复警告和上下文压缩以思考／工具执行同类的可展开记录显示，固定在事件发生时的会话位置，不再作为底部分隔提示。原生确认压缩成功后保留成功记录；失败、中断及原始诊断同样保留，重新打开会话仍可查看。真正导致执行结束的失败或停止提示仍单独标明。

「设置 → 通用」支持经典灰、雾蓝、松绿、暖砂四组配色，每组都有浅色与深色版本。点击工作台缩略预览即可应用并自动保存，深浅模式分别记住所选样式；选择“跟随系统”时，自动使用对应模式的配色。工作台与终端同步更新颜色，已有会话和终端输出保留。

五种 CLI 使用相同的权限模式：

| 模式 | 行为 |
| --- | --- |
| 请求批准 | 普通读取可自动执行；文件修改、命令和其他有实际影响的操作需要批准 |
| 自动编辑 | 自动允许工作区内普通文件编辑和已识别的常规检查；删除、移动、敏感路径、工作区外操作及未知操作需要批准 |
| 完全访问 | 自动批准权限请求，不显示权限确认；任务问题、登录和需要填写内容的表单仍可交互 |

切换 CLI 或模型会保留统一权限选择。子代理与团队成员继承权限，并且不能自行提升。旧版只读模式与自定义原生配置会保留，重新选择上述模式后进入统一控制。管理员策略、操作系统权限和 CLI 的硬性限制仍可能拒绝执行。实现与参考项目调研见[统一权限控制调研](docs/unified-permissions-2026-12-08.md)。

<details>
<summary>OpenCode 登录与 Agent 配置</summary>

先在终端运行 `opencode auth login`，完成所需提供商的认证。Oint 通过 `opencode acp` 读取原生模型、每个模型的思考档位，以及 `build`、`plan` 或自定义主代理。

Agent 与工具权限分别管理；Oint 通过会话内配置和权限插件应用所选模式，不修改用户的全局 OpenCode 配置。安装与配置见 [OpenCode 官方文档](https://opencode.ai/docs/cli/)。

</details>

<details>
<summary>Antigravity 直接启动与 Magpie 接入</summary>

Antigravity 的命令名为 `agy`。直接启动时，先在终端运行 `agy` 或 `agy acp --login` 完成登录；Oint 启动 `agy acp` 复用原生认证。

通过 Magpie 使用时，先在 Magpie 中连接 Antigravity CLI 并保持网关运行，再选择「设置 → 智能体 → Antigravity CLI → 启动方式 → 通过 Magpie」。`agy` 路径仍指向实际 CLI；Magpie 路径留空会自动检测，找不到时填写 `magpie.exe` 的绝对路径。

Oint 每次启动前通过 `magpie agy env` 读取网关与启动参数，无需手动复制密钥。可选模型以 ACP 实际返回值为准；切换启动方式不会扩展 CLI 尚未提供的模型。

</details>

## 子代理协作

在会话中直接描述分工即可，例如：

> 同时启动两个 Codex 子代理，一个检查后端调度，一个检查界面，完成后汇总结果。

> 继续刚才的界面子会话，补充窄窗口验证。

每个子会话有独立的原生上下文、工作目录和消息队列。派遣时应明确任务、必要背景、涉及文件和预期结果；完整父会话历史不会自动复制给子代理。

五种 CLI 共用 `oint_delegate` 工具。下面是创建子会话的调用示例：

```json
{
  "action": "delegate",
  "backend": "codex",
  "task": "检查调度与取消逻辑，说明问题和验证结果",
  "files": ["src/main/workbench/host.ts"],
  "workspace": "shared",
  "mode": "async"
}
```

`send` 用于继续已有子会话；`list`、`read`、`status`、`wait`、`cancel` 和 `capabilities` 用于查询与控制。默认异步返回任务引用，完成后投递结果；等待模式默认 30 秒、最多 45 秒，超时后任务继续执行。

| 工作目录模式 | 行为 |
| --- | --- |
| `shared` | 使用发起方的工作目录，多个会话可并发；分工时应约定修改文件或执行顺序 |
| `worktree` | 从 Git HEAD 创建独立分支和目录；不包含未提交修改，结果需要自行检查和合并 |

子代理继承创建时的权限上限，各 CLI 的原生权限与插件行为仍有差异。关闭详情标签只关闭视图；停止父会话会级联停止后代。删除会话不会删除 worktree。

## Agent 团队

Agent 团队默认开启（可在「设置 → 工具」关闭）。lead 会话可以使用 `oint_team` 创建命名队友，并在五种 CLI 之间混合组队：

> 创建两个队友：Codex 负责后端，Pi 负责界面；先建任务板，再并行推进。

- `spawn` 创建成员，`send` 发送一对一消息，`task_create` / `task_update` / `task_list` / `task_get` 管理共享任务板。
- 任务支持负责人、状态和 `blockedBy` 前置依赖；Oint 会拒绝自依赖和依赖环，并拦截提前完成。
- 消息在收件人下一轮对话开始时送达，不会打断正在执行的任务。
- lead 可以暂停、恢复、重建或停止成员，也可以关闭整个团队；暂停会保留未送达消息，关闭会生成纪要草稿。停止会等待成员及其委派后代确认中断当前回复，已启动的后台服务继续保留。
- 在右侧栏打开团队面板，lead 位于圆心、其他成员排在外围；一条消息对应一条指向接收方的线，重复消息分别绘制。悬停头像查看名称和状态，点击头像进入成员会话；点击连线定位图表下方的对应消息，纪要也在同一阅读区展开，均支持 Markdown 和长消息展开。播放按钮按消息时间顺序逐条绘制连线，可停止或重播。
- 团队成员及其子代理的审批、提问和授权表单统一显示在当前主会话输入框上方，无需切换到发起方；请求来源在 Agent 名称前标注成员名字，操作始终回复对应的原始请求。
- 团队成员会话归属 lead 的团队，不在左侧会话列表或搜索结果中单独展示；点击团队图表中的头像进入成员会话，侧边栏仍高亮所属 lead。成员是独立 agent，不会显示“返回父会话”，也不会被计入 lead 的子代理，每个成员都可以派遣和管理自己的子代理。应用重启后团队默认暂停、队友离线，等待 lead 恢复或重建。
- 删除 lead 会一并删除其所有团队成员（包括已关闭团队、重建前的成员历史）、各级子代理及关联记录；运行中的关联回复会先中断，停止失败时保留记录，后台服务保留至退出软件。成员重建或团队记录过期后，成员会话仍归属原 lead，也不会出现在左侧列表或搜索结果中。项目文件和 worktree 不会被删除。
- 关闭团队后 lead 仍可继续普通对话；队友不能再接收消息，暂停或重建等团队操作会明确报错。
- Codex 已有会话在创建时固定动态工具列表，需要新建会话才能获得团队工具。

队友共享 lead 的实际工作目录；lead 在独立 worktree 中时，队友也在该 worktree 中执行。创建或重建成员时，权限以 lead 当前生效的权限和委派上限为准。团队只共享任务板与邮箱，不会自动复制完整父会话历史。需要完整上下文时，应在任务或消息中写清楚背景、涉及文件和预期结果。

## 架构

```mermaid
flowchart TB
  UI["React 桌面界面<br/>项目 · 对话 · 文件 · 子代理"]
  UI <-->|"白名单 IPC"| Host

  subgraph Main["Electron 主进程"]
    Host["工作台宿主<br/>会话队列 · 审批 · 任务 · 结果投递"]
    Adapters["原生协议适配与受管进程"]
    Store[("本地数据<br/>配置 · 历史 · 用量 · 任务状态")]
    Host <--> Adapters
    Host <--> Store
  end

  Adapters <-->|"Agent SDK"| Claude["Claude Code"]
  Adapters <-->|"App Server"| Codex["Codex"]
  Adapters <-->|"RPC"| Pi["Pi"]
  Adapters <-->|"ACP"| Antigravity["Antigravity CLI"]
  Adapters <-->|"ACP"| OpenCode["OpenCode"]
```

模型执行循环、上下文、原生工具和模型服务连接由各 CLI 管理。Oint 将协议事件转换为统一的对话、工具与审批展示，并管理自己启动的 CLI 及其后代进程。

提供商请求的 User-Agent、认证、代理和自定义请求头由原生 CLI 及其配置生成。Codex 使用本机 CLI 版本对应的 `codex-tui` 身份；Claude Code 使用原生系统提示词和启动环境，不附加 Agent SDK 的客户端身份；ACP 初始化不注入 Oint 客户端标识。Oint 不代理或重写模型 HTTP 请求。协议运行模式、用户选择的模型与权限，以及开启的派遣 / 团队工具仍会影响 CLI 生成的请求；网关自身的转换与请求头策略继续由网关配置决定。

当前聚焦对话与本地协作。原生终端的斜杠命令、会话分支 / 回滚、Antigravity ACP 输入表单和 Pi 完整扩展 UI 尚未接入。

## 数据与恢复

默认数据目录为 `~/.oint/cli-workbench/`，Windows 下通常位于 `%USERPROFILE%\.oint\cli-workbench\`：

```text
~/.oint/cli-workbench/
├── workbench.json          # 项目、会话、设置、轮次、任务、团队、结果投递与用量
├── backend-metadata-cache.json # 可重建的 CLI 安装、模型、默认选项与命令目录缓存
├── workbench-performance.json  # 设置 OINT_PERF=1 后生成的数值性能报告
├── update-check.json       # 最近更新检查与新版本通知
├── attachments/           # 导入的附件
├── native/                # Pi 会话文件与各后端需要的派遣桥接文件
├── native-usage-cache.json # 本机 CLI 历史用量的扫描缓存
├── teams/                 # 每个团队的任务板、邮箱与纪要
└── worktrees/             # 按需创建的子代理 Git 工作目录
```

可通过绝对路径环境变量 `OINT_HOME` 指定数据根目录，实际数据保存到 `<OINT_HOME>/cli-workbench/`。例如，从源码启动时使用独立数据目录：

```powershell
$env:OINT_HOME = "D:\OintData"
npm run dev
```

关闭窗口会直接退出 Oint，同时停止所有会话、终端和后台服务，不进入托盘，也不在后台继续运行。备份前应关闭软件，再复制整个数据目录。原生会话与凭据仍可能位于各 CLI 自己的目录，跨机器恢复还需要保留对应 CLI 环境；Git worktree 与原仓库有关联，应由 Git 管理。

CLI 元数据缓存与会话存储独立，最多保存 256 项、8 MiB，90 天未使用的目录可淘汰。缓存仅保存公开显示字段，不保存原始 CLI 配置、认证内容、环境变量或 Magpie 网关密钥。缓存损坏或写入失败可重新获取，权威会话记录保留。更新安装确认期间继续接收后台结果；确认后停止并保存，安装失败时复用此前已加载的有效目录并恢复后台检查与来源监听。

Claude Code、Codex、Pi、Antigravity 和 OpenCode 的原生 CLI 会话会跨轮次保留。回复完成、报错、停止回复、切换对话、修改模型或权限，以及归档、删除会话，都不会让 Oint 自动清理此前启动的后台服务。切换 Agent CLI 生效时关闭该会话旧 CLI 的进程；退出软件或安装更新时关闭全部进程。服务仍遵循原生 CLI 自身的行为，用户或 AI 可通过原生工具手动停止服务；Oint 不额外设置空闲回收或轮次结束清理。

Agent 状态面板的「子代理」下方显示「后台任务」，只列出仍在运行的会话所属子进程，左侧显示名称和 PID，右侧显示运行中，已结束的任务在刷新后移出列表。列表在面板打开时刷新，可能包含开发服务及 CLI 启动的辅助进程；状态表示进程存活情况，不代表服务健康检查结果。原生 CLI 自行退出后，仍存活的子服务继续托管至退出软件。服务崩溃或系统重启仍会结束服务，应用重启不会自动重启服务。

异常退出后，未完成任务会标记为已中断，等待手动发送消息继续。已有会话切换 CLI 时保留历史任务及原生用量归属，下一轮使用新配置；缓存升级会自动重新扫描，不修改 CLI 原始历史。Oint 只恢复从工作台创建的原生会话。工作台数据损坏或版本不受支持时会明确报错，原文件保留，避免静默重置历史。

## 开发与打包

所有命令均从仓库根目录执行：

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务与 Electron 桌面窗口 |
| `npm run lint` | Biome 代码检查 |
| `npm run typecheck` | 渲染进程、主进程、preload 与构建配置的 TypeScript 检查 |
| `npm test` | Vitest 自动化测试，默认使用协议夹具与本地进程，不调用模型 |
| `npm run build` | 类型检查并构建渲染进程、主进程与 preload |
| `npm run start` | 启动已构建的应用，需先执行 `npm run build` |
| `npm run pack` | 构建未安装的应用目录，输出到 `release/` |
| `npm run dist` | 构建 Windows x64 NSIS 安装包，输出到 `release/` |
| `npm run release:notes` | 校验版本号与 `changelogs/<版本>.md` 发布说明 |
| `npm run release:artifacts` | 校验安装包与更新索引，输出 `release-assets/` |

安装包命名为 `Oint-<版本>-win-x64-setup.exe`。GitHub Actions `Release` 工作流在 Windows 上完成打包。当前公开构建未配置代码签名证书。

原生请求身份回归可在本机设置 `OINT_NATIVE_IDENTITY_SMOKE=1` 后运行 `src/main/workbench/adapters/native-identity.test.ts`。测试使用已安装的 Codex / Claude Code、临时配置目录和本地 HTTP 服务，检查实际 User-Agent、自定义请求头、用户文本及 Claude 原生系统指令，不调用远端模型。Claude 原生非交互模式会自行使用 `sdk-cli` 入口，与交互终端的 `cli` 不同；Oint 保留这一原生行为。

`CI` 工作流在 Windows 上检查代码、测试与构建。发布时将 `package.json` 和 `package-lock.json` 更新为同一稳定版本，在 `changelogs/` 新增同名 Markdown 文件，首行写 `# <版本>`。提交后推送对应标签，例如：

```sh
git tag -a v0.3.7 -m "Oint 0.3.7"
git push --atomic origin main v0.3.7
```

标签必须与软件版本完全一致。`Release` 工作流自动验证版本与发布说明、构建 Windows 安装包，校验文件哈希，然后发布 GitHub 最新正式 Release。正文来自 `changelogs/<版本>.md`，附件包含安装包、更新索引、增量更新文件、独立日志文件及 `SHA256SUMS.txt`。需要试打包时，可手动运行 `Release` 工作流；从分支运行只上传 Actions 构建产物。

```text
src/
├── main/workbench/        # 会话宿主、存储、CLI 发现与原生适配器
├── preload/               # 隔离渲染进程的白名单 API
├── renderer/workbench/    # 项目、对话、工具、子代理与设置界面
├── renderer/components/   # shadcn/ui、AI Elements 与 Markdown 组件
└── shared/                # 数据模型、IPC 契约与共享校验
scripts/                   # 启动、图标生成与发布校验
changelogs/                # 每个版本的正式发布说明
public/                    # 前端静态资源
build/                     # 打包图标等源码资源
```

`dist/`、`dist-electron/` 和 `release/` 是构建产物；`build/` 是需要维护的资源目录。

需要定位启动或大历史库的开销时，在启动前设置 `$env:OINT_PERF = "1"`；正常退出后查看数据目录中的 `workbench-performance.json`。默认不开启采样，报告仅包含数值计数与耗时。隔离的历史规模基准可通过 `node scripts/workbench-history-benchmark.mjs` 执行，结果与测量限制见[启动与本地缓存实施记录](docs/startup-cache-plan-2026-12-10.md)。

Electron 默认从官方源下载。如需使用镜像，可在执行 `npm ci` 前设置 `ELECTRON_MIRROR` 环境变量；不要把 Electron 专用参数写成 npm 配置。

## 文档

| 文档 | 内容 |
| --- | --- |
| [README](README.md) | 使用、数据、开发与发布流程 |
| [工程审查与验证](docs/engineering-review-2026-12-07.md) | 安全、稳定性、性能与体验问题的修复、验证及剩余限制 |
| [测试贡献审查](docs/test-audit-2026-12-07.md) | 66 个测试文件的逐一评价、精简依据、回归证据和验证范围 |
| [启动与本地缓存实施记录](docs/startup-cache-plan-2026-12-10.md) | 已完成 CLI 跨启动缓存、后台刷新与性能测量；历史分层与增量 IPC 后续方案 |
| [0.3.7 发布说明](changelogs/0.3.7.md) | 项目解除连接、输入框单按钮、运行中后台任务与按位置持久保留的原生执行提示 |
| [0.3.6 发布说明](changelogs/0.3.6.md) | Markdown、Mermaid 与 LaTeX 预览，主题启动界面及 CLI 元数据缓存与后台更新 |
| [0.3.5 发布说明](changelogs/0.3.5.md) | 五种 CLI 后台服务持续运行、后台任务状态与关闭窗口完整退出 |
| [0.3.4 发布说明](changelogs/0.3.4.md) | 统一权限、会话整理与归档、团队侧栏、主题配色和设置优化 |
| [0.3.3 发布说明](changelogs/0.3.3.md) | 原生 CLI 请求身份与命令接入、预加载、提示和测试精简 |
| [0.3.2 发布说明](changelogs/0.3.2.md) | Windows 执行安全、团队可靠性、Git、用量与图片性能修复 |
| [更新日志](CHANGELOG.md) | 正式版本索引 |
| [0.3.1 发布说明](changelogs/0.3.1.md) | 仅发布 Windows、默认开启工具与 Markdown 更新日志 |
| [0.3.0 发布说明](changelogs/0.3.0.md) | Agent 团队、内置工具开关与生命周期修复 |
| [0.2.0 发布说明](changelogs/0.2.0.md) | 内置终端、Git 操作与默认智能体 |
| [0.1.0 发布说明](changelogs/0.1.0.md) | 完整重构与安装更新能力 |

## 许可

Oint 使用 [MIT License](LICENSE)。第三方组件与资源说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
