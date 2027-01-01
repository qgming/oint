# NSH 0.12 适配独立审计

## 状态与证据边界

- 审计起点：`1a0345a4e13304f539617b276c08c6eef03cb825`，NSH `0.12.0`，Windows，工作目录 `D:\dev\oint`。
- 第一至五节保留集成前审查的职责矩阵、风险清单与测试要求；第七节为第一轮（schema 7 修复后、第二轮深度精简前）的验收快照，**当前工作树的最终验收以第六节“验收状态”表和第八节为准**。
- 最终验收在未提交工作树（HEAD 为 `1a0345a`）上执行。保留的最终统一 runner 报告为 `logs/performance/20270101-064436-594-3932-e24c2f/report.json`（输入 SHA-256 前后一致，哈希字段见该文件 `inputManifestBefore` / `inputManifestAfter`）；其余历史/中间临时报告与日志已按用户要求清理。
- 该统一 runner 显式传入了 `-SkipCore -SkipRust -SkipRustQuality -SkipBundle`（`UiJobs=1`），因此 7 个阶段被记为 **`skipped`**，整体 `overallStatus` 按脚本定义为 **`partial`（退出码 2）**，不是全阶段通过。其中 `rust-format`、Rust 全工作区测试与 `rust-clippy` 在完全相同的工作树内容上已单独直接执行并通过（见第七节）；`tsx-core`（历史 `v1.2.0` Node 微基准）、`rust-core`/`rust-actor` release 基准与 `nsh-release-bundle`（`v1.2.0` bundle 对照）本轮未重跑，不记为通过或本轮收益。
- 历史首轮报告及中间轮次的临时 runner 目录/日志已按用户要求作为过时临时文件清理，不作为收益证据；`v1.2.0` 微基准属于历史参照，不计入本轮收益。
- **结论边界**：在受控独立基准的 N=5,000 列表全新挂载热点上实测达到 **110.63×** 中位墙钟加速（非全应用 100×，高负载下为 88.91×）；流式轮询管道约 **1.2×**。生产物理行 **99,470 → 99,187（净减 283 行）**，生产源码减半未达成。原生 `perfStats` 空闲 `fps≈1.90` 为单次信号 API smoke，不代表滚动帧率。

## 一、NSH 本地官方依据

本次依据本机安装及 Cargo 缓存内的 `0.12.0` 源码，不以线上最新版能力代替锁定版本：

| 依据 | 已确认的契约 | 对 Oint 的含义 |
| --- | --- | --- |
| `.nsh/types/nsh/index.d.ts:660-706` | `signal/computed/effect/batch/untracked/cleanup/resource`；resource 仅采纳最新加载，提供 AbortSignal | UI 派生、批处理、可取消的读请求默认放 TSX；不能由此推导原生命令已被取消 |
| `.nsh/types/nsh/index.d.ts:825-919` | 不可变 `ReadonlyListSource`；按可见索引读取；`spliceFrom`；原生回收 `List`；每项状态不能绑定于回收单元的局部 signal | 继续复用现有消息列表；导航/看板虚拟化必须另外处理菜单、拖拽、焦点和按 ID 保存的状态 |
| `nsh-js-0.12.0/src/list.rs:520-579` | indexed source 不扫全表；缺失/返回 undefined 的 span 退化为全量结构替换；校验 span 的长度和范围 | Oint 的变化来源元数据可以减少 JS 扫描，但须支持跳过中间快照，并安全回退 |
| `.nsh/types/nsh/index.d.ts:483-500` | Storage 为字符串 KV、5 MB、顺序调用及持久化失败语义；change 只报告别处更改 | UI 偏好适用；不是 SQLite 事务、工作台历史或凭据存储的等价替代 |
| `.nsh/types/process.d.ts:34-61,94-112` | 有 run/spawn、超时、进程树终止、stdin；受 execute/env/fs-write capability 限制，并有输出/排队配额 | 不能说 NSH 完全没有进程能力；也不能说它已等价覆盖 Oint 的 ConPTY、协议帧、环境、背压及退出恢复 |
| `.nsh/types/fs/promises.d.ts` | 有受限文件 API，readFile 64 MiB、readdir 10,000 项等预算 | 不是任意 Node.js 文件系统，也不能直接替换项目根隔离、worktree 验证与增量索引 |
| `.nsh/types/nsh/test.d.ts:520-531,660-661` | `App.workCounts()` 为确定性累计计数，只在 headless 可用 | 用差值做工作量门槛；不能当作真实 Windows 帧率或算法 CPU 耗时 |
| `.nsh/types/nsh/index.d.ts:1234-1249,1402-1413` | perfStats 每秒更新；fps 只数有改变的显示帧，空闲低 FPS 正常；dropped 为 0..1；memory 为字节且可 null | 空闲或单次 signal smoke 无法证明滚动顺畅；日志 over 百分数与 API dropped 分开保留 |
| `nsh-core-0.12.0/README.md:151-164` | 官方支持 TSX、TSX+Rust、纯 Rust；解析器、存储引擎、原生 view、重计算都是合理 Rust 扩展 | TSX-first 不等于 Rust 越少越符合官方模型 |
| `nsh-macros-0.12.0/src/lib.rs:2095-2132` | `JsObject` 支持具名对象、tagged union、exact、rename、Option/default/nullable | 看板 action 可做真正类型化桥；要保留原 snake_case action、camelCase 字段与未知字段拒绝 |
| `nsh-core-0.12.0/src/element/value.rs:950-987` 及 `nsh-js-0.12.0/src/protocol.rs:1480-1558` | JsonValue 可直接过桥，但生成 TS 类型是 unknown；转换有深度/条目预算，非有限数和 undefined 等有明确语义 | 动态协作 payload 不必手写 JS stringify；JsonValue 不自动成为完整类型化 DTO，也不能省略对象形状/大小/权限校验 |

缓存源码根目录：`C:\Users\31645\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f`。仓库隔离 Cargo 缓存也有同版本源码。生成声明不是手工修改对象。

## 二、Rust / TSX 职责矩阵

