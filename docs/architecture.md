# Oint 工作台架构

Oint 为 Windows 本机 Claude Code、Codex、Pi、Antigravity CLI、OpenCode 提供统一对话页面。Agent 的模型循环、上下文、工具、Skills、MCP 和原生子代理由 CLI 管理；Oint 管理项目、会话、审批展示、受管进程和跨 CLI 派遣。产品术语见 [术语表](../GLOSSARY.md)，选型取舍见 [架构决策](adr/0001-local-cli-workbench.md)。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `src/shared/workbench.ts` | 项目、会话、消息、审批、子任务与 IPC 契约 |
| `src/shared/elicitation.ts` | MCP 表单 schema 解析、默认输入及类型与约束校验 |
| `src/main/index.ts` | Electron 窗口、托盘、应用退出与宿主组装 |
| `src/preload/index.ts` | 向隔离的渲染进程暴露白名单 API |
| `src/main/workbench/host.ts` | 会话状态、事件投影、审批、派遣、取消和恢复 |
| `src/main/workbench/store.ts` | 版本化数据、校验与原子保存 |
| `src/main/workbench/scheduler.ts` | 项目目录解析与执行排队 |
| `src/main/workbench/adapters/` | 原生协议、派遣工具与受管进程 |
| `src/main/workbench/discovery.ts` | CLI 路径、npm shim、版本基线与可用性 |
| `src/main/workbench/options.ts` | 按项目读取 CLI 原生模型、权限选项和配置默认值 |
| `src/main/workbench/native-titles.ts` | 只读查询 Oint 已知原生会话的标题，按后端、CLI 可执行文件和目录合并 Codex/OpenCode 查询 |
| `src/main/workbench/io.ts`、`ipc.ts` | 附件导入与 IPC 请求校验 |
| `src/main/workbench/project-appearance.ts`、`project-icon.ts` | 项目名称与缩略图校验、本地图标导入 |
| `src/renderer/workbench/` | 项目导航、聊天、审批、子代理与设置界面 |
| `src/renderer/workbench/ProjectDialog.tsx` | 添加与编辑项目的共享表单 |
| `src/renderer/workbench/ResizableSidebar.tsx`、`lib/motion.tsx` | 侧栏占位与滑动、拖动宽度、共享过渡与实时减少动态效果偏好 |
| `src/renderer/components/ui/` | shadcn/ui 官方 Base UI 组件，以及 AI Elements 模式所用的消息、滚动、Trace、Code Block 和附件 |
| `src/renderer/components/markdown.tsx` | 官方 Code Block Markdown 示例的 Streamdown 组合 |
| `src/renderer/hooks/use-highlighted-code.ts`、`src/renderer/lib/highlighter.tsx` | 官方 Shiki 渐进高亮 hook 与高亮器 |
| `src/renderer/lib/ui-locale.tsx`、`shadcn-styles.css` | 默认文案中英翻译与 shadcn 官方全局样式工具 |

渲染进程通过 `window.oint` 获取快照并订阅更新，不直接启动 CLI。快照带 revision，界面忽略过时更新。新增产品字段先修改共享契约，再连接宿主、preload 和界面。

## 原生接入

| 后端 | 接口 | Oint 派遣入口 | 最低稳定版本 |
| --- | --- | --- | --- |
| Claude Code | Claude Agent SDK，指定用户安装的可执行文件 | 会话内 MCP 工具 | 2.1.336 |
| Codex | `codex app-server --listen stdio://` | 动态工具 | 0.174.0 |
| Pi | `pi --mode rpc` | 按会话生成的轻量扩展 | 1.8.0 |
| Antigravity CLI | `agy acp`，ACP v1 stdio | 按会话生成的 stdio MCP 工具 | 1.5.24 |
| OpenCode | `opencode acp`，ACP v1 stdio | 按会话生成的 stdio MCP 工具 | 2.4.5 |

五个后端共用 `BackendAdapter` 与 `BackendHooks` 契约，将原生事件映射为文本、工具、审批和原生会话引用。工具名为 `oint_delegate`，异步模式先通过原生工具响应返回任务引用，完成结果经持久化投递进入发起方的后续轮次；等待模式可直接返回结果。Antigravity 和 OpenCode 使用 CLI 官方 ACP 服务；Oint 不自建模型循环。

CLI 登录、模型和工具配置由用户已安装的 CLI 管理。Oint 不安装或升级 CLI，不复制凭据，不使用 SDK 附带的备用 Claude CLI。版本低于基线、预发布版或无法解析的版本会标记为不可用；新版本的协议兼容性仍需验证。

启动后在后台预加载当前项目各可用 CLI 的选项；首次进入其他项目时读取该项目的选项。主进程按 CLI、实际可执行文件路径和规范项目目录缓存成功结果与进行中的请求，渲染进程按同一 CLI、项目与路径共享选项及加载状态，组件卸载不丢失缓存。创建会话、进入设置和打开旧会话不重复查询；更换 CLI 路径使用独立缓存，显式重新检测或重试通过 IPC 的 refresh 参数更新共享列表，迟到结果不覆盖较新的刷新。刷新失败保留上次可用选项；旧会话始终沿用已保存的模型、权限和思考强度，选项读取不修改会话。缓存仅在本次应用运行有效。

