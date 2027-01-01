<div align="center">

<img src="assets/branding/oint.png" alt="Oint 标志" width="112" height="112" />

# Oint

**让不同 Agent 在同一个桌面工作台中协作**

连接本机 CLI，统一管理项目、对话、工具与子智能体。

<p>
  <img alt="Version 1.3.5" src="https://img.shields.io/badge/version-1.3.5-171717?style=flat-square" />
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
  <a href="#发布与更新">发布与更新</a> ·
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
| 对话与模型 | 展示消息、思考、工具执行及错误；从 CLI 查询真实模型、思考选项与 `/` 指令 |
| Agent CLI | 接入 Claude Code、Codex、Pi、Antigravity、OpenCode 和 Oh My Pi 的原生或 ACP 协议 |
| 工具与审批 | 关联真实工具调用、权限请求、表单输入和处理结果 |
| 全局技能 | 默认内置 `grilling` 与 `domain-modeling`；通过 `/` 指定或由 Agent 按需读取，AgentCLI 可用 `oint_skills` 创建和管理用户技能 |
| 图片与画板 | 全屏预览、复制图片；空白画板和原图标注，导出 PNG 为新附件 |
| 子智能体与团队 | 展示 CLI 子会话、委派、团队任务与成员消息 |
| 网络搜索 | 内置 `oint_search`，自研搜索包支持 Bing、百度、搜狗、360 免费来源及 AnySearch、Tavily API 来源 |
| 网页内容 | 内置 `oint_fetch`，以纯 Rust 版 Webxtract 提取公开网页的 Markdown、纯文本和元数据 |
| 代码索引 | 内置 `oint_code_index`，基于 SQLite FTS5 与 Tree-sitter AST 为项目提供本地符号检索、大纲、调用图与影响分析 |
| 文件与 Git | 浏览项目文件、查看 Git 状态与差异（支持并排/统一视图与变更块跳转） |
| Windows 工作台 | 原生可调整面板、主题、PTY 终端；设置、技能详情与工具详情使用独立窗口及统一自绘标题栏 |

具体 CLI 能力受各 CLI 的当前协议、安装版本和本机认证状态限制。桌面端更新由 NSH 从 GitHub Releases 检查和安装；发布包通过 `v<major>.<minor>.<patch>` tag 构建并发布。普通用户始终检查稳定版。

内置网络搜索与网页读取由 Oint 的 `oint-search` 包实现。默认启用 Bing、百度、搜狗、360 搜索四个免费来源；设置中还可配置 AnySearch、Tavily 等需自行提供 Key 的来源，API 来源默认关闭，并且必须先配置 Key 再手动启用。Key 存入 Windows 凭据管理器，不进入普通偏好设置；具体费用、免费额度、限流和服务条款由上游决定。可在 **设置 → 内置工具** 点击搜索卡片，在详情的**配置**页管理来源、选择语言及 5–20 秒超时。搜索返回最多 10 条标题、摘要、链接及来源。

