# Orca 多代理编排调研

调研日期：2026-12-05。目标项目已确认为 [stablyai/orca](https://github.com/stablyai/orca)，官网 [orca.dev](https://orca.dev/)，与本项目一样提供多种本地编码 CLI 的统一开发界面。不是 Plotly 的同名工具，也不是第三方 `orca-advanced-orquestration` 扩展。

源码固定于提交 [`91b64aca18c7086f604bcd255fb3c7bdadc0087b`](https://github.com/stablyai/orca/tree/91b64aca18c7086f604bcd255fb3c7bdadc0087b)，该提交日期为 2026-12-05。本报告阅读官方文档、实现与测试，没有启动 Orca 服务或向真实模型派遣任务。T3 Code 对照基于本仓库 [T3 调研](./t3code-orchestration-research.md) 中固定的提交。

## 主要结论

Orca 的当前编排模型是 **Run → Task → Dispatch → Worker/Session**，以持久收件箱协调多个工作代理。Run 是协调者及其工作的命名空间，不是自动调度器；协调者主动创建任务、启动 worker、处理报告、再派发依赖就绪的任务。

多个独立 worker 可以并行；一个 worker 可以继续已有聊天或终端会话，也可以再创建 helper。工作结果、消息交付、会话是否休眠、进程是否已退出分别记录。最值得 Oint 吸收的是身份与幂等记录、续接回执、取消时的创建隔离、待处理审批和“不确定是否退出”的真实状态。

不能把 Orca 当成 T3 的另一套相同 API：Orca 主要是 **mailbox + 显式 worker_done + 资源监管**；T3 更贴近 **应用会话/执行轮次 + task completion delivery**。Oint 已使用结构化 CLI 协议，主模型宜沿用 T3 的 session/run/task 分层，同时吸收 Orca 对进程和恢复边界的处理。

## 核心数据与身份

| 对象 | Orca 实际职责 | Oint 可借鉴的边界 |
| --- | --- | --- |
| Run | 持久 namespace、协调者身份、home inbox、consumer generation；不自动放置和调度 worker | 父会话的“编排活动”不能与一次模型回复混为一谈 |
| Task | 工作说明、依赖、状态、结果；状态为 pending/ready/dispatched/completed/failed/blocked | 一次有明确交付目标的工作，有自己的任务 ID |
| Dispatch | Task 的一次尝试；关联执行者、创建者、原始/重试/后续尝试、权限及进程身份 | 旧尝试迟到的事件不能完成新尝试 |
| Worker resource | 工作目录、终端或结构化聊天、进程 incarnation、拥有权、恢复会话、释放状态 | “应用创建并拥有”与“借用已有用户会话”须分开 |
| Message / Delivery | 邮件及一次消费批次；outstanding/acknowledged/fenced 与 consumer generation | 保存成功、模型收到、模型处理过不是同一个状态 |
| Mutation receipt | 调用方 fingerprint + requestId + method + payloadHash + pending/completed receipt | 调用超时后重试复用已接受操作，不再启动一份工作 |

来源：[记录类型][records]、[Run 创建][run-create]、[消息交付事务][mail-delivery]、[幂等 receipt][receipts]。

## 能力核对

| 功能 | 源码/文档显示的行为 | 注意事项 |
| --- | --- | --- |
| 启用入口 | 官方文档要求 Settings → Experimental 开启 orchestration；默认设置的 `experimentalOrchestrationPanel` 为 false | 这是 Orca 的 UI/文档入口，不能据此推断 Oint 没启用；也不能仅据一个面板开关断言所有运行时 API 都被禁用 |
| 多 worker | 连续或并行调用 `worker-start`；官方操作指南建议独立 worker 一组约 4 个同时启动 | “约 4 个”是技能指导的启动批次建议，未发现它是全局固定并发上限 |
| 同/跨 CLI | `--agent` 指定执行主机启用的 agent；可为 Claude、Codex、Pi、OpenCode、Antigravity 等 | 各 CLI 的模型、effort、结构化聊天、恢复能力不同，不应统一宣称支持 |
| 新建工作 | `run-create`、`task-create`、`worker-start --task`；也可以 `worker-start --spec` 内联建 Task | `worker-start` 等待的是启动/就绪回执，不等待全部工作完成 |
| 复用现有执行者 | `--terminal` 可指向已有 pane；内部还支持结构化 chat 身份 | 借来的用户会话有不同拥有权；不能完成后直接替用户关闭 |
| 继续已完成 worker | `send --to dispatch:<id>` 沿 follow-up lineage 找到最新尝试；建立后续 Task/Dispatch | 可原地复用、恢复已关闭会话、或用早先任务/报告启动全新上下文；回执区分 `follow_up` / `reopened` / `started_fresh` |
| 续接竞态 | 两个 send 同时续接，先接受者拿到 follow-up claim；后一个转成发给该新尝试的邮件 | 不会正常地创建两份相互覆盖的续接 |
| 异步结果 | worker 完成、提问或异常停止后给协调者发消息并唤醒；协调者可以结束当前轮次 | 推荐事件驱动，避免模型自己写轮询脚本消费收件箱 |
| 同步等待 | `check --wait`、`ask --wait`/`--resume` 等等待邮件或问题回复；等待期间 stderr 心跳 | 这不是 T3 的 `delegate(mode:wait)`；不要把 `worker-start` 解释为同步等待任务完成 |
| 忙时消息 | 普通 send 先保存邮件；聊天收到完整消息或进入队列；终端收到安全的 check 提示后由 agent 读信 | 成功回执表示邮件保存，不代表已被模型读过；审批、草稿、恢复、脱离、限流等均可能阻挡交付 |
| 打断当前轮次 | `send --interrupt` 在能力支持时只打断当前 turn，邮件成为下一次输入，保留 provider 进程及已排队用户提示 | 不支持时回退正常邮件，并返回 `not available for this agent (delivered as normal mail)`，不是伪装成功的 steer |
| 原生 steer/restart | 此编排接口主要暴露 ordinary mail 与 best-effort interrupt；续接自行选择复用/恢复/新建 | 未发现与 T3 `auto/queue/steer/restart/freshContext` 一一对应的统一模式参数 |
| 显式完成 | worker 应发送一次 `worker_done`，必须关联 taskId、dispatchId 和 succeeded/failed | “完成一次检查且发现缺陷”仍可 succeeded；失败表示无法完成工作。依赖若必须在检查通过后启动，协调者需读报告判断 |
| 无报告退出 | 已确认终端退出但没 worker_done 时失败本次 Dispatch，Task 通常回 ready；达到断路阈值后 fail | `lost` 不等于已退出；需要继续核实进程，不能自动再启动一份 |
| 嵌套 | helper 的 creator_dispatch_id 指向父尝试，允许子 worker 协调下一级 | 默认最大深度 4，root=0、第一代=1；由用户设置，worker 不能自行提高上限 |
| 嵌套权限 | worker 不能接管自己或祖先的 Run；创建 helper 前检查当前创建者仍有效 | 关系链、调用身份与拥有权都不是任意请求参数可以伪造的 |
| DAG / 决策门 | Task 支持依赖和 ready；gate 阻塞工作直至决策，首次结果保留，相同重放成功，不同答案冲突 | Run 本身没有自动拉起 ready Task 的保证；协调者在唤醒后主动安排 |
| 广播 | `@all`、`@idle`、`@codex` 等受限于发送方所属 Run 的 live Dispatch；不含 owning coordinator | `worker_done` 不能群发；`--run` 不授予成员资格；`@worktree` 是不同范围 |
| 工作目录 | `current`、既有 worktree selector、`new-child`、`new-top-level`；创建经过 runtime 管理并记录副作用 | 新建 worktree 仅适用于 Git；普通文件夹可共享/选既有目录，不会擅自 git init |
| 权限继承 | 结构化 worker 取协调者实际可用权限快照；未真正取得的新权限收窄为 ask；跨 CLI 部分 auto 降为 ask | `own` 跨 CLI 走目标新聊天默认值。未证明所有 TUI 路径都有 T3 那种严格父权限上限，Oint 不应照搬宽松默认 |
| 审批 | 协调者能看到 worker 阻塞并 deny（附理由）；默认只有人能 allow | 用户显式开启 coordinator approvals 后，协调者才可带理由 allow；按执行 worker 的主机设置判断；首个回答生效 |
| 远程 | 已配对 server 可承载 worker；Run 留在 home，按 Dispatch 路由结果、控制及后续工作 | 接收方主机能力、项目身份、repo/workspace 映射及未知结果状态都必须检查，不能用本地路径猜远端 |

来源：[官方编排文档][docs]、[并行启动指导][parallel]、[follow-up 选择][follow-up-choice]、[follow-up 幂等竞争][follow-up]、[打断实现与测试][interrupt]、[交付阻挡原因][holds]、[完成事务][settlement]、[嵌套深度][depth]、[工作空间放置][placement]、[权限继承][permissions]、[审批权限][approval-access]。

## 一条典型工作流

```mermaid
sequenceDiagram
    participant C as 协调者会话
    participant O as Orca Runtime
    participant A as Worker A
    participant B as Worker B
    C->>O: run-create / task-create
    C->>O: worker-start(Task A, Claude)
    O-->>C: Task ID / Dispatch ID / ready
    C->>O: worker-start(Task B, Codex)
    O-->>C: 独立 Task ID / Dispatch ID / ready
    Note over C,B: 协调者结束本轮，worker 并行执行
    A->>O: ask(question)
    O->>C: 持久邮件 + 唤醒
    C->>O: reply(question ID, answer)
    O->>A: 回复邮件 + 唤醒
    B->>O: worker_done(task ID, dispatch ID, outcome)
    O->>O: 校验当前尝试，结算任务，存储投递
    O->>C: 完成邮件 + 唤醒
    C->>O: send(dispatch B, 后续任务)
    O->>B: 复用/恢复会话，新 Task 与 Dispatch
    O-->>C: follow_up / reopened / started_fresh
```

多个 send 指向同一个历史 Dispatch 时，内部查找最新 lineage；若最新尝试仍 active，就作为该尝试的邮件。若已完成并且资源可复用，创建新的后续任务。对无法核实是否仍存活的终端，拒绝启动第二份，不把“pane 找不到”当作“进程已退出”。

## 完成、关闭与停止的三个边界

Orca 官方专门区分三种结束，见 [worker teardown][teardown]：

1. **Settled：任务/尝试已有结果。** worker_done 结算 Task 和 Dispatch；既有终端和进程可能仍活着。
2. **Ended：会话休眠。** 完成后的 agent 休息时才可自动收起；keep-open 会保留，任务结果不变，历史可继续读取。
3. **Destroyed：有证据证明进程已结束。** worker-stop 只有确认停止/退出才能结算为 stopped；否则 stop_unknown。release 是资源清理，abandon 只是隔离当前分派，不声称杀死了进程。

显式 `worker-stop` 会先使创建者失去继续启动 helper 的资格，再递归停止后代；已经开始但尚未启动完毕的 helper 在启动收尾时再次检查父方 stop fence，随后停止。用户选择 keep-open 的 helper 分支会保留，回执明确列出；不能把部分停止报道为全部完成。[递归停止实现][stop]

**重要差异：聊天中的通用 Stop all 不是“杀掉全部编排 worker”。** 当前 Worker Dock 的 Stop all 只处理该聊天原生 subagents 和后台 commands，源码注释明确排除 orchestration workers；列表混有 worker 时文案改为 Stop subagents and commands。[UI 停止范围][dock-groups] Oint 可以按自己的产品约定提供“停止父会话及全部委派后代”，但应有明确操作和范围，不能借 Orca 的名字把两种语义混在一起。

重试链的连续 Dispatch 故障达到 3 次会触发 `circuit_broken`。worker 主动报告失败与进程故障重试计数不同。断路只限制失控恢复，不能让应用遇到未知进程状态就自动重试。[完成和断路代码][dispatch-completion]

## 可靠交付与重启恢复

- 变更请求先写 receipt；相同 caller/requestId 携相同 method/hash 返回已有 pending/completed 记录，换内容则 `request_mismatch`。
- 启动前把已接受的 taskId/dispatchId 写到 pending receipt。即使后续进程启动或响应中断，也能从已有身份查状态，而不是重新发起。
- mailbox 消费在事务内选择 FIFO 批次并记 acknowledged；可重放 outstanding delivery。consumer generation 不匹配则 fenced，防旧协调者继续消费新协调者的信件。
- 默认 `check` 当前版本会处理一个 Delivery；`peek/all` 只读，不消费。历史记录可通过 inbox 查询。
- 完成报告事务校验 task/dispatch 对应、当前活动尝试、重复报告和冲突尝试。过期尝试不能覆盖当前任务。
- runtime epoch、process incarnation、资源拥有权与 release 状态参与恢复。程序重启没有凭空生成“进程已退出”的证据。

这里的机制提供幂等与可恢复的可观察结果；不能据此宣称分布式网络和外部 CLI 副作用达到绝对 exactly-once。Oint 至少要持久化接受记录、投递状态和停止隔离标记，并在无法确认执行的情况下暂停自动恢复。

## UI 实际呈现与可借鉴点

Orca 使用会话内的 **Worker Dock**、worker 活动行、工作空间/聊天导航；不能描述成 T3 那种固定右侧多标签子会话面板。

- Dock 有 worker、provider 原生 subagent、后台 command 等不同来源；状态和可停止能力分别计算。
- 需要用户、失败和异常优先；用户悬停/操作时保持行顺序，避免状态刷新让点击目标跳动。
- 行显示标题、agent、模型、状态、时间、近期 progress note；等待问题时可用问题本身作标题。
- 点击通过稳定 Dispatch 查实际 chat/pane；已关闭且可恢复的 worker 能重新打开；不能恢复时尝试只读 transcript，再退到原 workspace，并说明不可用原因。
- 结束报告有独立 result/settlement ID 和 acknowledged 状态，清除提示不删除历史或改变任务结论。
- 会话共享一个 worker feed；只在可见且存在运行中工作时轮询，现代 host 还提供变化通知。
- 新 worker 在后台创建，不擅自抢走用户正在看的工作空间。

来源：[Dock 契约][dock]、[Dock 面板][dock-panel]、[行显示][dock-row]、[导航恢复][open-worker]、[共享订阅][feed]。

对 Oint 右栏的具体建议：按应用子会话聚合任务历史，保留真实父子层级；把等待审批/问题、执行中、完成、失败、状态未确认清楚区分；点击进右栏独立标签且不离开父会话；保留每个子会话的输入草稿与滚动；关闭标签只影响视图；文件树使用该会话实际 cwd；停止按钮明确其范围。原生子代理只呈现适配器真正提供的状态与输出。

## 与 T3 Code 的选择性组合

| 方面 | T3 Code | Orca | Oint 建议 |
| --- | --- | --- | --- |
| 主抽象 | Thread/Run/ExecutionNode/Task | Run/Task/Dispatch/Worker/Inbox | 沿用现有 session/turn/task，补独立 attempt、workspace、delivery |
| 完成来源 | 执行服务结算任务并投递完成 | worker_done 明确报告，异常退出为独立路径 | 结构化 CLI 以真实终态为主，不强迫所有模型调用额外 done；保留未知状态 |
| 继续会话 | thread_send，新任务、原 thread | Dispatch lineage，复用/恢复/新上下文回执 | 返回具体投递与恢复方式，历史任务结果不可覆盖 |
| 消息控制 | auto/queue/steer/restart | 持久邮件 + best-effort interrupt | 统一契约，适配器只声明真实能力，不支持时诚实排队/拒绝 |
| UI | 每父会话右栏多 surface 标签 | Dock/活动/工作空间与会话导航 | 按用户要求实现 T3 式右栏，吸收 Orca 的状态、注意项、来源和拥有权提示 |
| 停止 | 委派任务/后代控制 | 显式 worker-stop 递归，通用 Stop all 不含 workers | 定义清楚 stopTurn、stopTree、closeView 的区别 |
| 工作空间 | 默认 shared，另可 worktree | current/existing/new-child/new-top-level | 首期 shared/worktree；让 cwd 真正进入会话身份和文件 API |
| 恢复可靠性 | 完成交付 outbox、receipt、ack | mutation receipt、mailbox generation、runtime/process identity | 吸收语义和测试；无需搬进整个远端、PTY、bot 平台 |

## 优先加入的验证场景

1. 父方同时创建两个同 CLI 和一个跨 CLI worker，任何一个失败不覆盖兄弟状态。
2. 同一 requestId 重发复用同一个 task/attempt；不同 payload 拒绝；接受后响应中断仍能查到身份。
3. 已完成子会话续接生成新任务、复用原生会话；两个续接并发到达时只建一个活跃原生轮次，其余消息排队。
4. 后续 worker 完成时父本轮已结束，通知仍能唤醒；停止父链后迟到结果只留存，不重新启动父方。
5. 停止过程中并发创建的 helper 不逃逸；兄弟停止彼此独立；无法确认退出显示 unconfirmed，不能静默释放执行所有权。
6. 消息处于审批、失败轮次或恢复中时，回执说明真实排队原因；不支持 interrupt/steer 的 CLI 不伪装成功。
7. 旧 attempt 的结果、问题答复和工具事件不能归到后续 attempt；重复终态只投递一次可消费结果。
8. app-owned 子会话在右栏能继续输入；provider-native 子代理按能力只读；关闭详情不停止工作。
9. 文件树与预览读取子会话 worktree；主项目 checkout 的同名文件不能冒充子目录内容。
10. 持久化后模拟重启：活跃/未知状态不自动重发任务，待送达结果与暂停队列可见。

## 固定源码索引

[docs]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/docs/site/content/docs/cli/orchestration.mdx
[records]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/orchestration-records.ts
[run-create]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/runs/run-create.ts
[mail-delivery]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts
[receipts]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts
[parallel]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/skill-guides/orchestration/references/parallel-start.md
[follow-up-choice]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/worker/follow-up/worker-follow-up-choice.ts
[follow-up]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/messaging/worker-follow-up.ts
[interrupt]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/messaging/worker-turn-interrupt.ts
[holds]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/mailbox/delivery-hold/mailbox-delivery-hold.ts
[settlement]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts
[depth]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/shared/orchestration/workers/nested-worker-depth.ts
[placement]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation.ts
[permissions]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology.ts
[approval-access]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/access/worker-approval-access.ts
[teardown]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/skill-guides/orchestration/references/worker-teardown.md
[stop]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/worker/worker-stop.ts
[dispatch-completion]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/dispatch-context/dispatch-completion.ts
[dock]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/shared/orchestration/dock/worker-dock.ts
[dock-panel]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockPanel.tsx
[dock-row]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRow.tsx
[dock-groups]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-groups.ts
[open-worker]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/renderer/src/lib/open-orchestration-worker.ts
[feed]: https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/renderer/src/lib/orchestration-session-workers.ts

补充定位：

- [原生轮次打断测试](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/messaging/send-interrupt.test.ts)：保留 provider 进程及排队用户提示、不支持能力时回退邮件、并发打断去重。
- [父尝试停止后禁止新 helper](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-start.ts)：启动事务、accepted receipt、creator fence。
- [禁止 worker 接管祖先 Run](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/orchestration/db/runs/worker-run-binding.ts)。
- [权限快照](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/main/runtime/rpc/methods/orchestration/worker/start/worker-chat-permission.ts)：声明设置与实际已取得权限不同的时候收窄。
- [协调者 DAG 操作指导](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/skill-guides/orchestration/references/coordinator-loop.md)：协调者唤醒后启动 ready Tasks。
- [默认实验功能设置](https://github.com/stablyai/orca/blob/91b64aca18c7086f604bcd255fb3c7bdadc0087b/src/shared/settings/default-experimental-settings.ts)。

以上外部 skill-guides 作为产品行为和使用约定的研究资料读取，未在 Oint 中安装或执行这些技能。