Claude 使用 SDK 初始化模型列表、配置解析和已安装 CLI 的权限参数；Codex 使用 `model/list`、`permissionProfile/list`、`configRequirements/read`、`experimentalFeature/list` 与 `config/read`，列表均完整分页；Pi 使用 RPC 的 `get_available_models` 和 `get_state`，保留提供方标识以区分同名模型。读取过程不发送任务，也不将凭据返回界面。Pi 未提供原生权限模式枚举，不人为添加权限档位。

Antigravity 默认发现命令 `agy`，使用带 `jsonrpc: "2.0"` 的 ACP v1 消息。初始化如实声明 Oint 客户端身份，不宣告未实现的客户端文件系统、终端或表单能力；CLI 自己执行原生工具。选项查询用 `session/new` 建立空原生会话，解析 grouped/flat `configOptions`，逐模型通过 `session/set_config_option` 读取实际思考档位及默认值，再 `session/close`；没有发送 prompt。优先使用 `model`、`thought_level` 与实际暴露的 `mode`，兼容 legacy models/modes，不补造终端权限模式。直接启动时，登录由交互式 `agy` 或 `agy acp --login` 完成，认证错误提示用户登录或选择 Magpie。

Antigravity 的可选启动配置为 `launchMode: direct | magpie` 和 `magpieExecutable`；旧数据缺少字段时继续直接启动。Magpie 模式通过 PATH 或 Windows 常见安装路径发现 `magpie.exe`，每次启动前执行 `magpie agy env`，只按字面解析 `GEMINI_API_KEY`、`GOOGLE_GEMINI_BASE_URL`、`settings` 与 `model`。前两项仅注入受管 CLI 的进程环境，后两项转换成 `--settings` / `--model` 原生参数，放在 `acp` 前；不执行 shell profile 或返回内容，不持久化、不向渲染器传递凭据，命令失败时不转发可能包含凭据的原始输出。ACP 初始化后验证 `gemini-api-key` 认证方法并调用 `authenticate`，随后创建或恢复会话。只设置环境变量而不发送认证请求，1.5.24 仍返回 Authentication required。

主进程与渲染器选项缓存增加启动模式和 Magpie 路径作为维度；切换模式可读取对应目录，其他后端仍复用缓存，旧会话配置不会被目录查询覆盖。显式重新检测刷新当前模式配置。官方按客户端身份限制第三方模型，Oint 不伪装为受支持编辑器；本机 Magpie 配置中的 DeepSeek 虽已通过原生参数传入，1.5.24 的 ACP 仍只暴露 Gemini 模型，不能声称所有 Magpie 模型均可用。

Antigravity 新会话使用 `session/new`；继续已知会话优先 `session/resume`，必要时回退 `session/load`，加载期间的历史重放不进入本轮消息。每轮发送前重新应用已保存配置；空值使用共享目录中对应模型的原生默认值，以清除旧覆盖。流式正文、思考、tool_call/update、diff、plan、session_info_update 和原生 usage 映射至共享事件。工具权限卡展示 CLI 的真实 optionId/name 并原样回传；停止时取消待审批项、发送 session/cancel 并确认受管进程树停止。仅 end_turn 作为完成，其他停止原因保留为失败或取消。

OpenCode 通过独立受管 `opencode acp` 进程连接，复用 CLI 的原生提供商认证、工具及配置。初始化声明 Oint 身份与已实现的 `elicitation.form`，不声明客户端文件系统或终端；认证缺失时提示 `opencode auth login`。Windows npm shim 解析到实际入口执行，不经 shell 传递用户输入。

`opencode-protocol.ts` 将原生 `model`、`thought_level` 与 `mode` 映射为模型、思考档位和主代理。主代理通过共享契约 `agentModes/defaultAgent` 与会话/偏好 `agent` 独立传递，`build`、`plan` 和自定义代理不充当权限模式；OpenCode 的权限列表为空，工具审批仍完全使用其原生规则。模型目录查询创建空会话，再串行切换模型获取该模型的真实思考档位，最多查询 128 个模型或 10 秒；超出预算保留全部模型，未确认的思考档位不补造。查询结束仅删除本次创建的空会话，不支持删除时关闭，并停止自有进程；过程不发送 prompt。成功结果复用项目级选项缓存。

OpenCode 每轮新建或恢复会话，优先 `session/resume`，不支持该能力时使用 `session/load` 并忽略历史重放。恢复失败保留错误，不替换原生会话；新 ID 在配置和附件准备完成、即将发送 prompt 时才保存。恢复时重新应用模型、Agent 和思考强度，空覆盖恢复 CLI 默认值。成功后 `session/close` 保留原生会话，退出受管进程；停止时发送 `session/cancel`，取消待处理权限/表单并停止进程树。2.4.5 可能丢弃完全未配置且未发送消息的空会话，这种空 ID 不构成跨进程恢复保证。

OpenCode 工具增量合并原始输入、输出、diff 与图片；计划、重试、压缩、用量和标题来自原生事件。`_meta["opencode/child-session"]` 标记的子会话工具与审批继续展示，其正文、思考、标题、配置和用量不进入父会话结果。权限原样回传 `once`、`always`、`reject` 等实际 optionId；`elicitation/create` 表单复用共享 schema 解析与双端验证。跨 CLI 派遣复用 ACP MCP 桥，各请求独立处理，不暂停父进程。`plan` 子会话继承受限模式，模型和原生子会话事件分别归属。

