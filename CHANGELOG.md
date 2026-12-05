# 更新日志

本文件记录 Oint 的重要变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added

- 新增 Antigravity CLI 后端，通过 `agy acp` 官方协议接入，最低支持 1.5.24 稳定版。支持原生模型和每模型思考强度、流式消息、工具与 diff、图片、审批、取消、原生会话恢复和跨 CLI 一层派遣；复用选项缓存与旧会话配置，升级自动补充新后端设置并保留既有记录。
- Antigravity 设置新增“直接启动 / 通过 Magpie”开关和可选 Magpie 路径。通过 `magpie agy env` 读取网关与原生启动参数，以 ACP API Key 认证连接；凭据仅用于进程环境，模式分别缓存模型列表，保留旧会话配置。可选模型仍以 ACP 实际返回值为准。

### Changed

- 设置保存提示统一使用全局 shadcn/ui Sonner Toast，展示保存进度、成功或失败，移除设置窗口底部提示条；简化 Magpie 启动说明。
- 项目侧栏移除文件夹及会话类型图标，会话直接以 CLI 品牌图标开头；重命名和删除移到会话行内右侧悬停菜单，移除聊天顶部的会话菜单与状态标签。项目名称与“新建会话”使用相同字号字重，收起项目标题节距缩至 32px，会话行高缩至 30px、行间距 2px。
- 会话名称读取 Claude Code 的原生自定义/AI 标题、Codex 的 thread name 与 Pi 的 session name；启动和重新检测时只读刷新已知会话，执行中同步原生名称事件。手动重命名优先，CLI 无标题时保留已有摘要，不额外调用模型生成标题。
- 对话迁移到 shadcn/ui AI Elements 官方模式，以 Message Scroller、Message、Bubble、Trace、Code Block 和 Attachment 组合界面；官方组件只调整导入路径、图标映射和中英翻译，保留官方 DOM、样式、动画与公开 API。
- 思考、工具、连续工具组与最终过程使用官方 Trace 模式；单个工具直接显示，仅连续两个及以上工具成组。CLI 事件、真实状态和最终回答边界在工作台适配层映射，不写入官方组件。
- 输入区采用官方 Prompt Input 的 Input Group、Attachment 和操作按钮组合，接入权限、模型、思考强度与发送/停止；移除底部两侧说明与上下文控件，保留多行输入、文件选择、粘贴和拖放。
- 流式 Markdown 使用官方 Code Block 示例推荐的 Streamdown，代码通过官方高亮 hook 与 Shiki 渲染；全局滚动渐隐、滚动条和 shimmer 使用 shadcn 官方 `tailwind.css` 源码。
- Codex 权限采用“请求批准 / 帮我批准 / 完全访问”，实际联动原生访问档位、批准策略和批准方；按策略与功能能力过滤。Claude 对应行为统一文案，保留其他独立模式，归一 manual 别名，并按原生模型自动批准能力过滤和处理切换。
- 执行中正文、思考、单个工具和连续工具组分别正常显示；明确的 final_answer 到来或无阶段标记的回合成功完成后，此前内容统一默认折叠，最终正文留在外部。展开外层后中途正文直接显示，思考、工具组和详情仍默认收起。
- Claude/Pi 保留助手消息 sourceId，以原生消息边界区分中途正文与最终回答。宿主持久化真实 completedAt，过程标题显示“用时1分23秒”并支持小时和天；旧记录缺少完成时间时不补造耗时。
- 原生工具展示增加计划/Todo 步骤、真实网络搜索来源与 Claude 任务进度/摘要；压缩上下文、连接重试和模型请求显示对应原生状态。
- MCP 输入审批支持真实布尔、数字、整数、枚举及多选数组，按原生默认值、必填与范围校验；不支持的约束明确提示，URL 授权保留原始说明与访问链接。
- 工具详情按官方 Terminal、Plan、Subagent 和 Sources 模式组合 Trace、Code Block 和 Badge；代码 diff 使用 Code Block 增删行，图片使用 Attachment 与 Dialog。跨 CLI 子代理保留真实状态、结果、跳转、停止与原始输入输出入口。
- 权限列表隐藏已失效选项；Pi 等没有原生权限模式的 CLI 隐藏权限控件，不支持思考档位的模型隐藏思考控件。
- 通用控件统一采用 shadcn/ui `base-nova` / Base UI：模型与项目可搜索，权限与思考强度使用 Select；菜单、弹窗、页签、主题语言切换、审批选项、折叠内容和提示统一适配黑白灰深浅主题及键盘交互。
- 输入区直接选择当前 CLI 的模型、模型支持的思考强度及权限，自动保存并在下一轮生效；恢复会话时选择“默认”会重新应用 CLI 当前配置。

### Removed

- assistant-ui 运行时、包依赖、registry 源组件与专用样式；统一使用 shadcn/ui 官方 AI Elements 模式和本地 CLI 数据。

### Fixed

- 修复新建会话、进入设置及打开旧会话时重复启动 CLI 读取模型和权限；启动后后台预加载当前项目，按 CLI 路径和项目共享本次运行缓存，重新检测时刷新，失败保留可用列表，旧会话保留已保存配置。
- 修复原生标题刷新期间的手动改名、删除及并发刷新被迟到结果覆盖；标题元数据刷新不改变会话排序或完成时间。
- 修复切换 Claude 模型后，权限列表的内部回退覆盖“请求批准”的问题；保留键盘输入匹配和明确恢复 CLI 默认值。
- 修复新对话首次回复、尾部通知和纯空白流式片段下“思考中”重复或消失；统一当前轮次的状态归属，历史停止/失败不重复播报。
- 用户停止不再被统一显示为工具失败；未收到原生完成结果的工具保持中性，不显示成功，不在历史或暂停过程内继续闪动，也不提前读取尚未完成的本地图片。
- 保留 Claude Code 和 Pi 工具结果中的内联图片，以及 Pi 编辑工具的原生 diff，避免只提取文字导致展示信息丢失。
- 发送失败或图片导入在切换会话后才完成时，恢复到原会话草稿并保留新输入的文字。