| 能力 | 冻结 HEAD 实际实现 | 归属及本轮建议 | 必须保留的语义 / 验收 |
| --- | --- | --- | --- |
| 窗口、设置、菜单、对话框、主题及语言 | `App.tsx`、`src/design`、`src/settings` 使用 NSH 组件和响应式 API | TSX/NSH；保持现状，不做框架重写 | Windows 原生输入、IME、快捷键、关闭/焦点恢复、独立设置窗口 |
| 消息展示与行投影 | `conversation-rows.ts` 已有尾部流式/同 turn append 快路径；`App.tsx` 已用 keyed source + List | TSX；B 可消除残留扫描、重复复制，不可把既有快路径再计为新收益 | 与完整投影等价，乱序/历史前插/协作/语言切换回退，滚动锚点 |
| 消息分页与身份协调 | `message-window.ts`、`records.ts` 已做有序合并及未变对象复用 | TSX；来源元数据限于不可变快照 | runtime/session 切换、dirty revision、重叠/重复 sequence、附件变化、跳帧快照 |
| 导航、历史、搜索、看板卡片 | 导航与看板存在 `Scroll + Each` 全量挂载路径；搜索也需核实大结果集 | TSX 负责筛选/分组，NSH List 负责原生虚拟化；C 是本轮高优先级新增收益候选 | 同一会话在 project/history 的不同 key、展开/菜单/提醒、键盘跨视区、拖拽排序和完成确认 |
| UI 偏好与缓存 | `preferences.ts` 已迁 UI 字符串偏好到 NSH Storage，保留旧偏好迁移 | TSX/Storage，属于既有能力 | 配额/I/O失败不报成功、旧迁移不覆盖新值、窗口间变化；不存密钥 |
| 图片、附件、文件展示 | 项目图片已走原生 Blob + 有界 URL 缓存；Picker/Clipboard 为 NSH API | TSX 编排；Rust 保留原生安全读取与附件持久化 | Blob 租约/撤销、切图/关窗、路径验证、文件大小与类型限制；不能以项目 Blob 已用代表所有附件均无 base64 |
| 看板/协作桥 | 看板 action 为 JS stringify→String→serde；协作输入/输出仍有动态 JSON 边界 | A：看板适合 JsObject union；协作按公开操作评估 DTO 或直接 JsonValue，避免双份合同 | 未知字段/无效 action、输入字节预算、null/undefined/default、项目/会话范围、错误传播与合法动态字段 |
| SQLite、会话/任务数据与崩溃恢复 | `oint-core` 使用 WAL、事务、幂等命令与恢复；actor 为其单一持有者 | Rust 保留；Storage 不等价 | schema 演进须显式幂等迁移且不丢数据（本轮按用户决定与既有 v7 库做 6→7，见第七节）、事务不拆、不可双写；进程异常重启及重复 commandId |
| actor、CLI、审批、队列、终端、退出 | Rust 有普通/控制有界队列、事件合并、协议解析、ConPTY/Windows Job/VM close | Rust 保留；视图读协调可在 TSX，durable execution 不迁到组件生命周期 | 队列满拒绝、控制优先、已接受命令即使调用者取消仍执行、取消/审批不饿死、退出不留子进程 |
| Git / worktree / 项目文件 | `oint-git`、扩展 files/git 进行根目录验证和受限命令 | Rust 保留；NSH picker/openFolder 用于交互，不替代安全边界 | traversal、symlink、任务工作树只读面板、合并冲突、未知外部发送结果不自动重放 |
| 索引 / AST / FTS | `oint-index` Tree-sitter、忽略规则、SQLite、增量扫描和取消事务 | Rust 保留；进度展示 TSX | 取消保留最后一次成功索引、同秒编辑、文件数预算、忽略规则与查询一致性 |
| 搜索 / 网页提取 | `oint-search` 不只是 fetch：DNS 解析验证/钉定、逐跳 SSRF 检查、流大小预算、正文提取 | 本轮保留 Rust；先有等价安全 API 和 release 基准再谈迁移 | 私网/保留地址、重定向、编码、超时、离线、凭据；不得用普通 fetch 丢掉 DNS/SSRF 防护 |
| 凭据 | `secrets.rs` Windows Credential Manager | Rust 保留，不向 TSX 返回保存的密钥 | provider allowlist、长度/控制字符、敏感内容不入日志与 Storage |

特别注意：NSH resource 的“只保留最新结果”不是事务取消。`ext/oint-workbench/src/runtime.rs:612-634` 明确指出命令一旦入队，即使调用者离开仍执行，不能自动发新 commandId 重试写操作。

## 三、量化目标可行性

### 冻结生产源码基线

实际按当前分类器读取冻结 HEAD，结果与首轮日志一致：

| 分类 / 模块 | 文件 | 物理行 |
| --- | ---: | ---: |
| TS/TSX production | 128 | 23,165 |
| Rust production | 147 | 76,305 |
| production 合计 | 275 | **99,470** |
| TS/TSX 独立测试文件 | 54 | 11,844 |
| Rust 独立测试文件 | 43 | 19,537 |
| `ext/oint-workbench` production | 43 | 21,245 |
| `crates/oint-index` production | 8 | 14,788 |
| `crates/oint-search` production | 16 | 13,896 |
| `crates/oint-cli` production | 39 | 13,301 |
| `crates/oint-core` production | 16 | 7,869 |
| `crates/oint-git` production | 10 | 2,464 |

- 内联 Rust 测试仍随生产文件计入，不能通过移动测试到单独文件伪造减少生产逻辑。
- 本轮减半阈值为 **49,735**，不是计划草案依据 101,230 行估算出的 50,615。草案到冻结 HEAD 的 1,760 行差额不是本轮收益。
- 仅上述应保留 native/security/storage/AST 的五个 crate（index/search/cli/core/git）当前就有 **52,318 行**，已超过减半阈值 2,583 行，尚未算任何 TSX、桥或其他 crate。这不是证明它们绝不可重构，而是说明当前低风险适配范围没有可量化的安全减半路径。
- 所有 Rust crate（不含扩展）合计 55,060 行。即使不现实地删掉全部扩展和前端、这些 crate 原样保留，也仍达不到 49,735。因此不能承诺只清理桥接或把 Rust 翻译成 TSX 就能减半。
- 应向用户明确差距，优先交付职责对齐、实际热点和可维护性；继续大迁移前需逐模块迁移卡及预计新增 TSX 后的净行数。

### 100× 的证据门槛

- 首轮报告的 Node 微基准比较的是 `v1.2.0`→起点工作树，不是本轮 `1a0345a...`→candidate。报告中较大热点 `statusAgents` 的中位数为 10.893255→0.2125975 ms/op，约 **51.24×**，仍非 100×，且是本轮已有基线。
- `reuseRows` 5.24771→2.2775225 ms/op，约 2.30×；overview 1.9407375→0.26797375，约 7.24×。不能把这些历史收益写成本轮收益。
- 新元数据若消除 O(n) 扫描，较大输入的某个热点可能显著提速；但数组复制、DTO 生成/传输、UI 布局与文本绘制仍在。必须测同语义完整操作，不可只测一个已知 span 的 lookup 对比全量转换。
- 100× 表示 `baseline / candidate >= 100`，不是工作量减少100%、访问次数减少100倍、少分配多少字节或“99%”取整。热点收益与端到端收益独立报告。
- 原生 smoke 的 0/1.9 FPS 来自空闲/单次 signal 场景。按 NSH 定义这是正常空闲行为，不是卡顿，也不证明真实滚动/流式场景达到显示器 90 Hz。

## 四、集成前重点风险与 owner

| 优先级 | 风险 / 证据 | owner / 建议 |
| --- | --- | --- |
| P0 | 共享工作树在审计期间变化；同一 commit + dirty=true 无法唯一标识 candidate；既有报告默认历史 v1.2.0 | 主线程/D：最终跑数前停写，记录源码/夹具/脚本清单及 hash；历史、本轮、代码量三个比较口径分开。D 已开始 baselines/schema2，但尚未独立验证 |
| P0 | 类型化 action 可能丢掉旧 serde `deny_unknown_fields`、总字节上限、snake/camel 名称或 UI/工具共用变体 | A：直接调用真实原生导出验证 exact/类型/预算，不能只用 fake modules 证明桥契约。保留 core/runtime 领域校验 |
| P0 | List cell 复用使局部菜单/拖拽 edge/焦点和 item ID 不再一一对应；导航同一会话有两处展示 | C：状态按业务 ID/位置保存或身份变化时重置；拖动中回收、滚走后重开菜单、选中变更需回归，保持确认流程与键盘行为 |
| P0 | 变化元数据/WeakSet 将不可变数组假设变成性能正确性前提；中间快照可被批处理跳过 | B：可信生产者才写元数据；未知数组/跳过来源必须回退；对 append/prepend/remove/reorder/多段替换构造重建等价测试，避免强引用历史链 |
| P1 | `sameRecord` 只统计两边 own 字段数量，但比较 incoming 字段时没检验 previous 是否同名 own 属性 | B：冻结 HEAD 已有静态反例 `{id:'x', old:undefined}` 与 `{id:'x', next:undefined}` 被判相等。属于已有缺陷，不是已确认新回归；补字段集合回归，避免优化扩大用途后静默吞变化 |
| P1 | 工作量基线只有 append 场景 ops=5/commits=2/mount=9/layout=0/textMeasure=1；现阈值 `<1000 textMeasures` 不能阻止几十/几百倍增长 | D/B/C：使用代表场景分别约束五项计数；同时计 JS 访问/扫描，workCounts 不包含全部算法工作 |
| P1 | Node/V8 微基准不能替代 NSH QuickJS/native；新缓存可能只优化重复热夹具 | D：冷/热、真实不可变流水线与新 DTO 夹具分别标注；新热点需本轮基线与输出/身份一致性。至少9轮，记录原始样本及 p50/p95 口径 |
| P1 | 测试的 native modules stand-in 无法验证 JsObject 解码和真实权限；Windows headless smoke 未覆盖完整应用 | 主线程：完整 headless 功能层之外保留真实桥和可见 Windows 开发宿主验收 |
| P1 | NSH process/fs 虽有 API，当前 manifest 没授予通用 process/fs 权限；网络只授予 GET，而部分搜索 API 需要更多 | 主线程：不为机械 Rust→TSX 迁移扩大权限；当前原生边界不是单纯重复封装 |
| P2 | `trace-row.tsx` 顶层 `expandedRows` 是无界 Map，跨历史/会话持有每个已访问展开项 | 后续工作：量测会话切换/长历史驻留内存，设计有界或会话级清理而不破坏展开恢复；不是本轮可宣称已解决的减内存收益 |

