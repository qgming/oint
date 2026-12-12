import type { PermissionMode } from "./permissions";
import type { ThemeMode, ThemeStyle } from "./themes";
import type { UpdateApi } from "./updates";
import type { RendererPerformanceSample } from "./workbench-performance";

export const BACKEND_IDS = ["claude", "codex", "pi", "antigravity", "opencode"] as const;
export type BackendId = (typeof BACKEND_IDS)[number];

export const BACKEND_LABELS: Record<BackendId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  antigravity: "Antigravity CLI",
  opencode: "OpenCode",
};

export interface Choice {
  id: string;
  label: string;
  description?: string;
}

/** Commands reported by the installed CLI; invocation retains its native sigil. */
export interface AgentCommand {
  name: string;
  invocation: string;
  description: string;
  kind: "builtin" | "command" | "skill" | "prompt" | "extension";
  shortDescription?: string;
  argumentHint?: string;
  aliases?: string[];
  scope?: "user" | "project" | "system" | "temporary";
  path?: string;
}

export interface AgentCommandCatalog {
  commands: AgentCommand[];
  metadata?: BackendMetadataStatus;
}

/** Last successful public CLI metadata; never an execution or permission grant. */
export interface BackendMetadataStatus {
  identity: string;
  updatedAt: number;
  stale: boolean;
  refreshing: boolean;
  error?: string;
}

export interface AgentCommandReference {
  backend: BackendId;
  invocation: string;
  /** Native skill identity, needed when two skills have the same name. */
  path?: string;
}

export interface AgentCommandCatalogUpdate {
  backend: BackendId;
  identity: string;
  catalog: AgentCommandCatalog;
}

export interface BackendInfo {
  id: BackendId;
  label: string;
  path: string | null;
  version: string | null;
  available: boolean;
  /** A background probe is pending; a known available installation remains usable. */
  detecting?: boolean;
  /** Main-process installation identity, including the resolved launcher and version. */
  catalogIdentity?: string;
  error?: string;
  launchMode?: "direct" | "magpie";
  magpieExecutable?: string;
  capabilities: { images: boolean; resume: boolean; delegation: boolean };
}

/** Public cache identity includes launch configuration, never authentication material. */
export function backendCatalogIdentity(info?: BackendInfo): string {
  if (!info) return "";
  return (
    info.catalogIdentity ??
    JSON.stringify([
      info.id,
      info.path,
      info.version,
      info.launchMode ?? "direct",
      info.launchMode === "magpie" ? (info.magpieExecutable ?? "") : "",
    ])
  );
}

export function backendCommandCatalogIdentity(info: BackendInfo | undefined, directory?: string) {
  return JSON.stringify([backendCatalogIdentity(info), info?.version, directory]);
}

export function backendOptionsCatalogIdentity(info: BackendInfo | undefined, directory?: string) {
  return backendCommandCatalogIdentity(info, directory);
}

export interface BackendOptions {
  models: ModelChoice[];
  permissionModes: Choice[];
  /** Native primary agents (for example OpenCode build/plan), distinct from access policies. */
  agentModes?: Choice[];
  defaultAgent?: string;
  defaultModel: string;
  defaultPermission: string;
  defaultReasoningEffort?: string;
  metadata?: BackendMetadataStatus;
}

export interface BackendOptionsUpdate {
  backend: BackendId;
  identity: string;
  projectOrSessionId?: string;
  options: BackendOptions;
}

export interface ModelChoice extends Choice {
  aliases?: string[];
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
  supportsAutoMode?: boolean;
}

export interface SessionConfiguration {
  /** Switching CLI creates a new native context while preserving the product conversation. */
  backend?: BackendId;
  model: string;
  permissionMode: string;
  reasoningEffort: string;
  agent?: string;
}

/** Latest native request/context reading, never a sum of historical context windows. */
export interface ContextUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  estimated?: boolean;
}

/** An explicit native CLI lifecycle signal, separate from message content. */
export interface SessionProcessStatus {
  phase: "compacting" | "retrying" | "requesting";
  /** Native human-readable detail, when the CLI actually supplied one. */
  label?: string;
}

export type AssistantTextPhase = "commentary" | "partial_answer" | "final_answer";

