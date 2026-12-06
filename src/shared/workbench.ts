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

export interface BackendInfo {
  id: BackendId;
  label: string;
  path: string | null;
  version: string | null;
  available: boolean;
  error?: string;
  launchMode?: "direct" | "magpie";
  magpieExecutable?: string;
  capabilities: { images: boolean; resume: boolean; delegation: boolean };
}

/** Public cache identity includes launch configuration, never authentication material. */
export function backendCatalogIdentity(info?: BackendInfo): string {
  return info?.launchMode === "magpie"
    ? JSON.stringify([info.path, "magpie", info.magpieExecutable ?? ""])
    : (info?.path ?? "");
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
  | { type: "tool"; toolId: string };

export interface BackendLaunchConfiguration {
  /** Antigravity only; missing values retain native CLI startup for existing stores. */
  launchMode?: "direct" | "magpie";
  magpieExecutable?: string;
}

export interface BackendPreference extends BackendLaunchConfiguration {
  /** Existing installations stay enabled when the preference is absent. */
  enabled?: boolean;
  executable: string;
  model: string;
  permissionMode: string;
  agent?: string;
}

export interface WorkbenchSettings {
  theme: "system" | "light" | "dark";
  language: "zh-CN" | "en-US";
  backends: Record<BackendId, BackendPreference>;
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
  /** Native or diagnostic detail shown beneath the notice label. */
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
  /** Local renames take precedence over CLI metadata; older records may omit provenance. */
  titleSource?: "default" | "prompt" | "native" | "manual";
  createdAt: number;
  updatedAt: number;
  status: SessionStatus;
  parentSessionId?: string;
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
  error?: string;
  messages: WorkbenchMessage[];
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
  approvals: ApprovalRequest[];
  backends: BackendInfo[];
  settings: WorkbenchSettings;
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
}

export interface ProjectDiff {
  /** False when the project directory is not inside a Git work tree. */
  git: boolean;
  files: ProjectDiffFile[];
  added: number;
  removed: number;
  truncated: boolean;
}

export type WorkspaceOpenerId = "explorer" | "vscode" | "winc";

export interface WorkspaceOpener {
  id: WorkspaceOpenerId;
  label: string;
  icon?: string;
}

export interface WorkbenchApi {
  snapshot(): Promise<WorkbenchSnapshot>;
  subscribe(callback: (snapshot: WorkbenchSnapshot) => void): () => void;
  detectBackends(): Promise<BackendInfo[]>;
  backendOptions(
    backend: BackendId,
    projectOrSessionId?: string,
    refresh?: boolean,
  ): Promise<BackendOptions>;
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
  deleteSession(id: string): Promise<void>;
  send(input: SessionSendInput): Promise<void>;
  sendQueuedMessage(sessionId: string, messageId: string, action: "now" | "next"): Promise<void>;
  stop(sessionId: string): Promise<void>;
  respondApproval(id: string, answer: ApprovalAnswer): Promise<void>;
  pickAttachments(): Promise<Attachment[]>;
  importAttachments(paths: string[]): Promise<Attachment[]>;
  importAttachmentData(name: string, data: Uint8Array): Promise<Attachment>;
  attachmentPreview(path: string): Promise<string>;
  toolImagePreview(sessionId: string, toolId: string): Promise<string>;
  listProjectFiles(projectId: string, directory?: string): Promise<ProjectDirectory>;
  readProjectFile(projectId: string, path: string): Promise<ProjectFilePreview>;
  projectDiff(projectId: string): Promise<ProjectDiff>;
  projectDiffPatch(
    projectId: string,
    path: string,
    oldPath?: string,
    status?: ProjectDiffStatus,
  ): Promise<string>;
  filePath(file: File): string;
  openPath(path: string): Promise<void>;
  workspaceOpeners(): Promise<WorkspaceOpener[]>;
  openWorkspace(sessionId: string, opener: WorkspaceOpenerId): Promise<void>;
  window(action: "minimize" | "maximize" | "close" | "quit"): Promise<void>;
}

export const WORKBENCH_IPC = {
  invoke: "oint:workbench:invoke",
  snapshot: "oint:workbench:snapshot",
} as const;