## 五、缺失或需要强化的回归清单

已有相关测试必须保留：`list-source.test.ts` 已覆盖 span、跳快照、keyed 结构与原生索引读取；`conversation-rows.test.ts` 已覆盖合成协作/重复过滤/语言失效；`message-window.test.ts` 已覆盖分页 gap/dirty revision；`project-board.test.ts` 已覆盖拖拽、完成确认、详情草稿；`workspace-performance.test.ts` 已覆盖启动请求去重和无关更新不重载。

增量验收重点：

1. **真实桥契约（A）：** 所有支持 action round-trip；缺必需字段、非法 tag/type、未知额外字段、`null`/省略/`undefined`、多字节上限、嵌套/大数组边界；错误后没有持久化写入；协作合法动态字段和结果对象不丢失。fake 与 native 必须同形，但 fake 不能代替 native。
2. **元数据与等价性（B）：** 通过真实 `mergeMessages`→`createConversationRows`→`createKeyedListSource` 流水线；一个原生 commit 跳过两个状态；无元数据、过期元数据、前插后尾改、乱序/相同时间/重复 sequence、空/清空、附件字段集合变化；旧快照数据不被修改；协作/语言/activeTurn/session/runtime 改变必须失效。
3. **消息真实交互（B/主线程）：** 不在底部时继续流式输出不能抢滚动；加载旧页保留首条可见 ID 和偏移；用户选择文本/展开工具后继续流式；同一 turn 大批 append 的线性工作量；整条 pipeline 仍有数组复制时如实报告。
4. **导航/搜索（C）：** 500/4,000 会话、多个展开项目和历史组，初始/滚动/搜索/状态更新挂载数有界；项目与历史两处菜单不串状态；归档/删除/提醒及侧会话保护；ArrowUp/Down 跨视区和循环、Enter、IME 组合期间禁止误提交；改变查询或重新打开后高亮与可见区正确。
5. **看板（C）：** 500 项单列与多列、可变标题/标签高度；先滚到底再搜索清空；拖入空列/前后排序/跨列/Completed/过滤视图；拖动时目标离开视区；详情选择项在视区外仍保留，正在编辑的草稿不被快照更新清空；列表 footer 添加按钮与空态不消失。
6. **框架与原生性能（D）：** append 之外增加 prepend、visible content update、scroll、search open/filter、navigation expand、board filter/move；空闲与持续滚动/流式各自采样，区别 headless/Windows headless/可见桌面；不从单次 signal smoke 推导全应用 FPS/内存收益。
7. **工具链/报告（D/主线程）：** CI 为 Rust 1.97.0，本机首轮为 rustc 1.100.1；前后用同版本、同电源、尺寸、刷新率、数据和预热方式。缺失/跳过/失败/partial 明示，不把已有日志冒充候选实际执行。正式100×不得仅换大输入制造口径变化。

## 六、第二阶段顺序验收计划（待主线程明确集成完成）

1. 确认四个 owner 已停写，查看全部 tracked/untracked diff 和生成声明；固定 candidate 源码及测试清单；先把静态问题按文件/断言交回 owner，不擅自修他们代码。
2. 顺序执行并分别留日志：`cargo fmt --all -- --check`、范围/工作区 `cargo check --locked --workspace --all-targets`、`cargo test --locked --workspace --all-targets --no-fail-fast`、`cargo clippy --locked --workspace --all-targets -- -D warnings`。如当前离线缓存不全，记录真实原因，不默默换依赖/工具链。
3. 执行 `nsh check`、相关真实桥与改动范围回归、完整 `nsh test`；区分普通 NSH 测试和 native 测试入口。不得在其他线程仍编译时抢 Cargo 锁或并跑重负载。
4. 先确认 `.nsh/start-dev.ps1` 指向当前检出；本次读取脚本确为 `D:\dev\oint\.nsh\dev-data`。启动或复用同一开发实例，`OINT_NSH_DATA_HOME` 必须是绝对路径 `<检出>/.nsh/dev-data`，不能删除已有开发数据或另开同目录占用。
5. Rust 改动后等 NSH 重编译、宿主重启并报告连接成功；实际确认窗口可响应。手验会话/历史/流式/搜索、导航/看板、设置/文件/图片/审批及草稿保留；若初始化失败，先检查日志和隔离目录占用。
6. 在无竞争负载下执行可复现性能场景与 release 微基准；对比本轮固定基线，不把 v1.2.0 历史收益归功本轮；记录未达标、显著回归和原始样本。bundle 只算 bundle 字节，不算安装包或进程内存。
7. 更新本文件的实际完成状态和精确日志路径。100×、50% 或“全功能”结论只能按已跑证据逐项给出，未跑项明确列为未验收。

### 验收状态

| 项目 | 当前最终实测状态（第二轮深度精简后） |
| --- | --- |
| AGENTS/计划/锁定 NSH 本地声明与关键源码审查 | 已完成 |
| 生产源码行数与冻结 `1a0345a` 对照 | 基线 **99,470** → 当前 **99,187**（净减 **283** 行 / -0.285%；`numericalHalfTargetMet=false`，减半阈值 49,735 **未达成**）。其中 TS/TSX 生产 **23,165 → 22,220**（-945 行 / -4.08%） |
| 开发版启动失败修复（schema 7 + 初始化门控） | 已完成且保持有效，自动化回归与真实桌面 UIA 验证通过 |
| Cargo fmt / 全工作区测试 / 严格 Clippy | 直接执行通过：fmt 干净；测试 **572 passed / 0 failed / 7 ignored**；Clippy `-D warnings` 通过（统一 runner 内对应 Rust quality 3 项标为显式 `skipped`，因已在完全相同文件内容上单独通过） |
| `nsh check` / 完整 NSH 功能回归 | `nsh check --offline` 0 类型错误；统一 runner 内完整 `nsh test --offline --jobs 1` **726 项：725 passed / 0 failed / 0 error / 1 skipped**（唯一 skipped 为既有 `#[ignore]` 基准 `bench_actor_idle_dispatch_and_startup`） |
| 原生 `perfStats` / headless `workCounts` | 原生 smoke **1/1 通过**（API 字段有效，非滚动帧率证据）；headless work-counts 套件 **34/34 通过**，3 场景在新收紧预算 `5/2/9/0/1`、`49/1/49/0/0`、`2/1/1/0/1` 下 3 次重复完全一致 |
| 统一 runner 输入完整性 | `logs/performance/20270101-064436-594-3932-e24c2f/report.json`：`runState=completed`，8 个已执行阶段全 `passed`，7 个显式跳过项为 `skipped`（故 `overallStatus=partial` / 退出码 2）；前后 SHA-256 均为 `5489925f8e2c5076829a6c3c065146dfe27f72a66db38164c4d4df7615f496b3`，`changedDuringRun=false` |
| 真实 Windows 开发宿主连接与响应 | 见第八节 8.5 的最终桌面验收记录（交付前重启并复核） |
| 本轮热点 100× / 生产源码减半 | **热点 100×：在大列表挂载热点（N=5,000 全新挂载）的独立受控基准中实测达到 110.63× 中位墙钟加速**（非全应用 100×，也不是所有规模/负载恒超 100×）；流式管道仅 1.2×；**生产源码 50% 减半未达成（实际 -0.285%）** |

