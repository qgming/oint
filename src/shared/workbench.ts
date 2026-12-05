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
}

export interface WorkbenchMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  reasoning?: string;
  createdAt: number;
  /** Actual host-observed end of this assistant run, absent when completion is unknown. */
  completedAt?: number;
  turnId?: string;
  attachments?: Attachment[];
  tools?: ToolActivity[];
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
  nativeSessionId?: string;
  nativeSessionFile?: string;
  model: string;
  permissionMode: string;
  reasoningEffort?: string;
  agent?: string;
  contextUsage?: ContextUsage;
  processStatus?: SessionProcessStatus;
  activeTurnId?: string;
  error?: string;
  messages: WorkbenchMessage[];
}

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting-approval"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface DelegationInput {
  backend: BackendId;
  task: string;
  context?: string;
  files?: string[];
  expectedResult?: string;
  childSessionId?: string;
  requestId?: string;
}

export interface DelegationResult {
  taskId: string;
  childSessionId: string;
  status: "completed" | "failed" | "cancelled" | "interrupted";
  text: string;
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

export interface WorkbenchApi {
  snapshot(): Promise<WorkbenchSnapshot>;
  subscribe(callback: (snapshot: WorkbenchSnapshot) => void): () => void;
  detectBackends(): Promise<BackendInfo[]>;
  backendOptions(
    backend: BackendId,
    projectId?: string,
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
  send(input: { sessionId: string; text: string; attachments?: Attachment[] }): Promise<void>;
  stop(sessionId: string): Promise<void>;
  respondApproval(id: string, answer: ApprovalAnswer): Promise<void>;
  pickAttachments(): Promise<Attachment[]>;
  importAttachments(paths: string[]): Promise<Attachment[]>;
  importAttachmentData(name: string, data: Uint8Array): Promise<Attachment>;
  attachmentPreview(path: string): Promise<string>;
  toolImagePreview(sessionId: string, toolId: string): Promise<string>;
  filePath(file: File): string;
  openPath(path: string): Promise<void>;
  window(action: "minimize" | "maximize" | "close" | "quit"): Promise<void>;
}

export const WORKBENCH_IPC = {
  invoke: "oint:workbench:invoke",
  snapshot: "oint:workbench:snapshot",
} as const;
