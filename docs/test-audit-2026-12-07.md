# 0.3.3 测试贡献审查

审查日期：2026-12-07 至 2026-12-08。范围是本轮工作区原有的 66 个测试文件（包含本次 CLI 身份、命令与 UI 工作新增的测试），不只限于上一个版本已经提交的文件。处理后保留 63 个测试文件。

## 判断方法和证据范围

逐文件检查测试输入、断言、夹具及清理逻辑，并运行受影响测试和完整测试。评价的是文件的**独立贡献**：能否通过实际行为区分正确实现与错误实现，是否覆盖安全边界、并发交错、真实协议或用户回归，以及是否值得单独维护整套夹具。测试数、文件长度、运行频率和是否默认跳过都不单独决定去留。

- **高**：直接保护安全、数据完整性、进程生命周期、协议兼容性、并发或已有关键回归。
- **中**：有独立、可观察的用户行为或转换逻辑，虽不属于主要安全边界，仍值得保留。
- **低**：文件本身主要依赖源码字符串或重复的大型夹具；先迁移有效行为检查，再删除独立文件。

“历史回归”指已有工程记录或提交能对应到受保护行为；“本轮回归”指本轮功能修复建立的保护。它们不等于已经证明该测试最早发现了对应 bug。其余均按预防性覆盖评价，不编造历史发现次数、漏洞数量或收益百分比。这里没有做变异测试、生产故障统计或全面安全审计，测试通过不能证明不存在其他缺陷。

历史依据包括 [0.3.2 工程审查](engineering-review-2026-12-07.md)，以及 `5baba51`（Windows 原子写入锁冲突）、`d1542fc`（已退出 POSIX 进程组处理）、`9df5676`（taskkill 退出竞态）、`231aef6`（复制控件裁切）、`3039b23`（项目编辑焦点）等提交。CLI 请求身份的实际网关使用结果由用户在本轮确认；自动测试补充检查协议初始化、环境传递和版本变化。

## 逐文件结论

下表列出全部 66 个原始文件。路径相对于仓库根目录；已删除文件仍保留在表中，便于追溯决策。高、中贡献文件全部保留。