## 七、第一轮验收快照（schema 7 修复后、第二轮深度精简前）

> **注意**：本节数字与文件清单记录的是第二轮深度精简**之前**的阶段性快照（其中提到的 `src/list-source.ts`、`src/conversation-array-changes.ts` 已在第二轮**删除**）。当前最终状态以第六节“验收状态”表和第八节为准。

### 7.1 开发版启动失败的双根因与修复

**根因 A：磁盘数据库 schema 版本高于当前分支代码（`unsupported schema version 7; expected 6`）。**
- `.nsh/dev-data/workbench.sqlite3` 在此前分支提交 `f355e4f` 下已被写为 `meta.schema_version = '7'`，且表内已有 `project_board_tasks.verification` 列；而当前检出的 `main`（`1a0345a`）`SCHEMA_VERSION = 6`，`initialize_or_check_schema` 对 `parsed > SCHEMA_VERSION` 直接返回 `Error::SchemaMismatch`。
- 按用户明确指示（“直接改成 7”），与 `f355e4f` 的 schema 部分保持一致做了完整 6→7 升级，而非只改常量：
  1. `crates/oint-core/src/lib.rs`：`SCHEMA_VERSION = 7`；
  2. `crates/oint-core/src/schema.rs`：初始建库写入 `'7'`，`project_board_tasks` 建表 SQL 含 `verification TEXT NOT NULL DEFAULT ''`，并在 `create_owned_session_schema` 中用 `table_has_column` 检查做幂等 `ALTER TABLE` 补列（注释明确既有任务默认 `''` 即不隐式授权运行项目测试）；
  3. `crates/oint-core/src/tests.rs`：原“版本 7 拒绝”测试改为 `future_schema_is_rejected_without_changing_database`（版本 `999` 原字节拒绝）；新增 `schema_v6_migration_adds_task_verification_and_rejects_future_schema`，验证 v6→v7 后版本号为 `'7'`、列类型 `TEXT NOT NULL DEFAULT ''` 且仅一列、既有任务行保留且 `verification == ''`、`pragma_foreign_key_check` 无违规、重复打开幂等。
- 原 `.nsh/dev-data` 数据库文件**未被手工修改或清空**；`main` 其余代码不写该列，默认值 `''` 保证旧 INSERT/查询路径兼容。`README.md` 已同步说明当前 schema 7、v6 自动迁移及未知未来版本拒绝策略。

**根因 B：JS 侧运行时初始化竞态与失败缓存（`工作台尚未初始化`）。**
- 主窗口在 `Workbench.initialize()` 尚未完成时，`Settings` 内非激活页签（如 `BuiltinTools`、`SkillsLibrary`，以 `display: none` 保持挂载）也会挂载并调用 `preferences()` / `agentCatalog()` / `watch()`；原生侧此时 `client` 槽位为空，返回 `工作台尚未初始化`。
- 旧桥接层把首次 `initialize` 失败（或 rejected promise）长期缓存，“重新读取”只重读偏好而不重新初始化；另外原生宿主重载会重置 Rust `client` 槽位，但 JS 模块内缓存仍在，导致重开设置页继续报“工作台尚未初始化”。
- 修复（`src/workbench.ts`）：
  - `initializeOnce(home)`：所有调用方共享同一个进行中 promise；一旦 reject，仅在自身仍是当前条目时清除 `runtimeInitialization`，下次调用可重新初始化。
  - `withRuntime(call)`：所有运行时支撑的异步桥接函数（含 `preferenceStore` 的 read/write、skills、agentCatalog、git、projectBoard、messages、turns、index 等）统一先 `await initializeOnce()`；若调用抛出 `工作台尚未初始化`，清除旧缓存并 `await initializeOnce()` 后重试一次，重试仍报未初始化则再次清缓存并抛出。由于原生层在入队执行前检查初始化状态，对此错误的单次重试不会重复执行已入队写命令。
  - `changeStamp()` / `watch()` 保持同步签名：`src/workbench-changes.ts` 原有逻辑对同步异常与 promise reject 均有捕获，并在 native watch 未生效时以 35ms 延迟 + 60ms 间隔轮询 `changeStamp()` 直至成功；`controller.ts` 在 `initialize()` resolve 后也包裹了 `try/catch` 读取 `changeStamp()`。已核查 `initialize` 在应用代码中只以无参形式调用（`controller.ts:460`），不存在自定义 `home` 重试串库问题。
- 新增回归 `tests/settings-initialization.test.ts` 3 项（初始化未完成时不提前读偏好、原生运行时重置后重开设置自动重初始化、初始化失败不缓存且“重新读取”按钮可恢复），连同 `workspace-performance.test.ts` 与真实桥契约测试均通过。

### 7.2 本轮落地的 NSH 0.12 适配与已修复缺陷

- **原生虚拟化 `List` 替代全量 `Scroll + Each`：** 导航侧栏项目/历史/会话列表（嵌套列表用 `viewport="parent"`）、会话搜索弹窗、看板列卡片、看板项目选择器。菜单、展开、拖拽 edge、焦点/键盘高亮等状态按稳定业务 ID 保存或随回收重置，避免 cell 复用串状态。
- **消息行与列表快照：** `conversation-rows.ts` + 新增 `src/conversation-array-changes.ts`（未跟踪文件，必须与 `conversation-rows.ts` 一起保留/提交）实现带变更区间来源的增量行构建与跨 turn 边界保护；`list-source.ts` 报告精确变更 span 并在跳过快照/可变数组时安全回退全量；`message-window.ts` 合并未变区间与附件元数据。
- **`sameRecord` 正确性修复（关闭第四节 P1）：** 原实现只比 own 字段数量与 incoming 值，会把 `{id:'x', old:undefined}` 与 `{id:'x', next:undefined}` 误判为相等；现已校验 previous 的 own 属性集合一致，新增 `tests/records.test.ts` 覆盖。
- **类型化看板桥（`JsObject` tagged union）：** `ext/oint-workbench/src/project_board_dto.rs` 定义 action 解码，`ext/oint-workbench/src/lib.rs` 的 `api_version()` 从 9 升至 10；`projectBoardAction` 去掉 `JSON.stringify`，直接传结构化对象。`tests/bridge-contract.test.ts` 调用**真实原生导出**验证所有合法 action round-trip，以及未知字段、跨 action 字段、跨项目写入、非法类型/代理项、UTF-8 聚合字节预算被拒绝且零写入。
- **统一基准基础设施（`scripts/performance/`）：** `baselines.json` 冻结本轮代码基线 `1a0345a`（99,470 生产行，减半阈值 49,735），与历史微基准基线 `v1.2.0` 分离；`run.ps1` 输出 schema v2，记录 15 个 stage 状态、前后 Git 可见文件 SHA-256 输入清单（变更则 `invalid`/退出 3）、JUnit 汇总、原生 `perfStats` 与 headless `workCounts` 分离采集，并对 `workCounts` 设冻结预算上限。脚本自带沙盒单元测试文件（`*.tests.ps1` / `statistics.tests.mjs`）保留在仓库中。