## [0.2.0] - 2026-12-04

### Changed

- 重建为 Windows 本机 CLI 工作台，通过 Claude Agent SDK、Codex App Server 和 Pi RPC 使用已安装的 CLI；模型、登录与原生工具配置由 CLI 管理。
- 新增项目、会话、流式消息、工具和审批、文件及图片附件、Git 改动、浅色/深色主题与中英文界面。
- 支持三种后端互相派遣一层子代理、续用子会话、结果回传与级联停止。同一目录按序执行；Windows Job Object 管理当前应用启动的 CLI 及后代。
- 关窗进入托盘；明确退出时停止任务；异常恢复标记为已中断，等待手动继续。
- 使用新的 `~/.oint/cli-workbench` 数据目录，不导入旧会话，保留用户原有文件。

### Removed

- 内置 Pi durable / Chord / codemode 运行时、旧插件宿主、浏览器自动化、内置工具/技能资源和用量统计。
- macOS/Linux 打包目标，本次交付范围为 Windows。

## [0.1.0] - 2026-11-02

首个公开版本。项目从 PolarAgent 重构并重命名为 **Oint**，基于 Pi 1.2.0 原生生态重新实现。

### Added

- **桌面 Agent 工作台**：Electron 44 + React 19 + assistant-ui，主进程独占 Agent 运行时，渲染进程零特权。
- **Pi 1.2.0 原生生态**：精确固定 pi-ai / pi-durable / pi-mcp / Chord / pi-codemode，包含 `tool_search` 延迟工具网关与 QuickJS `codemode` 沙箱。
- **原生工具集**：`bash` / `read` / `write` / `edit` / `grep` / `glob` / `todo` / `read_image`，以及只读免审批的 `web_search` / `web_fetch`。
- **内置浏览器**：右侧 `<webview>` 面板与九个 `browser_*` 工具，支持导航、页面读取、真实点击与输入、截图、控制台和网络记录。
- **技能与魔法提示**：SKILL.md 四层来源、14 条内置工作流提示、项目级 `.oint/` 覆盖、zip 导入与中英双语设置面板。
- **MCP 系统预设**：34 个零配置远端服务默认开启；每个 server 聚合为单个延迟工具，`mcp_tools` 按需读取完整 schema。
- **子智能体**：七个内置预设、自定义定义、并发与重复调用保护、报告自动投递、重启后进度恢复。
- **会话能力**：SQLite 持久化、项目分组、置顶 / 归档、任意消息分支、分页历史、Ctrl+K 全局搜索与 Ctrl+F 会话内查找。
- **权限与安全**：默认权限 / 帮我审批 / 完全访问三档模式、审批卡与「始终允许」规则、路径守卫、命令黑名单、`safeStorage` 凭据加密。
- **数据统计**：用量总览、年度热力图、日期趋势与模型用量，压缩、失败和工具支出均计入账本。
- **chord 1.2 插件系统**：宿主运行时、源码直载、utilityProcess 隔离、插件权限表与内置 `toolkit` 示例。
- **工程化**：GitHub Actions CI 与跨平台打包、完整 Vitest 测试、Biome lint/format、打包探针与端到端冒烟脚本。

### Changed

- 项目名称、包名、应用 ID、数据目录、仓库地址与文档全面迁移到 **Oint** / `oint`。
- 会话与配置改用 Pi 原生文档与 SQLite 存储，移除旧版 JSON / 兼容层。
- 版本号重置为 `0.1.0`，开始新的发布线。

### Fixed

- **打包后 codemode 不可用**：`@earendil-works/pi-codemode` 改为直接依赖并 externalize；worker 随包解到 `app.asar.unpacked`，运行时显式指定 `workerUrl`（worker_threads 无法从 asar 加载入口）。
- **Linux 下的路径授权规则**：`write` / `edit` 在 POSIX 上也能识别 `D:\...` 这类 Windows 绝对路径，不再把盘符下的首段（如 `dev`）误当作「始终允许」范围。
- **插件热重载漏更新**：源码签名现在覆盖插件目录内所有文件（含入口 import 的 helper），不再只哈希入口文件。
- **插件退出被硬杀**：父进程先关链路并留 1.5s 收尾窗口，worker 同时处理 SIGTERM / SIGINT，避免 durable 写入被截断。
- **上下文工具估算重复计数**：内置扩展不再重复追加，刷新路径改用实际选中的工具表。
- **压缩失败时间戳**：未解决的压缩失败不再沿用上一次成功压缩的时间，优先使用失败任务的记录时间。
- **历史工具耗时缺失**：`durationMs` 经 `providerMetadata` 透出，作为 live run 起止缺失时的回退。
- **插件控制监听泄漏**：`waitReady` 结束时退订 control 监听；`toIpcChannel` 的 `connected` 保持实时 getter。
- **toolkit 原型链查找**：工具名改为无原型表查找，`toString` / `__proto__` 不再命中继承属性。

### Removed

- 清理早期 PolarAgent 时代的设计稿、实施计划与调研记录；需要回溯时见 Git 历史。
- 移除不再使用的旧插件传输协议、旧构建脚本与遗留资源。

### Notes

- 安装包由 `Package` workflow 生成：Windows NSIS、macOS zip、Linux AppImage / deb / rpm / tar.gz。
- 首个版本不提供旧版本数据迁移，更换数据目录即视为全新开始。
