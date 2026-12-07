# Oint 工程审查与验证记录

审查日期：2026-12-07。范围：当前 Windows 桌面项目的主进程、preload/IPC、五种 CLI 适配器、进程与团队生命周期、本地存储、Git、用量统计、渲染性能、附件预览，以及构建和依赖。

本轮通过静态检查、可复现输入、协议夹具、真实 Windows 子进程及本地 Git 仓库定位问题，并完成修复、自动化回归、生产构建和隐藏窗口 Electron 冒烟验证。主要风险集中在执行权限、工作目录、递归停止和历史状态契约；流式渲染还存在重复启动 Git、重复解析及批量加载图片的问题。已有验证不能据此宣称项目不存在其他漏洞。

## P1：执行边界与恢复能力

P1 表示可能执行非预期程序、扩大权限、操作错误目录、漏停后台任务，或使正常历史数据阻断应用启动。

| 问题与原始触发条件 | 修复 | 回归证据 |
| --- | --- | --- |
| **可执行文件劫持与运行时路径丢失**：以项目目录为工作目录，按裸名称启动 `powershell.exe`，项目内同名文件可被优先执行。Claude npm shim/JavaScript 安装还会在 SDK 交接时丢弃已解析的 Node 路径，回退为裸 `node`；真实 Windows 受管进程可执行项目内无扩展名的 `node` PE 文件，项目仅有 `node.exe` 时则启动失败。 | PowerShell、taskkill、cmd 使用统一解析的绝对系统路径；Claude 会话和模型/权限配置读取共用启动适配，保留已解析的 Node 路径及 SDK 参数，兼容 `.js`、`.mjs`、`.cjs` 和直接安装的可执行文件，也不覆盖 SDK 另选的原生程序。 | 临时项目内放置同名无害程序，真实验证系统工具协议往返；Claude 会话、配置读取实际启动并检查 `process.execPath`，确保不运行项目中的 `node`。保留暂停、恢复、孤儿后代和宿主退出清理验证。[系统路径](../src/main/workbench/windows-system.ts) · [进程测试](../src/main/workbench/adapters/process.test.ts) · [路径测试](../src/main/workbench/windows-system.test.ts) · [Claude 启动适配](../src/main/workbench/adapters/claude-command.ts) · [适配测试](../src/main/workbench/adapters/claude-command.test.ts) · [会话测试](../src/main/workbench/adapters/claude.test.ts) · [配置读取测试](../src/main/workbench/options.test.ts) |
| **团队权限继承不一致**：普通委派使用本轮实际权限，团队 spawn/respawn 却使用界面保存值，原生 CLI 实际只读时仍可能创建更高权限队友；重启后重建也可能丢失原有上限。 | 普通委派和团队共用宿主提供的实时权限来源；持久化成员权限上限，重建时取原成员与当前 lead 中更严格的限制，并保留相关 Agent 模式。 | 覆盖只读 lead 创建/重建 Codex、OpenCode 队友，以及重启、恢复、重建后原生 full/build 状态不能提高委派上限。[宿主](../src/main/workbench/host.ts) · [团队](../src/main/workbench/teams.ts) · [测试](../src/main/workbench/host.test.ts) |
| **团队操作漏停后代**：成员本身已空闲或等待子任务时，后代仍可能执行；仅检查成员 `isRunning` 会跳过停止，并过早报告暂停、关闭或重建成功。 | pause、shutdown、close、respawn 无条件等待宿主递归停止；暂停保留待处理消息，停止失败向上传播，清理未确认时不报告关闭成功。 | 四类操作均覆盖“成员空闲、后代运行”，并验证后代清理失败会拒绝关闭。[实现](../src/main/workbench/teams.ts) · [测试](../src/main/workbench/host.test.ts) |
| **worktree 团队写回原目录**：lead 在独立 Git worktree 中，队友却从项目原始目录执行，破坏工作目录隔离。 | spawn/respawn 继承 lead 当前实际 `cwd`。 | 真实建立 Git worktree，验证首次创建和重建队友均在该 worktree 执行。[实现](../src/main/workbench/teams.ts) · [测试](../src/main/workbench/host.test.ts) |
| **子会话切换 CLI 后阻断启动**：存储校验要求历史任务的 backend 等于子会话当前 backend；正常切换 CLI 会使历史记录不再满足条件。首个切换后任务还可能写入旧 backend。 | 历史任务保留其执行时的 backend，校验有效值和关联关系；新任务按待生效配置创建，准备执行时按实际 backend 校正。 | 子会话执行、切换 CLI、再次执行并重开存储；兼容旧版本已写入错误 backend 的记录。[存储](../src/main/workbench/store.ts) · [宿主测试](../src/main/workbench/host.test.ts) |

