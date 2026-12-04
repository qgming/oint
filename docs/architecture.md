# Oint 工作台架构

Oint 为 Windows 本机 Claude Code、Codex、Pi 提供统一对话页面。Agent 的模型循环、上下文、工具、Skills、MCP 和原生子代理由 CLI 管理；Oint 管理项目、会话、审批展示、受管进程和跨 CLI 派遣。产品术语见 [术语表](../GLOSSARY.md)，选型取舍见 [架构决策](adr/0001-local-cli-workbench.md)。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `src/shared/workbench.ts` | 项目、会话、消息、审批、子任务与 IPC 契约 |
| `src/main/index.ts` | Electron 窗口、托盘、应用退出与宿主组装 |
| `src/preload/index.ts` | 向隔离的渲染进程暴露白名单 API |
| `src/main/workbench/host.ts` | 会话状态、事件投影、审批、派遣、取消和恢复 |
| `src/main/workbench/store.ts` | 版本化数据、校验与原子保存 |
| `src/main/workbench/scheduler.ts` | 项目目录解析与执行排队 |
| `src/main/workbench/adapters/` | 原生协议、派遣工具与受管进程 |
| `src/main/workbench/discovery.ts` | CLI 路径、npm shim、版本基线与可用性 |
| `src/main/workbench/options.ts` | 按项目读取 CLI 原生模型、权限选项和配置默认值 |
| `src/main/workbench/io.ts`、`ipc.ts` | 附件导入与 IPC 请求校验 |
| `src/renderer/workbench/` | 项目导航、聊天、审批、子代理与设置界面 |

渲染进程通过 `window.oint` 获取快照并订阅更新，不直接启动 CLI。快照带 revision，界面忽略过时更新。新增产品字段先修改共享契约，再连接宿主、preload 和界面。

## 原生接入

| 后端 | 接口 | Oint 派遣入口 | 最低稳定版本 |
| --- | --- | --- | --- |
| Claude Code | Claude Agent SDK，指定用户安装的可执行文件 | 会话内 MCP 工具 | 2.1.336 |
| Codex | `codex app-server --listen stdio://` | 动态工具 | 0.174.0 |
| Pi | `pi --mode rpc` | 按会话生成的轻量扩展 | 1.8.0 |

三家共用 `BackendAdapter` 与 `BackendHooks` 契约，将原生事件映射为文本、工具、审批和原生会话引用。工具名为 `oint_delegate`，结果通过原生工具响应进入父 Agent 上下文。当前没有 ACP 桥接或 Oint 自建模型循环。

CLI 登录、模型和工具配置由用户已安装的 CLI 管理。Oint 不安装或升级 CLI，不复制凭据，不使用 SDK 附带的备用 Claude CLI。版本低于基线、预发布版或无法解析的版本会标记为不可用；新版本的协议兼容性仍需验证。

设置与新建会话按需读取选项：Claude 使用 SDK 初始化模型列表、配置解析和已安装 CLI 的权限参数；Codex 使用 `model/list`、`permissionProfile/list` 与 `config/read`；Pi 使用 RPC 的 `get_available_models` 和 `get_state`，保留提供方标识以区分同名模型。读取过程不发送任务，也不将凭据返回界面。Pi 未提供原生权限模式枚举，不人为添加权限档位。

模型、思考强度和权限的空值表示跟随 CLI。新会话省略覆盖参数；恢复会话时需要清除原生保存的旧覆盖：Claude 在释放用户消息前应用会话级配置控制；Codex 用无任务的 ephemeral thread 解析当前配置，再用于 `thread/resume`；Pi 用 `--no-session` 查询所选模型的默认思考强度，再传入恢复进程。不会写入 CLI 的用户设置。读取到只读模式后仍禁止跨 CLI 派遣，Claude 也检查原生工具事件中的计划模式。Codex 在根线程建立时注册派遣工具，由每轮实际权限控制是否允许执行，以支持后续权限切换。界面翻译权限和已知思考档位名称，原生标识不变；用户自定义权限档位保留其名称。

界面采用黑白灰主题。品牌图标使用 `@lobehub/icons` 的 `ClaudeCode.Color`、`Codex.Color` 与 `Pi`；Pi 通过 `currentColor` 随浅色和深色主题切换。主题、语言、模型与权限立即保存，CLI 路径单独保存并检测。

## 对话组件

`Conversation.tsx` 使用 `@assistant-ui/react` 的 `useExternalStoreRuntime`，把宿主快照投影到 Thread、Message、Composer、Attachment、ActionBar primitives。`@assistant-ui/react-markdown` 负责流式 Markdown；审批和跨 CLI 派遣卡片继续使用 Oint 的原生契约。assistant-ui 只管理界面交互，执行和消息持久化仍由宿主管理。

