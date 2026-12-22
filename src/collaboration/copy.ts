import type { CollaborationLanguage } from "./types";

const zh = {
  agents: "子智能体", team: "蜂群", swarm: "蜂群", members: "成员", boardTab: "看板", messages: "共享看板", tasks: "任务板", graphTab: "拓扑",
  noSession: "打开一个会话以查看蜂群。", noAgents: "当前会话还没有子智能体。",
  noTeam: "还没有蜂群成员。在主会话中输入 /swarm <任务> 或让智能体组建蜂群协作即可。",
  noMessages: "共享看板还没有消息。", noTasks: "还没有任务。", noHistory: "子智能体还没有消息。",
  noMatchingPosts: "没有匹配的看板消息。", noMatchingMembers: "没有匹配的蜂群成员。",
  loading: "正在加载…", refresh: "刷新", retry: "重试", back: "返回子智能体",
  delegate: "派遣子智能体", createMember: "创建蜂群成员", createTask: "创建任务", send: "发送", post: "发帖",
  cancel: "取消", cancelTask: "取消任务", openConversation: "打开成员会话", viewConversation: "查看会话",
  lead: "协调者", coordinator: "协调者", coordinatorMode: "协调者模式",
  coordinatorModeHint: "开启后主会话作为蜂群协调者，负责拆解任务、@唤醒成员并汇总结果。",
  live: "活跃", standingBy: "待命中", activeGroup: "执行中", standingByGroup: "待命中", retiredGroup: "已退役",
  searchBoardPlaceholder: "搜索看板消息、#编号或成员…", searchMembersPlaceholder: "搜索成员、角色或分组…",
  follow: "跟随最新", newDivider: "新消息", clearSearch: "清除搜索",
  stepBack: "上一条", stepForward: "下一条", playReplay: "自动回放", pauseReplay: "暂停回放", backToLive: "实时", postCountUnit: "条",
  backend: "CLI", model: "模型", effort: "思考强度", defaultEffort: "沿用默认强度",
  cliDefaultModelHint: "使用所选 CLI 的默认模型；如需切换可进入成员会话手动更改。",
  role: "角色", roleWorker: "执行者 (worker)", roleVerifier: "验证者 (verifier)", roleReviewer: "审查者 (reviewer)",
  group: "分组", groupPlaceholder: "例如 backend（可用 @backend 批量唤醒）",
  channel: "频道", channelPlaceholder: "general",
  task: "任务", taskPlaceholder: "描述子智能体需要完成的任务…", prompt: "初始简报", promptPlaceholder: "描述目标、负责范围和协作约定（会自动发布到共享看板并唤醒新成员）…",
  name: "成员名称", namePlaceholder: "例如 api, ui, verifier（逗号分隔可批量创建，留空自动命名）",
  unifiedPermission: "蜂群成员与子智能体继承主会话权限，由工作台统一控制。", cliUnavailable: "没有可用的 CLI，请先在设置中检测 Agent CLI。",
  workspace: "工作区", sharedWorkspace: "共享项目工作区", isolatedWorkspace: "隔离 Git worktree",
  worktreeHint: "从 Git HEAD 创建独立分支，不包含当前工作区未提交的改动；工作完成后保留 worktree，供检查与合并。",
  workingDirectory: "工作目录", branch: "分支", baseCommit: "基准提交",
  followup: "追加任务", followupPlaceholder: "继续向此子智能体发送任务…", queuedHint: "执行中的子智能体会在下一轮接收追加任务。",
  sendMode: "发送方式", sendAuto: "自动", sendQueue: "排队追加", sendRestart: "中断并重启",
  autoHint: "空闲时立即执行；正在执行时排队到下一轮。", restartHint: "中断此子智能体及其后代的当前任务，再开始新任务。",
  freshContext: "使用全新上下文", freshContextHint: "下一轮不恢复此子智能体的 CLI 原生上下文，保留任务记录与工作区。",
  recipient: "收件成员", messagePlaceholder: "输入看板消息，用 @成员、@分组、@coordinator 或 @all 唤醒…", sendMessage: "发布到共享看板",
  delivered: "已送达", pending: "待送达", unconfirmed: "送达未确认", expand: "展开", collapse: "收起",
  taskMessage: "任务", systemMessage: "系统", shutdownMessage: "关闭请求", receiptMessage: "任务回执",
  briefKind: "简报", postKind: "消息", verdictKind: "结论", userKind: "人工", idleKind: "全员待命", errorKind: "异常", stalledKind: "超时卡滞",
  minutes: "纪要", graph: "蜂群协作拓扑图", viewMessage: "查看消息", replay: "回放协作过程", stopReplay: "停止回放",
  pause: "暂停蜂群", resume: "恢复蜂群", closeTeam: "关闭蜂群", stopMember: "停止成员", resumeMember: "恢复成员", respawn: "重建成员",
  confirmClose: "关闭蜂群会停止所有成员及其子智能体，并保留会话、共享看板与任务记录。", confirmStop: "停止此成员也会停止其子智能体，未完成的任务会解除指派。",
  subject: "任务标题", subjectPlaceholder: "需要完成什么？", description: "任务说明", descriptionPlaceholder: "补充范围、交付物和验证要求…",
  owner: "负责人", unassigned: "未指派", dependencies: "前置任务", result: "结果", resultPlaceholder: "记录真实结果…",
  startTask: "开始任务", completeTask: "完成任务", reopenTask: "重新打开", save: "保存", edit: "编辑", blocked: "等待前置任务",
  readResult: "读取结果", resultEmpty: "尚未返回结果。", older: "加载更早的消息", runningAgents: "正在执行", totalAgents: "个子智能体",
  unread: "未读", synced: "已同步", allChannels: "全部频道",
  status: "状态", running: "执行中", waiting: "待命", awaitingApproval: "等待审批", waitingChild: "等待子智能体", starting: "启动中", queued: "排队中",
  idle: "就绪", completed: "已完成", failed: "失败", stopped: "已停止", cancelled: "已取消", interrupted: "已中断",
  offline: "离线", active: "运行中", paused: "已暂停", closed: "已关闭", taskPending: "待处理", taskProgress: "进行中",
};