## P2：正确性、性能与使用体验

| 问题与影响 | 修复及回归 |
| --- | --- |
| **Git 将文件名当作 pathspec**：例如选择 `file[1].txt`，可能同时暂存或取消暂存 `file1.txt`。 | Git 执行入口统一加入 `--literal-pathspecs`；真实仓库覆盖补丁、暂存、取消暂存，以及尚无 HEAD 的仓库。[实现](../src/main/workbench/project-diff.ts) · [测试](../src/main/workbench/project-diff.test.ts) |
| **IPC 丢失三态参数**：将未传入的 `staged` 转成 `false`，使“合并差异”被误解释为“仅工作区差异”。 | 明确保留 `undefined`、`true`、`false`，拒绝其他类型；同时验证附件缩略图选项。[实现](../src/main/workbench/ipc.ts) · [测试](../src/main/workbench/ipc.test.ts) |
| **团队首次并发读取丢更新**：重启后并发创建任务，各自加载并修改不同详情对象，后写入者可能覆盖先前任务。 | 对同一团队未完成的详情读取复用同一个 Promise；加载结束再确认团队存在。重开后并发创建任务，检查持久化保留两项。[实现](../src/main/workbench/teams.ts) · [测试](../src/main/workbench/host.test.ts) |
| **删除与异步创建交错**：通过宿主/API 并发删除 lead、发送或创建团队，可能留下孤儿会话或失效关联；属于需要特定调用交错的条件性问题。 | 删除期间设置会话门禁，限制发送、调度及子会话创建；团队异步创建完成后再次校验 lead 与团队。回归覆盖首次保存前后两个交错点。[实现](../src/main/workbench/host.ts) · [测试](../src/main/workbench/host.test.ts) |
| **流式状态触发 Git 请求风暴**：消息高频更新反复触发仓库扫描，增加进程和磁盘负担。 | 状态面板仅在打开时按固定间隔刷新，等待前一请求完成，并在快速关闭/重开时复用未完成请求。[实现](../src/renderer/workbench/SessionStatus.tsx) · [测试](../src/renderer/workbench/SessionStatus.test.tsx) |
| **原生子代理解析趋近 O(n²)**：对话中每条回答重复扫描整份会话工具记录，长历史和流式更新放大开销。 | 按不可变会话快照建立共享索引，用 WeakMap 复用结果，快照释放后可回收。[实现](../src/renderer/workbench/subagents.ts) · [测试](../src/renderer/workbench/subagents.test.ts) |
| **刷新后仍显示旧 diff**：文件计数或补丁内容已变化，选中项继续显示旧对象；文件或所选 Git 分区消失后仍保留详情。 | 刷新同步选中项、状态和计数，以刷新版本重新加载补丁；文件或分区消失时退出详情。回归包含“增删行数不变、内容变化”。[实现](../src/renderer/workbench/ProjectGit.tsx) · [测试](../src/renderer/workbench/ProjectDiffRefresh.test.tsx) |
| **Git 旧摘要覆盖新操作结果**：较早启动的仓库扫描晚于暂存、提交或切换分支返回，用操作前数据覆盖最新状态、计数和选中项；旧请求失败也可能覆盖新结果。 | 所有 Git 写操作使用共同的执行入口和请求代次，操作开始使旧扫描失效，执行期间阻止新扫描及其他写操作；分支菜单也通过该入口执行，操作失败后重新扫描，避免停留在初始加载态。回归覆盖旧请求成功/失败、分支操作及失败恢复。[实现](../src/renderer/workbench/ProjectGit.tsx) · [分支菜单](../src/renderer/workbench/GitBranchMenu.tsx) · [测试](../src/renderer/workbench/ProjectDiffRefresh.test.tsx) |
| **历史图片一次性读取原图**：打开长会话时批量跨 IPC 返回 base64 原图，造成内存与解码峰值。 | 历史附件接近视口才加载缩略图，主进程输出不超过 480×320 的预览；跨会话共享最多 2 个在途请求，每个会话缓存限制为 128 项及约 8 MiB 字符串内存估算，离屏消费者释放，原图按查看操作读取。[预览管理](../src/renderer/workbench/attachment-previews.ts) · [附件组件](../src/renderer/workbench/ConversationAttachments.tsx) · [测试](../src/renderer/workbench/attachment-previews.test.ts) |
| **用量重放及切 CLI/重置后漏计**：Codex 状态事件重复携带上次用量；只根据当前原生会话匹配历史，会丢失先前 CLI/上下文，或用一份历史覆盖整个会话账本。 | Codex 优先按累计字段求差、跳过相同快照并处理计数重置，升级解析缓存版本；保存历次原生执行身份，账本按执行与日期去重，保留其他后端、上下文和缺失日期。回归覆盖切 CLI、上下文轮换、重启和项目过滤。[扫描与合并](../src/main/workbench/native-usage.ts) · [解析测试](../src/main/workbench/native-usage.test.ts) · [宿主集成测试](../src/main/workbench/host-usage.test.ts) |
| **原生 Codex/OpenCode 子代理统计遗漏**：仅识别 Claude 的特殊子代理 ID，未沿其他后端明确的父关系归属项目。 | 读取 Codex `parent_thread_id`，沿扫描记录的 `parentSessionId` 递归归属并防止循环；子代理历史只覆盖其直接身份对应的账本，不抹去缺失父历史的账本。[实现](../src/main/workbench/native-usage.ts) · [测试](../src/main/workbench/native-usage.test.ts) |
| **应用委派子会话被计入普通聊天**：Oint 创建的独立 CLI 子会话未必具有原生父关系；原生历史覆盖应用账本后，子会话会失去应用记录的父关系，切 CLI 前的历史执行也会受影响。 | 合并时对有直接应用归属的当前及历史执行身份补回 Oint 父关系与标题，保留仅存在于原生历史中的孙级关系，不修改共享扫描缓存。回归验证总用量 48 中普通聊天 12、子代理 36，并验证历史身份和原生孙级关系。[实现](../src/main/workbench/native-usage.ts) · [测试](../src/main/workbench/native-usage.test.ts) |