export type MessagePart =
  | { type: "text"; text: string; phase?: AssistantTextPhase; sourceId?: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; toolId: string }
  /** Durable native activity at its actual position in the assistant stream. */
  | { type: "notice"; id: string; notice: MessageNotice }
  /** Position of an accepted live input within the assistant's streamed output. */
  | { type: "user-message"; messageId: string };

export interface BackendLaunchConfiguration {
  /** Antigravity launch configuration. */
  launchMode?: "direct" | "magpie";
  magpieExecutable?: string;
}

export interface BackendPreference extends BackendLaunchConfiguration {
  /** Defaults to enabled. */
  enabled?: boolean;
  executable: string;
  model: string;
  permissionMode: string;
  agent?: string;
}

export interface WorkbenchSettings {
  theme: "system" | "light" | "dark";
  /** Remember each mode's palette independently. Missing values use classic. */
  themeStyles?: Partial<Record<ThemeMode, ThemeStyle>>;
  language: "zh-CN" | "en-US";
  /** Agent used for new conversations. Defaults to the first enabled agent. */
  defaultBackend?: BackendId;
  /** Shared permission policy for new conversations. Defaults to auto-edit. */
  defaultPermissionMode?: PermissionMode;
  backends: Record<BackendId, BackendPreference>;
  /**
   * Built-in tools Oint injects into agent CLI sessions. Each tool has its own
   * default and absent settings keep that default.
   */
  tools?: {
    /** The oint_delegate tool: dispatch, inspect and continue child sessions. */
    delegation?: boolean;
    /** The oint_team tool: lead/teammate collaboration with tasks and mailboxes. */
    teams?: boolean;
  };
}

/** Built-in tools default to enabled; only an explicit false turns one off. */
export function builtinToolEnabled(
  tools: WorkbenchSettings["tools"],
  tool: "delegation" | "teams",
): boolean {
  return tools?.[tool] !== false;
}

export interface WorkbenchProject {
  id: string;
  name: string;
  icon?: string;
  path: string;
  createdAt: number;
}

export interface ProjectAppearance {
  name: string;
  icon?: string;
}

export type SessionStatus =
  | "idle"
  | "queued"
  | "running"
  | "waiting-child"
  | "waiting-approval"
  | "stopping"
  | "interrupted"
  | "error";

export interface Attachment {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  size: number;
}

export interface ToolActivity {
  id: string;
  name: string;
  input: string;
  output: string;
  status: "running" | "completed" | "error";
  /** Explicit native child ownership, when reported by the CLI. */
  nativeAgent?: { id: string; title?: string; parentToolId?: string };
}

export interface NativeAgentMessage {
  id: string;
  agentId: string;
  parentToolId?: string;
  title?: string;
  kind: "text" | "reasoning";
  text: string;
  createdAt: number;
}

/** Standard notice categories render with the same icon and tone across every CLI. */
export type ConversationNoticeKind =
  | "cancelled"
  | "interrupted"
  | "failed"
  | "model"
  | "agent"
  | "agent-mode"
  | "compaction"
  | "retry"
  | "extension"
  | "warning"
  | "info";

/** Native CLI notice categories; adapters classify their messages with these. */
export type NoticeTopic = "compaction" | "retry" | "extension" | "warning" | "info";

export interface MessageNotice {
  kind: ConversationNoticeKind;
  /** Native lifecycle outcome, retained after the activity stops being current. */
  status?: "running" | "completed" | "interrupted" | "error";
  /** Original native or diagnostic detail revealed from the notice's info icon. */
  detail?: string;
  /** Display labels for the previous value of a configuration switch. */
  from?: string;
  /** Display labels for the next value of a configuration switch. */
  to?: string;
  /** Agent that produced a native notice. */
  backend?: BackendId;
}

export interface WorkbenchMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  notice?: MessageNotice;
  reasoning?: string;
  createdAt: number;
  /** Actual host-observed end of this assistant run, absent when completion is unknown. */
  completedAt?: number;
  turnId?: string;
  attachments?: Attachment[];
  tools?: ToolActivity[];
  nativeMessages?: NativeAgentMessage[];
  parts?: MessagePart[];
  outcome?: "completed" | "cancelled" | "error";
}

