# T3 Code 子代理、会话编排与右侧栏调研

调研日期：2026-12-05。基于 `pingdotgg/t3code` 提交 [`6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1`](https://github.com/pingdotgg/t3code/tree/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1) 的文档、契约、服务实现及测试源码。这里的“已支持”描述的是该提交的实现；没有运行 T3 Code 的完整服务或向真实模型发送任务。

## 结论

T3 Code 的相关能力是一套持久化会话编排，不只是子代理卡片。一个父会话可以创建多个同提供方或跨提供方子代理；子会话有自己的多轮历史、模型、工作目录和执行记录。父代理可以继续已有子会话，也可以向其他已有会话发送消息。任务完成、结果送达、父会话是否还在执行是三个不同状态。

改造前，Oint 已经通过五种 CLI 的原生工具通道启用 `oint_delegate`，也已支持以 `childSessionId` 继续本父会话创建的子会话。“未启用”不是准确诊断。主要差距是同步阻塞、每父会话仅一个活跃子任务、只允许另一种 CLI、禁止子代理再次委派、界面无法直接继续子会话，以及缺少异步任务完成投递与会话消息控制。

## 相关功能全景

| 功能 | T3 Code 的实际行为 | 对 Oint 的影响 |
| --- | --- | --- |
| 应用委派子代理 | `delegate_task` 创建独立 app-owned thread，支持同提供方和跨提供方；可以选择模型与提供方选项 | 不能继续强制目标 CLI 必须不同 |
| 多子代理 | 每次委派产生独立任务、子会话和执行节点；父会话可以持有多个任务，不是一个 `childId` 槽位 | 改为任务集合，分别处理结果、取消与审批 |
| 异步委派 | 默认 `mode: async`，立即返回任务引用，父代理继续工作；完成后唤醒父会话 | 不能简单删除单子任务检查，必须处理回传和父轮次结束后的任务生命周期 |
| 有限等待 | `mode: wait` 默认 30 秒、最多 45 秒；超时不取消子任务，问题或审批也会结束等待 | 返回活跃状态与下一步说明，后续完成仍须投递 |
| 继续已有子会话 | `t3_thread_send` 继续原 thread 与原生上下文；已完成子任务的后续消息建立新的任务引用 | 区分会话 ID 与每次任务 ID；历史结果不能被覆盖 |
| 向已有会话发送 | `t3_thread_list/read/send/wait` 能定位、读、发消息及等待已有会话，不限于刚创建的子代理 | “继续子代理”和“联系其他已有会话”应有明确而不同的授权、关联语义 |
| 运行中消息 | `auto`：空闲即启动，运行中尝试 steer，否则排队；另有 `queue`、`steer`、`restart` | 根据 CLI 能力执行，不把不支持的 steer 伪装成成功 |
| 新上下文 | `freshContext` 在同一个产品 thread 开新 provider session，历史界面保留；请求结构化输出也强制新轮次 | 新建会话、继续会话、清空原生上下文不能共用含糊的“重试”按钮 |
| 手动交互 | app-owned 子代理有正常输入框；provider-native 子代理只读，应给父会话发消息 | 右侧详情必须区分来源 |
| 上下文传递 | 委派只传显式 task，不自动复制整个父历史；角色可以为实现、研究、评审、设计、测试、通用 | 任务说明、必要背景、文件引用要可见；跨 CLI 复用并不等于共享隐藏上下文 |
| 能力发现 | `orchestrator_capabilities` 返回真实提供方、模型、参数、运行模式及不可用约束；支持搜索 | 模型调用前应能发现实际可用目标，不靠固定提示词猜名字 |
| 工作空间 | `shared` 默认沿用父 checkout；`worktree` 从父提交准备独立 checkout，不带父未提交修改；支持项目内多仓库 | 文件树应绑定会话实际 cwd，而不能永远只取 project.path |
| 嵌套关系 | lineage 保存 parent/root thread；执行节点有 parent/root node；投影和测试覆盖嵌套子代理与后续工作 | 列表需支持层级，停止和“完成”判断必须考虑后代 |
| 完成判定 | 区分 `working`、`waiting_for_children`、`result_available`；本轮结束但还有子任务/队列不算全部完成 | 不能只以工具已返回或父回答结束推断子代理完成 |
| 结果交付 | 完成通知有持久化的 `pending/claimed/delivered/acknowledged/disposed` 状态；读取最终结果可确认收到 | 防止重复报告、漏报、停止后被迟到消息重新启动 |
| 问题与审批 | 返回 pending question/approval；子线程显示审批，父线程也可获知阻塞；问题反应器通知父方并清除过期唤醒 | 列表需要“等待回答/审批”状态，不能仅显示旋转图标 |
| 权限继承 | 子模式不能超过父模式；默认继承时可降到目标支持的较窄模式，显式请求不支持或更宽模式报错 | 不能直接套用目标 CLI 的默认完全访问权限 |
| 取消 | `task_cancel` 停止目标子会话的运行、排队、后代及相关后台活动；已完成任务保留结果 | 取消任务、停止会话、关闭详情是不同操作 |
| 停止父会话 | 停止委派后代，挂起队列，处置待送达完成通知 | 不能只停止当前一个 childId |
| 重试与幂等 | `clientRequestId` 派生稳定命令/消息身份，持久化 receipt；重复请求复用已接受结果 | 防止网络重试或工具重复消息再启动一份工作 |
| 重启恢复 | 事件存储、投影、effect outbox、恢复服务处理未完成工作与完成投递；队列重启后暂停 | 不能盲目重放可能有副作用的提示或工具 |
| 子代理导航 | 卡片、Agents/关系面板、历史列表；按 childThread 聚合同一会话的多次任务，运行状态优先 | 列表应按会话聚合，并保留任务历史 |
| 右侧多标签 | 文件、文件夹、diff、子会话、终端、预览等为独立 surface；按宿主会话保存活动标签和顺序 | 一个“文件/子代理”二选一详情只是初步版本；应能保留多个子代理详情 |
| 打开方式 | 默认右侧标签；Ctrl/Cmd 或中键使用另一打开位置；设置可改默认，菜单可显式在主区打开 | 父会话持续可见，主区打开作为明确操作 |
| 标签生命周期 | 支持关闭、关闭其他/右侧/全部、排序、重新打开；关闭标签不会停止运行 | 执行生命周期独立于 UI |
| 文件预览 | 从会话 workspaceRoot/cwd 出发，文件与目录标签、路径导航、刷新、文件引用及相应格式预览 | 按用户给出的 shadcn File Tree 组合实现 Oint 的目录入口；不需要照搬全部编辑器能力 |
| 远程子代理 | `target.environmentId` 选已链接机器，远端是普通 thread，本地保存 remoteChild/task 并跟踪完成；可只读旁观 | 属于后续扩展，当前本地统一 CLI 外壳不能声称已支持 |
| 外部调用 | 对外 MCP 与 `t3 thread start/send/show/list`；外部客户端用 launch/read/wait，不能冒用运行中父线程的 delegate 权限 | 工具暴露范围和调用身份是服务设计的一部分 |

这里的“多子代理”不表示无限制执行。提供方能力、项目启用配置、授权模式、运行队列及宿主资源仍限制实际执行；源码中没有 Oint 这种“每个父会话只能一个活跃子任务”的通用规则。

## 三种容易混淆的会话

1. **委派子会话**：显式任务输入，结果回到父会话，可多轮继续，有独立输入框和任务生命周期。
2. **CLI 原生子代理**：由提供方原生工具创建，T3 投影其真实输出及归属；通常只读，是否可停止和能看到多少执行取决于适配器能力。
3. **Side chat / fork**：从父历史或稳定执行点分叉。Side chat 继承父上下文、目录、模型与权限，用于旁支提问；通过 Add to chat 或引用把结果带回。它不等于只接收 task 的 delegate，也不是新建顶层会话。

`create_threads` 批量最多 20 个的是新顶层会话；`t3_thread_launch` 也启动顶层会话，可以准备 workspace。这两个工具不能当成子代理 API 的替代。20 不是并发子代理数量上限。

## 执行与投递流程

```mermaid
sequenceDiagram
    participant P as 父会话
    participant O as 编排服务
    participant A as 子会话 A
    participant B as 子会话 B
    P->>O: delegate_task(task A, async)
    O->>A: 持久化独立任务并启动
    O-->>P: taskId A + childThreadId A
    P->>O: delegate_task(task B, async)
    O->>B: 持久化独立任务并启动
    O-->>P: taskId B + childThreadId B
    Note over P,B: 父方可以继续工作或结束当前轮次
    A-->>O: 输出、工具、审批、最终结果
    O->>P: 持久化完成通知，注入或排队唤醒
    P->>O: t3_thread_send(A, 后续任务)
    O->>A: 继续已有上下文，记录新任务
    B-->>O: 最终结果
    O->>P: 合并可交付结果并避免重复投递
```

服务内部的关系是 `Thread → Run → ExecutionNode/TurnItem`，委派任务通过 childThreadId/childRunId 和父节点关联。原生 thread/turn ID 与产品 ID 分开。MCP 服务负责输入、身份、能力和权限，命令进入编排器后产生持久化事件，投影供界面读取，effect outbox 执行外部操作。这个分工是可以参考的；Oint 无需为了实现这些行为引入 T3 的整套 Effect/SQLite/前端状态库。

## 改造前差距与本次实现

下表记录改造前基线，保留用于说明问题。上述本地委派、续接、消息控制、投递、权限上限、worktree 和右栏已接入当前代码；最终行为与边界以 [编排说明](orchestration.md) 为准，验证结果见 [验证记录](verification.md)。

| 当前代码 | 现状 | 需要改变的责任 |
| --- | --- | --- |
| `shared/workbench.ts` | 已区分 session、turn 和 DelegationTask；子会话可保存原生 ID | 补任务启动/等待方式、队列、结果投递和会话工作目录 |
| `host.ts: delegate` | 一个 childId，拒绝并发和同 CLI，childSessionId 只允许本父同项目同后端的子会话 | 多任务登记与生命周期，明确新建/复用/消息控制 |
| `host.ts: send` | 子会话不能独立发送，运行中不能追加消息 | 子会话输入、队列及适配器支持的 steer |
| `adapters/delegation.ts` | 整个父进程暂停，直到子任务结局返回 | 同步共享目录策略和异步/隔离目录策略需分开，不能继续把暂停整个父进程作为唯一机制 |
| Claude/Codex/ACP 适配器 | 工具入口有防重入，描述要求只运行一个子代理 | 升级统一工具契约并验证每个 CLI 的真实调用路径 |
| `scheduler.ts` | 同目录整条派遣链独占，子继承租约 | 共享/独立工作目录、不同执行单元与取消的可检验规则 |
| `store.ts` | 原子快照保存、重启标记中断 | 幂等启动和完成投递需要持久化状态，不能靠内存 Promise |
| `Conversation.tsx` | app-owned child 也只读 | 应用子会话正常 composer，原生子代理继续按能力只读 |
| `RightSidebar.tsx` | 初步文件/列表/单个详情 | 会话级多详情标签、活动/历史分组、任务历史、输入和阻塞提示 |
| `ProjectFiles.tsx` | 按 project.path 懒加载和预览 | 引入独立工作目录后改为 session workspace 解析 |

本次按上述边界重写了宿主、适配器工具入口与右栏。远程机器、外部 OAuth/MCP、side chat/fork、定时任务、PR watch 属于相关扩展，不能为了“完整参考”全部混入本地子代理改造。

## 验收场景

- 一个父会话启动 Claude、Codex、Pi 等多个子任务；有独立 ID、状态与输出；创建第三个不会覆盖前两个。
- 同一个 CLI 的两个子代理可区分；新建和继续已有子会话是两个明确动作。
- 继续一个完成的子会话沿用原生上下文，建立新任务记录，旧结果不变。
- 对运行中的子会话排队或 steer，返回真实投递方式；不支持 steer 的 CLI 明确回退或报错。
- 父轮次先结束、子任务晚完成时仍回传；已停止父链不会被迟到结果自动复活。
- 单停一个子代理不误停兄弟；停止父会话覆盖全部委派后代与待运行消息。
- 子审批/问题在列表和对应详情中可识别，响应不会投递给另一个子代理。
- 同一个 requestId 重试不重复创建，重启后不盲目重放未知结局操作。
- 右侧可以保留多个详情标签，切换保持各自滚动、草稿和文件位置；关闭标签不停止执行。
- 父会话留在主区；默认文件页对应当前目标的实际目录；worktree 子代理不会看到父 checkout 的同名文件内容。
- 原生子代理只展示 CLI 实际给出的状态、正文、工具和模型，不以父回合结束推测其成功。
- 所有运行中止、目录隔离与原生恢复行为需要真实 CLI 验证；夹具和源码检查不能替代它。

## 可定位的源码依据

下列链接固定到调研提交，避免后续 main 变动导致描述失真：

- [用户文档：subagents](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/docs/user/subagents.md)、[thread-sidebar](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/docs/user/thread-sidebar.md)、[composer](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/docs/user/composer.md)、[outside-agents](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/docs/user/outside-agents.md)。
- [orchestratorMcp.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/packages/contracts/src/orchestratorMcp.ts)：target、delegate、task result、send、wait 契约。
- [orchestrator/tools.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/mcp/toolkits/orchestrator/tools.ts)：实际工具说明及外部调用范围。
- [OrchestratorMcpService.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/mcp/OrchestratorMcpService.ts)：delegateTask、awaitTask、readTask、sendToThread、cancelTask。
- [delegatedTaskModes.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/mcp/delegatedTaskModes.ts)：权限上限、模式继承与显式请求检查。
- [Orchestrator.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/orchestration-v2/Orchestrator.ts)、[ThreadManagementService.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/orchestration-v2/ThreadManagementService.ts)：独立执行节点、队列、消息投递与子任务状态。
- [DelegatedCompletionDelivery.test.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/orchestration-v2/DelegatedCompletionDelivery.test.ts)、[DelegatedTaskQuestionReactor.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts)：兄弟结果合并、确认与取消竞态、后续任务、问题通知。
- [subagentProjection.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/packages/provider-core/src/server/subagentProjection.ts)、[threadRelationships.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/packages/client-runtime/src/state/threadRelationships.ts)：来源、父/root 关系、按 child thread 聚合任务。
- [SideThreadPane.tsx](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/web/src/components/chat/SideThreadPane.tsx)、[sideThread.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/packages/client-runtime/src/sideThread.ts)：嵌入同一个 ChatView、输入框差异与打开位置。
- [rightPanelStore.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/web/src/rightPanelStore.ts)、[RightPanelTabs.tsx](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/web/src/components/RightPanelTabs.tsx)：按会话保存 surface、多标签操作与主区打开。
- [ThreadRelationshipsControl.tsx](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/web/src/components/chat/ThreadRelationshipsControl.tsx)：当前和历史代理、状态、模型、耗时、停止及父子导航。
- [ThreadForkService.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/orchestration-v2/ThreadForkService.ts)：side chat/fork 与委派的边界。
- [RemoteDelegation.ts](https://github.com/pingdotgg/t3code/blob/6be1ac51ef4dd3c252eaf4ba1e78888fb4d173b1/apps/server/src/peer/RemoteDelegation.ts)：远程任务跟踪与结果。

Herdr Core 对照：提交 [`0b968a2f4218b46b4929885b2d6825dcb9f9bc2d`](https://github.com/herdrdev/herdr-core/tree/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d) 的 `crates/herdr-core/src/terminals.rs` 与 `api.rs` 围绕持久 PTY、父子 terminal、run/send/read/wait 和结束/注意通知构建。其“查看窗口与执行生命周期分离”值得保留；Oint 已走结构化原生 CLI 协议，T3 的会话/任务/投递分层更适合本次需求。
