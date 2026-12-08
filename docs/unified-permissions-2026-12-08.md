# 统一 CLI 权限控制：调研与实现

调研日期：2026-12-08。此文记录实际读取的参考源码、当前接入版本、Oint 的行为及验证边界。

## 产品语义

Oint 对 Claude Code、Codex、Pi、Antigravity、OpenCode 暴露同一组产品权限，独立于原生模式名称、模型和 OpenCode Agent 选择。

| 产品 ID | 界面 | 自动处理 | 请求用户批准 |
| --- | --- | --- | --- |
| `ask-for-approval` | 请求批准 | 普通读取、搜索、计划记录 | 编辑、命令、未知工具，以及敏感或工作区外路径 |
| `auto-edit` | 自动编辑 | 普通读取、工作区内普通文件创建/修改、已识别的常规检查 | 删除/移动、敏感文件、工作区外路径、未知或复合命令、额外网络授权 |
| `full-access` | 完全访问 | 所有权限请求 | 无权限确认；真实任务问题、登录和数据表单仍交互 |

初始模式为“自动编辑”，可在「设置 → 智能体 → 默认权限」修改。这里的“自动编辑”按操作、路径、命令内容判断，不使用模型自动审查。未知风险需要确认。`npm test`、`pnpm run typecheck`、`git status --short` 等属于已识别检查；运行测试/构建会执行项目代码，因此该模式适用于信任项目代码的工作区，不能视为代码沙箱。

`full-access` 表示 Oint 自动授予 CLI 向它请求的权限；它不能授予操作系统账户没有的权限、覆盖组织强制策略或使协议未提供的允许选项出现。CLI 的工具错误、登录失败或硬性拒绝仍会返回错误。

## t3code：四种模式的具体实现