## 后续维护应保留的工程原则

- **执行目标使用已解析的绝对路径**：系统辅助程序来自可信系统目录；用户安装的 CLI 与 Node 保留各自查找结果，跨 SDK 交接也不能回退为裸名称。
- **权限以本轮实际状态为共同来源**：界面偏好、原生 CLI 生效值和持久化委派上限职责不同；普通委派、团队创建和重建共用权限计算入口。
- **停止以整棵执行树的确认结果为准**：成员无活动主轮次不代表后代已停止；确认清理后才允许关闭或替换执行。
- **存储契约区分历史与当前配置**：历史任务 backend 描述过去执行，当前会话可切换 CLI；保留数据恢复能力，同时继续校验关联关系和字段有效性。
- **用量按执行身份记账**：本地会话、CLI 原生执行和原生子代理分别建模；覆盖扫描已有部分时，以执行、后端和日期限定范围。
- **并发读取共享在途工作，缓存设置边界**：团队冷读取、Git 刷新和图片请求复用尚未完成的工作；图片限制并发、项数与内存估算，解析索引跟随快照生命周期回收。

## 依赖处置

已更新 [package.json](../package.json) 与 [package-lock.json](../package-lock.json)：Electron 44.12.1、js-yaml 4.3.3、Vite 8.2.6、Vitest 5.0.3，并更新 cross-spawn、fast-uri 等受影响的传递依赖。

| npm 审计口径 | 更新前 | 更新后 |
| --- | --- | --- |
| 全依赖树 | 27：1 critical、7 high、14 moderate、5 low | 17：0 critical、1 high、11 moderate、5 low |
| `--omit=dev` | 3：1 critical、1 high、1 moderate | 0 |

审计数量是当时锁文件和 npm 公告库的结果，不等同于已确认可利用的应用漏洞。Electron 虽列于 devDependencies，仍是分发应用的运行环境，本轮已单独更新，不能用 `--omit=dev` 为零推断其安全状态。

剩余告警主要位于 electron-builder、图标资源等开发依赖链，包含 tar 等构建工具。没有执行强制修复或跨主版本全局覆盖：例如 tar 8 的流式解包接口变化与当前 node-gyp 调用方式不兼容；相关打包链还涉及 CommonJS/ESM 与旧版函数导出差异。后续应随上游兼容升级处置，并重新验证原生模块安装和完整打包。

## 清理与文档

删除五个全仓库无引用的导出：`antigravityBridgeSource`、`highlightCode`、`fileSize`、`isSubagentTool`、`localeOf`，保留仍被调用的底层实现。移除 `.npmrc` 中过时的 Electron 镜像参数，README 改用 `ELECTRON_MIRROR` 环境变量说明，并更新重构阶段的旧存储说明。正式 [CHANGELOG](../CHANGELOG.md)、[版本发布说明](../changelogs/)、[LICENSE](../LICENSE) 和 [第三方声明](../THIRD_PARTY_NOTICES.md) 保留。