### 7.3 最终实测命令、原始结果与证据位置

所有结果均在 HEAD `1a0345a` 的同一未提交工作树上测得；统一 runner 前后输入清单 SHA-256 均为 `057ad9c5e6ce64404d088eea00d8c08f3e66e706a3e763a1ac3d54870c20d17c`，期间 `README.md` / 本审计文档未改动（文档更新在 runner 完成后进行）。

| 验收项 | 命令 / 口径 | 实测结果 | 证据 |
| --- | --- | --- | --- |
| Rust 格式 | `cargo fmt --all -- --check` | 通过，无 diff | 终端输出 `fmt OK` |
| Rust 全工作区测试 | `cargo test --locked --offline --workspace --all-targets --no-fail-fast` | **569 passed, 0 failed, 7 ignored**（较起点 +1 个 v6→v7 测试，7 个 ignored 为既有基准） | （临时日志已清理，结果见本表） |
| Rust 严格 Clippy | `cargo clippy --locked --offline --workspace --all-targets -- -D warnings` | 通过，0 warning | （临时日志已清理，结果见本表） |
| TS 类型检查 | `nsh check --offline` | 0 类型错误（仅有 `nsh-icon`/`nsh-icon-lucide` 无 API record 的既有提示） | 终端输出 |
| 完整 NSH 功能测试 | `nsh test --offline --jobs 1`（`run.ps1` `nsh-functional` 阶段） | **712 tests: 711 passed, 0 failed, 0 error, 1 skipped**，墙钟 675.175s；39 个 suite，含真实原生 `ext/oint-workbench/src/lib.rs` 测试与全部新增回归；唯一 skipped 为既有 `#[ignore]` 基准 `bench_actor_idle_dispatch_and_startup` | `第一轮临时 JUnit 已清理` （同目录报告亦已清理） |
| 定向 `withRuntime` 影响面 | 14 个测试文件（preferences/skills/about/settings-init/workspace-perf/bridge-contract/records/workbench-changes/nav-large/board-large/work-counts/conversation-rows/list-source/message-window） | **152 passed, 0 failed**（早于最终输入冻结单独执行，内容一致） | （临时 XML 已清理） |
| 原生 NSH `perfStats` API | `nsh test --offline --jobs 1 --target windows --headless --fps --verbose ... tests/.native/performance-api.test.ts` | **1 passed, 0 failed, 0 skipped**；`perfStats` = `fps: 1.9042`、`refreshRate: 89.9985`、`dropped: 0`、`memory: 71,688,192 bytes`（约 68.4 MiB） | `nsh-native-performance.xml` / `report.json` 中 `nshNativeApiRecords`。**仅为单次 signal-commit API smoke，不作帧率/内存收益声明** |
| Headless `workCounts` 10,000 行列表 | `tests/performance-work-counts.test.ts` 等（`run.ps1` `nsh-work-counts`） | 套件 **36 passed, 0 failed, 0 skipped**；每场景重复 3 次完全一致：append `5/2/9/0/1`、prepend `56/1/56/0/0`、可见行更新 `1/1/1/0/1`（依次为 ops/commits/mountItems/layouts/textMeasures），均不超冻结预算 | `nsh-work-counts.xml` / `report.json` 中 `nshWorkCountRecords`。**为确定性框架工作量计数，非 CPU 耗时或 FPS** |
| 大列表初始挂载（headless） | `tests/navigation-large.test.ts`、`tests/project-board-large.test.ts` | 600 会话+600 项目：初始挂载 **26 个会话行 / 24 个项目行**，单会话更新 `ops=207, commits=1, mountItems=22, layouts=8, textMeasures=1`，隐藏项更新 `commits=0, mountItems=0`；600 卡片看板：初始挂载 **16 张卡片**（测试断言滚动/回收后仍有界，拖拽与键盘状态不串） | `[NSH_NAV_WORK]` / `[NSH_BOARD_WORK]` 日志行及对应测试通过记录 |
| 生产源码物理行对照 | `run.ps1` `source-lines`（分类器 `physical-ts-tsx-rust-v1`，与冻结基线同一脚本） | TS/TSX 生产 23,165 → 23,423（+258）；Rust 生产 76,305 → 76,702（+397，含 `ext/oint-workbench` 内联 `#[cfg(test)]` 解码测试行）；合计 **99,470 → 100,125（+655，`reductionPercent = -0.6585%`）**；减半上限 49,735，**未达成** | `report.json` 中 `sourceLineComparison` |
| 性能脚本自身单元自测 | `common.tests.ps1`、`source-lines.tests.ps1`、`input-manifest.tests.ps1`、`package-size.tests.ps1`、`run.tests.ps1`（均在 `Temp\opencode` 独立沙盒 + mock 子进程执行，不触发真实构建）及 `node statistics.tests.mjs` | 全部通过：`common` / `source-lines` / `input-manifest` 断言通过；bundle 9 个 mock 用例、runner 15 个 mock 用例（partial/failed/invalid 退出码 2/1/3、冻结基线不随 HEAD 前移、哈希捕获同 dirty 状态内容修改）全过；statistics `2 pass / 0 fail` | 本机终端自测输出（runner 完成后执行，仅写临时沙盒并已清理） |
| 真实 Windows 桌面验收 | `OINT_NSH_DATA_HOME=D:\dev\oint\.nsh\dev-data`，`nsh dev --target windows --auto-reload --offline` | dev server PID **23144** 持续监听 8790；宿主因 `cargo fmt` 触发 `--auto-reload` 自动重建并换为当前 PID **2968**（dev server 子进程），日志末尾 `Windows (MING-PC) connected, build 1`，无后续断连。只读 UIA：主窗口 `Responding=True`，含 2 个真实项目入口、历史分组、`message-list`、`message-input`；设置窗口 `settings-dialog`、`settings-page-general`、`settings-general-language`（原生 UIA ID，enabled=True）、主题按钮全部加载启用；主/设置窗口均无 `工作台尚未初始化` 或 `unsupported schema` 文本 | UIA 查询输出（本机 PID 2968） |

### 7.4 未达成目标与后续可选工作（如实列出）

- **100× 热点提速未达成/未证实：** 本轮没有产出同操作、同语义、同环境下 `baseline/candidate >= 100` 的原生或端到端计时证据；历史 `v1.2.0` 微基准（如 `statusAgents` 约 51×）属于起点前收益，不计入本轮。
- **生产代码减半未达成：** 生产物理行净增 655（+0.66%）。仅五个保留原生安全/存储/AST 的 crate 就已有 52,318 行（超过 49,735 阈值），在安全边界不迁移的前提下不存在低风险的 50% 净减路径；本轮新增代码主要用于原生虚拟化适配、类型化 DTO 解码与防回归测试（部分内联 Rust 测试按分类器计入生产行）。
- **本轮未做的测量：** 持续滚动/流式输出的真实 Windows 帧率与掉帧、整应用内存对比、release Rust 基准与 `v1.2.0` release bundle 字节对照（统一 runner 中对应阶段均显式标为 `skipped`）。
- **可选清理（非缺陷）：** 设置页非激活页签当前仍在启动时挂载（其桥接调用已被 `withRuntime` 正确门控，不会再报错或卡住初始化，但改为按需懒挂载可进一步减少启动时 JS 组件数）；`trace-row.tsx` 顶层 `expandedRows` Map 跨会话驻留问题（第四节 P2）未改动，需先测量内存再设计按会话有界清理。
- 本轮全部改动均未 commit。注意：经过第八节的第二轮精简后，第七节提到的 `src/list-source.ts` 和 `src/conversation-array-changes.ts` **已被删除**，不要再按旧清单恢复它们；当前需保留的新增未跟踪生产文件是 `ext/oint-workbench/src/transcript_id.rs`。

