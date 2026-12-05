# Herdr 编排模式调研

调研日期：2026-12-05。核对了两个官方仓库：

- `herdrdev/herdr-core`：[`0b968a2f4218b46b4929885b2d6825dcb9f9bc2d`](https://github.com/herdrdev/herdr-core/tree/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d)，持久终端运行时，命令名为 `hc`。
- `herdrdev/herdr-app`：[`a5b0c75000d0c23e2afbc55d096daf085b7a4982`](https://github.com/herdrdev/herdr-app/tree/a5b0c75000d0c23e2afbc55d096daf085b7a4982)，Herdr 2 桌面端，负责 space、tab、pane 和代理列表。

以下结论来自官方文档、实现与测试源码；没有安装或启动 Herdr，也没有运行其 Rust 测试或向真实模型发送任务。`herdrdev/herdr` 是较早的整体终端产品；本次以当前拆分后的 Core/App 为主，避免混用旧版本行为。

## 核心结论

Herdr 的编排单位是**长期存活的交互式终端**。父代理为每个 worker 创建终端，再通过 `send/read/wait` 协调工作。一个父终端可以有多个同 CLI 或不同 CLI 的子终端，子终端还可以继续创建后代。原终端一直保留，后续任务直接发送进去，通常无需重新启动 CLI 或执行一次产品层的 native-session resume。

T3 Code 的编排单位则是持久化 thread、run 和 delegated task，完成结果由应用保存并投递。因此，Oint 应继续采用 T3 的会话与任务分层；Herdr 最值得借鉴的是**运行与查看分离、真实状态、可中断等待、批量去重通知、嵌套代理树和阻塞状态汇总**。不宜为参考 Herdr 而退回终端文字抓取，或把按键队列当成模型层消息队列。

尤其需要区分两件事：

1. Herdr 自动通知父代理的是子终端 **blocked、error、exit**。正常的 agent `done` 不自动附带最终答案；手册要求子代理主动 `hc send` 报告结果。
2. 关闭 Herdr 窗口或临时 peek 只是离开查看；关闭正式 pane/tab/space 会结束其中的终端。Oint 的右侧详情标签应采用前一种语义，不能直接照搬 pane close。

## 架构与身份

```mermaid
flowchart LR
    P[父 CLI / 父 terminal] -->|run --bg| C[Core API]
    C --> R[Registry: terminal / parent / status / turn / news]
    C --> H[Holder: PTY 与程序进程]
    H --> A[子 CLI A]
    H --> B[子 CLI B]
    A -->|OSC 7501| R
    B -->|OSC 7501| R
    P -->|send / read / wait| C
    A -->|hc send 父地址| C
    R -->|blocked / error / exit note| P
    V[App: Agents / peek / pane] <-->|attach / events| C
```

[`terminals.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/terminals.rs) 的 `Terminal` 是主要持久化实体，包含：

- 稳定 `address`，例如 `t7`；名字只是当前 live terminal 的可读别名，地址才是长期身份。
- 启动 `argv/cwd`、当前 `foreground`、进程 PID、holder 实例、live/finished、exit code/signal/reason。
- 固定的 `parent`、`notify`、`die_with_parent`、`rm`、`keep`。
- root `status`、其他 OSC 7501 `records`、`turn`、待完成首任务 `first_task_turn`。
- 通知计数 `news/seen/noted`，以及本轮是否主动报告过父方的 `told_parent`。

这里没有 T3 那样每次分配任务都建立一个 `taskId`、结果正文与投递状态的实体。`turn` 也不是一次用户请求的唯一标识：root 状态每次离开 `working` 就递增，包括完成、中断、进入审批/问题以及退出。Oint 不应直接把这种计数当成“成功完成任务”。

`HC_TERMINAL_ID` 标识调用方。`terminal.run` 的 parent 优先使用显式 `--parent`，否则继承 caller；`--no-parent` 可以去掉关联。Core 为所有终端采用相同启动路径，不识别 Claude/Codex 品牌，也没有“只能跨 CLI、只能一个 child、child 不能再次委派”的程序性限制。手册另有“只有明确分配时才让子代理继续派遣”的行为约束，属于任务说明，不是 runtime 的嵌套禁令。

## 能力逐项核对

| 事项 | Herdr 的实际实现 | Oint 应采用或区别处理 |
| --- | --- | --- |
| 多代理并发 | 多次 `terminal.run` 各自创建终端并交给 holder，没有按 parent 或 cwd 限成一个 worker | 多任务集合；多个 worker 不得共用单个 `childId` |
| 同 CLI / 跨 CLI | Core 运行任意 argv 或模板命令，无后端品牌限制 | 同后端和跨后端委派都可用 |
| 异步启动 | `hc run --bg` 启动后返回地址；CLI 手册推荐 agent 使用交互式 CLI 和后台启动 | 委派立即返回 task/session 引用，真正执行独立存在 |
| 有限等待 | 普通 run 或 wait 默认 180 秒；超时只是 check-in，程序继续运行 | 等待超时不能等于任务取消或失败 |
| 续接 | `hc send <address> <text>` 向现有交互式终端粘贴并提交文本 | 保留产品 session 与 native context；每次新任务仍需独立 task 记录 |
| 新上下文 | 新建 terminal 自然建立独立 CLI；没有跨品牌 `freshContext` 契约 | Oint 的 freshContext 需由各 native adapter 明确实现 |
| 运行中发送 | 允许向 working 程序发送，最终行为由 CLI 自己的输入机制决定 | 不能声称等同于所有后端都支持 steer |
| 输入队列 | 每 terminal 的异步 mutex 串行化 send/keys/interrupt 的输入步骤；提交等待人的草稿 | 这不是等待当前 run 完成的持久消息队列，Oint 仍需自己的 queue |
| 显式状态条件 | `send --only-if idle/working` 在实际打字时检查状态；blocked 默认拒绝以免误回答对话框，`force` 可覆盖 | 需要处理检查与执行之间的状态竞态；不能用普通消息代答审批 |
| send 回执 | 返回发送前 status、turn、`started: true/false/null`；观察不到启动不等于消息没到达 | 把 accepted、started、completed 分开，失败重试先检查而非重复执行 |
| 等待一个 | 状态离开 working、退出、特定输出或收到给 waiter 的消息可结束等待 | 有限等待返回原因与当前状态，保留工作 |
| 等待多个 | `wait --children any/all` 基于直接子 terminal 及其 news；all 表示当前无 child working；any 表示有未见消息 | Oint 可提供 wait any/all，但应用 task 完成要计算其后代和队列 |
| 首任务准备 | 模板等待 readiness 后发送第一条消息，失败保存 `first_message.sent=false/reason`；首任务标记避免把启动 idle 误算完成 | 首次 native ready、请求接受、任务完成要分开 |
| 正常完成报告 | agent 本身主动 `hc send parent result`，标记来源；done 本身不会成为自动 note | Oint 应由 host 保存并投递结构化结果，不能完全依赖模型主动回报 |
| 阻塞/失败通知 | Core 给父方发 blocked/error/exit note；普通程序退出可带最后 20 行 | 在列表显示审批/问题，并向父方发送实际阻塞信息 |
| 结果读取 | read 返回屏幕/历史/滚动拼接文本，同时给 `complete/how/why` | 原生输出缺失要可见；不要把一次屏幕快照当完整 transcript |
| 子代理权限 | Core 不做权限代理和沙盒；模板里的“只读”是文字说明 | Oint 必须自行保证子权限不超过父权限 |
| 工作目录 | run 接受 cwd，多个 terminal 可共享目录；Core 不建立 worktree 或锁定修改范围 | shared/worktree 是 Oint 的明确 workspace 策略 |
| 取消当前轮次 | interrupt 发送 stop key，并返回 observed stopped/exited/still_working/unknown | “已请求停止”与“已确认停止”必须分开 |
| 结束进程 | kill 逐步 HUP→TERM→KILL，返回观察到的 terminal 记录 | 保留 Oint 的拥有进程及停止确认机制 |
| 父子生命期 | 默认 child 随 parent **程序退出**而结束，`--outlive-parent` 可例外 | 父 run 完成不应直接杀异步 child；用户 stop parent 才级联 |
| 删除记录 | rm 只接受 finished terminal；常规保留最多 24 小时/500 个 finished record | Oint 保留会话与任务历史，不套用终端短期保留策略 |
| 观察窗口 | viewer 可 attach/detach，observe 模式不输入也不 resize；viewer 生命周期独立 | 关闭右侧标签仅关闭视图，不能终止任务 |
| 重启 | holder 持有 PTY，Core 重启可重新接管；丢失时 keep 恢复为 shell 或使用协议给出的 resume 命令 | 不把应用恢复等同于重新执行上次任务 |
| 远程 | `machine/t7` 地址、SSH/自定义连接、跨机 parent 与通知/children wait | 本次本地编排保持能力边界，不宣称已具备远程编排 |

## 发送、等待与通知中的关键细节

### 发送不是可靠的任务入队

[`input.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/input.rs) 的 `type_in` 使用每个 terminal 的 `queues` 与 `sends` mutex，避免两次 paste、按键和 interrupt 的字节交叉。它不会因为模型处于 working 就统一推迟到下一轮。

发送前等待输入安静和用户草稿，默认草稿最多等待自最后按键起 60 秒；按键读取以及 bracketed paste 由终端协议处理。发送时再次检查 blocked/only_if。模板可以配置 submit key、stop key 和 paste gap。Core 能保证自身输入动作的顺序，却不能替一个任意 CLI 保证该消息是 steer、queue 还是新 turn。

在 [`api.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/api.rs) 中，send 后把基准 turn 记录在 caller/target 的 `last_send` 中，后续 wait 不会被上一轮 idle 立即误唤醒；超时保持这个基准，真正结束后再移除。这个防竞态做法适合 Oint 的每次任务/轮次身份。

run/send 参数没有产品级幂等 requestId 和持久执行 receipt。官方手册明确提醒：registry 保存失败时程序可能已经运行；发送失败时文本也可能已经到达，不能盲目重发。Oint 需要比这更强的持久身份与重试规则。

### 等待可被消息打断

[`wait.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/wait.rs) 的等待由事件驱动，避免轮询错过很短的状态变化。回执包含 `ended/reason/status/turn/exit_code/signal`；`reason=message` 表示有人发消息给正在等待的父方，该消息已在父 CLI 的输入里，wait 退出让父方有机会处理它。

[`api/waiting.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/api/waiting.rs) 每次状态变化重新计算 children all，不使用进入 wait 时的“忙碌列表”快照。未报告状态的普通程序算运行中；模板首任务 `first_task_turn` 未结束也算运行中。done/blocked/error 的新 root report 或真实 turn 前进才能解除首任务等待，子 record 和启动 idle 不够。

这仍是直接子 terminal 的状态聚合：一个 child 报 done 但其 grandchild 仍 busy，不会被 Core 自动解释成 T3 的 waiting_for_children。Oint 的任务完成计算需要自行递归，不能只复用“root 不 working”。

### 通知通过已见计数合并去重

[`notes.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/notes.rs) 使用以下规则：

- 每次值得关注的状态变化递增 `news`；父方 read/get/wait/send/keys/kill 已看到的变化计入 `seen`；已发 note 计入 `noted`。
- 只有 `news > max(seen, noted)`、notify 开启、blocked/error/退出且父方并非正在等这个 child 时，才成为自动 note。
- 每个 parent 只有一个 note 投递任务。**在实际输入时**重新收集所有尚未看过的 child 状态，合并为一批；已过时的变化不会照旧发送。
- parent blocked 时不投递，防止把报告误作为审批答案；working parent 可以接收，输入排队由其 CLI 承担。
- 子方主动 send 回父方会设置 `told_parent`，该轮随后结束不会再次成为一条新的未读结果。
- 来源包装为 `<hc from="t7 reviewer">…</hc>`，手册明确将它视为子代理报告，不能提升为用户指令。

计数保存在 Registry，但这不是 T3 的 completion outbox 和 acknowledged receipt。输入提交与事后更新 noted 不在同一事务中，不能据此宣称崩溃时 exactly-once 投递。Oint 应保存 pending/claimed/delivered 等状态，并把结果读回和父回合接受作为明确动作。

## 生命周期、恢复与权限边界

Core、holder 和 viewer 是独立角色。[`runtime/holders.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/runtime/holders.rs) 在 Core 重启时重新接管 holder 的终端；计划交接可以恢复精确屏幕，崩溃恢复可能标为 `inexact`。重放尾部状态只在最终状态或 turn 有证据变化时计数，不能因重放同一 `done` 再算一轮完成。

`keep` 是程序意外丢失后的恢复策略。普通退出、显式 kill 仍是结束；未提供恢复协议时开启新 shell，不重跑旧任务。支持 OSC 7577 的程序可提供经过认证的恢复命令，恢复依赖程序本身和环境，并非 Core 解析任意 CLI 的隐藏会话文件。

[`runtime.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/runtime.rs) 在 parent 真正 finish 后派发 Orphaned job，关闭 direct children，再由后续退出继续传播。`outlive_parent` 终端可以存活。**一个模型 turn 的 done 不等于其交互式程序退出**；这是 Herdr 不会在父方回答后立刻杀子代理的原因。

进程清理有 OS 边界：官方 README 说明 Unix 正常结束挂断程序及前台 job，故意用 nohup/setsid 脱离的进程可以继续存在；holder 意外丢失另用 cleanup token 清理。Windows 继续使用 job-object 清理。不能从 “kill 已调用” 推断任意脱离进程全部退出。

[`docs/security.md`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/docs/security.md) 明确：Core 不是 sandbox 或 agent permission broker。API 连接者具有运行账户的命令、文件和终端访问能力；没有每客户端权限分层。`HC_SESSION` 分组也不构成安全隔离。模板中的 read-only/no-subagents 只是任务说明。Oint 仍需在 host 检查父子权限上限，并让原生 CLI 执行自己的审批。

## 桌面端的代理树与查看方式

[`defaults/mods/agents/main.js`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/defaults/mods/agents/main.js) 从 Core 的 terminal.parent 构建深度优先 live child 树，支持展开/折叠、固定、按 space 分组及按关注优先级排序。优先级是 blocked > done > working > idle；父条目的分组可被子方阻塞状态提升，因此父方自己 working 时也不会掩盖 child 的问题。

有两个不同的状态层：Core 保存程序真正报告的 status；App 的 [`model.rs`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/src/model.rs) 再投影“人没看过的结束”为 Done，读过后成为 Idle。这是关注状态，不是执行结果改变。无 pane 的隐藏 worker 在列表中会把 done 映射为 idle，因为它的结论通常交给父代理；已有 pane 的 worker 可单独保留未读 Done。Oint 可以增加未读结果标记，但应保留 task.completed 的真实执行结局。

worker 没有 pane 时，点击进入 `terminal.peek`；有 pane 时直接 focus 其 pane。peek 是现有 terminal 的交互式视图，可以继续操作，并带父方信息、状态、keep-as-tab 和关闭按钮。固定源码：

- [`src/window.rs`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/src/window.rs)：`peek_terminal` 打开占窗口 80% 的临时查看层，复用原 terminal。
- [`defaults/mods/peek/main.js`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/defaults/mods/peek/main.js)：close 仅 closeOverlay；keep 复用同一 terminal 放入合适的 space/tab。
- [`src/SKILL.md`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/src/SKILL.md)：窗口关闭保留执行，pane/tab/space 关闭会结束其中程序；显式 terminal.kill 走子代理树，并结合 Core 的 parent lifetime 规则。

Herdr 没有 T3 式“父会话主区 + 多个结构化子会话右侧标签”的同款实现。Oint 右栏应继续参考 T3，只借鉴 Herdr 的来源树、阻塞提示、未读提示和查看/执行分离。

工作目录隔离也在不同层级：Core 只接受 cwd；App 的 [`defaults/mods/worktree/main.js`](https://github.com/herdrdev/herdr-app/blob/a5b0c75000d0c23e2afbc55d096daf085b7a4982/defaults/mods/worktree/main.js) 显式执行 `git worktree add`，使用已有 branch 或从当前 HEAD 创建 branch，然后新建对应 space。它不是每次 child run 自动隔离目录，也不自动合并结果。Oint 的子会话 worktree 应属于会话 workspace，文件浏览必须使用其实际 cwd。

## 与 T3 和 Oint 旧架构的对应

| 设计点 | Herdr | T3 Code | Oint 重写建议 |
| --- | --- | --- | --- |
| 长期身份 | terminal.address | threadId | sessionId |
| 单次任务身份 | 无独立任务实体；只有状态/turn/首任务基准 | delegated task + run + execution node | taskId、attempt/turnId 分开，续接生成新 task |
| 父子并发 | 多 terminal，自由运行 | 多 child thread 和 async task | 去除单 child 和跨 CLI 限制 |
| 会话续接 | 持续存活的 CLI 输入 | thread_send 继续 provider thread | 原生 resume + task/history 保留 |
| 完成结果 | 子主动 send 或父 read | host 持久化 completion delivery | 采用 T3 式回传，同时保留主动消息能力 |
| 调度 | 输入字节串行，进程可并发 | thread/run/message 调度 | 同 session 串行、不同 session 并行；cwd/worktree 明确 |
| 取消 | 轮次 interrupt 与进程 kill 分开 | task/thread/后代/队列和通知取消 | stop 递归后代并处置队列/待回传，单停 child 不误停兄弟 |
| 执行视图 | terminal attach / peek | side-thread pane | 结构化 Conversation 嵌入右栏，标签独立状态 |
| 重启恢复 | 重新接管 PTY，可能继续真实程序 | event/projection/outbox 恢复 | 未确认 native 执行标中断；不自动重跑副作用任务 |
| 隔离/权限 | 外部 OS/CLI 负责，cwd 显式 | workspace + delegated mode ceiling | host 必须做权限约束，worktree 不能被误说成安全沙盒 |

Oint 旧实现的同目录整条委派链租约和冻结父进程，与这两种方案都不同。仅删除单子代理限制会导致多个工具调用争用暂停状态，并且异步 child 可能被父 run 的 finally 误杀。改造必须同时替换执行单元、通知归属和取消范围。

## 推荐纳入 Oint 的可验证行为

1. 多个子任务以独立 session/task 运行，模型回答结束不取消 child；同一个 child 的后续任务保持上下文且新建任务记录。
2. wait 返回 reason 与当前状态；超时/审批/父方收到消息都能结束等待，任务继续；不以工具返回等同成功。
3. 回传在真正投递时合并尚未读过的兄弟结果；父方停止后不再被迟到结果唤醒；已读取的终态避免重复唤醒。
4. 多轮、队列和后代都算实际工作；child 当前 turn 完成但后代仍执行时显示 waiting-for-children。
5. 子审批与普通消息分开。右栏显示真实归属；父列表可显示有后代需处理，点击直达其详情。
6. 同一 child 可以在多个视图查看；关闭详情保持运行与草稿；停止执行是独立操作。
7. 保留真实执行状态和单独未读标记。读过结果不会把 completed 改成另一执行结局。
8. 真实 backend 支持 steer 才执行 steer；其他后端 auto 明确回退 queue；重启/新上下文不靠字符串输入模拟。
9. 首次任务接受、启动和完成分别记录；重复 requestId 不产生重复 worker；恢复后未知结果不得静默重跑。
10. worktree 文件树根使用 child cwd；共享目录并行是明确策略，不能暗示修改自动互斥或自动合并。

## 源码中的回归场景

可作为 Oint 测试设计参考，但本次未运行 Herdr 测试：

- [`tests/m6.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/tests/m6.rs)：parent 继承；outlive-parent；只有 blocked/error/exit 自动 note；父方草稿和审批时不误输入；父方已 read/wait 的消息不再通知；发送给 waiter 的消息打断等待；all 动态计算每个 child；主动报告后不重复计为新闻。
- [`tests/run.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/tests/run.rs)：运行输出/退出码、等待超时但保留进程、首次屏幕参数。
- [`tests/resume.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/tests/resume.rs)：存活进程不重复启动、恢复 cwd/精确 argv、显式 clear 和 kill、恢复身份与状态目录权限。
- [`src/status.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/status.rs)：子 OSC records 不增加 root turn，blocked 也结束 working，clear 清理该 record 及后代。
- [`src/runtime/persistence.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/runtime/persistence.rs)：快照按序写入、原子替换、flush 只等待目标版本。
- [`src/events.rs`](https://github.com/herdrdev/herdr-core/blob/0b968a2f4218b46b4929885b2d6825dcb9f9bc2d/crates/herdr-core/src/events.rs)：订阅者落后时发送 missed 和新快照，避免无限积压及 UI 长期失真。

T3 的完整对照见 [t3code-orchestration-research.md](./t3code-orchestration-research.md)。