Codex 的三个常用批准选项是 Oint 的本地组合标识，执行时转换为原生三参数：`:ask-for-approval` 为 `:workspace / on-request / user`，`:approve-for-me` 为 `:workspace / on-request / auto_review`，`:full-access` 为 `:danger-full-access / never / user`。普通菜单不再将裸访问档位当作批准方式；保留原生自定义档位和旧访问档位的读取与执行语义。目录按档位 allowed、组织批准策略/批准方/档位约束过滤，自动批准额外要求原生 guardian 功能可用。配置默认值缺少任一参数时只描述已知值，不猜测批准方；选择空值不添加覆盖。恢复会话仍使用临时 thread 实际解析的完整配置。

Codex 默认访问选择按启用配置层中 `default_permissions` 与 `sandbox_mode` 的原始优先级解析，同层 named 优先，并遵循显式 session profile 与 managed profile 约束。自动批准需要原生目录包含 guardian 功能；优先读取 `config/read(cwd)` 中可信项目的明确 `guardian_approval` 值，缺省时使用完整分页的全局 feature effective enabled。可选权限发现接口不可用时隐藏受影响选项，模型目录仍可读取；配置层仅在宿主内部解析，不传到界面。

Claude 的 default/manual、auto、bypassPermissions 分别使用 Oint 统一文案“请求批准 / 帮我批准 / 完全访问”，不是声称它们是 Claude 官方中文标签。acceptEdits、dontAsk、plan 继续独立。manual 进入 SDK 前归一为 default；auto 需要 CLI 枚举、顶层和 permissions 内的 disableAutoMode 策略及所选模型 supportsAutoMode 共同允许。显式换模型造成 auto 不支持时，以同一次配置保存切回 default，避免保留不可用选择。

顶层会话的模型、思考强度和权限空值表示跟随 CLI。新会话省略覆盖参数；恢复会话时需要清除原生保存的旧覆盖：Claude 在释放用户消息前应用会话级配置控制；Codex 用无任务的 ephemeral thread 解析当前配置，再用于 `thread/resume`；Pi 用 `--no-session` 查询所选模型的默认思考强度，再传入恢复进程。不会写入 CLI 的用户设置。只读或计划模式仍可派遣，但子会话必须继承受限配置；子权限空值由宿主规范为满足权限上限的显式模式。Claude 检查原生工具事件中的计划模式；Codex 注册派遣工具并报告本轮实际配置。界面翻译已知权限与思考档位名称，Codex 本地组合标识在适配器中转换为原生参数，Claude manual 归一为 default；自定义名称原样显示。

界面采用黑白灰主题。品牌图标使用 `@lobehub/icons` 的 `ClaudeCode.Color`、`Codex.Color`、`Pi`、`Antigravity.Color` 与 `OpenCode`；Pi 和 OpenCode 通过 `currentColor` 随浅色和深色主题切换。新建会话的五个后端以两列展示。主题、语言、模型、权限、OpenCode Agent 与 Antigravity 启动方式立即保存，CLI 路径单独保存并检测。应用根部挂载一个官方 shadcn/ui Sonner Toaster，沿用工作台主题、颜色与通知语言；设置保存使用同一 Toast ID 将进度替换为成功或失败，关闭设置窗口后提示仍可见。

侧栏顶部依次为收起按钮、软件名、搜索和添加项目的文件夹加号图标。`ProjectDialog.tsx` 统一添加与编辑表单，上方左侧选择图标、右侧填写名称，下方选择或查看目录。`pickProjectDirectory` 只返回路径，`pickProjectIcon` 只返回缩略图；选择目录自动建议文件夹名，已自定义的名称不被覆盖。显式提交才调用 `addProject(path, appearance)`，成功后打开原有新建会话选择；取消不创建记录，也不改变当前会话与草稿。更多菜单的编辑入口调用 `updateProject`，只修改名称和图标，目录、项目 ID、会话引用及折叠状态保留。

项目名称使用 13px、500 字重，标题高 30px，组间距 2px；会话行高 30px、间距 2px。默认 `Folder` / `FolderOpen` 随折叠状态切换，自定义图片保持同一图像。项目图标占 28px，内部图形或图片宽 16px，两侧各留 6px，与顶部收起按钮中心对齐。根会话整行和背景缩进 16px，子会话缩进 32px；项目、根会话和子会话图标中心依次位于侧栏左缘的 22、38、54px，右缘保持一致。项目右侧新会话和菜单按钮在悬停、键盘聚焦或菜单打开时显示，触屏始终可见。各行使用整行背景，左右按钮保持透明；展开列表底部 4px 内边距随高度一起折叠。侧栏顶部、底部和会话顶部不显示横向分隔线。会话直接显示对应 CLI 图标，重命名和删除菜单位于行内右侧；运行中的会话禁止删除。聊天顶部不重复提供会话菜单或运行状态。

项目图标、名称和名称后的空白共用一个原生按钮，统一提供 `aria-expanded` 与 `aria-controls`，只切换折叠状态，不修改当前会话或项目选择。右侧 Square Pen 新会话和项目菜单为独立按钮，新建会话成功后才切换。侧栏不提供全局新建会话按钮或 Ctrl+N 绑定。启动与快照删除导致原选择失效时，优先选择原项目中 `updatedAt` 最近的会话，否则选择全局最近会话；有效选择不会因后台更新时间变化而跳转。渲染直接使用有效会话并同步本地选择，避免先显示空白页再切换。已有项目但没有会话时仅保留页面框架和侧栏新建入口；没有项目时保留添加项目引导，不自动创建会话或发送任务。