| # | 测试文件 | 贡献 | 具体行为、证据与处理 |
| --- | --- | --- | --- |
| 1 | `scripts/release.test.mjs` | 高 | 实际解析 builder 的 Windows x64 目标和产物名，执行发布脚本校验日志、散列、缺失/损坏安装器、错误架构和版本标签。保留：直接阻止不完整或不匹配的发布；本轮完整测试也实际拦住了版本已更新但对应日志尚未写入的中间状态。 |
| 2 | `src/shared/elicitation.test.ts` | 高 | 表单 schema、默认值、数值精度、日期、Unicode、特殊属性名及不支持类型处理。保留：防止原生授权表单被错误解释或原型相关属性处理失真。 |
| 3 | `src/main/updates.test.ts` | 高 | 持久化的每日检查、并发合并、缓存、下载/安装条件、撤回版本、失败重试和开发环境不联网。保留：更新生命周期和请求约束。 |
| 4 | `src/main/workbench/codex-permissions.test.ts` | 高 | 受管权限空 allowlist、项目配置优先级、原生 preset 组合及自定义策略。保留：权限语义边界。 |
| 5 | `src/main/workbench/command-sources.test.ts` | 高 | 实际文件系统监听，去抖、无关文件忽略、关闭监听、缺失目录、重命名、删除和重建。保留：命令自动刷新可靠性，单纯缓存测试无法替代。 |
| 6 | `src/main/workbench/commands-native.test.ts` | 高 | 5 个显式开启的真实已安装 CLI 命令发现检查，不发送模型生成请求。保留：外部 CLI 协议变化的边界检查；默认跳过不等于低价值。 |
| 7 | `src/main/workbench/commands.test.ts` | 高 | 实际 ACP 夹具的早到/晚到命令事件、请求合并、代际隔离、文件变更刷新及过期进程停止。保留：命令发现服务的并发和资源归属。 |
| 8 | `src/main/workbench/discovery.test.ts` | 高 | 禁用 CLI 不启动、Magpie 配置独立读取、npm shim 不求值解析、字面参数和路径/版本发现。保留：CLI 发现的执行安全与启动正确性。 |
| 9 | `src/main/workbench/host-usage.test.ts` | 高 | 真实 host/store 与原生历史跨多轮、CLI 切换、上下文重置及重开后的用量衔接。保留：0.3.2 重复计数/跨 CLI 归属回归；Windows 夹具路径归一化已由 `fca4bd8` 修正。 |
| 10 | `src/main/workbench/host.test.ts` | 高 | 会话队列、停止/steering 交错、授权、损坏恢复、团队权限上限、重启/重建、后代清理、worktree 和冷启动并发/删除竞态。保留：对应已有团队和会话恢复回归，不能用单个 adapter 测试替代。 |
| 11 | `src/main/workbench/io.test.ts` | 高 | 缩略图尺寸/格式限制、2 个并发任务、解码失败以及粘贴文件名和 20 MiB 上限。保留：图片资源边界和性能保护。 |
| 12 | `src/main/workbench/ipc.test.ts` | 高 | 注册 IPC 的真实参数路由、命令/技能选择、当前 CLI 身份和启禁用、Git 三态布尔参数。保留：跨进程接口契约；现有 sender/main-frame 夹具不等同于已测试全部伪造来源拒绝场景。 |
| 13 | `src/main/workbench/magpie.test.ts` | 高 | 环境按字面解析、不执行 shell、异常/重复字段、隐私过滤及重新读取配置。保留：网关配置解析安全和新鲜度。 |
| 14 | `src/main/workbench/native-usage.test.ts` | 高 | 实际 JSONL/SQLite 夹具、累计计数重置、缓存、fork/父子归属、跨 CLI 账本、日期合并和旧数据歧义。保留：0.3.2 用量回归；本轮发现并修复自建临时目录未清理的问题。 |
| 15 | `src/main/workbench/options.test.ts` | 高 | 可信 Node 与项目伪装 Node、配置读取合并/重试、Codex 原生身份与分页、Claude 可信设置、服务商标识去敏。保留：Windows 路径安全回归及模型/权限发现契约。 |
| 16 | `src/main/workbench/orchestration-workspace.test.ts` | 高 | 真实 Git worktree 基于干净提交而非父工作区脏文件，浏览根目录和越界 ID 拒绝。保留：工作区隔离，单项测试仍有独立贡献。 |
| 17 | `src/main/workbench/project-diff.test.ts` | 高 | 真实仓库的状态、重命名、未跟踪、无 HEAD、含方括号路径的暂存/取消暂存、分支/upstream/嵌套根目录。保留：已记录的 Git pathspec 与无初始提交回归。 |
| 18 | `src/main/workbench/project-files.test.ts` | 高 | 文本编码、按需/限量读取、二进制与 HTML 文本识别，以及路径遍历、ADS、junction 越界。保留：文件读取边界。 |
| 19 | `src/main/workbench/store.test.ts` | 高 | 有界重试 Windows EPERM/EBUSY/EACCES，保留原文件并清理临时文件，其他 I/O 错误立即失败。保留：对应 `5baba51` 的存储可靠性回归。 |
| 20 | `src/main/workbench/terminals.test.ts` | 中 | node-pty 夹具覆盖启动缓冲、cwd、尺寸限幅、退出和 dispose。保留：终端所有权与生命周期；没有据此宣称真实终端集成已全覆盖。 |
| 21 | `src/main/workbench/tool-image.test.ts` | 高 | 已记录图片归属、worktree 路径限制、越界拒绝、实际 raster 签名、20 MiB 限制及增长文件的有界读取。保留：工具图片读取安全。 |
| 22 | `src/main/workbench/usage.test.ts` | 中 | 按天、模型、项目、聊天/子任务聚合，空数据和 streak。保留：聚合层独立于原生日志解析，不能只留下解析测试。 |
| 23 | `src/main/workbench/windows-system.test.ts` | 高 | Windows 系统工具绝对可信路径，忽略 PATH/ComSpec 干扰，拒绝 UNC/相对根路径。保留：0.3.2 系统辅助程序劫持回归。 |
| 24 | `src/main/workbench/workspace-openers.test.ts` | 中 | 已安装 GUI 查找/降级、子工作区、字面参数与 shell=false、Electron 环境覆盖清理和启动失败。保留：外部应用启动契约。 |
| 25 | `src/main/workbench/adapters/antigravity.test.ts` | 高 | 实际 ACP 夹具覆盖流式文本、工具、diff、用量、原生命令、恢复、认证保留、精确授权、图片、取消和 helper 子进程。保留：重试去重、参数变更拒绝和中断失败等协议边界。 |
| 26 | `src/main/workbench/adapters/bridge-source.test.ts` | 低 | 原检查生成源码字符串存在/缺失及能否解析，无法证明运行时实际暴露了哪些工具。删除独立文件；改为 `protocol.test.ts` 实际启动 ACP MCP helper 查询工具列表、拒绝禁用/未知调用，并执行 Pi 扩展验证工具注册。 |
| 27 | `src/main/workbench/adapters/claude-command.test.ts` | 高 | 已解析运行时/原生可执行文件、SDK 自动身份过滤、用户显式身份/认证/代理/请求头保留。保留：本轮 CLI 身份回归及启动安全边界。 |
| 28 | `src/main/workbench/adapters/claude-title.test.ts` | 中 | 原生 customTitle 与预览、会话归属、超时、取消和去重；不额外请求模型生成标题。保留：原生标题来源和请求约束。 |
| 29 | `src/main/workbench/adapters/claude.test.ts` | 高 | SDK 夹具与实际受管子进程覆盖原生提示/命令、js/mjs/cjs 启动、可信 Node、并行工具稳定 ID、消息边界、原生表单、任务重试/晚到事件、恢复权限。保留：CLI 忠实性及已记录 Windows 启动回归。 |
| 30 | `src/main/workbench/adapters/codex-protocol.test.ts` | 高 | 实际 app-server 夹具验证 codex-tui 初始化，以及同路径 0.174→0.175 升级后重新读取身份版本。保留：本轮网关识别问题的直接回归保护。 |
| 31 | `src/main/workbench/adapters/codex-title.test.ts` | 高 | 实际 app-server 夹具验证线程名称、流式/最终/外来通知归属、隔离探测及原生初始化，不额外发起一轮。保留：与版本升级测试保护不同协议行为。 |
| 32 | `src/main/workbench/adapters/commands.test.ts` | 中 | 五种 CLI 原生命令形状映射、同名技能路径、别名、内置/模板/范围、多行命令解析。保留：原生数据到共享目录的转换边界。 |
| 33 | `src/main/workbench/adapters/native-identity.test.ts` | 高 | 2 个显式开启的真实 Codex/Claude 回环 HTTP 测试，使用隔离临时配置对比原生身份、originator、认证/自定义头及提示。保留：请求边界集成检查，不调用付费模型；默认跳过。 |
| 34 | `src/main/workbench/adapters/native-smoke.test.ts` | 高 | 6 个显式开启的已安装 CLI 协议初始化/配置/目录/空恢复冒烟与清理检查。保留：外部 CLI 兼容性哨兵，不因默认跳过删除。 |
| 35 | `src/main/workbench/adapters/opencode-options.test.ts` | 高 | 实际 ACP 的配置分组、variant/预算、逐模型选择、默认重置、探测关闭、目录删除与登录失败。保留：原生模型和权限发现。 |
| 36 | `src/main/workbench/adapters/opencode-titles.test.ts` | 中 | 原生会话列表分页/归属、不创建额外会话、重复 cursor 终止。保留：读取正确性和死循环保护。 |
| 37 | `src/main/workbench/adapters/opencode.test.ts` | 高 | 实际 ACP 的流式/子任务归属、命令、恢复模型/权限、原生表单、取消、图片/helper、plan 权限上限、环境保留及不完整结束报错。保留：原生协议和权限边界。 |
| 38 | `src/main/workbench/adapters/pi-title.test.ts` | 中 | 实际 JSONL 元数据的最后值/清空/不完整追加/4 MiB 有界读取，RPC 使用原生名称。保留：读取成本和标题忠实性。 |
| 39 | `src/main/workbench/adapters/process.test.ts` | 高 | 实际子进程的精确参数/环境、碎片 UTF-8、应答关联、关闭、可信 PowerShell、暂停、Job/orphan/helper 丢失和 owner 崩溃。保留：进程树清理及 fail-closed 边界，对应历史退出竞态。 |
| 40 | `src/main/workbench/adapters/protocol.test.ts` | 高 | 实际 Codex/Pi 子进程夹具保护原生命令/技能路径、技能变更、steering、消息/重试/压缩、授权、子任务、图片/diff/plan/搜索/shell 输出和取消。保留；本轮新增 12 个实际桥接工具检查替代源码字符串断言。 |
| 41 | `src/main/workbench/adapters/tool-output.test.ts` | 高 | 精确文本、真实图片/diff，并拒绝 URL、SVG 和错误 base64。保留：工具输出解码与图片类型边界。 |
| 42 | `src/renderer/components/ui/collapsible.test.tsx` | 中 | ARIA、默认取消、禁用、高度/流式变化、inert 焦点、DOM 保留、快速切换、卸载和减少动画。保留：共享折叠基础组件的可访问性和生命周期。 |
| 43 | `src/renderer/workbench/AppUpdates.test.tsx` | 中 | 下载进度、安装、Markdown 日志弹窗、初始快照不覆盖已推送的新状态、取消订阅。保留：真实更新 UI 交互与异步顺序。 |
| 44 | `src/renderer/workbench/ApprovalCard.test.tsx` | 高 | 原生表单默认值/约束、unsupported 取消、危险认证 URL 拒绝、未指定与 false 的区别、空枚举、重试和旧问题格式。保留：用户授权语义与安全链接。 |
| 45 | `src/renderer/workbench/attachment-previews.test.ts` | 高 | 共享 2 并发、取消离屏请求、128 项/约 8 MiB 缓存和失败重试。保留：0.3.2 图片内存与读取量回归。 |
| 46 | `src/renderer/workbench/BackendCommands.test.tsx` | 高 | 预加载共享/重新挂载、CLI 版本/工作区隔离、异步旧结果、原生更新、失败保留缓存、禁用/再启用和监听挂接。保留：本轮命令缓存竞态保护。 |
| 47 | `src/renderer/workbench/BackendOptions.test.tsx` | 中 | 原生别名、不隐式保存、组合权限、共享请求竞态、auto 选项消失、键盘输入匹配和默认选择。保留：模型/权限组件独立行为。 |
| 48 | `src/renderer/workbench/ComposerCommands.test.tsx` | 中 | 真实目录类别/范围、Codex $、同名不同路径、键盘选择不误发送、IME、Escape、过滤、晚到/实时更新及错误后可用缓存。保留：本轮命令菜单交互回归。 |
| 49 | `src/renderer/workbench/ConversationAttachments.test.tsx` | 高 | 100 张图片场景实际观察可见区域，检查最多 2 个请求、离屏释放、原图打开和 observer 清理。保留：单项测试也能直接暴露批量预览性能回归。 |
| 50 | `src/renderer/workbench/ConversationCopy.test.tsx` | 低 | 原文件主要为复制控件包含关系和 CSS 类单独构造整套 Conversation 夹具。删除独立文件；可访问控件/包含关系迁入 `ConversationDraft.test.tsx`，增加真实点击后剪贴板逐字保留空白、换行与原文的检查，移除脆弱样式类断言。 |
| 51 | `src/renderer/workbench/ConversationDraft.test.tsx` | 高 | 原生技能精确路径、发送、A→B→A 异步图片预览、卸载/发送交错、错误、解码、焦点恢复和附件保留。保留；复用现有夹具承接并加强复制行为检查。 |
| 52 | `src/renderer/workbench/ConversationNotice.test.tsx` | 中 | 恢复/单次错误、提示去重、模型/智能体变化、原生警告、本地化、清错、完整剪贴板和复制失败反馈。保留：本轮分隔提示 UI 回归。 |
| 53 | `src/renderer/workbench/ConversationPresentation.test.tsx` | 高 | 长历史输入读取次数、子任务导航/分组、复制内容、消息阶段与最终折叠、失败/取消可见性、流式时序、图片和原生未知状态。保留：避免 O(n²) 扫描及消息内容丢失；复制内容测试不替代复制控件交互。 |
| 54 | `src/renderer/workbench/DelegationCard.test.tsx` | 中 | 真正子会话路由、延续任务去重、头像上限、状态、键盘 tooltip。保留：委派卡片自身行为。 |
| 55 | `src/renderer/workbench/permissions.test.ts` | 高 | auto 支持/别名、降级、模型切换与原生自定义权限标签。保留：界面权限选择与实际语义一致。 |
| 56 | `src/renderer/workbench/ProjectDialog.test.tsx` | 中 | 未保存取消、名称/自定义配置、选择器取消、保存失败保留、重复保存及卸载后晚到选择结果。保留：数据保留与异步交互。 |
| 57 | `src/renderer/workbench/ProjectDiffRefresh.test.tsx` | 高 | 延迟旧扫描与写操作/轮询交错、行数未变但补丁更新、选区消失、失败重载。保留：0.3.2 已记录的 Git 旧结果覆盖和过期补丁回归。 |
| 58 | `src/renderer/workbench/ProjectFocus.test.tsx` | 低 | 可访问性场景本身有价值，但单独重复整个 WorkbenchApp 夹具。删除独立文件；完整折叠项目的键盘菜单→编辑自动聚焦→Escape→触发器焦点/折叠保留场景迁入 `WorkbenchApp.test.tsx`，并增加没有提交更新的断言。 |
| 59 | `src/renderer/workbench/ProjectFolder.test.tsx` | 中 | 未读/图标 ARIA、仅根项目排序、孤立项搜索、隐藏子任务运行时禁止删除和运行时编辑。保留：项目列表与运行状态约束。 |
| 60 | `src/renderer/workbench/ResizableInspector.test.tsx` | 中 | 右侧拖拽方向、合并更新/最终位置、键盘、限制、持久化和取消/卸载等。保留：右侧约束不能由左侧组件的测试直接代替。 |
| 61 | `src/renderer/workbench/ResizableSidebar.test.tsx` | 中 | 左侧拖拽方向、键盘、宽度限制、持久化、捕获丢失/blur/卸载、折叠后 DOM/inert、滚动和减少动画。保留：左侧布局独立状态。 |
| 62 | `src/renderer/workbench/SessionStatus.test.tsx` | 高 | 20 次流式更新下请求合并、未完成请求时重新打开、完成后轮询及关闭停止。保留：0.3.2 Git 扫描风暴回归，单项测试不是低价值依据。 |
| 63 | `src/renderer/workbench/subagents.test.ts` | 高 | 原生子任务索引/缓存、读取次数、归属、进度、严格 task ID、排除无关工具及续接后的最新时间。保留：子代理解析正确性和长会话性能回归。 |
| 64 | `src/renderer/workbench/tool-details.test.ts` | 高 | diff/图片格式与界限、危险 URL、shell 未知退出与明确停止、plan/search 来源和工具主体解析。保留：解析层不会从自然语言臆测成功/失败。 |
| 65 | `src/renderer/workbench/ToolDetails.native.test.tsx` | 高 | 原生状态真实渲染、未知不伪造成功、shell 暂停/进度、危险链接、翻译、无外部图片和原始详情。保留：渲染层独立于数据解析层的安全和语义约束。 |
| 66 | `src/renderer/workbench/WorkbenchApp.test.tsx` | 高 | 全应用 IPC 夹具下的命令预加载/隔离、禁用、草稿、配置、Git/文件、团队、设置、权限、队列、未读、键盘及用量交互。保留：跨组件集成；本轮吸收项目编辑焦点回归。 |