export interface WorkbenchSession {
  id: string;
  projectId: string;
  backend: BackendId;
  title: string;
  /** Local renames take precedence over CLI metadata. */
  titleSource: "default" | "prompt" | "native" | "manual";
  createdAt: number;
  updatedAt: number;
  status: SessionStatus;
  /** Archived conversations and their owned agents stay paused until restored. */
  archivedAt?: number;
  /** Delegated subagents only; team membership does not create a parent/child relationship. */
  parentSessionId?: string;
  /** Team membership for native team tools; absent outside a team. */
  teamId?: string;
  teamRole?: "lead" | "teammate";
  /** Durable ownership for teammates, retained after rebuilding or expiring a team. */
  teamLeadSessionId?: string;
  /** Actual execution directory; worktrees keep their own root. */
  cwd?: string;
  workspace?: { mode: "shared" | "worktree"; branch?: string; baseCommit?: string };
  pendingMessages?: QueuedMessage[];
  turns?: ExecutionTurn[];
  /** Explicit stop disables automatic child-result wakeups until a user sends again. */
  orchestrationPaused?: boolean;
  /** Ceiling fixed at delegation time, even if a provider changes its live mode. */
  permissionCeiling?: 0 | 1 | 2;
  nativeSessionId?: string;
  nativeSessionFile?: string;
  model: string;
  permissionMode: string;
  reasoningEffort?: string;
  agent?: string;
  /** Composer changes staged for the next user message; applied when that turn starts. */
  pendingConfiguration?: SessionConfiguration;
  contextUsage?: ContextUsage;
  processStatus?: SessionProcessStatus;
  activeTurnId?: string;
  /** Latest command list pushed by this session's own CLI. */
  nativeCommands?: AgentCommandCatalog & { backend: BackendId; identity: string };
  error?: string;
  messages: WorkbenchMessage[];
}

export interface BackgroundTask {
  id: string;
  pid: number;
  name: string;
  backend: BackendId;
  status: "running" | "exited";
}

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting-child"
  | "waiting-approval"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export type SendMode = "auto" | "queue" | "steer" | "restart";

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: Attachment[];
  createdAt: number;
  taskId?: string;
  freshContext?: boolean;
  command?: AgentCommandReference;
  receiptTaskIds?: string[];
  approvalId?: string;
}

export interface ExecutionTurn {
  id: string;
  taskId?: string;
  /** Host input has no user message in the product transcript. */
  internal?: "subagent-results" | "subagent-attention";
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  createdAt: number;
  completedAt?: number;
}

export interface SessionSendInput {
  sessionId: string;
  text: string;
  attachments?: Attachment[];
  mode?: SendMode;
  freshContext?: boolean;
  command?: AgentCommandReference;
}

/** One consistent tool protocol across SDK, app-server, RPC and ACP backends. */
export interface DelegationInput {
  action?: "delegate" | "send" | "list" | "read" | "status" | "wait" | "cancel" | "capabilities";
  backend?: BackendId;
  task?: string;
  context?: string;
  files?: string[];
  expectedResult?: string;
  childSessionId?: string;
  requestId?: string;
  taskId?: string;
  mode?: "async" | "wait";
  sendMode?: SendMode;
  timeoutMs?: number;
  freshContext?: boolean;
  workspace?: "shared" | "worktree";
  model?: string;
  permissionMode?: string;
  reasoningEffort?: string;
  agent?: string;
}

export interface DelegationResult {
  taskId: string;
  childSessionId: string;
  status: TaskStatus;
  text: string;
  data?: unknown;
  delivery?: "started" | "queued" | "steered" | "restarted";
}

export interface DelegationTask {
  id: string;
  parentSessionId: string;
  parentTurnId: string;
  childSessionId: string;
  attemptId: string;
  requestId: string;
  backend: BackendId;
  task: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  result?: string;
  childTurnId?: string;
  /** Durable completion receipt, claimed by one parent turn before execution. */
  notification?: "none" | "pending" | "claimed" | "delivered" | "acknowledged" | "disposed";
  notificationTurnId?: string;
  notifyParent?: boolean;
}