**网页内容读取**：`oint_fetch` 使用内置的纯 Rust 版 [Webxtract](https://github.com/taehnkim/webxtract) 提取 HTML 正文，无需 Node.js。默认返回 Markdown，可用 `format: "text"` 获取纯文本，或用 `frontmatter: true` 为 Markdown 添加 YAML 元数据。原始纯文本与 Markdown 响应直接读取。仅允许公网 HTTP(S)，最多跟随 5 次重定向，每次都重新校验地址，拒绝本地、内网、保留 IP 和带凭据的 URL。响应上限为 5 MiB，超时和正文长度可在设置中调整。读取时不使用 HTTP 代理；代理网络用户需要 VPN TUN/全局模式。

### 会话模式与内置工具

Oint 提供**默认**和**持续**两种会话模式。两者共享 `oint_tools`，按需查看各组工具参数。新连接按工具设置和会话条件发布工具，有可用工具组时才发布 `oint_tools`。持续模式额外提供 `oint_clock`，用于查看时间与剩余预算。

两种模式都可调用默认启用的 `oint_sleep`。`seconds` 指定等待时长，单次为 1 至 3600 秒，也可用 `reason` 记录等待原因。停止或取消当前轮次会中断等待。对排队消息选择「立即发送」会先停止当前轮次。已有 Codex 会话在重新连接后可通过本机 MCP 使用等待工具，并保留原生对话历史。

`oint_tools` 支持七组能力：`code`（项目索引）、`web`（搜索与网页读取）、`skills`（全局技能）、`delegate`（委派）、`swarm`（蜂群与共享消息板）、`kanban`（项目看板）和 `progress`（会话待办）。例如，以下每行都是一次独立调用的参数：

```jsonl
{"op":"list"}
{"op":"describe","group":"swarm"}
{"op":"describe","group":"skills"}
{"op":"describe","tool":"oint_code_index","action":"explore"}
{"op":"call","tool":"oint_code_index","input":{"action":"explore","query":"session lifecycle"}}
{"op":"call","tool":"oint_skills","input":{"action":"list"}}
{"op":"call","tool":"oint_todo","input":{"action":"write","items":[{"id":"inspect","content":"检查实现","status":"in_progress"}]}}
```

已知参数时可直接 `call`，无参数时也要传 `"input":{}`。实际调用受工具设置、工作区、会话角色和审批策略约束。项目看板会话可以调用 `oint_kanban` 管理本项目的卡片与状态列。普通侧边会话可以按需读取主会话上下文。项目索引绑定到登记的项目目录。

两种模式共用同一份 `oint_todo`。`write` 用 `items` 替换清单（最多 128 项，建议保留原有 ID），`read` 读取进度，`clear` 只清待办。持续模式开启待办和自动检查点时，写入会同步保存恢复快照；可同次传入 `checkpoint` 的 `goal`、`status`、`notes`，也可只更新这些字段。`clear_checkpoint` 只清恢复信息，不删除待办。上下文压缩或重连后按当前清单恢复，不从过期快照还原旧任务。

若升级时旧检查点和待办不一致，先在会话状态面板选择保留哪份清单，再更新进度。只有 Oint 尚无进度记录时，面板才回退到 CLI 原生待办；主动清空后不会重新显示旧计划。

执行中的原生会话发生可恢复的连接中断、网络超时、限流或临时服务错误时，Oint 会先尝试恢复原 Agent 会话。每轮最多自动重试 5 次，等待间隔为 1、2、4、8、16 秒；时间线逐次显示第 N/5 次及真实的等待、执行和完成状态，重试耗尽后才显示最终失败提示。点击停止可取消等待和恢复。权限、鉴权或配置错误，以及存在未决审批或宿主工具的情况不会自动重放。

### 项目看板与侧边会话

在左侧「新建会话」下点击「看板」，选择项目后即可打开该项目的唯一看板。可以创建任务、选择负责的 Agent CLI、搜索和筛选卡片，以及拖动任务调整状态和顺序。点击卡片打开右侧任务详情，在详情里访问任务会话。看板右栏还提供项目看板会话、Git 和文件，拖动分割线可以调整宽度。

进入开启自动启动的状态后，已指派的任务使用独立 Git worktree 运行。收起侧栏或切换页面后，任务仍在后台运行。

- **人工评审（默认）**：在「待评审」查看成果，确认完成时合并。若项目目录有未提交修改或目标分支未检出，任务保留成果并等待重试。
- **自动验收（Windows）**：新建任务或启动已有任务时，在「验收测试」选择 `cargo test --locked --offline` 或 `nsh test --offline`，点击「授权测试并启动任务」。工作台在任务工作区生成候选提交，独立运行所选测试。失败后将诊断交给 Agent，最多自动返工两次，仍未通过则标为阻塞。通过后将已验证的提交保存到本地 `oint/result-…` 分支，任务详情显示分支和提交。工作台不会切换、合并或推送项目分支。

仅对可信项目授权。测试会执行工作区中的代码，包括 Agent 的改动，并使用当前 Windows 账户的权限。`--offline` 限制工具下载依赖，测试代码仍可访问本机资源和网络。验收授权不会为 Agent 开启额外的 shell 权限。可以在任务详情停止验收。

从普通会话的右栏选择「侧边会话」即可开启关联对话。它独立保存历史和草稿，可读取主会话上下文。每次打开会恢复同一条关联会话。

### 技能与设置

全局技能库跨项目和会话共用，默认启用 `grilling` 和 `domain-modeling`。用户在会话中把技能内容或制作要求交给 AgentCLI，由它通过 `oint_tools` 的 `skills` 组调用 `oint_skills` 新增技能；同一工具还支持列出、读取、更新、启停和删除用户技能。每次读取都访问当前技能库，修改后会刷新已打开的设置页和 `/` 浮层。

**设置 → 技能** 按“内置”和“我的技能”展示卡片，右侧开关控制启停，点击整张卡片打开独立详情窗口。技能详情左侧显示文件目录，右侧渲染 Markdown 文档或查看配套文件；用户技能的 `SKILL.md` 可编辑并保存，内置技能保持只读。

**设置 → 内置工具** 按能力分组显示卡片，名称下方保留 `oint_skills`、`oint_swarm` 等实际调用名称。点击卡片打开独立详情窗口，直接查看提供给 Agent 的原始定义，包括说明、参数 schema 和发现路由，并可复制 JSON；搜索、网页读取与代码索引等已有配置保留在配置页。设置与详情窗口共用自绘标题栏，支持最小化、最大化/还原及关闭。

## 快速开始

### 准备工具链

- Windows 10/11 x64
- NSH CLI 0.12.0
- Rust / Cargo 1.100+ 与 Windows MSVC 工具链
- 需要连接的本机 Agent CLI，以及其官方要求的认证或 runtime

### 检查、测试与运行

在仓库根目录执行：

```powershell
cargo fmt --all -- --check
cargo test --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
nsh check
nsh test
nsh run --target windows
```

常用 NSH 0.12.0 开发辅助命令：

```powershell
# 仅运行受当前改动影响的相关测试
nsh test --changed

# 运行桌面应用并显示实时帧率 HUD，便于排查滚动与渲染性能
nsh run --target windows --fps

# 拉取并固化离线依赖，用于离线环境类型检查与测试
nsh vendor
nsh check --offline
nsh test --offline
```

图片画板需要 Windows 原生渲染器验证，普通无头测试不会将“不支持 PNG 导出”计为成功。原生用例放在默认测试发现排除的 `tests/.native/` 中，需显式指定文件运行。回归会解码并断言导出图片的像素，截图保存为 `.nsh/test/image-native-*.png`。NSH 测试使用隔离剪贴板，不读写系统图片剪贴板；真实复制、粘贴需另外运行下方夹具并通过附加模式验证：

```powershell
nsh test tests/.native/drawing-board.test.ts --target windows --headless

# 在一个终端启动真实系统剪贴板夹具；另一个终端用 nsh test --attach=8800 操作
nsh run tests/drawing-board-host.tsx --target windows --headless --port 8800
```

创建 Windows 打包并在新目录运行：

```powershell
nsh package --target windows --out .nsh/out/manual-acceptance --run
```

新工程使用应用标识 `com.qgming.oint`，状态写入 NSH 独立管理的数据目录。

## 架构

```text
App.tsx + src/                    NSH 原生 TSX 工作台
          ↓ typed native bridge
ext/oint-workbench                Rust 工作台、状态、权限与执行编排
          ├── crates/oint-core    持久化领域库、项目看板与 SQLite
          ├── crates/oint-cli     CLI 协议、进程与 Windows 生命周期
          ├── crates/oint-index   本地代码索引（SQLite FTS5 + Tree-sitter AST）
          ├── crates/oint-git     Git 状态、差异与任务 worktree 管理
          ├── crates/oint-collab  蜂群、子智能体与公告板协作领域逻辑
          └── crates/oint-search  内置网络搜索与网页正文提取
                    ↓ argv + stdio / ACP
          本机 Agent CLI 进程
```

第三方 CLI 自身需要 Node 或其他 runtime 时，仍按其官方方式安装和运行。

## 数据与恢复

新版使用应用标识 `com.qgming.oint` 对应的 NSH 数据目录及当前 schema（版本 7；打开 schema 6 数据库时自动幂等补齐 `project_board_tasks.verification` 列并保留全部既有数据，未知更高版本或不受支持的 schema 会拒绝打开且不修改原文件）。开发或隔离测试时可以设置绝对路径环境变量 `OINT_NSH_DATA_HOME` 覆盖工作台数据根目录（例如设为当前检出的 `.nsh/dev-data` 绝对路径后执行 `nsh dev --target windows --auto-reload`）。项目、会话和 CLI 原生上下文按各自协议恢复；中断的工作不会被静默重发，过期审批必须重新确认。未知 schema、损坏数据库及写入失败会明确报错并保留诊断，不静默清空数据。

语言、主题、面板、工作区标签和模型目录快照等界面偏好由 NSH `Storage` 保存；首次使用时导入旧数据库中通过校验的界面偏好，不覆盖已有 Storage 值。内置工具开关与执行设置继续由 Rust 校验和持久化。

委派子智能体未显式指定模型或思考强度时，Oint 不把主会话模型或旧缓存值传给子 CLI，而由对应 CLI 使用自身默认配置；运行层在启动握手和当前会话配置通知后记录实际默认值。子智能体复用主会话的权限模式。CLI 原生子智能体交互仍受其协议支持范围限制：Oint 不把子智能体审批请求转交主会话审批，避免使用错误会话上下文授权；不支持独立回复路由的原生 child 请求会被隔离/拒绝或显示为等待，不能视为已由主会话批准。

关于页面显示应用版本、作者和开源地址；打包应用每次启动时使用 NSH 在后台检查一次 GitHub Releases，设置页面复用检查结果，不因打开页面重复检查。发现更新时可查看 Markdown 更新日志，并下载、验证和安装更新。

## 发布与更新

### 自动检查

`.github/workflows/ci.yml` 会在 Pull Request 更新或手动触发时运行 Rust 格式检查、严格 Clippy 检查、发布脚本回归、NSH 类型检查、Rust 测试与 NSH UI/集成测试。流水线固定使用 Rust 1.100.0 与 NSH 0.12.0，并缓存 Cargo 依赖及 Rust/NSH 原生构建产物；同一分支或 PR 的新提交会取消旧校验，生成的 NSH JUnit 报告保留 7 天，即使测试失败也会上传。本地提交不会触发远程工作流，也不会因此启动本机检查。

### 推送 Tag 自动发布

将要发布的代码提交并推送到 GitHub 后，推送一个新的 SemVer Tag：

```powershell
git tag -a v1.3.5 -m "Oint 1.3.5"
git push origin v1.3.5
```

`.github/workflows/release.yml` 在 Windows runner 上固定使用 Rust 1.100.0 与 NSH 0.12.0，通过发布准备与打包脚本回归后构建 Windows x64 应用并创建 GitHub Release；完整 Rust 与 NSH 检查由发布前验证和独立 CI 负责：

- 普通分支提交与 PR 不生成安装包；只有新的 `v*` Tag 触发发布。发布不因后续分支提交而取消，复用原生构建缓存，并保留测试报告及 Windows 包作为 Actions 产物。
- 应用版本取自 Tag（移除 `v` 和 `+` 后的构建元数据），构建号取自 GitHub Actions run number；如 `v0.1.4+build.2` 仍打包应用版本 `0.1.4`。只修改本次构建的 `nsh.json`，不会自动提交或改动仓库版本；已有 Tag 不覆盖。
- Release 正文优先使用 `changelogs/<版本号>.md`，未提供时使用 GitHub 自动生成的说明，并附上提交记录；相同说明也写入更新清单，在关于页展示。
- Release Assets 包含带版本号的 Windows x64 ZIP、签名更新清单与差分 `.patch`；如 NSH 生成了 Windows 安装程序，也一并上传。ZIP 包含可运行的 `Oint.exe` 及所需资源，解压到可写目录后运行。
- Release 清单固定指向本次 Tag 的 ZIP 并验证 SHA-256、大小、版本及签名。仓库 Actions 必须设置 `NSH_UPDATE_KEY` 密钥，内容为 `.nsh/keys/release.secret` 的 base64 文本；对应公钥已配置在 `nsh.json`，私钥只存入 GitHub Actions Secrets，不能提交。
- 发布时下载最近三个不同版本的稳定版 ZIP，逐个传入 `nsh update-manifest --previous` 生成由 SHA-256 校验保护的增量补丁，并验证各基线补丁的版本、大小、哈希和下载地址；同时仍提供完整 ZIP 作为回退。没有稳定版基线时只提供完整包，不需要测试版基线或额外的测试版更新清单。
- 应用只检查最新稳定版，不提供测试版检查开关；每次发布使用新 Tag，已有版本 Release 不会被静默覆盖。

Release 发布使用 GitHub 自带的 `GITHUB_TOKEN`，需要启用 Actions 并允许 `contents: write`，不需要额外的发布 Token。更新签名私钥需另存为仓库 Secret `NSH_UPDATE_KEY`。版本准备和打包校验分别位于 `scripts/release/prepare.ps1` 与 `scripts/release/package.ps1`。

### 在应用中更新

打包应用每次启动时在后台使用 NSH updater 从 `qgming/oint` 的最新稳定 GitHub Release 读取 `latest.json`；发现更新后，左侧侧边栏底部“设置”一栏的最右侧显示新版本按钮，点击即可下载。打开 **设置 → 关于** 不会再次自动检查，可在此手动重新检查、点击版本号查看 Markdown Release 日志、查看下载进度或取消下载；下载中按钮的图标统一位于文字左侧。不能自动安装的位置会打开对应下载入口。

NSH updater 根据当前安装版本与清单中的可用基线选择增量补丁；基线不匹配、文件校验不兼容或无可用补丁时回退到完整 ZIP，进度以实际下载包的大小为准。下载验证成功后安排退出时安装，也可点击重启安装；仍有运行任务或待处理交互时不允许重启，重启前会先关闭工作台进程与终端。

`nsh run` 和无界面的开发测试不执行自动更新，关于页会提示前往 GitHub Releases 查看，而不会误报已是最新版本。首个 Release 尚未发布、网络不可达或下载失败时显示错误并支持重新检查。更新检查会请求 GitHub Release 的 `latest.json` 和签名文件，下载可能重定向到 Release CDN；如果浏览器能打开 GitHub 但应用仍超时，请确认 VPN 的 TUN/全局模式覆盖 Oint 流量，或在启动 Oint 前设置 `HTTPS_PROXY`、`ALL_PROXY`（也可设置 `HTTP_PROXY`）。当前 NSH updater 未启用 Windows 系统代理/PAC 自动读取，单独配置浏览器或系统代理未必会传给 Oint。

## 开发与验证

- 所有新版代码、配置、资源、依赖锁与测试都位于本仓库根目录。
- 修改前先确认对应范围和测试；报告实际运行过的命令，不把历史记录说成当前验证结果。
- 回归覆盖协议、领域存储、工作台视图与协作行为；真实 CLI、UI 细节和打包窗口需要在本机验证。

### 项目与会话展示

- 项目编辑按头像、显示名称纵向排列，不修改项目目录；默认头像使用两位大写英文字母或数字和稳定配色，中文取拼音首字母，多词英文取单词首字母，单词取前两位。单字符重复补齐，无可用字符时显示 `OI`；内置图像与外部图片统一使用圆角裁切。外部图片由系统选择器压缩后按内容哈希持久保存。
- 会话正文保留实际输出顺序，不将较早正文重复移到活动提示下方；错误工具默认收起，活动提示随思考、搜索、文件编辑、命令执行和权限等待切换。
- 项目与会话使用全局统一的更多菜单，右键与悬停后出现的更多按钮打开相同菜单；侧边栏不再显示“更多会话 / 查看归档”底部行，归档会话仍可在设置的归档页查看和恢复。
- 后台会话完成、等待交互或异常终止时，在原加载图标的位置分别显示绿色、黄橙色或红色临时状态点，加载图标与状态点不会同时显示；点击查看会话后消除提醒。全局状态点共用颜色体系，子智能体运行中为蓝色、完成为绿色，子智能体状态不因查看而消除。

### CLI `/` 指令

- 在消息框开头输入 `/`，打开 Oint 技能与当前会话 CLI 的指令浮层；支持名称和说明筛选、↑/↓ 选择、Tab/Enter 填入、Esc 关闭，并在中文等组合输入期间暂时隐藏。普通正文和文件路径不会触发。
- 已启用的 Oint 内置技能置顶，之后依次为用户技能、`/swarm` 和 CLI 原生指令。发送 `/grilling 任务` 或 `/domain-modeling 任务` 时，Oint 加载相应技能正文；平常会话提供技能名称与简介，由 Agent 按任务通过 `oint_skills` 读取正文和需要的配套文件。
- 点击指令只填入草稿，不自动发送；“立即执行”明确发送到当前 CLI 的真实会话执行路径。需要参数的指令先填入，运行中的会话可以将指令排队，不能从浮层中直接打断当前回复。
- Claude 从初始化与 `commands_changed` 读取目录；Pi 使用 `get_commands`；OpenCode/Antigravity 使用 ACP `available_commands_update`。仅显示协议真实公布的可执行内容，不虚构终端专用指令。
- Codex 从 `skills/list` 读取技能，在浮层中显示 `/技能名`，实际填入 CLI 原生的 `$技能名`；不将 Codex 终端专用 `/` 命令作为 app-server 指令执行。Magpie 未提供可枚举的指令目录时明确提示限制。
- 模型和指令共享原生 CLI 探测与缓存，同来源请求复用进行中的读取，最多同时探测两个 CLI；缓存按项目、模型、CLI 配置和可执行文件身份隔离。活跃会话优先使用其已公布的目录，动态更新只通知目录，不写入会话正文。
- 模型目录的 TTL 与失效判断由 Rust 统一负责，TS 保留即时展示快照和并发请求去重；返回旧来源仍会询问 Rust，刷新失败不清除已有快照。
- 提供手动刷新与失败重试；切换 CLI 或项目后，旧目录不会覆盖新的来源，缓存及等待队列均限制容量。

### 性能回归

- 主会话、Agent/原生转录、Git、导航、搜索与看板列表直接把普通数组交给 NSH 原生 `<List>`，由内核按稳定 key 做差分并复用可见 cell；应用状态按业务 ID 保存，未知或可变消息输入保留安全回退。
- 未变化的消息、协作行与工作区记录保留对象身份；工具展示使用随消息释放的缓存，输入、正文或状态变化时重新计算。
- 邮箱轮次、原生委派与 Agent 父子关系通过索引查询，避免逐封邮件或逐层代理重复扫描；Git 衍生数据使用 `computed`。
- 外部 CLI 合并相邻同源文本与同一工具的增量输出，不跨生命周期或权限边界合并；每连接按时间及帧数限制处理预算，命令按批处理，空闲轮询降频，工作区变更在 16 ms 窗口内合并刷新。
- 协作状态通过生成的类型化桥接对象传递，不再往返解析 JSON 字符串；会话级变化标记避免无关后台会话触发当前时间线重载，同时保留全局状态与后台提醒更新。
- 图片通过原生 Blob 传递，不使用 Base64 JSON；对象 URL 缓存有容量上限并按使用者计数释放，组件卸载、图片替换和过期请求结束后回收闲置资源，不撤销仍在显示的图片。
- 工作台错误边界提供明确的错误与恢复入口；退出先持久化活动任务的中断状态，再在有限等待时间内关闭运行层、Windows Job 与 PTY 终端。
- `nsh test` 覆盖一万行原生列表的局部读取和更新、四千条消息与八百封邮件、深层/循环代理关系以及协作行缓存失效等回归。
- 性能收益需在相同运行环境和样本下测量；单一热点的加速倍数不代表整个应用，真实 CLI、磁盘、网络及图形渲染仍需独立采样。
- `cargo test --locked --release -p oint-core --test project_board bench_board_reads -- --ignored --nocapture` 在相同数据上对照整板查找与按 ID 查询，先核对调度字段，再取预热后 21 次读取的中位数。`./scripts/bench/collect.ps1` 统计工作区源码行数，可用 `-Revision <提交>` 对照历史版本，或用 `-LogPath <日志路径>` 汇总性能日志。
- 可设置 `OINT_PROFILE_GIT=1` 在标准错误输出中记录 Git 操作类别、参数数量、耗时和退出状态。`OINT_PROFILE_ACTOR=1` 记录 Workbench 的慢速调度。

## 许可

本项目使用 [MIT License](LICENSE)。第三方素材授权见 `assets/icons/` 中的许可文件。默认头像的汉字首字母查表数据衍生自 [pinyin-data](https://github.com/mozillazg/pinyin-data)，使用每个汉字的首选读音，不进行词组级多音字消歧；固定数据版本与 MIT 许可随数据一同保留，完整授权见 `assets/licenses/pinyin-data.txt`。
