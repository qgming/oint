<div align="center">

<img src="public/oint.png" alt="Oint" width="100" height="100" />

# Oint

**Claude Code、Codex、Pi、Antigravity CLI、OpenCode 的统一桌面工作台**

Windows · Electron · React · TypeScript

</div>

Oint 连接本机已安装的 Agent CLI，提供统一的项目、对话、工具和审批页面。各 CLI 保留自己的模型、登录、工具和配置；Oint 负责会话管理、进程管理和跨 CLI 子代理通信。

你可以在 Claude Code 会话中要求“派遣 Codex 检查这段代码”，查看子代理的执行过程和审批，再由 Claude Code 读取子代理的真实结果继续工作。五种后端都可作为父会话或子会话。

## 使用

本次支持 Windows x64。先安装并在终端中配置好至少一个 CLI：

| 后端 | 连接方式 | 当前支持基线 |
| --- | --- | --- |
| Claude Code | Claude Agent SDK，指定本机 CLI | ≥ 2.1.336 稳定版 |
| Codex | `codex app-server` | ≥ 0.174.0 稳定版 |
| Pi | `pi --mode rpc`，临时加载派遣桥接工具 | ≥ 1.8.0 稳定版 |
| Antigravity CLI | `agy acp`，官方 ACP stdio 接口 | ≥ 1.5.24 稳定版 |
| OpenCode | `opencode acp`，官方 ACP stdio 接口 | ≥ 2.4.5 稳定版 |

在 Oint 中添加项目文件夹，选择一个已检测到的 CLI，创建会话并发送消息。设置中的 **Agent CLI** 统一管理五个后端：启动后在后台读取当前项目的模型和原生选项，本次运行中共享缓存，创建会话、进入设置和打开旧会话直接复用；首次进入其他项目时读取该项目的选项。更换 CLI 路径或点击“重新检测”可刷新，刷新失败保留上次可用列表。旧会话沿用已保存的模型、权限、Agent 和思考强度；选择“默认”时跟随该 CLI 的配置。Oint 不负责安装 CLI、登录或保存模型服务凭据。