export type TeamStatus = "active" | "paused" | "closed";

export type TeamMemberStatus =
  | "starting"
  | "idle"
  | "running"
  | "waiting"
  | "offline"
  | "failed"
  | "stopped";

export type TeamTaskStatus = "pending" | "in_progress" | "completed";

export interface TeamTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TeamMember {
  id: string;
  sessionId: string;
  name: string;
  role: "lead" | "teammate";
  backend: BackendId;
  model: string;
  status: TeamMemberStatus;
  joinedAt: number;
  lastActiveAt: number;
  tokenUsage?: TeamTokenUsage;
}

export interface Team {
  id: string;
  projectId: string;
  leadSessionId: string;
  name: string;
  status: TeamStatus;
  createdAt: number;
  updatedAt: number;
  members: TeamMember[];
  minutes?: string;
}

export interface TeamTask {
  id: string;
  teamId: string;
  subject: string;
  description: string;
  status: TeamTaskStatus;
  owner?: string;
  blockedBy: string[];
  createdBy: string;
  result?: string;
  createdAt: number;
  updatedAt: number;
}

export type TeamMessageKind = "text" | "task" | "system" | "shutdown";

export interface TeamMessage {
  id: string;
  teamId: string;
  from: string;
  to: string;
  kind: TeamMessageKind;
  text: string;
  summary?: string;
  createdAt: number;
  deliveredAt?: number;
}

/** Task board and mailbox are loaded on demand; the snapshot carries team metadata. */
export interface TeamDetail {
  tasks: TeamTask[];
  messages: TeamMessage[];
  minutes?: string;
}

export type TeamAction =
  | "spawn"
  | "send"
  | "task_create"
  | "task_update"
  | "task_list"
  | "task_get"
  | "shutdown"
  | "pause"
  | "resume"
  | "respawn"
  | "close"
  | "status";

export interface TeamInput {
  /** Renderer actions address a team directly; native tools resolve it from the caller. */
  teamId?: string;
  /** Renderer actions can start a team from a lead session; native tools resolve it. */
  leadSessionId?: string;
  action: TeamAction;
  name?: string;
  cli?: BackendId;
  model?: string;
  prompt?: string;
  to?: string | string[];
  message?: string;
  summary?: string;
  taskId?: string;
  subject?: string;
  description?: string;
  owner?: string;
  blockedBy?: string[];
  addBlockedBy?: string[];
  status?: TeamTaskStatus;
}

export interface TeamResult {
  teamId: string;
  text: string;
  data?: unknown;
}

export interface ApprovalQuestion {
  id: string;
  label: string;
  description?: string;
  options?: Choice[];
  multiple?: boolean;
  secret?: boolean;
  field?: {
    type: "string" | "number" | "integer" | "boolean" | "string-array";
    required: boolean;
    default?: string | number | boolean | string[];
    minimum?: number;
    maximum?: number;
    minLength?: number;
    maxLength?: number;
    minItems?: number;
    maxItems?: number;
    format?: "email" | "uri" | "date" | "date-time";
  };
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  turnId: string;
  backend: BackendId;
  title: string;
  description: string;
  kind: "permission" | "question";
  choices: Choice[];
  questions?: ApprovalQuestion[];
  form?: { errors?: string[] };
  /** The native MCP URL-mode destination, never extracted from prose. */
  url?: string;
  createdAt: number;
}

export interface ApprovalAnswer {
  choice: string;
  text?: string;
  answers?: Record<string, string[]>;
}

export interface WorkbenchSnapshot {
  revision: number;
  projects: WorkbenchProject[];
  sessions: WorkbenchSession[];
  tasks: DelegationTask[];
  teams: Team[];
  approvals: ApprovalRequest[];
  backends: BackendInfo[];
  settings: WorkbenchSettings;
}

export interface NativeUsageIdentity {
  backend: BackendId;
  nativeSessionId: string;
}

/**
 * Usage accumulated by the host for one local day, conversation, native execution, backend and
 * model. Buckets are additive: every usage reading is folded into the bucket of
 * the moment it was reported, so the ledger survives restarts without keeping
 * one record per model call.
 */
