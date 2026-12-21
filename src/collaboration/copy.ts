import type { CollaborationLanguage } from "./types";

const zh = {
  agents: "子智能体", team: "Agent 团队", members: "成员", messages: "消息", tasks: "任务板",
  noSession: "打开一个会话以查看其团队。", noAgents: "当前会话还没有子智能体。",
  noTeam: "还没有团队。在对话中让 Agent 创建成员，这个会话会成为 Lead。",
  noMessages: "还没有消息。", noTasks: "还没有任务。", noHistory: "子智能体还没有消息。",
  loading: "正在加载消息…", refresh: "刷新", retry: "重试", back: "返回子智能体",
  delegate: "派遣子智能体", createMember: "创建成员", createTask: "创建任务", send: "发送",
  cancel: "取消", cancelTask: "取消任务", openConversation: "打开成员会话", viewConversation: "查看会话",
  lead: "Lead", backend: "CLI", model: "模型", effort: "思考强度", defaultEffort: "沿用默认强度",
  task: "任务", taskPlaceholder: "描述子智能体需要完成的任务…", prompt: "成员任务", promptPlaceholder: "描述成员的职责和任务…",
  name: "成员名称", namePlaceholder: "例如 reviewer（留空自动生成）",
  unifiedPermission: "成员与子智能体继承主会话权限，由工作台统一控制。", cliUnavailable: "没有可用的 CLI，请先在设置中检测 Agent CLI。",
  workspace: "工作区", sharedWorkspace: "共享项目工作区", isolatedWorkspace: "隔离 Git worktree",
  worktreeHint: "从 Git HEAD 创建独立分支，不包含当前工作区未提交的改动；工作完成后保留 worktree，供检查与合并。",
  workingDirectory: "工作目录", branch: "分支", baseCommit: "基准提交",
  followup: "追加任务", followupPlaceholder: "继续向此子智能体发送任务…", queuedHint: "执行中的子智能体会在下一轮接收追加任务。",
  sendMode: "发送方式", sendAuto: "自动", sendQueue: "排队追加", sendRestart: "中断并重启",
  autoHint: "空闲时立即执行；正在执行时排队到下一轮。", restartHint: "中断此子智能体及其后代的当前任务，再开始新任务。",
  freshContext: "使用全新上下文", freshContextHint: "下一轮不恢复此子智能体的 CLI 原生上下文，保留任务记录与工作区。",
  recipient: "收件成员", messagePlaceholder: "向成员发送消息…", sendMessage: "发送消息",
  delivered: "已送达", pending: "待送达", unconfirmed: "送达未确认", expand: "展开", collapse: "收起",
  taskMessage: "任务", systemMessage: "系统", shutdownMessage: "关闭请求", receiptMessage: "任务回执",
  minutes: "纪要", graph: "团队消息关系图", viewMessage: "查看消息", replay: "回放交流过程", stopReplay: "停止回放",
  pause: "暂停团队", resume: "恢复团队", closeTeam: "关闭团队", stopMember: "停止成员", resumeMember: "恢复成员", respawn: "重建成员",
  confirmClose: "关闭团队会停止所有成员及其子智能体，并保留会话、任务和纪要。", confirmStop: "停止此成员也会停止其子智能体，未完成的团队任务会解除指派。",
  subject: "任务标题", subjectPlaceholder: "需要完成什么？", description: "任务说明", descriptionPlaceholder: "补充范围、交付物和验证要求…",
  owner: "负责人", unassigned: "未指派", dependencies: "前置任务", result: "结果", resultPlaceholder: "记录真实结果…",
  startTask: "开始任务", completeTask: "完成任务", reopenTask: "重新打开", save: "保存", edit: "编辑", blocked: "等待前置任务",
  readResult: "读取结果", resultEmpty: "尚未返回结果。", older: "加载更早的消息", runningAgents: "正在执行", totalAgents: "个子智能体",
  status: "状态", running: "执行中", waiting: "等待审批", waitingChild: "等待子智能体", starting: "启动中", queued: "排队中",
  idle: "就绪", completed: "已完成", failed: "失败", stopped: "已停止", cancelled: "已取消", interrupted: "已中断",
  offline: "离线", active: "运行中", paused: "已暂停", closed: "已关闭", taskPending: "待处理", taskProgress: "进行中",
};