`conversation-runtime.ts` 将有序 `parts` 和工具 ID 引用转换为消息内容；旧消息保留聚合字段的读取路径。工具的临时输出使用 preliminary result，在结束前持续刷新。消息记录保存完成、取消或错误结局。

输入框配置按模型原生元数据提供思考强度，通过 `configureSession` 保存。切换模型清空显式思考强度，正在运行、排队和子会话不允许修改。附件适配器通过 IPC 复制本地文件或导入剪贴板字节；图片预览仅允许导入目录内的栅格图。草稿在本次应用运行中按会话保存；迟到的附件导入和发送失败合并回原会话，并保留新输入的文字。不承诺重启后的草稿恢复。

上下文展示参考 assistant-ui Context display element，使用 Claude 原生 context summary、Codex 最新请求 tokenUsage、Pi contextUsage；没有原生读数时隐藏，没有容量时只显示 token 数。原生估算注明来源，不累加历史请求作为上下文占用。

## 会话与存储

数据位于 `~/.oint/cli-workbench/workbench-v1.json`，也可由绝对路径环境变量 `OINT_HOME` 指定父目录。附件与 Pi 原生会话/派遣扩展位于同一数据目录。

Oint 会话 ID 与 CLI session/thread ID 分开保存。原生连接记录后端、可执行文件路径、传输类型及版本；切换 CLI 路径后不能用新安装直接恢复旧原生会话。同路径升级允许尝试恢复并记录版本。

宿主保存消息、工具活动、父子关系和派遣结局。应用异常退出后的未完成执行标记为已中断；用户手动发送新消息继续，不自动重放未知结局的输入或工具操作。损坏数据保留并报错，保存失败停止活动执行并禁止新提交。

只管理从 Oint 创建的会话。旧版数据库、配置及凭据不读取、不迁移、不删除。

## 派遣与执行顺序

父 Agent 显式提供目标后端、任务、背景、文件和预期结果，可指定同一父会话已有的子会话继续工作。宿主校验项目、父子身份与后端，按原生工具调用 ID 去重。

- 只允许一层跨 CLI 派遣，每个父会话同一时间最多一个活跃子任务。子会话不能再次派遣，也不能在界面独立发送任务。
- 同一 realpath 规范目录的执行链排队，Windows 路径忽略大小写。子任务继承父执行链的目录占用，不重新排队获取同一个锁；不同目录独立执行。
- Windows Job Object 归属本次启动的 CLI 及其后代，包括脱离父 shell 的后台进程。派遣前暂停父 Job 的所有执行成员，子任务确认结束后再恢复。
- 原生轮次结束不代表后台进程已经结束。退出清理确认 Job 的活跃进程数为零；停止未确认则封锁目录并中断父链，不交回执行权。
- 停止父会话级联停止子任务；单独停止子任务将取消结果交回父方。迟到结果不会自动唤醒已取消的父轮次。

这是 Oint 受管进程的执行顺序约束，不是系统沙箱。外部终端、其他编辑器和远端服务不在控制范围内；不自动创建 worktree、回滚文件或合并修改。

## 权限与生命周期

各 CLI 使用自己的权限与原生审批。子会话使用目标后端的权限配置；Claude plan、Codex read-only 禁用派遣，避免借子代理绕过限制。Pi 按当前用户权限执行，没有默认逐工具审批或系统沙箱。

关窗隐藏到托盘，任务继续运行。明确退出时若有任务，提示用户后停止受管执行。退出阶段不再接收新任务；清理失败时可查看记录并重试退出。主进程崩溃由进程所属关系触发后代清理。

图片作为原生图片输入；普通文件以导入后的本地路径提供给 CLI，由原生工具与权限读取。

## 开发验证

运行命令见 [README](../README.md#开发与验证)，本阶段实际结果与已知限制见 [验证记录](verification.md)。修改适配器时应验证原生会话 ID、工具结果回传、审批、取消和后台进程清理；协议夹具通过不能替代真实模型验证。

## 设计参考

- [T3 Code](https://github.com/pingdotgg/t3code)：原生后端适配、产品会话与原生会话分离。
- [Orca](https://github.com/stablyai/orca)：结构化会话、进程与恢复边界。
- [Herdr Core](https://github.com/herdrdev/herdr-core) 与 [Herdr App](https://github.com/herdrdev/herdr-app)：本机派遣、父子关系及窗口与执行生命周期分离。
- [Codex App Server](https://developers.openai.com/codex/app-server)、[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)、[Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)：原生接入协议。
- [assistant-ui 文档](https://www.assistant-ui.com/docs)：External Store Runtime、Thread、Composer、消息、附件与 Markdown 组件；上下文展示参考其 Context display element。

实施前问答、替代方案及原始探针报告可在 Git 历史中回溯。