export interface StoredUsageBucket {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  sessionId: string;
  projectId: string;
  backend: BackendId;
  model: string;
  /** Native execution identity; absent in ledgers written by older versions. */
  nativeSessionId?: string;
  /** All input tokens processed, including cache reads. */
  inputTokens: number;
  outputTokens: number;
  /** Subset of `inputTokens` served from the prompt cache. */
  cachedInputTokens: number;
  /** Subset of `outputTokens` spent on reasoning, when the CLI reports it. */
  reasoningTokens: number;
  /** Wall-clock time of the first and last reading folded into this bucket. */
  firstAt: number;
  lastAt: number;
  /** Number of usage readings, used to explain the source of the numbers. */
  updates: number;
}

export interface UsageTokenTotals {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  /** `inputTokens + outputTokens`; cache reads are already inside input. */
  totalTokens: number;
}

/** One local day: a heatmap cell and one point on the trend chart. */
export interface UsageDayPoint {
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Tokens per model key (`backend/model`); models with zero are omitted. */
  models: Record<string, number>;
}

export interface UsageModelPoint {
  /** Stable key `${backend}/${model}` shared by the trend chart and the donut. */
  key: string;
  backend: BackendId;
  model: string;
  tokens: number;
  /** 0–1 of all recorded tokens. */
  share: number;
}

export interface UsageProjectPoint {
  projectId: string;
  name: string;
  tokens: number;
  sessions: number;
  /** 0–1 of all recorded tokens. */
  share: number;
}

/** One CLI agent (backend): the source of a slice of the ledger. */
export interface UsageAgentPoint {
  backend: BackendId;
  tokens: number;
  /** Conversations that recorded usage through this agent. */
  sessions: number;
  /** Distinct models used through this agent. */
  models: number;
  /** 0–1 of all recorded tokens. */
  share: number;
}

export interface UsageSessionBreakdown {
  total: number;
  tokens: number;
  chat: { sessions: number; tokens: number };
  subagent: { sessions: number; tokens: number };
}

/** Minimal session shape the usage fold needs; native scans synthesize these. */
export interface UsageSessionRecord {
  id: string;
  parentSessionId?: string;
  title?: string;
}

/** `app` folds the program's own ledger; `native` scans every CLI's session files. */
export type UsageSource = "app" | "native";

export interface UsageStatsInput {
  source?: UsageSource;
  /** Only meaningful for the `app` source. */
  projectId?: string;
}

/** Complete usage report; the renderer slices ranges locally. */
export interface UsageStatsReport {
  generatedAt: number;
  /** Today's local day, the anchor for heatmap and streak windows. */
  today: string;
  totals: UsageTokenTotals;
  sessions: UsageSessionBreakdown;
  activeDays: number;
  peak: { date: string | null; tokens: number };
  longestSession: { sessionId: string | null; title: string | null; ms: number };
  /** `current` counts back from today, or yesterday before today has any usage. */
  streak: { current: number; longest: number };
  /** All recorded days, ascending. */
  days: UsageDayPoint[];
  /** All models with usage, descending by tokens. */
  models: UsageModelPoint[];
  /** CLI agents with usage, descending by tokens. */
  agents: UsageAgentPoint[];
  /** Projects with usage, descending by tokens. */
  projects: UsageProjectPoint[];
  /** Convenience flag so the renderer can show its empty state cheaply. */
  empty: boolean;
}

/** Zeroed report used before the first reading and by test doubles. */
export function emptyUsageReport(now = Date.now()): UsageStatsReport {
  return {
    generatedAt: now,
    today: "",
    totals: {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    },
    sessions: {
      total: 0,
      tokens: 0,
      chat: { sessions: 0, tokens: 0 },
      subagent: { sessions: 0, tokens: 0 },
    },
    activeDays: 0,
    peak: { date: null, tokens: 0 },
    longestSession: { sessionId: null, title: null, ms: 0 },
    streak: { current: 0, longest: 0 },
    days: [],
    models: [],
    agents: [],
    projects: [],
    empty: true,
  };
}

export interface ProjectFileEntry {
  name: string;
  /** Project-relative path, using forward slashes. */
  path: string;
  kind: "directory" | "file" | "symlink";
}