正式依赖 `@animate-ui/react@2.4.6` 和 `motion@14.14.0`。`ResizableSidebar.tsx` 使用 Animate UI 官方 Sidebar primitive 的 Provider、Gap 和 Container，由同一条 200ms、`cubic-bezier(0.77, 0, 0.175, 1)` CSS 过渡同步页面占位宽度和固定侧栏的 left/width；拖动调宽时临时关闭过渡，保留每帧一次的指针更新。`components/ui/collapsible.tsx` 使用 Animate UI 官方 Base UI Collapsible primitive 的 Root、Trigger 和 Panel，面板通过官方 transition/exitTransition 配置 160ms 高度、透明度、模糊和底部遮罩动画，展开完成后保持自适应高度以容纳流式内容和嵌套折叠。`lib/motion.tsx` 同时挂载官方 AnimateUIProvider 与 MotionConfig，实时响应系统减少动态效果偏好。

`ProjectFolder.tsx` 缓存项目分组与会话行，`Workspace` 仅在会话数据或规范化搜索词变化时建立项目索引、父子映射并排序。切换单个文件夹不会重新构建其他项目，会话组件通过稳定回调和 `memo` 避免因侧栏、菜单或折叠状态变化重新遍历历史；新的会话快照仍正常更新正文。

`ResizableSidebar.tsx` 将纵向分隔线扩为 9px 指针命中区域，保留 1px 视觉边界；支持指针捕获、方向键每次 10px（Shift 为 40px）、Home/End 和双击复位。拖动通过 requestAnimationFrame 每帧最多更新一次 Gap 宽度与 Container 的位置和宽度，不读取布局或更新 Workspace、Conversation 的 React 状态；释放后将宽度保存到 `oint.workbench.sidebarWidth`。允许 180–480px，并尽量给聊天保留 420px；窗口缩窄时临时限制实际宽度，窗口恢复后重新应用原偏好。Escape、失焦、丢失捕获、指针取消、关闭侧栏和组件卸载均取消未提交的拖动，恢复先前宽度并清理捕获及选择限制。小于 720px 时隐藏调宽入口，保留桌面偏好。

设置导航包含通用、Agent CLI 和关于。关于页从 `package.json` 读取软件名、版本、仓库和作者信息，展示适配深浅主题的 Logo；外部链接复用主进程的系统浏览器打开流程，切换页面不保存或清除未提交的 CLI 路径。

会话行尾在排队、执行、等待子代理、等待审批和停止期间显示持续旋转的加载图标，沿用实际生命周期判断。悬停、键盘聚焦或菜单打开时在同一个按钮内切换为“更多”，避免图标重叠和行宽变化；回合结束或失败后恢复普通会话菜单。状态通过按钮的无障碍描述提供，减少动态效果偏好下停止旋转。

通用控件采用 shadcn/ui `base-nova` 官方组件，基于 `@base-ui/react`。`BackendOptions.tsx` 将 CLI 原生选项接到可搜索的 Combobox 和短列表 Select；搜索同时匹配名称与原生 ID，只在选择后保存。默认值保留空字符串语义，失效的模型仍可见且不可选，失效的权限项不加入列表；没有权限枚举时隐藏整项控件。候选变化时忽略 Base UI 没有用户事件的合成回退，避免覆盖原子配置修改，保留键盘输入匹配及明确选择默认值。内建权限按真实行为统一中英文名称，用户自定义名称原样保留。Dialog、DropdownMenu、Tabs、ToggleGroup、RadioGroup、Checkbox、Collapsible、Tooltip 统一处理相应交互；body portal 继承根节点主题变量，避免浮层与工作台颜色不同。`components.json` 与 `src/renderer/lib/utils.ts` 支持继续安装和组合 shadcn/ui 组件。

## 对话组件