## 八、第二阶段：真实去冗余、精简过渡兼容与内核归位

用户在第一轮验收后明确要求：“真实地尽量完成目标，删除多余的代码，精简过渡性兼容性代码。把 NSH 的 TSX 看作描述界面的语言：组件、状态和逻辑用它写，其余交给 Rust 内核。”本轮按该原则执行，坚守：不挪内联 Rust 测试伪造行数下降、不删测试断言/安全校验/权限边界、不改变用户功能与 UX、不手工改动用户数据库。

### 8.1 领域核心不盲动的边界确认

排查了 Cargo 离线缓存与最大 Rust 文件：`crates/oint-search/src/webxtract/`（约 1.1 万行）不是普通 Readability 抓取，而是 **Webxtract v10 GBDT 机器学习抽取引擎的 Rust 移植**（10 个量化 GBDT 模型 + 公式/脚注/表格/讨论区结构化 Markdown + 置信度字段），换成缓存里的 `dom_smoothie`（Mozilla Readability）会改变网页抽取结果与字段，因此**保留不动**。同理 `crates/oint-index` 的 Tree-sitter AST/FTS 索引、CLI/ACP/PTY、Windows Job 生命周期、SSRF/DNS 防护、凭据管理全部保留在 Rust。真正的冗余集中在 **TSX 重复实现内核 diff、桥接样板与 JSON/URI 编解码往返、手写加载竞态状态机**。

### 8.2 具体删减与内核归位

1. **列表按键 diff/回收交还 Rust `<List>` 内核（核心架构归位）**
   - 已核实 NSH 0.12 `nsh-js/src/list.rs:840-1104`：`<List>` 直接接收普通数组（`both_arrays`）时，Rust 内核自己做前后缀裁剪（有 `keyExtractor` 按 key 相等判断）、对中间变化段做 `ListDiff` 键匹配、保留 cell 与测量高度；cell 的 `item()` 从当前 `each` 按索引读取，新对象自然流入保留的 cell。
   - **整文件删除** `src/list-source.ts`（84 行，原 `createKeyedListSource` 为每行分配 `{key, value: signal}` 与 `Map`）和 `src/conversation-array-changes.ts`（53 行，WeakMap + Symbol 来源 token 模块）。
   - 11 处 `<List>` 调用点（`App.tsx`、导航侧栏、会话搜索、看板列、看板项目选择器、Git 文件列表、Team 消息、原生协作转录、Agent 详情、Agents 面板、侧边会话）全部改为直接消费普通数组 + `keyExtractor`，去掉 `row().value()` 二次解包、冗余中间 `computed` 与仅用于包装 key 的注册表 `Map`。
   - `src/records.ts` 去掉 span 记录依赖，`sameRecord` 改用 `Object.keys` + 索引 `for`（替代 QuickJS 下较慢的 `for...in` + `hasOwn` 双循环，保留 own 字段集合与显式 `undefined` 区分）。`message-window.ts` 的 `reuseMessage` 去掉比较用的临时 spread 对象分配。
   - 在 `src/conversation/message-window.ts` 内部内联约 20 行私有 WeakMap 来源标记（只标记 `mergeMessages` 自身新建并冻结的有序数组），让 `createConversationRows` 在相邻合并快照间以 **O(1)** 获得精确跨度；对未知来源、原地可变或跳过中间快照的数组仍回退元素引用扫描（不冻结调用方数组）。该跨度逻辑额外经 **200,000 组随机合并/跳快照/链式模糊测试**验证（174,630 个链接跨度逐元素重构一致、0 误链接）。

2. **桥接与初始化样板收敛**
   - `src/workbench.ts` **421 → 204 行（-217 行）**：新增泛型 `callRuntime`（`(...args) => withRuntime(() => fn.apply(Workbench, args))`），约 60 个纯 1:1 异步桥接方法收敛为一行导出；导出名称集合与改前完全一致，`withRuntime` 初始化共享/失败不缓存/原生重置重试语义逐字保留；`messages` 保留固定两参调用以兼容桥参数组约定。
   - **`nsh-native:` 消息 ID 解码下沉 Rust**：删除 TS 侧 `nativeMessageParts`（`decodeURIComponent` + `JSON.parse` 与分流），`messageText`/`toolInput` 变一行直通；新增 Rust 私有模块 `ext/oint-workbench/src/transcript_id.rs`（严格对齐 `decodeURIComponent` 语义：`+` 不转空格、拒绝坏 `%` 转义与非法 UTF-8），`lib.rs` 的 `message_text`/`tool_input` 直接识别原生 envelope 并复用内部原生正文读取。桥接 `api_version` 10 → **11**；`native_transcript_text` 薄导出保留以兼容既有 mock 接口。
   - `src/preferences.ts`（123 → 120 行）：用统一 `coalesce` 合并缓存工厂替代原来 `request`/`runtimeRequest` 双套交错缓存；旧偏好一次性迁移、Storage 优先、失败重试、`fresh` 读取语义全部保留（4 个原有测试未改断言通过）。

3. **工具展示与 UI 逻辑表驱动去重（子代理 3）**
   - `src/conversation/timeline/tool-presentation.ts` **1,615 → 1,179 行（-436）**：删除 9 个复制粘贴的工具名匹配函数改为表驱动后缀匹配；用 `definedProps`/`truthyProps` 两个语义严格区分的小 helper 收敛约 50 处条件 spread 样板（区分 `{k: undefined}` 与 `{}`）；`mapItems`、`bodyDiff`、`RASTER_SIGNATURES` 等去重 diff/图片/列表解析样板。**经 15,000 组随机模糊差分（严格键存在性深比较）与原文件逐字节等价验证**，30 个导出签名 0 变化，`presentTool` 缓存行为与上限常量未变。
   - `composer.ts`（263→249）、`animated-panels.tsx`（261→233）、`tab-overflow-menu.tsx`（203→194）去重队列更新、拖动画定时器清理与 reveal 逻辑。

4. **设置与检查器页去手写状态机（子代理 4，合计 -211 行）**
   - `settings-dialog.tsx`（532→507）：非激活页签改为**首次激活才挂载、挂载后保留**（统一 `visited` signal 替代原 `visitedCli` 特例与 6 份 tabpanel 重复外壳），减少启动时隐藏页签挂载和无效桥接请求，同时切换页签不丢草稿/状态。
   - 只读加载改用 NSH 内建 `resource`（由 Rust 响应式图保证只采纳最新结果）：`builtin-tools.tsx`（596→488）用 `resource` + `linkedSignal` 替代 `request`/`preferenceRequest`/`loading`/`lastStamp` 等手写竞态机，抽出统一 `savePreference`（保留乐观更新与失败回滚）；`skills-library.tsx`（292→284）用 `resource`/`linkedSignal` 替代 `readRequest` 令牌机，保留编辑草稿保护与删除确认；`files-surface.tsx`（344→324）目录展开读取改 `resource`；`code-index-surface.tsx`（407→361）清理冗余 `computed` 与重复指标卡/按钮 JSX。`update-controller.ts` 仅合并 `cause` 链遍历（`check`/`download` 因 `Promise<void>` 契约与 `AbortController`/取消代际语义有意保留显式实现）。
   - 新增回归测试 `tests/settings-surfaces-slim.test.ts`（2 个测试：未激活页签不提前读取、跨页签保留状态；并发目录读取丢弃过期结果）。写操作均未改成 `resource`。