## 实际精简和修复

删除的是 3 个**独立文件**，不是删除对应风险的保护：

1. `bridge-source.test.ts` 的 2 个源码结构检查，替换为 `protocol.test.ts` 的 12 个行为检查：Antigravity/OpenCode 各 4 种内置工具开关组合查询真实 MCP helper 的 `tools/list`、schema 与禁用/未知调用；Pi 的 4 种组合实际运行生成扩展并检查工具注册。所有自建 helper 由受管进程关闭。
2. `ConversationCopy.test.tsx` 的有效控件行为并入已有 Conversation 夹具；增加点击后精确剪贴板校验。移除的是样式字符串耦合和重复搭建成本。
3. `ProjectFocus.test.tsx` 的完整回归场景并入已有应用夹具。保留焦点可访问性，不把“可合并”误当成“不需要测”。

另外，`native-usage.test.ts` 原先多次创建临时原生历史目录却未统一删除。本轮在 `afterEach` 清理测试自己创建并登记的目录，SQLite 连接仍按原逻辑关闭，不接触用户真实历史。

未按目标比例删测试，也未删除默认跳过的真实 CLI 测试。没有有效的相同机器前后耗时对照，因此不声称具体提速；桥接覆盖增强还增加了子进程执行量。

## 验证记录与限制