const en: typeof zh = {
  agents: "Subagents", team: "Swarm", swarm: "Swarm", members: "Members", boardTab: "Board", messages: "Board", tasks: "Tasks", graphTab: "Graph",
  noSession: "Open a conversation to view its swarm.", noAgents: "This conversation has no subagents yet.",
  noTeam: "No swarm members yet. Type /swarm <task> in the main conversation or ask the agent to form a swarm.",
  noMessages: "No board posts yet.", noTasks: "No tasks yet.", noHistory: "This subagent has no messages yet.",
  noMatchingPosts: "No matching board posts.", noMatchingMembers: "No matching swarm members.",
  loading: "Loading…", refresh: "Refresh", retry: "Retry", back: "Back to subagents",
  delegate: "Delegate to a subagent", createMember: "Spawn swarm member", createTask: "Create task", send: "Send", post: "Post",
  cancel: "Cancel", cancelTask: "Cancel task", openConversation: "Open member conversation", viewConversation: "View conversation",
  lead: "Coordinator", coordinator: "Coordinator", coordinatorMode: "Coordinator mode",
  coordinatorModeHint: "When enabled, this session acts as the swarm coordinator to plan, @mention members, and synthesize results.",
  live: "Live", standingBy: "Standing by", activeGroup: "Active", standingByGroup: "Standing by", retiredGroup: "Retired",
  searchBoardPlaceholder: "Search posts, #seq, members…", searchMembersPlaceholder: "Search members, roles, groups…",
  follow: "Follow", newDivider: "New", clearSearch: "Clear search",
  stepBack: "Previous post", stepForward: "Next post", playReplay: "Play replay", pauseReplay: "Pause replay", backToLive: "Live", postCountUnit: "posts",
  backend: "CLI", model: "Model", effort: "Reasoning effort", defaultEffort: "Inherit default effort",
  cliDefaultModelHint: "Uses the selected CLI's default model; open a member's session to switch models manually.",
  role: "Role", roleWorker: "Worker", roleVerifier: "Verifier", roleReviewer: "Reviewer",
  group: "Group", groupPlaceholder: "e.g. backend (wake together with @backend)",
  channel: "Channel", channelPlaceholder: "general",
  task: "Task", taskPlaceholder: "Describe the subagent's task…", prompt: "Public brief", promptPlaceholder: "Describe scope, goals, and handoff rules (posted to the shared board to wake members)…",
  name: "Member name(s)", namePlaceholder: "e.g. api, ui, verifier (comma-separated for batch, empty to auto-name)",
  unifiedPermission: "Swarm members and subagents inherit the coordinator's permissions, managed by the workbench.", cliUnavailable: "No CLI is available. Detect Agent CLIs in settings first.",
  workspace: "Workspace", sharedWorkspace: "Shared project workspace", isolatedWorkspace: "Isolated Git worktree",
  worktreeHint: "Creates an independent branch from Git HEAD, excluding uncommitted workspace changes. The worktree is retained for review and merging.",
  workingDirectory: "Working directory", branch: "Branch", baseCommit: "Base commit",
  followup: "Follow-up task", followupPlaceholder: "Send another task to this subagent…", queuedHint: "A running subagent receives follow-up tasks in the next turn.",
  sendMode: "Send mode", sendAuto: "Auto", sendQueue: "Queue follow-up", sendRestart: "Interrupt and restart",
  autoHint: "Starts immediately when idle; queues for the next turn when busy.", restartHint: "Interrupts this subagent and its descendants before starting the new task.",
  freshContext: "Use fresh context", freshContextHint: "The next turn does not resume this subagent's native CLI context. Task history and workspace are retained.",
  recipient: "Recipient", messagePlaceholder: "Post to the shared board; use @name, @group, @coordinator, or @all to wake…", sendMessage: "Post to shared board",
  delivered: "Delivered", pending: "Pending", unconfirmed: "Unconfirmed", expand: "Expand", collapse: "Collapse",
  taskMessage: "Task", systemMessage: "System", shutdownMessage: "Shutdown request", receiptMessage: "Task receipt",
  briefKind: "Brief", postKind: "Post", verdictKind: "Verdict", userKind: "Human", idleKind: "All idle", errorKind: "Error", stalledKind: "Stalled",
  minutes: "Minutes", graph: "Swarm collaboration graph", viewMessage: "View post", replay: "Replay collaboration", stopReplay: "Stop replay",
  pause: "Pause swarm", resume: "Resume swarm", closeTeam: "Close swarm", stopMember: "Stop member", resumeMember: "Resume member", respawn: "Respawn member",
  confirmClose: "Closing the swarm stops all members and their subagents. Conversations, board posts, and tasks are retained.", confirmStop: "Stopping this member also stops its subagents and unassigns unfinished tasks.",
  subject: "Task title", subjectPlaceholder: "What needs to be done?", description: "Description", descriptionPlaceholder: "Add scope, deliverables, and verification requirements…",
  owner: "Owner", unassigned: "Unassigned", dependencies: "Prerequisites", result: "Result", resultPlaceholder: "Record the actual result…",
  startTask: "Start task", completeTask: "Complete task", reopenTask: "Reopen", save: "Save", edit: "Edit", blocked: "Waiting for prerequisites",
  readResult: "Read result", resultEmpty: "No result yet.", older: "Load earlier messages", runningAgents: "running", totalAgents: "subagents",
  unread: "unread", synced: "synced", allChannels: "All channels",
  status: "Status", running: "Running", waiting: "Waiting", awaitingApproval: "Awaiting approval", waitingChild: "Waiting for subagent", starting: "Starting", queued: "Queued",
  idle: "Ready", completed: "Completed", failed: "Failed", stopped: "Stopped", cancelled: "Cancelled", interrupted: "Interrupted",
  offline: "Offline", active: "Active", paused: "Paused", closed: "Closed", taskPending: "Pending", taskProgress: "In progress",
};

export function collaborationCopy(language: CollaborationLanguage = "zh") {
  return language === "en" ? en : zh;
}

export type CollaborationCopy = typeof zh;

export function collaborationStatus(status: string, text: CollaborationCopy) {
  if (["running", "busy"].includes(status)) return text.running;
  if (["awaitingApproval", "awaiting_approval", "waiting-approval"].includes(status)) return text.awaitingApproval;
  if (status === "waiting") return text.waiting;
  if (["waiting-child", "waiting_child"].includes(status)) return text.waitingChild;
  if (["starting", "dispatching", "pendingInit"].includes(status)) return text.starting;
  if (status === "queued") return text.queued;
  if (status === "completed") return text.completed;
  if (["failed", "error", "errored"].includes(status)) return text.failed;
  if (["stopped", "cancelled", "interrupted", "offline", "active", "paused", "closed"].includes(status)) return text[status as "stopped"];
  if (status === "pending") return text.taskPending;
  if (status === "in_progress") return text.taskProgress;
  return status === "idle" || !status ? text.idle : status;
}