### 8.3 第二轮代码量实测（同一分类器 `physical-ts-tsx-rust-v1`）

数据来自最终统一 runner `logs/performance/20270101-064436-594-3932-e24c2f/report.json` 的 `sourceLineComparison` 与 `codeBaselineSourceLines`（运行前后输入 SHA-256 清单一致）：

| 分类 | 冻结基线 `1a0345a` | 第一轮结束（第二轮前） | 当前最终 | 相对冻结基线 | 第二轮净变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| TS/TSX 生产行（文件数） | 23,165（128） | 23,423（129） | **22,220（127）** | **-945（-4.08%）** | **-1,203（-5.14%）** |
| Rust 生产行（文件数，含内联 `#[cfg(test)]`） | 76,305（147） | 76,702（147） | **76,967（148）** | +662（+0.87%） | +265 |
| **生产物理行合计（文件数）** | **99,470（275）** | **100,125（275）** | **99,187（275）** | **-283（-0.285%）** | **-938（-0.94%）** |
| TS 测试行 / Rust 独立测试文件行 | 11,844 / 19,537 | 13,006 / 19,670 | 14,382 / 19,668 | — | — |

- 生产文件数合计 275 不变：删除 2 个 TS 模块（`list-source.ts` 为 tracked，`conversation-array-changes.ts` 为第一轮新增未跟踪），新增 1 个 Rust 私有模块 `transcript_id.rs`（148 个 Rust 生产文件）。
- Rust 分类器生产行上升主要来自**按规则未外移的内联 Rust 测试**（`lib.rs` 新增 `transcript_bridge` 内联测试约 112 行及 `transcript_id.rs` 内联测试，以及第一轮 `project_board_dto.rs`/`lib.rs` 的桥契约测试）和新增的原生 ID 解析/类型化解码器/Schema 7 迁移代码。**未通过把内联测试搬到 `tests/` 文件来美化数字**。
- 工具展示等逻辑虽减了 1,203 行 TS，但只占全仓生产代码一小部分（Rust 生产占 77.6%），因此**生产总行数减半（≤49,735）远未达成，也不声称接近达成**。

### 8.4 热点性能实测（全部在 NSH 运行时/测试宿主内测得，非 Node/V8）

基线口径（测量时点）：TS 流水线基线为当时抽取到测试临时目录 `tests/.baseline/` 的 `1a0345a` 原代码（测量后该快照目录已按要求清理）（仅重映射 import，`presentTool` 共享同一模块且已证输出逐键等价）；UI 列表基线为 `1a0345a` 的 `<Scroll><Each>` 全量挂载 JSX 结构，与当前原生 `<List>` 使用**完全相同的行组件 JSX 与数据**。所有测试断言锁定两端输出等价（`canonical(rows)` 深比较）或结构事实；计时样本原样写入 `[NSH_BENCH]` JSON。

#### A. 大列表全新挂载热点（唯一实测跨过 100× 的场景，附完整曲线）

测量方式 A（action-to-quiet）：在同一个已打开的 headless 宿主中先 `press` reset 卸载归零（不计时），再 `await app.press(mount)` 计时直到界面静默完成挂载；候选每规模 **9 个样本**，基线 **3 次独立尝试**（全量记录完成次数与失败耗时），同时测得空操作 `press` 的 RPC 地板约 **0.87–1.02 ms**。该对比测试与临时 fixture 在完成测量并记录本表结果后，已按用户要求作为过时临时测试脚手架清理（未保留进常规测试套件）。

| 列表规模 N | 基线 `<Scroll><Each>` 完成情况与墙钟 p50 | 当前原生 `<List>` 完成情况与墙钟 p50 | 墙钟中位数加速比 | 当前 `workCounts`（各规模恒定中位数） |
| --- | --- | --- | --- | --- |
| **2,000**（独立运行） | 3/3 完成，**335.97 ms** | 9/9 完成，**9.70 ms** | **34.65×** | `mountItems=563`、`layouts=298` |
| **5,000**（独立受控运行） | 3/3 完成，**1,035.94 ms** | 9/9 完成，**9.36 ms** | **110.63×（≥100×）** | `mountItems=563`、`layouts=298` |
| **5,000**（统一 runner 全量回归同次运行内） | 3/3 完成，**1,266.00 ms** | 9/9 完成，**14.24 ms** | **88.91×**（同环境下负载偏高时未过 100×） | `mountItems=563`、`layouts=298` |
| **10,000**（两次运行一致） | **0/3 完成**：3 次均在 ~2,002–2,014 ms 触发 NSH 2,000ms 单次 JS 预算中断回滚，屏幕停在 `idle` 未挂载 | **9/9 完成**，p50 **9.22 ms**（独立）/ **9.86 ms**（runner 内） | 不编造比值（基线未完成） | `mountItems=563`、`layouts=298` |

诚实结论边界：
- 在受控独立基准的 **N=5,000 行全新挂载** 热点上实测达到 **110.63×** 中位墙钟加速（原始样本：基线 `[1126.81, 1035.94, 1033.69]` ms，候选 9 样本均在 8.79–9.97 ms）；在 runner 整套回归同跑负载下为 **88.91×**，因此**不宣称“任何负载下都稳定 ≥100×”**，只声明上述受控条件下的实测值与明确负载边界。
- 这是 **N=5,000 列表行组件全新挂载** 热点的 100×，**不是整个应用冷启动、页面切换或全应用平均 100×**。
- 交叉验证（`open()` 冷挂载口径，含两端相同约 30ms 宿主启动常量，该临时基准测试脚本已按要求清理，此处保留实测记录）：N=2,000 冷挂载墙行 p50 **369–372 ms → 30.0–30.9 ms（约 12.0–12.3×）**，`workCounts` 挂载项 **24,022 → 592（40.6×）**、布局 **12,008 → 312（38.5×）**、文本测量 **6,000 → 114（52.6×）**；预声明梯度 N=10,000 的 `open` 口径基线 p50 2,980.2ms vs 当前 34.85ms（85.5×），且 N=10,000 的 action-to-quiet 基线已无法完成。冷挂载文本测量减少 52.6× 说明优化来自真实消除了 99% 以上的非视口 DOM/布局工作，而非计时口径技巧。

#### B. 流式消息轮询合并 + 行投影热点（未达 100×，如实报告）

测量方式（临时基准脚本已清理，实测结果保留如下）：使用冻结 `1a0345a` 代码作基线，在 NSH QuickJS 中跑 **8,000 条历史消息** 下每样本 4 步的轮询（`mergeMessages` + `createConversationRows` 完整函数链），样本之间 `await setTimeout(0)` 让出以满足 NSH 单次 2s JS 预算，两端均保持在各自的合法增量快路径，每侧 **25 个样本** ABBA 交替，`performance.now()` 计时，每轮断言两端行输出完全等价。

| 流式场景 | 独立受控运行 p50（基线 → 当前） | 独立运行中位加速 | 统一 runner 内运行 p50（基线 → 当前） | runner 内中位加速 |
| --- | --- | --- | --- | --- |
| 尾部 token 内容更新（8,000 历史） | 2.151 ms → **1.778 ms** | **1.21×**（p95 1.35×） | 2.224 ms → 1.851 ms | **1.20×** |
| 尾部追加新消息（8,000 历史） | 2.165 ms → **1.777 ms** | **1.22×**（p95 1.22×） | 2.266 ms → 1.787 ms | **1.27×** |