- 受影响的 4 个文件（协议桥接、原生用量、会话草稿、应用交互）先完成针对性验证：190 项通过，0 项失败，0 项跳过。
- 最终完整测试：63 个文件，898 项用例，其中 885 项通过、13 项跳过、0 项失败，报告 `success: true`，没有加载失败的测试文件。命令为 `node node_modules/vitest/vitest.mjs run --maxWorkers 3 --reporter=json --outputFile=logs/test-audit-final.json`，原始报告保存在本地忽略目录，便于本轮复核。
- 版本更新但日志文件尚未写入时，发布脚本的 3 项检查按预期失败，补齐日志后通过。更早一次运行与文件删除交错，出现已删除文件的加载失败，该次报告也不作为通过基线或耗时对照。
- 三项 TypeScript 检查通过。最终 Biome 检查 211 个文件，0 error、1 warning，保留 xterm viewport 背景样式的既有 `!important` warning。版本号在 package 与 lockfile 的两处根记录均为 0.3.3，发布日志校验及 `git diff --check` 通过。
- 默认测试中的 13 项跳过由 5 项真实命令发现、2 项真实请求身份回环、6 项真实 CLI 冒烟组成；不把它们计入通过项。本轮命令接入阶段另行启用过 5 项已安装 CLI 命令发现检查，均通过，不发生模型生成。
- 按用户要求未进行本地打包。发布标签触发的 GitHub Actions 负责独立执行检查、Windows x64 构建、安装器和更新元数据校验及发布。
- 该审查不证明真实服务商、全部 CLI 安装方式、安装器安装/升级或付费模型会话已被自动化完整验证。