export interface ProjectDirectory {
  entries: ProjectFileEntry[];
  truncated: boolean;
}

export interface ProjectFilePreview {
  path: string;
  size: number;
  kind: "text" | "image" | "binary" | "too-large";
  content?: string;
}

export type ProjectDiffStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflicted";

export interface ProjectDiffFile {
  /** Project-relative path, using forward slashes. */
  path: string;
  /** Previous project-relative path for a rename. */
  oldPath?: string;
  status: ProjectDiffStatus;
  added: number;
  removed: number;
  binary: boolean;
  /** Porcelain index (staged) status letter; " " when nothing is staged. */
  index?: string;
  /** Porcelain worktree status letter; "?" for untracked files. */
  worktree?: string;
  /** Line stats of the staged side only. */
  stagedAdded?: number;
  stagedRemoved?: number;
  /** Line stats of the unstaged side only. */
  worktreeAdded?: number;
  worktreeRemoved?: number;
}

/** Repository-level state shared by the source-control surface and status panel. */
export interface ProjectGitState {
  /** Current branch; null when HEAD is detached. */
  branch: string | null;
  /** Short commit hash when HEAD is detached. */
  head: string | null;
  /** Tracked upstream branch, when the current branch has one. */
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Files with staged changes. */
  staged: number;
  /** Files with unstaged changes, including untracked files. */
  changed: number;
}

export interface ProjectDiff {
  /** False when the project directory is not inside a Git work tree. */
  git: boolean;
  files: ProjectDiffFile[];
  added: number;
  removed: number;
  truncated: boolean;
  /** Absent on older recordings; present for every fresh reading. */
  gitState?: ProjectGitState;
}

export type GitRefKind = "local" | "remote" | "tag";

export interface GitBranch {
  /** Short name for local branches and tags; `origin/name` for remote branches. */
  name: string;
  current?: boolean;
  /** Upstream short name for the current local branch. */
  upstream?: string;
  /** Last commit time in epoch milliseconds. */
  updatedAt?: number;
}

export interface GitBranches {
  local: GitBranch[];
  remote: GitBranch[];
  tags: GitBranch[];
}

export type WorkspaceOpenerId = "explorer" | "vscode" | "winc";

export interface WorkspaceOpener {
  id: WorkspaceOpenerId;
  label: string;
  icon?: string;
}