OpenCode 使用命令 `opencode`。先在终端运行 `opencode auth login` 完成所需提供商的认证，再在 Oint 的新建会话中选择 **OpenCode**；若自动检测失败，可在设置中填写实际可执行文件或 npm 启动脚本的绝对路径。模型、思考档位及 **Agent**（如 `build`、`plan` 或自定义主代理）来自原生配置。Agent 单独保存，工具权限仍由 OpenCode 自身配置和审批控制。模型查询建立一个空原生会话，读取后删除，不发送模型任务；作为父会话派遣时需要本机 Node.js 运行 stdio MCP 工具。安装和配置见 [OpenCode 官方文档](https://opencode.ai/docs/cli/)。

Antigravity 的命令名为 `agy`。直接启动时，先在终端运行 `agy` 或 `agy acp --login` 完成登录，Oint 启动 `agy acp` 复用原生认证。若自动检测失败，可在设置中填写 `agy.exe` 的绝对路径。模型和每模型思考档位来自 ACP 原生配置；没有原生权限模式时隐藏权限选择，工具审批仍按 CLI 规则显示。首次读取选项会建立并关闭一个空原生会话，不发送模型任务。Antigravity 作为父会话派遣时需要本机 Node.js 来运行 stdio MCP 工具。

通过 Magpie 使用 Antigravity 时，在 Magpie 中连接 Antigravity CLI 并保持网关运行，然后打开 **设置 → Agent CLI → Antigravity CLI → 启动方式 → 通过 Magpie**。切换后立即保存并读取对应配置；`agy` 路径仍指向实际 CLI，Magpie 路径留空会自动检测，找不到时填写 `magpie.exe` 的完整路径并点击“保存并检测”。Oint 每次启动 CLI 时通过 `magpie agy env` 读取网关与启动参数，再用 ACP 的 API Key 认证，无需手动复制密钥。模式应用于下一次执行，旧会话保留已保存的模型、权限和思考强度；在 Magpie 中改变配置后，可点击“重新检测”刷新列表。

ACP 对不同客户端提供的模型可能不同，Oint 只显示实际返回的模型。本机 Antigravity 1.5.24 在 Magpie 模式下可认证并读取 Gemini 模型，但没有通过 ACP 暴露 Magpie 当前选择的 DeepSeek；开关无法扩展 CLI 尚未提供的模型。详见[官方第三方模型接入范围](https://antigravity.google/docs/ide/extensions/acp)。

- **对话**：使用 [shadcn/ui AI Elements](https://ui.shadcn.com/docs/ai-elements) 官方模式，以 Message Scroller、Message、Bubble、Trace、Code Block 和 Attachment 组合聊天界面。源组件保留官方样式、接口和交互，仅调整导入路径、图标映射及中英文案；流式 Markdown 使用官方示例推荐的 Streamdown，并接入 Shiki 代码高亮。执行中正文、思考、单个工具和连续工具组分别按原生顺序显示；明确的最终回答到来，或无阶段标记的任务成功完成后，此前内容统一默认收起，最终正文留在外部。单个工具直接显示，连续两个及以上工具成组；思考、工具和最终过程的展开使用官方 Trace 模式。展开后中途正文直接可见，思考、工具组和工具详情仍默认收起。标题按真实完成时间显示“用时1分23秒”，也支持小时和天；旧记录没有完成时间时不补造耗时。工具详情按官方 Terminal、Plan、Subagent 和 Sources 模式展示真实内容，代码 diff 使用 Code Block 的增删行，图片使用 Attachment 与 Dialog，并保留原始输入与输出入口。图片可选择、粘贴、拖放和预览，作为原生输入；其他文件以本地附件路径提供给 CLI。每个附件最多 20 MB，每条消息最多 12 个。
- **原生过程与审批**：显示 CLI 实际提供的计划步骤、网络搜索来源、原生子任务摘要和上下文压缩/连接重试状态；未收到完成结果的历史工具保留原始状态，停止动画。MCP 输入表单按原生字段展示枚举、布尔、数字和多选，使用真实默认值并验证约束；URL 授权可打开原生链接。CLI 未提供的数据不会补造。
- **输入配置**：独立选择面板将 Agent、可搜索模型和思考等级放在三栏中；每栏内容超出时独立上下滚动，搜索框、等级标题与底部权限区域保持固定。权限和 OpenCode 原生 Agent 按 CLI 能力提供，修改自动保存、下一轮生效；“默认”跟随 CLI 设置。空闲会话可切换 Agent，保留产品历史、草稿和父子关系，并使用新的原生会话衔接此前对话。执行中仍可输入和发送，消息卡片显示在输入框上方，右侧可选择立即插队或下一轮发送；移除原发送按钮右侧的更多菜单。
- **子代理**：使用 `oint_delegate` 工具，明确传递任务、背景、文件和预期结果；结果返回父 Agent 上下文。按官方 Subagent 模式展示真实状态与结果，支持跳转子会话和停止执行。支持同 CLI、跨 CLI、多个并发子代理及嵌套委派；可以新建子会话，也可以沿用已有子会话和原生上下文。每次续接保留独立任务记录。默认异步回传，有限等待最多 45 秒。
- **执行与隔离**：每个会话串行执行，多个会话可共享目录并发工作。界面在执行中发送默认进入队列；“立即插队”优先使用原生引导，不支持或带附件时等待当前执行和后代确认停止再发送，并保留本会话其他排队消息。“下一轮发送”将所选消息排到下一轮，不中断当前输出；直接点击停止会清空队列。工具协议仍支持 auto/queue/steer/restart 和新上下文。`workspace: "worktree"` 从 Git HEAD 创建独立目录，不包含父目录未提交的修改；停止或删除会话不删除 worktree，也不自动合并。共享目录应分工修改不同文件。
- **权限**：子代理继承创建时的权限上限，显式升级被拒绝；plan/read-only 可以创建受限子代理。跨 CLI 使用目标后端的受限模式，Pi 委派扩展实现逐工具确认或只读工具限制，OpenCode 使用本次进程的权限规则。原生配置、插件和沙箱能力仍有差异，这不等于统一的操作系统沙箱。
- **会话状态与右侧栏**：左侧项目栏只显示主会话。右上角状态浮层显示项目、工作区、会话状态和相关子代理；距右缘与上方按钮均为 12px，右栏打开时靠其分隔线对齐。右栏分隔线贯穿全高，可拖动调宽并记住宽度。初始菜单与顶部加号可选择文件或子代理；标签左侧图标在悬停/聚焦时变为关闭按钮。详情标签最多显示 4 个字符，标题最多 10 个，完整名称保留提示；详情返回按钮关闭当前详情并回到列表，头像和右下角状态点位于标题右侧。文件视图浏览会话实际目录，支持文本/图片预览和刷新，顶部省去目录路径。子代理列表按执行中/历史分组，多标签保留草稿、滚动和文件位置。Oint 子会话有输入框，CLI 原生子代理按实际事件只读展示。关闭详情不停止任务；停止父会话会级联停止后代。
- **工具图片**：读取或查看图片的工具单独显示缩略图，可点击进入全窗口查看器，支持缩放、拖动、适应窗口、下载和 Escape 返回。适配 `view_image`、`read_image`、`Read` 等原生记录，保留原始输入输出入口；子代理图片按所属会话目录加载。滚动条隐藏背景轨道，滑块随深浅主题调整。
- **设置**：主题、语言、默认模型、权限模式及 Antigravity 启动方式选择后立即保存，通过全局 shadcn/ui Sonner Toast 显示保存进度、成功或失败；可执行文件路径编辑后点击“保存并检测”。Codex 的“请求批准 / 帮我批准 / 完全访问”均通过原生访问档位、批准策略和批准方的完整组合实现；Claude Code 中对应行为使用相同文案，并保留“接受编辑 / 计划 / 不询问”。按 CLI、策略和模型能力隐藏不可用模式，切换至不支持自动批准的 Claude 模型时同步回到“请求批准”。自定义 Codex 档位保留原名；“默认”继续跟随 CLI。Pi 没有内建权限模式，输入区、设置和新建会话均隐藏权限控件。
- **统一控件**：通用界面采用 shadcn/ui Base UI 组件。模型和项目支持搜索，输入区的思考等级使用面板内单选，权限使用 Select；菜单、弹窗、设置页签、审批选项及折叠内容统一支持键盘操作，沿用黑白灰深浅主题。
- **项目管理**：点击侧栏顶部的文件夹加号，先打开添加项目弹窗：上方左侧选择图标、右侧填写名称，下方选择目录。名称默认取文件夹名，也可自行命名；点击“添加项目”后才保存并进入新建会话选择，取消不创建项目。项目更多菜单中的“编辑项目”使用同一弹窗修改名称和图标，保留目录、会话与当前草稿。图标默认是文件夹，也可选取本地 PNG/JPEG 图片或恢复默认；图片源文件最多 10 MB，保存为最大 128×128px、128 KiB 的 PNG 缩略图。
- **项目侧栏**：顶部从左到右为收起侧栏、软件名、搜索与添加项目。默认文件夹图标随展开/收起切换，自定义图片保持不变；图标、名称和名称后的空白共用展开按钮，右侧 Square Pen 用于新建会话。项目图标与顶部收起按钮居中对齐，会话和子会话逐级缩进，整行背景随层级缩进并保持右缘一致。项目操作按钮在悬停、键盘聚焦或菜单打开时显示，触屏始终可见。取消添加、编辑或新建不会离开当前会话。启动时恢复上次有效会话；原会话不存在时，优先打开原项目最近的会话，再回退到其他项目最近的会话。已有项目但没有会话时主区域留空，通过项目旁的按钮新建。侧栏继续使用 Animate UI 官方 Sidebar primitive 的 Provider、Gap 和 Container，以 200ms 同步过渡移动占位与固定面板；文件夹与会话折叠使用官方 Base UI Collapsible primitive 的 Panel，以 160ms 高度、透明度、模糊和边缘遮罩过渡展开收起。项目、会话行与会话历史独立缓存，支持快速反向切换并遵循系统减少动态效果设置。两栏之间可拖动调宽并记住宽度，双击恢复默认，也支持方向键调整。会话以 CLI 品牌图标开头，运行期间行尾持续显示加载图标；悬停、键盘聚焦或打开菜单时切换为“更多”，提供重命名和删除操作。名称同步 CLI 实际提供的会话标题，手动重命名优先；CLI 没有提供标题时保留首条消息摘要，不额外调用模型生成名称。
- **关于**：设置内展示 Oint Logo、软件名、当前版本、开源仓库与作者 GitHub；版本读取项目元数据，链接通过系统浏览器打开。
- **关闭与恢复**：关闭窗口进入托盘，任务继续运行。托盘明确退出会在有任务时确认并停止受管进程。异常中断后手动发送消息继续，不自动重跑。

新数据保存在 `~/.oint/cli-workbench/workbench-v2.json`，使用新的会话、轮次、任务和投递结构。此次开发阶段重写不读取或迁移 `workbench-v1.json`；旧文件保留。可通过绝对路径环境变量 `OINT_HOME` 更换其父目录。只恢复从 Oint 创建的原生会话。0.1 的数据库与凭据不会被读取、迁移或删除。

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
npm run probe:workbench -- --backend antigravity
npm run probe:workbench -- --backend opencode
npm run probe:workbench
npm run probe:workbench -- --delegation claude:codex
npm run probe:workbench -- --delegation
```

默认测试使用协议夹具和真实本地进程，不调用模型。若只验证本机五种协议初始化（Antigravity 仅握手，不要求登录；OpenCode 还读取原生选项）：

```powershell
$env:OINT_NATIVE_SMOKE = "1"
npx vitest run src/main/workbench/adapters/native-smoke.test.ts
```

仅检查 OpenCode 原生选项和已配置空会话的跨进程恢复，不发送模型任务：

```powershell
$env:OINT_OPENCODE_SMOKE = "1"
npx vitest run src/main/workbench/adapters/native-smoke.test.ts -t "installed OpenCode"
```

只验证 Magpie 配置读取、API Key 认证及完整 ACP 选项查询，不发送模型任务：

```powershell
$env:OINT_MAGPIE_SMOKE = "1"
npx vitest run src/main/workbench/adapters/native-smoke.test.ts -t "reads Magpie configuration"
```

具体通过项、运行条件与限制见 [验证记录](docs/verification.md)。

## 架构

```mermaid
flowchart LR
  UI[React 统一对话界面] <--> IPC[白名单 IPC]
  IPC <--> Host[会话队列 / 子任务 / 结果投递 / 持久化]
  Host <--> Claude[Claude Agent SDK]
  Host <--> Codex[Codex App Server]
  Host <--> Pi[Pi RPC]
  Host <--> Antigravity[Antigravity ACP]
  Host <--> OpenCode[OpenCode ACP]
  Claude --> Process[Windows 受管进程]
  Codex --> Process
  Pi --> Process
  Antigravity --> Process
  OpenCode --> Process
```

- `src/shared/workbench.ts`：产品数据与 IPC 契约。
- `src/main/workbench/host.ts`：会话、审批、派遣、取消和异常恢复。
- `src/main/workbench/adapters/`：五个后端的原生协议及 Windows Job Object 进程管理。
- `src/renderer/workbench/`：项目侧栏、聊天、子代理和设置。
- `src/renderer/components/ui/`：shadcn/ui `base-nova` 官方源组件，包括 AI Elements 模式使用的消息、滚动、Trace、输入与附件；`components.json` 配置安装路径和主题。
- `src/renderer/components/markdown.tsx`、`src/renderer/hooks/use-highlighted-code.ts`、`src/renderer/lib/highlighter.tsx`：官方 Streamdown Markdown 示例与 Shiki 高亮；`ui-locale.tsx` 提供中英翻译，`shadcn-styles.css` 保存官方全局样式工具。

Antigravity 和 OpenCode 使用 CLI 官方提供的 ACP 接口；各后端适配器封装在同一宿主契约后，可以继续增加后端。旧内置 Pi durable、Chord、codemode、插件系统和浏览器自动化已移除。

目前聚焦统一对话、工具、审批、输入配置与本地子代理编排。执行中追加指令已接入 Codex/Pi 的原生引导，其余后端使用持久消息队列。原生终端中的斜杠命令、分支/回滚、Antigravity ACP elicitation 表单和 Pi 完整扩展 UI 尚未接入；各后端的接口覆盖及边界见架构说明。

代码职责和 T3 Code、Orca、Herdr 设计参考见 [架构说明](docs/architecture.md)，术语见 [GLOSSARY](GLOSSARY.md)。历史功能与重构过程见 Git 历史和 [更新日志](CHANGELOG.md)。

## 子代理编排协议

五种 CLI 均通过 `oint_delegate` 使用同一协议。工具描述会告诉模型可用动作；用户可以直接要求“同时启动两个 Codex 分别检查后端和界面，然后汇总”，或“继续刚才的审查子会话”。调用示例：

```json
{ "action": "delegate", "backend": "codex", "task": "检查调度与取消", "mode": "async", "workspace": "shared" }
```

```json
{ "action": "send", "childSessionId": "上次返回的子会话 ID", "task": "继续补充测试", "sendMode": "queue" }
```

`list/read/status/wait/cancel/capabilities` 用于发现、查看、等待和控制本会话的子代理及其后代。`taskId` 标识一次任务，`childSessionId` 标识可多次续接的会话。`mode: "wait"` 默认等待 30 秒、最多 45 秒；超时不取消，完成后仍回传。`freshContext: true` 在保留产品历史的同时使用新的 CLI 上下文。结果接收、任务完成和进程退出分别记录；应用重启不自动重放中断任务。

实现及范围见 [编排说明](docs/orchestration.md)。参考项目的固定提交与源码依据见 [T3 Code](docs/t3code-orchestration-research.md)、[Orca](docs/orca-orchestration-research.md)、[Herdr](docs/herdr-orchestration-research.md) 调研。