界面采用 [shadcn/ui AI Elements](https://ui.shadcn.com/docs/ai-elements) 官方模式。Chat、Prompt Input、Reasoning、Tool、Chain of Thought、Plan、Subagent、Terminal 和 Sources 是官方基础组件的组合示例；它们不是单独的执行运行时，也不要求更换各 CLI 协议或连接模型服务。`Conversation.tsx` 直接读取宿主快照，以 Message Scroller 管理流式滚动，以 Message、Bubble 和 Attachment 展示会话。执行、审批、派遣和消息持久化仍由宿主和工作台适配层管理。

`src/renderer/components/ui/` 保存从 `https://ui.shadcn.com/r/styles/base-nova/{name}.json` 安装的官方组件。源组件保留官方 DOM、className、公开 API 和交互，只调整项目导入路径、Lucide 图标映射及中英文案；业务状态不写入基础组件。`lib/ui-locale.tsx` 仅翻译默认文案，CLI 返回的正文、结果、自定义标签和原生标识保留原文。`lib/shadcn-styles.css` 复制官方 `shadcn@4.24.1/dist/tailwind.css`，提供滚动渐隐、滚动条、shimmer 和状态变体，避免重写这些样式。

输入区按官方 Prompt Input 模式使用 Input Group、InputGroupTextarea、InputGroupAddon 和 InputGroupButton，附件使用 Attachment；权限、模型和思考强度由工作台 `ComposerConfiguration.tsx` 接入。框外说明和上下文显示已移除。发送、取消、输入法、草稿和本地文件导入逻辑保留在工作台层。

`ConversationParts.tsx` 按官方 Reasoning、Tool 和 Chain of Thought 模式组合 Trace、TraceLine、TraceTitle 与 TraceCollapsible。执行中正文、思考、单个工具和连续工具组分别按原生顺序显示，中途正文不触发整体折叠。单个工具直接显示其 Trace 行；仅连续两个及以上工具增加外层分组。确定最终回答后，之前内容进入一个默认收起的 TraceCollapsible，最终正文留在外部。展开外层时，中途正文直接显示，内部思考、工具组与工具详情默认收起；后续更新保留外层与内层各自的手动选择。原生状态由工作台映射到官方 Trace 的 `running`、`error`、`pending` 等属性，无完成确认时不补造成功。

`components/markdown.tsx` 使用官方 Code Block 文档的 Streamdown Markdown 组合：通过 `components.code` 将代码围栏连接到 CodeBlock、CodeBlockLine 与复制按钮，未闭合围栏禁用复制，行内代码保留原模式。`use-highlighted-code.ts` 和 `lib/highlighter.tsx` 使用官方 Shiki 实现增量高亮及浅色/深色主题；普通终端文本可以直接传给 CodeBlockContent。Streamdown 仅解析 CLI 已返回的内容，不负责请求模型。

Codex `agentMessage` 的 `sourceId` 与明确的 `phase` 从适配器保留到消息 parts，结束快照只校正对应原生消息，避免重复流式正文。明确的 `final_answer` 到来即可确定最终正文；`commentary`、`partial_answer` 和未知阶段文字在此之前正常显示，之后归入外层过程。Claude/Pi 同样保留助手消息 `sourceId`，没有阶段标记时等回合成功完成，再以最后一条原生助手消息的连续正文作为最终回答；取消或错误不把尾部进度文字当成最终回答。`conversation-runtime.ts` 按有序 parts 与工具 ID 引用投影内容，旧消息保留聚合字段读取路径；工具临时输出随宿主快照持续刷新，消息保存完成、取消或错误结局。

活动过程与底部运行提示共用过滤后的消息内容，只由当前轮次最后一条原生助手消息拥有运行状态，首次原生消息到来前由会话状态提供一次提示。正文输出显示“正在回复”，等待审批、等待子代理、停止中、压缩和重试分别使用真实状态。宿主在回合结束时持久化助手消息 `completedAt`，以同轮用户消息时间计算最终过程的真实耗时，标题支持秒、分、小时和天；运行中的明确最终回答使用当前累计耗时，完成后固定。旧记录没有完成时间时显示普通过程标题，不用会话更新时间或组件挂载时间补造耗时。

系统提示以结构化的 `notice` 随消息保存，不再依赖文案识别：`ConversationNotice.tsx` 统一以居中分隔线、分类图标和中英文案渲染。取消、中断、失败、模型/Agent/Agent 模式切换，以及各 CLI 的原生通知（压缩失败、重试、扩展错误、警告、提示）使用同一套标签；原生通知保留 CLI 原文作为详情并标注来源，适配器只负责传入分类，不直接拼装界面文案。旧记录缺少结构化提示时回退为原文本。输入区切换的模型或 Agent 暂存在 `pendingConfiguration`，不立即生效；下一条用户消息开始时才应用，并在该消息之前写入一条“旧 → 新”的系统消息，让界面与实际使用的模型保持一致。运行失败或中断的详情与红色错误块去重，避免同一原因出现两次。

`ToolDetails.tsx` 按官方 Terminal、Plan、Subagent 和 Sources 模式组合 Trace、Code Block 与 Badge；代码 diff 使用 CodeBlockLine 的 `added`、`removed` 变体，图片使用 Attachment 和 Dialog。不读取或推测文件旧内容、退出码或任务进度。计划逐项保留真实状态，只统计明确完成的项目；搜索只有明确提供的安全 HTTP(S) 来源才生成链接，没有来源列表不声称结果为零。结构化详情已覆盖的工具不再重复原始输入/输出，无法专用呈现的工具保留原文入口。跨 CLI 子代理由 `DelegationCard.tsx` 按 Subagent 模式展示实际任务、状态和结果；跳转与停止使用宿主子会话 ID，原生 Agent/task ID 不转换为 Oint 子会话链接。

工具输出契约仍为字符串。Claude/Pi 的纯文字输出保持不变；内联图片、Pi `details.diff` 等结构以 JSON envelope 保留。Claude 对能唯一关联的 WebSearch/TodoWrite 结果保留 `tool_use_result`，对原生后台任务保留 `native_task`；Codex 保留原生子代理状态、计划快照、搜索项、增量文件补丁、终端退出码及图片工具路径。内联图片校验类型、base64 大小与实际签名；本地图片通过 `sessionId + toolId` 查找已记录的原生路径，仅预览该会话项目或已导入附件范围内的栅格图片，限制 20 MB，打开后复核路径与文件标识。界面不接收任意预览路径，不请求远程图片。结构化工具只展示其专用内容，不再重复输入/输出；无法专用呈现的工具保留原始输入/输出，不代表所有原生事件或元数据均已收录。

CLI 配置控件采用 shadcn Combobox 和 Select；模型不提供思考档位或 CLI 不提供权限模式时隐藏相应控件。配置通过 `configureSession` 暂存，下一条用户消息启动时由宿主应用并清空暂存；选择新模型会清空显式思考强度。运行中的会话不允许修改，切换 CLI 还要求当前没有排队消息和存活子任务。工作台通过 IPC 复制本地文件或导入剪贴板字节，将实际导入状态传给 Attachment；图片预览仅允许导入目录内的栅格图。草稿在本次应用运行中按会话保存；迟到的附件导入和发送失败合并回原会话，并保留新输入的文字。不承诺重启后的草稿恢复。

宿主仍保留 Claude 原生 context summary、Codex 最新请求 tokenUsage 和 Pi contextUsage，当前输入区不展示上下文控件。数据保留原生来源与估算标识，不累加历史请求作为上下文占用。

## 原生界面接口与接入边界

以下是当前适配器和界面实际连接的接口，不代表对五个 CLI 的全部命令、插件或交互组件提供兼容。

| 内容 | 已连接的原生接口 | 界面行为与边界 |
| --- | --- | --- |
| 消息与思考 | Claude SDK 流式内容和完整消息；Codex agentMessage/reasoning；Pi message/thinking；Antigravity/OpenCode ACP 消息与思考 chunk | 保留事件顺序、消息 sourceId 与原生正文。思考与工具使用官方 Trace 模式；单工具直接显示，仅连续两个及以上工具成组。工具行按后端中立语义显示专用图标与真实命令、路径或查询，完成状态不显示对号或“已完成”文字；无法专用呈现的工具回退原始输入/输出。确定最终回答后，此前内容归入外层过程。 |
| 计划 | Codex `turn/plan/updated`；Claude `TodoWrite` 输入和可关联的 `tool_use_result.newTodos`；Antigravity/OpenCode ACP `plan` | 同轮快照更新同一计划，Claude 使用本次工具的真实列表；支持非连续完成状态与清空列表，不用活动索引推导其他步骤已完成。 |
| 网络搜索 | Claude `WebSearch` 原生结果；Codex `webSearch` 项的 search/openPage/findInPage | 展示真实查询、页面、查找词和可解析来源；不从普通文本抽取链接，不补造搜索结果。 |
| 工具、终端、编辑与图片 | 各后端已映射的工具事件；Claude/Pi 内联图片；Pi edit diff；Codex commandExecution/fileChange/imageView/imageGeneration；ACP tool_call/update、diff 与图片内容 | 展示实际命令、输出、退出码、补丁、替换和可安全预览的图片；未知结构回到原文，任意插件工具不自动获得专用呈现。 |
| 原生子代理与任务 | Claude `Agent`/`Task`、`task_started`/`task_progress`/`task_notification`；Codex `collabAgentToolCall`；OpenCode 子会话工具 | 展示原生描述、摘要、最近工具和已提供的状态。Claude task/run ID 用于关联和排除旧轮次事件，OpenCode 子会话元数据用于隔离父结果；在右侧独立详情中展示原生执行；不将原生 ID 冒充可发送/恢复的 Oint 子会话，也不推测进度。 |
| 生命周期 | Claude status/api_retry；Codex contextCompaction 与 error.willRetry；Pi compaction、auto_retry 与 summarization_retry；OpenCode retry/compaction 元数据 | 与正文分开保存为会话运行状态，结束和恢复时清除；相互重叠的压缩/重试信号分别收束，不靠普通输出文本判断。 |
| 权限与普通问答 | Claude canUseTool/AskUserQuestion；Codex 原生命令、文件和额外权限审批及 requestUserInput；Pi select/confirm/input/editor/notify；Antigravity/OpenCode session/request_permission | 以原生可用决策和输入返回结果；按各接口提供的字段保留选项、多选、保密输入和补充文本。Pi editor 当前只是文本问答入口，不等同完整原生编辑器。 |
| MCP 输入表单 | Claude onElicitation；Codex mcpServer/elicitation/request；OpenCode elicitation/create（form） | 共享严格 schema 解析与类型校验，详情见下文。Pi 的扩展 UI 请求不经过这一 MCP 表单通道。 |

`elicitation.ts` 按当前 SDK 的 MCP primitive form schema 支持 string、number、integer、boolean、单选 enum、带 const/title 的 oneOf、多选字符串枚举，以及 description、required、default、长度/数值/选项数限制与 email/uri/date/date-time 格式。默认值进入初始表单；可选项清除后保持缺省，空值不自动变成 `0` 或 `false`。接受时由界面和适配器边界分别验证，返回真实数字、布尔和数组，不统一转成字符串；无法准确表示的整数与不支持的 schema 字段/约束会明确报错并阻止接受，拒绝仍可用。任意嵌套对象、通用 JSON Schema 和 Codex OpenAI 扩展表单没有自动兼容：只有符合已支持 schema 的表单可以提交。URL 模式显示原生请求说明与授权链接并返回决定；链接在系统浏览器打开，不实现内嵌登录、设备认证或完整 URL elicitation 流程。

输入区尚未连接原生 slash-command 发现、自动补全或专用执行入口；文本中的 `/...` 仍作为普通消息交给 CLI，不能据此认为所有原生命令可用。会话树分支、fork/rollback/checkpoint 和队列逐条编辑没有统一界面；执行中消息已支持 auto/queue/steer/restart，Codex/Pi 使用原生引导，其余后端排队或明确报不支持。Pi 只接上述基本扩展 UI 方法，未实现任意 widgets、自定义 React/TUI 视图、原生页眉页脚或扩展编辑器。CLI 的完整插件管理、账号登录、远程资源查看与原生后台任务控制不在当前统一外壳的功能承诺内。

Antigravity ACP 的 elicitation 表单、slash-command 列表、额外 workspace、fork/list 会话和 steer 尚未连接。初始化不宣告表单支持，官方 CLI 可回退为普通聊天问答；遇到未知客户端交互请求明确返回错误，避免无响应。Antigravity 原生标题只同步执行中的 session_info_update，启动时保留已保存标题，不额外恢复会话查询。

OpenCode 尚未连接 slash-command 列表、会话分支/回滚、原生 steer 或 URL elicitation。执行中发送的消息进入 Oint 队列。`session/list` 仅用于刷新 Oint 已知 ID 的标题，不导入外部会话；按项目目录过滤和分页，最多 100 页，不创建或恢复对话。

## 会话与存储

数据位于 `~/.oint/cli-workbench/workbench-v2.json`，也可由绝对路径环境变量 `OINT_HOME` 指定父目录。附件与 Pi 原生会话/派遣扩展位于同一数据目录。

项目保存独立显示名称及可选 `icon`，无图标的旧记录继续使用默认文件夹。名称去除首尾空白后须非空且不超过 160 字符；本地 PNG/JPEG 源图片最多 10 MB，主进程保留比例缩小为最大 128×128px、128 KiB 的 PNG data URI，再随项目保存，不保存源文件路径或远程 URL。带自定义外观重复添加同一规范目录会报错，不覆盖既有项目；旧 `addProject(path)` 调用保留幂等行为。编辑外观不重命名磁盘目录，也不修改会话历史和更新时间。

当前快照为 version 2，保存会话 cwd/workspace、输入队列、独立轮次、任务尝试和结果投递状态。开发阶段不读取、兼容或迁移 version 1 数据。连接记录仍区分五种原生传输；ACP MCP helper 位于 `native/后端/会话 ID`，worktree 位于数据目录的 `worktrees/会话 ID`。

会话名称以 `titleSource` 区分初始占位、首条消息摘要、CLI 原生标题和手动改名；手动改名优先。Claude 通过 SDK `getSessionInfo.customTitle` 读取原生自定义或 AI 标题；Codex 读取 `thread.name` 并监听 `thread/name/updated`；Pi 读取 RPC `get_state.sessionName`、`session_info_changed` 与已记录会话文件中的 `session_info.name`。Codex app-server 和 Pi 默认不会自动生成标题，缺少原生名称时保留应用现有摘要，不发起隐藏模型任务。Pi 文件读取校验原生会话 ID，最多读取 64KiB 文件头与 4MiB 文件尾，过早且超出范围的名称可能无法读取。

启动及 CLI 重新检测后，只读刷新已知、空闲且连接信息匹配的会话；不导入其他原生会话，不启动或恢复对话，也不修改 CLI 配置。宿主以刷新代次及原名称、更新时间、原生 ID 校验迟到结果，防止覆盖较新刷新、手动改名或运行期间的新状态；元数据刷新只更新名称及来源，不影响会话排序或消息完成时间。

Oint 会话 ID 与 CLI session/thread ID 分开保存。原生连接记录后端、可执行文件路径、传输类型及版本；切换 CLI 路径后不能用新安装直接恢复旧原生会话。同路径升级允许尝试恢复并记录版本。

宿主保存消息、工具活动、父子关系和派遣结局。应用异常退出后的未完成执行标记为已中断；用户手动发送新消息继续，不自动重放未知结局的输入或工具操作。停止或恢复时保留工具最后上报的原生状态与输出，不把未知结局统一改成工具失败；界面停止动画并显示未收到完成结果，明确的原生任务停止/中断状态使用中性标签。损坏数据保留并报错，保存失败停止活动执行并禁止新提交。

只管理从 Oint 创建的会话。旧版数据库、配置及凭据不读取、不迁移、不删除。

## 派遣、队列与结果投递

`oint_delegate` 的统一 schema 定义 delegate/send/list/read/status/wait/cancel/capabilities。一个会话可以创建多个同 CLI 或跨 CLI 子代理；所有应用子会话也注册编排工具，支持嵌套。调用只传显式任务、背景和文件引用，不隐式复制整个父历史。继续已有子会话保留原生 ID，每次工作建立新任务/attempt/turn，旧结果保持原样。

`SessionScheduler` 只限制一个产品会话的原生轮次串行；不同会话可并发。`auto` 在 Codex/Pi 支持时原生 steer，否则排队；`queue`、`steer`、`restart` 可显式选择。明确不支持的 RPC 才允许回退，超时等不确定结局不重复发送。新上下文清除原生连接引用后启动新 CLI 会话，产品历史保留。

接受任务先保存 session/task/queue，再创建 worktree 或执行 CLI。默认 async 立即返回引用；wait 默认 30 秒、最多 45 秒，遇到审批/超时返回当前状态，子任务继续运行。父轮次完成后子代理仍可工作；有后代未结束的任务标为 waiting-child。通知经 pending → claimed（绑定接收轮次）→ acknowledged；接收轮次失败标为 delivered，避免把可能已被模型消费的消息自动重放。重启标记中断、挂起队列，不自动启动未知结局工作。

每个工具请求通过 parentTurnId/requestId 和输入摘要去重。续接和用户发送按目标会话串行接受。祖先会话可控制自己后代；续接后代的结果回到实际发起者，子会话的原父子关系保留。停止先阻止新增后代/唤醒并清理队列，再级联中止；只取消排队 taskId 不误停当前任务或兄弟。审批仍由真实子会话持有，父方收到注意通知，过期通知不重放。

Windows Job Object 管理本次启动的 CLI 及后代。原生轮次结束后仍须确认受管进程退出；失败标记 interrupted 并封锁同目录的新执行。派遣不再暂停父进程。共享目录中应协调修改不同文件；`workspace=worktree` 从父 HEAD 创建 Git 分支和独立目录，不带未提交修改，不自动回滚、合并或删除。

## 右侧查看与权限

顶部最小化前的按钮控制右栏。默认文件页使用当前选中会话的实际 cwd；目录懒加载，文本和图片有读取上限，路径经过 realpath containment 校验。Agents 页按会话聚合并显示历史任务、父子层级、模型、真实状态和审批。应用子会话直接复用 Conversation/composer；原生子代理的正文、思考和工具独立展示，只读。多个已打开详情和文件根保持挂载；关闭标签与停止执行分开，窄窗口使用覆盖层。

权限上限保存于子会话，后续原生模式变化不会放宽该上限。跨 CLI 按目标能力映射 plan/read-only 或逐工具确认；显式更宽或未知自定义模式被拒绝。Pi 委派扩展提供只读工具白名单或逐工具确认；OpenCode 委派以本次进程 inline config 设置全局及所选 agent 规则，不写用户配置。原生插件、持久批准与系统沙箱实现各不相同，应用的模式映射不能宣称为统一系统级隔离。详见 [编排说明](orchestration.md)。

关窗隐藏到托盘，任务继续运行。明确退出时若有任务，提示用户后停止受管执行。退出阶段不再接收新任务；清理失败时可查看记录并重试退出。主进程崩溃由进程所属关系触发后代清理。

图片作为原生图片输入；普通文件以导入后的本地路径提供给 CLI，由原生工具与权限读取。

## 开发验证

运行命令见 [README](../README.md#开发与验证)，本阶段实际结果与已知限制见 [验证记录](verification.md)。修改适配器时应验证原生会话 ID、工具结果回传、审批、取消和后台进程清理；协议夹具通过不能替代真实模型验证。

## 设计参考

- [T3 Code](https://github.com/pingdotgg/t3code)：原生后端适配、产品会话与原生会话分离。
- 过程分组与运行提示也参考 T3 Code 的 [MessagesTimeline](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/MessagesTimeline.logic.ts) 和 [TimelineWorkGroupRows](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)，以及开源 Codex CLI 的 [状态提示](https://github.com/openai/codex/blob/main/codex-rs/tui/src/status_indicator_widget.rs)。
- [Orca](https://github.com/stablyai/orca)：结构化会话、进程与恢复边界。
- [Herdr Core](https://github.com/herdrdev/herdr-core) 与 [Herdr App](https://github.com/herdrdev/herdr-app)：本机派遣、父子关系及窗口与执行生命周期分离。
- [Codex App Server](https://developers.openai.com/codex/app-server)、[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)、[Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)：原生接入协议。
- [Antigravity ACP](https://antigravity.google/docs/cli/acp/)、[编辑器接入与限制](https://antigravity.google/docs/ide/extensions/acp)、[ACP 会话配置](https://agentclientprotocol.com/protocol/session-config-options)：第四后端的官方接口、认证和选项语义。
- [shadcn/ui AI Elements](https://ui.shadcn.com/docs/ai-elements)：直接使用官方 [Chat](https://ui.shadcn.com/docs/ai-elements/base/chat)、[Message](https://ui.shadcn.com/docs/ai-elements/base/message)、[Prompt Input](https://ui.shadcn.com/docs/ai-elements/base/prompt-input)、[Reasoning](https://ui.shadcn.com/docs/ai-elements/base/reasoning)、[Tool](https://ui.shadcn.com/docs/ai-elements/base/tool)、[Chain of Thought](https://ui.shadcn.com/docs/ai-elements/base/chain-of-thought)、[Plan](https://ui.shadcn.com/docs/ai-elements/base/plan)、[Subagent](https://ui.shadcn.com/docs/ai-elements/base/subagent)、[Terminal](https://ui.shadcn.com/docs/ai-elements/base/terminal) 与 [Sources](https://ui.shadcn.com/docs/ai-elements/base/sources) 的组合模式。Markdown 使用 [Code Block](https://ui.shadcn.com/docs/components/base/code-block#markdown) 中的 Streamdown 示例。源码来源和许可证见 [第三方声明](../THIRD_PARTY_NOTICES.md)。
- [shadcn/ui Base UI](https://ui.shadcn.com/docs/components/base/combobox)：通用组件采用 `base-nova` 源码，模型/项目使用 Combobox，短选项使用 Select。

实施前问答、替代方案及原始探针报告可在 Git 历史中回溯。