## 验证状态

最终全量测试覆盖 58 个测试文件：818 项通过、6 项跳过、0 项失败，合计 824 项，耗时 117.2 秒，比审查基线新增 66 项通过。`native-smoke.test.ts` 的 6 项外部真实 CLI 冒烟测试全部跳过，因此不将 58 个文件表述为均已执行通过。

| 验证项 | 状态 |
| --- | --- |
| 审查开始时的全量测试基线 | 752 通过、6 跳过 |
| 本轮最终全量自动化测试 | 818 通过、6 跳过、0 失败；58 个测试文件，其中 1 个文件的 6 项全部跳过；117.2 秒 |
| Claude 执行路径定向回归 | 3 个文件 43 项通过；本次新增 11 项，覆盖实际受管进程的会话/配置读取与启动适配边界 |
| TypeScript | 渲染进程、主进程/preload、构建配置三项检查均通过 |
| Biome | 检查 200 个文件，0 error、1 项既有 warning；说明见下文 |
| 生产构建 | 最终 Vite 构建通过；renderer 2138.50 kB / gzip 642.16 kB，main 308.10 kB / gzip 85.40 kB，preload 3.00 kB |
| 隐藏窗口 Electron 冒烟检查 | Electron 44.12.1 下通过真实 host、IPC、preload 与渲染 UI 路径，页面有 20 个按钮、0 renderer error；真实 node-pty 原生终端调用绝对路径 cmd，标记回显成功且 exitCode 为 0 |
| Windows 目录包（unpacked） | electron-builder `--dir --win --x64 --publish never` 使用本地 Electron 成功；app.asar 为 85,933,788 字节、10,500 条目，main、preload、UI 与第三方声明齐备，main、preload 和 HTML 与最终构建逐字节相同，SDK 自带 CLI 已排除；本地产物未签名 |
| 真实付费 CLI 模型生成、安装器安装及应用升级全流程 | 未执行 |

隐藏窗口冒烟还确认了 sandbox 与 contextIsolation 开启，渲染页面的 `window.require` 为 `undefined`，并经真实附件预览路径将 1024×1024 原图生成 320×320 缩略图。该结果验证桌面启动和隔离边界的基础行为，不替代完整安全测试。

Biome 保留的既有 warning 位于 [workbench.css](../src/renderer/workbench/workbench.css) 第 1276 行的终端背景 `!important`：xterm 写入行内背景，当前规则用于覆盖该背景，本轮未盲目删除。生产构建仍有超过 500 kB 的 chunk 告警；renderer 主文件约 2138.50 kB，gzip 约 642.16 kB。启动资源拆分和实际冷启动耗时测量作为后续性能工作保留，不能因本轮消除重复计算而视为已解决。

测试主要使用本地协议夹具、受控宿主适配器、真实 Windows 辅助进程和临时 Git 仓库，不会替代五种 CLI 真实模型服务、第三方插件及完整发布安装环境的验证。全量测试 JSON 和桌面冒烟结果分别保存在本地 `logs/verification-tests-final.json`、`logs/desktop-smoke-result.json`；`logs/` 为忽略提交的本地验证产物。

目录包产物保存在本地 `logs/package-review-final`，本轮没有创建或安装发布安装器，也没有发布或验证升级流程。可执行文件解析另做了实际边界复核：现有 Git 入口使用 `git -C <project>`，没有把项目设为子进程 `cwd`，正常绝对 PATH 下仅选择项目不能复现项目 `git.exe` 劫持。以不可信目录启动整个应用、使用相对 PATH 属于另外的环境条件，未合并为已确认项目入口漏洞。

## 已知限制

- **旧用量不能全部精确重建**：旧账本没有原生执行 ID。同一后端已使用多个上下文时，无法可靠拆分；当前保守保留这类账本，可能与仍可扫描到的原生历史重叠。新账本按原生执行身份记录，避免继续扩大这一不确定性。
- **旧任务的错误 backend 无法自动还原**：兼容读取可恢复启动，但已有数据不足以确定当时实际使用的 CLI，不能据当前配置重写历史。
- **真实环境与供应链仍需持续验证**：本轮保留了 Electron 隔离、IPC 白名单、主 frame 校验和文件路径约束，未发现新的已确认绕过；这不构成绝对安全保证。剩余开发依赖告警、真实 CLI 行为及完整安装升级流程仍需后续验证。