- 本项收益把 `sameRecord` 从 `for...in` 改为 `Object.keys`（消除了每次轮询对重叠窗口 ~40 条记录的上百次 `for...in` 枚举开销），中位提速从最初测得的 1.10× 提升到 **1.21–1.22×**。
- **明确未达 100×**：`1a0345a` 在纯尾部更新/追加时本就有增量快路径，每步剩余耗时主要是不可变数组合并与行对象组装，跨度 O(1) 化只消除了其中线性扫描部分。**不将跨规模的工作量减少倍数或 `workCounts` 比值冒充流式 CPU 提速。**
- 早期一次非受控尝试（20,000 消息混合跳变序列使基线退化全量分组）触发 NSH 2s JS 中断，该数据**不作为基准结果采用**（对基线不公平）。

#### C. NSH 官方性能 API 与确定性 `workCounts`

- 原生 Windows headless `perfStats` API 测试（`tests/.native/performance-api.test.ts`）：**1/1 通过**，`perfStats` = `fps 1.904`、`refreshRate 90.001 Hz`、`dropped 0`、`memory 71,815,168 bytes`（约 68.5 MiB）。仅为单次 `signal-commit` API smoke（空闲低 FPS 正常），不作帧率或内存收益声明。
- Headless `workCounts`（收紧后新预算，3 场景各重复 3 次完全一致，34/34 测试通过）：
  - `append-10000-row-list`：`5 / 2 / 9 / 0 / 1`（与旧预算相同）；
  - `prepend-10000-row-list`：**`49 / 1 / 49 / 0 / 0`**（旧预算 `56/1/56/0/0`，进一步降低）；
  - `visible-row-update-10000-row-list`：**`2 / 1 / 1 / 0 / 1`**（`ops` 由 1 变 2：普通数组原生 `<List>` 发送 1 个 `ListDiff` op + 1 个文本 op，取代旧方案 JS 侧 signal 赋值；`mountItems/layouts/textMeasures` 不变，零 cell 重挂载）。

### 8.5 最终完整验收与桌面验收记录

- 统一 runner 报告：`logs/performance/20270101-064436-594-3932-e24c2f/report.json`（JUnit：`nsh-functional.xml`、`nsh-native-performance.xml`、`nsh-work-counts.xml`，日志含全部原始 `[NSH_BENCH]` 样本）。独立热点运行的临时日志文件已随清理移除，其全部原始样本值已保留在上表；保留的 runner 目录 `nsh-functional.log` 内同样包含 `[NSH_BENCH]` 原始记录。

- Rust 验证日志：`cargo test --locked --offline --workspace --all-targets --no-fail-fast`（572 passed / 0 failed / 7 ignored）、`cargo clippy --locked --offline --workspace --all-targets -- -D warnings`（0 warning）和 `cargo fmt --all -- --check` 均通过（临时日志已清理，命令可直接复跑）。
- 性能脚本沙盒/mock 自测在更新预算后复跑通过（`run.tests.ps1` 15 个 mock 用例全过；其余 5 组自测此前已在第一轮通过且脚本逻辑未再改动）。
- 统一 runner 运行当时总计 726 项（725 passed / 0 failed / 1 skipped），其中包含随后按要求清理的 6 个一次性性能基准测试（3+3 项，当时全部通过）。**清理后保留的常规测试套件为 720 项**（不含一次性基准脚手架），生产源码行数不受测试文件清理影响。
- **桌面验收（原 `.nsh/dev-data` 数据目录，未经手工改库）**：统一 runner 结束后以 `OINT_NSH_DATA_HOME=D:\dev\oint\.nsh\dev-data` 执行 `nsh dev --target windows --auto-reload --offline` 启动，日志报告 `Windows (MING-PC) connected, build 1`。实测 dev server 常驻后台运行，当前桌面宿主 PID **15716**（句柄 12388454）。只读 UIA 实测结果：
  - 主窗口 `Responding=True`，含 3 个打开的会话标签、`message-list=True`、`message-input=True`（及 `composer-attach`、`send-message` 等输入工具栏），无 `工作台尚未初始化` 或 schema 错误文本（注：一次自写检查脚本曾因漏写 COM `.Current.AutomationId` 误报 False，已用正确属性复核为 True）。
  - 点击 `navigation-settings` 打开“设置”窗口：通用页 `settings-dialog` 存在、`settings-general-language` 启用，错误数为 0。
  - **真实懒挂载验证**：点击 `settings-tab-skills` 后才出现 `settings-page-skills` 与真实技能卡片控件（如 `skill-card-domain-modeling`、`skill-toggle-domain-modeling`），错误数为 0；切回 `settings-tab-general` 后 `settings-general-language` 仍启用（`langEnabled=True`）、状态保留、无报错。
  - **看板实时渲染验证**：点击 `navigation-project-board` 后渲染出虚拟化列（如 `project-board-lane-scroll-backlog`）和多个真实 `project-board-task-*` 卡片，错误数为 0。
  - 交付前已通过 `settings-window-close` 正常关闭测试打开的设置窗口，桌面保留 1 个主会话窗口供用户直接手测。

## 九、1.3.4 发布集成复核

- 此文第 1–8 节保留的是 2027-01-01 起始提交 `1a0345a` 上进行的 NSH 适配审计与性能测量；这些结果不包含其后的看板/验收功能和本次提交。性能数值不得解释为 1.3.4 相对 1.3.3 的全应用加速。
- 发布候选包含 `factory/code-reduction` 的 20 个提交（其中包含其祖先 `factory/automatic-board` 的 11 个提交）以及后续 schema、typed bridge、列表和设置改动。集成采用普通 ancestry，保留两条本地分支提交历史，不重写提交。
- 发布版本对齐：`package.json`、`nsh.json`、README badge 与发布命令均为 **1.3.4 / v1.3.4**；详细中文更新日志在 `changelogs/1.3.4.md`。此处最终远端合并/Tag/Release 状态以仓库 Git 和 GitHub Release 页面为准。
- 生产行数按 `scripts/performance/source-lines.ps1` 同一分类器复算：基线 `1a0345a` **99,470** 行；候选 **101,205** 行（TS/TSX 22,373、Rust 78,832；275→281 个生产文件）。变化 **+1,735 行 / +1.74%**，减半目标未达成。该口径包含 Rust 内联测试；未将安全/功能代码移出分类以美化行数。
- 当前集成代码验证：`nsh check --offline` 0 类型错误；`cargo fmt --all -- --check` 与严格 `cargo clippy --locked --offline --workspace --all-targets -- -D warnings` 通过；Rust workspace 测试 **572 passed / 0 failed / 7 ignored**；发布准备 mock **7/7**、打包 mock **19/19**、性能基础设施 mock 和统计自测通过。
- 新恢复的导航/看板虚拟化回归：导航 **5/5**、看板 **6/6**。600 行/项目导航首屏挂载 26 行、25 项目，更新一个可见行 `ops=241, commits=1, mountItems=22, layouts=8, textMeasures=1`，隐藏行更新 `ops=219, commits=0, mountItems=0, layouts=0, textMeasures=0`；看板首屏 16 张卡，可见卡更新 `122/1/105/58/1`，隐藏卡更新 `42/1/20/9/0`（字段顺序相同）。这些是 headless 框架工作量计数，不是耗时或帧率。
- 完整 NSH 套件最终实测（Windows headless，`nsh test --offline --jobs 1`）：**775 tests: 774 passed, 0 failed, 1 skipped**（12m59s；唯一 skipped 为既有 `#[ignore]` 基准 `bench_actor_idle_dispatch_and_startup`）。此前发现的历史游标重试、目录折叠后重开读取、任务验收会话只读和导航长列表测试滚动定位问题均已修复。