const en: typeof zh = {
  agents: "Subagents", team: "Agent team", members: "Members", messages: "Messages", tasks: "Task board",
  noSession: "Open a conversation to view its team.", noAgents: "This conversation has no subagents yet.",
  noTeam: "No team yet. Ask the agent to create teammates; this conversation becomes the lead.",
  noMessages: "No messages yet.", noTasks: "No tasks yet.", noHistory: "This subagent has no messages yet.",
  loading: "Loading messages…", refresh: "Refresh", retry: "Retry", back: "Back to subagents",
  delegate: "Delegate to a subagent", createMember: "Create teammate", createTask: "Create task", send: "Send",
  cancel: "Cancel", cancelTask: "Cancel task", openConversation: "Open teammate conversation", viewConversation: "View conversation",
  lead: "Lead", backend: "CLI", model: "Model", effort: "Reasoning effort", defaultEffort: "Inherit default effort",
  task: "Task", taskPlaceholder: "Describe the subagent's task…", prompt: "Teammate task", promptPlaceholder: "Describe the teammate's responsibilities and task…",
  name: "Teammate name", namePlaceholder: "For example, reviewer (generated if empty)",
  unifiedPermission: "Teammates and subagents inherit the lead's permissions, managed by the workbench.", cliUnavailable: "No CLI is available. Detect Agent CLIs in settings first.",
  workspace: "Workspace", sharedWorkspace: "Shared project workspace", isolatedWorkspace: "Isolated Git worktree",
  worktreeHint: "Creates an independent branch from Git HEAD, excluding uncommitted workspace changes. The worktree is retained for review and merging.",
  workingDirectory: "Working directory", branch: "Branch", baseCommit: "Base commit",
  followup: "Follow-up task", followupPlaceholder: "Send another task to this subagent…", queuedHint: "A running subagent receives follow-up tasks in the next turn.",
  sendMode: "Send mode", sendAuto: "Auto", sendQueue: "Queue follow-up", sendRestart: "Interrupt and restart",
  autoHint: "Starts immediately when idle; queues for the next turn when busy.", restartHint: "Interrupts this subagent and its descendants before starting the new task.",
  freshContext: "Use fresh context", freshContextHint: "The next turn does not resume this subagent's native CLI context. Task history and workspace are retained.",
  recipient: "Recipient", messagePlaceholder: "Send a message to a teammate…", sendMessage: "Send message",
  delivered: "Delivered", pending: "Pending delivery", unconfirmed: "Delivery unconfirmed", expand: "Expand", collapse: "Collapse",
  taskMessage: "Task", systemMessage: "System", shutdownMessage: "Shutdown request", receiptMessage: "Task receipt",
  minutes: "Minutes", graph: "Team message graph", viewMessage: "View message", replay: "Replay conversation", stopReplay: "Stop replay",
  pause: "Pause team", resume: "Resume team", closeTeam: "Close team", stopMember: "Stop teammate", resumeMember: "Resume teammate", respawn: "Respawn teammate",
  confirmClose: "Closing the team stops all teammates and their subagents. Conversations, tasks, and minutes are retained.", confirmStop: "Stopping this teammate also stops its subagents and unassigns unfinished team tasks.",
  subject: "Task title", subjectPlaceholder: "What needs to be done?", description: "Description", descriptionPlaceholder: "Add scope, deliverables, and verification requirements…",
  owner: "Owner", unassigned: "Unassigned", dependencies: "Prerequisites", result: "Result", resultPlaceholder: "Record the actual result…",
  startTask: "Start task", completeTask: "Complete task", reopenTask: "Reopen", save: "Save", edit: "Edit", blocked: "Waiting for prerequisites",
  readResult: "Read result", resultEmpty: "No result yet.", older: "Load earlier messages", runningAgents: "running", totalAgents: "subagents",
  status: "Status", running: "Running", waiting: "Awaiting approval", waitingChild: "Waiting for subagent", starting: "Starting", queued: "Queued",
  idle: "Ready", completed: "Completed", failed: "Failed", stopped: "Stopped", cancelled: "Cancelled", interrupted: "Interrupted",
  offline: "Offline", active: "Active", paused: "Paused", closed: "Closed", taskPending: "Pending", taskProgress: "In progress",
};

export function collaborationCopy(language: CollaborationLanguage = "zh") {
  return language === "en" ? en : zh;
}

export type CollaborationCopy = typeof zh;

export function collaborationStatus(status: string, text: CollaborationCopy) {
  if (["running", "busy"].includes(status)) return text.running;
  if (["waiting", "awaitingApproval", "waiting-approval"].includes(status)) return text.waiting;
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
