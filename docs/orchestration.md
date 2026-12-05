# 本地子代理编排与右侧栏

当前实现面向同一台 Windows 机器上的 Claude Code、Codex、Pi、Antigravity CLI 和 OpenCode。五种 CLI 通过各自原生工具通道调用统一的 `oint_delegate`。工具在可用会话中注册，不需要额外开启实验功能。模型是否调用工具仍取决于任务、模型行为及原生配置。

一个会话可以同时创建多个同 CLI 或跨 CLI 子会话，子会话也可以继续委派。每个子会话拥有自己的原生上下文、工作目录、历史和输入队列。不同会话可并行，同一会话的原生轮次串行；没有旧实现的单子任务槽位、只能跨 CLI 或禁止嵌套限制。

## 日常使用

在普通会话中可以要求：“同时创建两个 Codex 子代理，一个检查调度与取消，一个检查界面，完成后汇总。”继续工作时可以要求：“继续刚才的界面子会话，补充窄窗口验证。”必要背景、文件和期望结果应写进任务；委派不会隐式复制整个父会话历史。

顶部最小化按钮前的右栏按钮展开或收起面板。宽窗口默认打开，窄窗口使用覆盖层；用户的开关偏好会保存。首次进入会话时默认显示文件页：

- 文件树参照 [shadcn/ui AI Elements File Tree](https://ui.shadcn.com/docs/ai-elements/base/file-tree) 的组合模式，使用现有 Base UI Collapsible、Button 等组件。目录按需加载，可刷新、选择文件并查看文本或图片。
- 文件根跟随当前会话；在右侧选中子代理后，文件页跟随该子代理实际 `cwd`，包括独立 worktree。模型目录查询和工具图片预览也使用该目录。
- 子代理页汇总当前会话的应用后代与这些会话中的原生子代理，显示来源、模型、所属父方和实际状态。应用子会话按会话聚合，多次委派保留各自任务历史。
- 聊天里的连续子代理显示成一行：1–3 个为胶囊，左侧头像、右侧派遣指令，长文字以省略号截断；4 个及以上只显示圆形头像。头像右下角状态点为绿（执行中）、蓝（已完成）、灰（已取消）、红（失败）；没有收到原生完成状态时使用灰色空心点，并明确提示未确认。悬浮或键盘聚焦查看完整指令与状态。
- 点击整个胶囊或头像、左侧子会话或列表项，在右侧打开对应执行。聊天条目没有独立的“查看执行”按钮或展开操作。连续工具按实际子会话身份去重，不跨越中间正文或普通工具合组；同一子会话不同阶段的派遣指令仍保留在各自位置。主聊天保留父会话；详情另有在主区打开入口。
- 应用创建的子会话可直接发送消息、导入附件、处理审批、调整空闲会话配置和停止。CLI 原生子代理只展示协议实际返回的内容，没有独立输入框。
- 同一父会话下多个已打开的执行详情保持挂载，切换标签保留草稿、滚动和展开状态；关闭标签只关闭视图。切换父会话保留各自的选择及草稿，但不承诺跨父会话重挂载后的全部滚动位置。

文件读取只接受宿主识别的项目/会话和相对路径；拒绝目录穿越、绝对路径、Windows ADS 与解析后越界的链接。单目录最多 2,000 项，文本上限 512 KiB，文件页图片上限 8 MiB；超限和二进制文件显示明确状态。工具图片只读取已记录工具路径，另有 20 MiB 上限。

## 工具协议

契约定义在 `src/main/workbench/backend.ts` 的 `ORCHESTRATION_INPUT`，由同一份 schema 生成各后端工具定义。返回值包含 `taskId`、`childSessionId`、`status`、`text`；部分动作另有 `data` 或 `delivery`。查询动作的顶层 `status=completed` 表示查询完成，实际任务状态在其数据中。

| action | 输入与行为 |
| --- | --- |
| `delegate` | 必须有 `task`；可选 backend/model/reasoningEffort/permissionMode/agent、context/files/expectedResult、workspace。创建新的独立子会话和任务。省略 backend 使用调用方后端；不能同时指定已有 childSessionId/taskId。 |
| `send` | 必须有 `childSessionId` 和 `task`，继续当前会话拥有的后代。保留原生上下文；新一轮工作创建新任务。运行中成功 steer 属于当前任务。不能改变已有会话的 backend。 |
| `list` | 列出应用创建的后代会话、父子关系、cwd、排队数与各次任务。 |
| `read` | 读取后代会话、最近 50 条产品消息及任务结果，既可以传 childSessionId，也可由 taskId 定位。 |
| `status` | 以 taskId 查看一次执行，或以 childSessionId 查看最新任务，同时返回该子会话实际待处理审批。 |
| `wait` | 等待指定任务；默认 30 秒、最多 45 秒。超时或等待审批时返回当前状态，任务继续运行。 |
| `cancel` | 取消指定任务，或目标会话的最新活动任务。仅取消尚在队列的 taskId 时不影响当前执行；取消执行中的任务会停止该子会话及其后代，并清空其队列。 |
| `capabilities` | 返回已检测 CLI、可用性、模型和原生选项、支持的工作空间模式及 live steering 能力；目录读取失败单独报告。 |

省略 action 时，有 childSessionId 即续接，否则创建。控制范围仅限调用会话的后代；不能凭 ID 接管其他根会话。祖先续接孙会话时，结果回到实际发起者，原会话父子关系保持。

```json
{
  "action": "delegate",
  "backend": "codex",
  "task": "检查并修复队列取消竞态",
  "context": "另一个子代理负责 UI，请只修改后端调度模块。",
  "files": ["src/main/workbench/host.ts"],
  "expectedResult": "说明修改与验证结果",
  "workspace": "worktree",
  "mode": "async"
}
```

```json
{
  "action": "send",
  "childSessionId": "之前返回的子会话 ID",
  "task": "继续补充失败恢复的测试",
  "sendMode": "queue",
  "mode": "wait",
  "timeoutMs": 30000
}
```

默认 `mode=async` 保存任务后立即返回引用；完成后由宿主投递。`mode=wait` 可直接返回终态结果；等待超时后自动启用完成通知，无需重新派遣相同任务或写轮询循环。

## 忙时消息与新上下文

| sendMode | 行为 |
| --- | --- |
| `auto` | 空闲即开始；运行中尝试原生 steer，明确不支持时进入队列。 |
| `queue` | 保存输入，等当前轮次和它的进程清理结束后继续。 |
| `steer` | 要求当前有执行且原生后端支持，否则报错。Codex 使用 `turn/steer`，Pi 使用 RPC `steer`。 |
| `restart` | 停止当前执行和后代，确认清理后使用原生上下文开始新轮次；旧任务保留取消结果。 |

Claude、Antigravity 和 OpenCode 当前没有 Oint live-steer 接口，`auto` 会排队。Codex 只有明确的 RPC method-not-found 才允许回退；超时等接受情况不明的错误会向调用方返回，避免同一消息再次入队。UI 的带附件消息进入队列，不能作为纯文本 steer。

`freshContext=true` 在同一个 Oint 会话中清除原生恢复引用，开始新的 CLI 上下文；产品历史仍可查看。它可以配合 queue 或 restart，不能配合 steer。继续已有会话时，模型/Agent/权限通过该会话的空闲配置入口修改；send 不把创建参数当成隐式重配置。

## 任务、结果与停止

会话 ID 标识长期对话；turnId 标识一次原生轮次；taskId/attemptId 标识一次委派工作。工具请求使用父 turnId、原生 requestId 和输入摘要去重，相同请求返回同一接受结果，改变输入会报错。不同 native MCP 请求可以并行，父进程保持响应。

宿主先保存会话、任务和队列，再创建 worktree 或启动 CLI。父代理结束当前回答后，子代理继续执行。子任务本轮完成但仍有后代或未处理结果时进入 `waiting-child`；汇总后才结束该任务。一次任务的结果不会被普通排队的下一次任务覆盖。

```mermaid
sequenceDiagram
    participant P as 父会话
    participant H as Oint 宿主
    participant A as 子会话 A
    participant B as 子会话 B
    P->>H: delegate(A) / delegate(B)
    H->>H: 保存会话、任务与队列
    H-->>P: 两组 taskId / childSessionId
    par 独立会话执行
        H->>A: 原生 CLI 轮次
    and
        H->>B: 原生 CLI 轮次
    end
    A-->>H: 结果与停止确认
    H->>H: 保存 pending 回执
    H->>P: 当前轮次结束后投递结果
    P-->>H: 汇总轮次结束
    H->>H: 记录回执状态
```

投递区分 `pending`（未领取）、`claimed`（绑定接收轮次）、`acknowledged`（接收轮次成功或父方已通过工具查询取得完成结果）、`delivered`（该轮次失败，消费情况不明）和 `disposed`（停止后不再唤醒）。待投递结果可以合并为一次父方内部输入；父方通过 `list/read/status/wait/cancel` 取得终态结果时确认收件，不再为同一结果额外唤醒父会话。祖先查看其他父方的后代结果，不会消费该父方的待投递通知。这里的 acknowledged 不能证明模型理解了每条消息，也不保证外部工具副作用恰好执行一次。

子代理回执与审批注意通知均由 Oint 宿主生成，只流入模型执行，不作为用户消息写入产品聊天，也不计入用户待发送消息。执行轮次记录 `internal=subagent-results/subagent-attention`，保留执行状态与耗时。父方已经回答、异步子代理之后才结束时，仍可通过内部轮次汇总新结果；通知明确要求不要复述回执 JSON 或重复已处理的回答。启动时针对当前 v2 中曾误存的回执，以持久化的投递轮次、任务和子会话 ID 精确修复，不按文字前缀删除用户真正发送的内容，也不会触发模型执行。

审批归真实执行子会话所有。父会话收到需要用户处理的通知，右侧可处理该子会话的请求；模型不能通过编排 API 代替用户批准。失效审批通知在出队时丢弃。

用户停止父会话时先禁止新的后代与自动唤醒，再清空队列并级联停止后代。停止一个子会话不停止兄弟。关闭详情标签、关闭右栏与停止是独立操作。原生轮次结束、任务完成和受管进程退出分别确认；停止/清理无法确认时显示 interrupted，并阻止同目录新任务启动。

重启后未完成任务标记 interrupted，队列暂停，已领取但结果不明的投递不盲目重放；待送达结果保留，应用不会自行调用模型恢复工作。用户需查看状态后明确继续。没有导入任意外部 CLI 会话的功能。

## 工作目录与权限

`workspace=shared` 使用调用方当前 cwd，允许多个会话并行；协调者应分配不同文件或安排修改顺序。`workspace=worktree` 通过 Git 从父 checkout 的 HEAD 创建 `oint/agent-<会话 ID>` 分支，目录位于应用数据下的 `worktrees/<会话 ID>`。它不携带未提交修改，不自动初始化仓库，也不自动合并、回滚或删除；删除会话仍保留工作文件。

子会话持久保存 `permissionCeiling`。创建、续接和 UI 配置经过父限制与子上限检查；空值规范为目标 CLI 可表达的受限/默认模式，不借目标 CLI 的宽松默认值提权。

- Claude/Antigravity 使用原生 plan/default 等模式；Codex 使用实际解析的 sandbox 与批准设置，并向宿主报告有效模式。
- Pi 没有原生权限档位枚举。委派扩展额外使用 `tool_call` 守卫：只读白名单或逐工具用户确认；这些是 Oint 的内部委派策略，不作为虚构的 Pi 原生菜单项。
- OpenCode 子进程通过 `OPENCODE_CONFIG_CONTENT` 合并本轮限制，在全局和选中 agent 上设置规则；只读允许读取及受控编排工具，交互模式逐工具询问。不写用户配置文件。

跨 CLI 的 plan、批准模式和系统沙箱并非等价。这里保证 Oint 配置与工具入口不主动扩大已知权限；原生插件、托管配置、已有批准、原生子代理的继承行为仍由各 CLI 决定，不构成统一操作系统沙箱。本轮未对五家真实模型和所有原生插件组合进行权限穿透验收。

## 参考与范围

固定提交及源码证据分别见 [T3 Code](t3code-orchestration-research.md)、[Orca](orca-orchestration-research.md) 和 [Herdr](herdr-orchestration-research.md)。调研阅读了文档、实现与测试，没有运行三个参考产品。

| 参考 | 当前采用的设计 | 明确差异 |
| --- | --- | --- |
| T3 Code | 应用子会话可交互、原生子代理只读；异步委派、有限等待、续接、持久结果、worktree、右侧保留多详情 | 尚无远程机器、任意已有根会话互发、side chat/fork、外部编排 MCP 服务、完整终端/编辑器工作区、标签排序/重新打开。 |
| Orca | 区分任务与执行尝试，持久接受与结果回执，续接串行，停止前禁止新建后代，进程未确认退出不假定成功 | 没有引入 Run DAG、gate、广播或远程 mailbox。Oint 停止父会话级联后代；Orca 的通用 Stop all 与 worker-stop 范围不同。 |
| Herdr | 运行和查看分离、嵌套关系、审批注意通知、有限等待和真实状态 | Oint 使用结构化原生协议；没有改为持久 PTY、终端按键输入或 OSC 状态抓取。正常完成结果由宿主投递，不依赖子模型主动发信。 |

存储已切换为 `workbench-v2.json`。这是开发阶段重写：不读取、不迁移 `workbench-v1.json`，旧文件也不自动删除。默认路径、启动方式见 [README](../README.md)，检查结果及未验证项见 [验证记录](verification.md)。