参考仓库 [pingdotgg/t3code](https://github.com/pingdotgg/t3code)，读取提交 `d6af543d8fe027daae8034d1edc6daa10ba3768b`。

| t3code ID | 含义 | Oint 对应 |
| --- | --- | --- |
| `approval-required` | Supervised | 请求批准 |
| `auto-accept-edits` | Auto-accept edits | 自动编辑 |
| `auto` | 原生自动审批/审查，例如 Codex `auto_review`、Claude `auto` | 不新增此模式，避免与自动编辑混淆 |
| `full-access` | Full access | 完全访问 |

关键源码与结论：

1. [providerPolicy.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/packages/contracts/src/providerPolicy.ts) 定义四种运行权限及等级，将 `interactionMode`（default/plan）独立建模。[用户文档](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/docs/user/permission-modes.md) 明确问题输入不等同于权限确认，且原生后端存在差异。t3code 默认 Full access；Oint 采用自动编辑作为初始值，可在智能体设置顶部统一修改新会话的默认权限。
2. [RuntimePolicy.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/RuntimePolicy.ts) 每次运行解析策略、工作目录、后端能力和权限上限。不支持的模式保守收窄。
3. [delegatedTaskModes.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/mcp/delegatedTaskModes.ts) 检查子任务不能高于父任务；隐式继承遇到不支持的模式会收窄，显式指定不支持模式会报错。
4. [ProviderSessionTransitionPolicy.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts) 对运行权限变更采用 `restart_and_resume`，防止原生会话继续使用旧策略。Oint 本身每轮启动/恢复后端，配置在下一轮生效，并重新注入统一策略。
5. [CodexAdapterV2.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts) 将 supervised 映射为 `untrusted + readOnly`，auto-edit 为 `on-request + workspaceWrite`，auto 为 `on-request + auto_review + workspaceWrite`。Full access 使用 granular approval，而非 `never`，保留 MCP elicitation，避免原生端提前拒绝需要用户填写的信息。
6. [ClaudeAdapterV2.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts) 映射到 `default / acceptEdits / auto / bypassPermissions`，区分工具审批、计划模式与真实问题。`acceptEdits` 可跳过普通编辑的 `canUseTool`，因此不能仅靠这个回调实现更严格的路径与风险分类。
7. [ACP clientPolicy.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/packages/provider-acp/src/server/clientPolicy.ts) 从工具 kind、locations、diff、rawInput 提取修改路径，解析真实路径与已有祖先，验证工作区范围；缺失或无法解释的路径不自动放行。审批选择依赖协议 kind，不依赖显示文案。t3code 将 edit/delete/move 都视为 mutation；Oint 根据本次需求对删除/移动要求批准。
8. [AntigravityAcpSupport.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/provider/acp/AntigravityAcpSupport.ts) 处理原生不接受 `yolo / auto_edit` 的情况，退回 `default` 并在客户端决策。不能假定通用 ACP 名称就是 CLI 支持的模式。
9. [OpenCode v2 adapter.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/packages/provider-opencode/src/server/v2/adapter.ts) 通过 session permissions 规则设置 shell/edit/external_directory，完整访问为 catchall allow；工具授权、会话 grants、计划路径和 MCP 范围另行处理。调用 `session.update` 重新写规则，并为子会话应用相同策略。Oint 使用 ACP，采用会话内配置与原生插件接入相同权限评估点。

采用其“产品模式 → 运行策略 → 后端映射 → 审批回调 → 子任务上限”的结构，而不是复制四个名称或假设所有 CLI 的原生语义相同。

## Pipi

参考 [blueberrycongee/pipi](https://github.com/blueberrycongee/pipi)，读取提交 `50bbf5ee1b344910aed8a2e5b31e9c4986dfb212`。

[agents/types.ts](https://github.com/blueberrycongee/pipi/blob/50bbf5ee1b344910aed8a2e5b31e9c4986dfb212/agents/types.ts) 使用 `approval-required / auto-accept-edits / full-access` 三档，直接支持本次三档产品定义。[sidecar/codex-app-server.mjs](https://github.com/blueberrycongee/pipi/blob/50bbf5ee1b344910aed8a2e5b31e9c4986dfb212/sidecar/codex-app-server.mjs) 用 Codex 原生 sandbox/approval 参数适配：full 为 `never + danger-full-access`，auto-edit 为 `on-request + workspace-write`，supervised 为 `untrusted + workspace-write`。

这些映射有参考价值，但单独使用 workspace-write 或旧命令允许规则，无法保证破坏性命令都请求 Oint 审批。因此本次增加应用策略与执行前检查。

## 各 CLI 当前能力与 Oint 适配

本机核对版本：Claude Code **2.1.337** / Agent SDK **0.3.336**，Codex **0.174.0**，Pi **1.8.0**，Antigravity **1.5.24**，OpenCode **2.4.5**。版本检测、初始化与既有协议支持基线保留。

| CLI | 当前权限接口 | Oint 适配 |
| --- | --- | --- |
| Claude Code | SDK permissionMode、PreToolUse、canUseTool | 请求批准→default；自动编辑→acceptEdits；完全访问→bypassPermissions。PreToolUse 先于原生允许规则分类；canUseTool 处理交互；AskUserQuestion 单独处理 |
| Codex | app-server approvalPolicy、permission profiles、hooks | 两种受限模式采用 read-only profile + untrusted；执行前钩子按统一规则审查，PermissionRequest 复用同次已批准操作；完全访问采用 danger-full-access + granular approval |
| Pi | RPC 不提供等价的原生权限档位；extension tool_call 可阻止执行 | 会话扩展通过带令牌的 UI 请求交回 Oint 分类，启动前验证扩展加载；完全访问不注册拦截；原生输入请求保持独立 |
| Antigravity | ACP 模式、request_permission、启动跳过权限参数 | 受限模式使用 default 并由 ACP 回调分类；完全访问使用 --dangerously-skip-permissions，仍收到的权限请求自动允许 |
| OpenCode | v2 permissions 规则、agent transform、permission evaluate hook、ACP request_permission | 会话内 catchall ask/allow，加插件覆盖所有 Agent 并在保存授权之后重新评估；受限模式由共享分类器决定；启动前验证插件加载 |

相关上游入口：[Claude SDK permissions](https://platform.claude.com/docs/en/agent-sdk/permissions)、[Pi extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)、[OpenCode 源码](https://github.com/anomalyco/opencode)、[ACP 请求权限](https://agentclientprotocol.com/protocol/tool-calls)。Antigravity 的接口以本机 `agy acp --help`、实际 ACP 握手和 t3code 实现共同核对，未将未验证的模式名直接写入适配器。

### Codex 历史授权为什么需要额外处理

读取与安装版本一致的 [rust-v0.174.0](https://github.com/openai/codex/tree/rust-v0.174.0)，而不是只依据不断变化的 main：

- [exec_policy.rs](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/core/src/exec_policy.rs)：明确的命令 allow 规则可能产生 Skip，且可 bypass sandbox。因此 `untrusted + read-only` 本身不能保证命令进入审批回调。
- [hook schema](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/hooks/src/schema.rs) 与 [output parser](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/hooks/src/engine/output_parser.rs)：PreToolUse 可拒绝执行，但不能把 `ask` 当成应用审批接口。Oint 钩子通过认证的本机 HTTP 请求等待用户决定，允许时返回空对象继续原生流程，拒绝时返回 deny。
- [config_rules.rs](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/hooks/src/config_rules.rs) 与 [hooks_list.rs](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/tests/suite/v2/hooks_list.rs)：支持会话 flags 的钩子定义和精确 trusted_hash。Oint 用无模型临时线程读取自己的 key/hash，再在实际线程启用并校验。没有设置 `bypass_hook_trust`，也没有改用户 config.toml。
- PermissionRequest 只复用同 session/turn/cwd/tool/input 的已批准操作；网络额外授权、不同参数和新轮次独立判断。桥接失败、超时或取消时阻止操作。Full access 恢复线程时清除 Oint 上轮的受限钩子声明。
- 钩子运行时将已检测 Node 所在目录置于 PATH 首位，并在 Windows 禁用 cmd.exe 从当前目录查找可执行文件；项目内同名 `node.cmd` 不能替换权限桥接运行时。

### 共同风险判断

共享判断位于 `src/main/workbench/permission-policy.ts`：

- 普通文件必须处于真实工作区中；检查已有祖先以识别新文件下的符号链接逃逸。包含 `..`、无法解析、非正常文件 URI、Windows 备用数据流或歧义路径时询问。
- `.git`、`.env*`、SSH/云凭据目录、CLI 设置目录及相关凭据文件不自动编辑。
- 删除、移动和删除型 diff 需要批准；缺失路径的编辑不凭工作目录或展示标题自动放行。
- 常规命令使用有限语法，不执行字符串来判断安全性；复合 shell、解释器、网络命令、Git 写入和未识别参数需要批准。
- ACP 允许选项按 `allow_once / allow_always` 选择，ID 为不透明值；没有允许选项时取消请求。
- MCP 空表单只有携带明确审批元数据时才视为权限请求；完全访问自动接受，受限模式交给用户。真实数据表单、任务问题与 URL 登录继续交互。

## 持久化、界面与子代理

- `src/shared/permissions.ts` 是统一模式、排序、默认值、公共选项和迁移的来源。适配器内部仍可读取原生能力目录。
- 五种 CLI 都展示三种权限，切换模型或 CLI 保持统一策略；设置、会话和待应用配置均支持旧模式迁移。
- 保留历史只读会话和自定义原生模式，避免迁移导致权限提升。历史 OpenCode `plan + 空权限 + ceiling=0` 保持只读。
- 跨 CLI 子会话继承统一策略，检查请求批准 < 自动编辑 < 完全访问。原生别名不能绕过上限，团队重建也选择较低权限。
- 模式在下一轮用户消息生效；恢复会话重新应用当前策略，CLI 默认配置不能覆盖显式选择。

## 验证与边界

自动化覆盖共享分类、敏感路径、符号链接、命令注入、ACP 选项、五种适配器、真实问题与审批分离、会话恢复、持久化迁移和跨 CLI 子任务上限。

最终全量测试：978 项中 961 项通过、17 项按条件跳过、0 项失败。类型检查、lint、生产构建均通过；保留已有的 CSS `!important` lint 提示与打包体积提示。另行启用原生验证，相关 5 项通过；随后对 Node 查找加固再次执行真实 Codex 权限测试，通过。

原生验证分两类：

1. 已安装的 Codex/OpenCode 在不请求模型输出的情况下，接受全部三种模式参数、加载 OpenCode 权限插件、加载并精确信任 Codex 钩子；真实 Pi 进程加载权限扩展并返回带令牌的就绪通知。
2. 真实 Codex 进程连接本地固定 Responses 测试服务，在临时 CODEX_HOME 中保存一条允许规则：无 Oint 钩子时命令实际写入标记文件；启用钩子并拒绝后文件不存在；移除允许规则并在 Oint 批准后正常写入，且不重复触发原生审批。此验证没有付费模型请求，也不修改用户的原生配置。

可重复执行：

```powershell
npm run typecheck
npm run lint
npx vitest run --maxWorkers=4
npm run build
$env:OINT_NATIVE_SMOKE='1'
npx vitest run --project node src/main/workbench/adapters/native-smoke.test.ts -t unified
npx vitest run --project node src/main/workbench/adapters/native-permission-smoke.test.ts
```

没有进行五种 CLI 的付费模型端到端测试。CLI 必须提供相应的审批/拦截接口；已信任的第三方扩展和项目脚本仍是本机代码，统一权限系统不替代操作系统隔离。Antigravity 的受限模式依赖其 ACP 上报的权限请求，未声称拦截未上报的原生操作。OpenCode 的硬 deny、组织管理策略等在更底层仍可能拒绝操作。Codex/Pi/OpenCode 所需拦截能力加载失败时会明确报错，不静默回退到放宽的模式。