export interface TerminalCreateInput {
  /** Absolute working directory; the host falls back to the user's home. */
  cwd?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalInfo {
  id: string;
  pid: number;
  cwd: string;
}

export type TerminalEvent =
  | { type: "data"; id: string; data: string }
  | { type: "exit"; id: string; code: number; signal?: number };

export interface WorkbenchApi extends UpdateApi {
  /** Opt-in numeric diagnostics; ordinary startup never sends these samples. */
  performanceEnabled?: boolean;
  recordPerformance?(samples: RendererPerformanceSample[]): Promise<void>;
  snapshot(): Promise<WorkbenchSnapshot>;
  subscribe(callback: (snapshot: WorkbenchSnapshot) => void): () => void;
  /**
   * Omit the input for the app ledger across all projects; pass `projectId`
   * to scope it, or `source: "native"` to scan every CLI's own history files.
   */
  usageStats(input?: UsageStatsInput): Promise<UsageStatsReport>;
  detectBackends(backend?: BackendId): Promise<BackendInfo[]>;
  backendOptions(
    backend: BackendId,
    projectOrSessionId?: string,
    refresh?: boolean,
  ): Promise<BackendOptions>;
  subscribeBackendOptions?(callback: (update: BackendOptionsUpdate) => void): () => void;
  backendCommands(
    backend: BackendId,
    projectOrSessionId?: string,
    refresh?: boolean,
  ): Promise<AgentCommandCatalog>;
  subscribeBackendCommands(callback: (update: AgentCommandCatalogUpdate) => void): () => void;
  saveSettings(settings: WorkbenchSettings): Promise<void>;
  pickProject(): Promise<WorkbenchProject | null>;
  pickProjectDirectory(): Promise<string | null>;
  pickProjectIcon(): Promise<string | null>;
  addProject(path: string, appearance?: ProjectAppearance): Promise<WorkbenchProject>;
  updateProject(id: string, appearance: ProjectAppearance): Promise<WorkbenchProject>;
  removeProject(id: string): Promise<void>;
  createSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode?: string;
    reasoningEffort?: string;
    agent?: string;
  }): Promise<WorkbenchSession>;
  renameSession(id: string, title: string): Promise<void>;
  configureSession(id: string, configuration: SessionConfiguration): Promise<WorkbenchSession>;
  archiveSession(id: string): Promise<void>;
  restoreSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  /** Task board and mailbox are loaded on demand for one team. */
  teamDetail(teamId: string): Promise<TeamDetail>;
  /** Renderer-side team operations (tasks, messages, pause/resume/close). */
  teamAction(input: TeamInput): Promise<TeamResult>;
  send(input: SessionSendInput): Promise<void>;
  sendQueuedMessage(sessionId: string, messageId: string, action: "now" | "next"): Promise<void>;
  /** Atomically take a pending input out of the queue; absent if already delivered. */
  removeQueuedMessage(sessionId: string, messageId: string): Promise<QueuedMessage | undefined>;
  stop(sessionId: string): Promise<void>;
  backgroundTasks(sessionId: string): Promise<BackgroundTask[]>;
  respondApproval(id: string, answer: ApprovalAnswer): Promise<void>;
  pickAttachments(): Promise<Attachment[]>;
  importAttachments(paths: string[]): Promise<Attachment[]>;
  importAttachmentData(name: string, data: Uint8Array): Promise<Attachment>;
  attachmentPreview(path: string, thumbnail?: boolean): Promise<string>;
  toolImagePreview(sessionId: string, toolId: string): Promise<string>;
  listProjectFiles(projectId: string, directory?: string): Promise<ProjectDirectory>;
  readProjectFile(projectId: string, path: string): Promise<ProjectFilePreview>;
  projectDiff(projectId: string): Promise<ProjectDiff>;
  projectDiffPatch(
    projectId: string,
    path: string,
    oldPath?: string,
    status?: ProjectDiffStatus,
    staged?: boolean,
  ): Promise<string>;
  gitStage(projectId: string, paths: string[]): Promise<ProjectDiff>;
  gitUnstage(projectId: string, paths: string[]): Promise<ProjectDiff>;
  gitCommit(projectId: string, message: string, amend?: boolean): Promise<ProjectDiff>;
  gitBranches(projectId: string): Promise<GitBranches>;
  gitCheckout(projectId: string, name: string, kind: GitRefKind): Promise<ProjectDiff>;
  gitCreateBranch(projectId: string, name: string): Promise<ProjectDiff>;
  gitPull(projectId: string): Promise<ProjectDiff>;
  gitPush(projectId: string): Promise<ProjectDiff>;
  gitFetch(projectId: string): Promise<ProjectDiff>;
  filePath(file: File): string;
  openPath(path: string): Promise<void>;
  workspaceOpeners(): Promise<WorkspaceOpener[]>;
  openWorkspace(sessionId: string, opener: WorkspaceOpenerId): Promise<void>;
  createTerminal(input: TerminalCreateInput): Promise<TerminalInfo>;
  /** Fire-and-forget input; the PTY echoes it back through `subscribeTerminal`. */
  writeTerminal(id: string, data: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  closeTerminal(id: string): Promise<void>;
  /** Flushes output buffered before the terminal view mounted. */
  readyTerminal(id: string): void;
  subscribeTerminal(callback: (event: TerminalEvent) => void): () => void;
  window(action: "minimize" | "maximize" | "close" | "quit"): Promise<void>;
}

export const WORKBENCH_IPC = {
  invoke: "oint:workbench:invoke",
  snapshot: "oint:workbench:snapshot",
  commands: "oint:workbench:commands",
  options: "oint:workbench:options",
} as const;

export const TERMINAL_IPC = {
  create: "oint:terminal:create",
  write: "oint:terminal:write",
  resize: "oint:terminal:resize",
  close: "oint:terminal:close",
  ready: "oint:terminal:ready",
  data: "oint:terminal:data",
  exit: "oint:terminal:exit",
} as const;
