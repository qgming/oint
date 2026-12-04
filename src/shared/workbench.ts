export const BACKEND_IDS = ["claude", "codex", "pi"] as const;
export type BackendId = (typeof BACKEND_IDS)[number];

export const BACKEND_LABELS: Record<BackendId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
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
  models: Choice[];
  permissionModes: Choice[];
  capabilities: { images: boolean; resume: boolean; delegation: boolean };
}

export interface BackendPreference {
  executable: string;
  model: string;
  permissionMode: string;
}

export interface WorkbenchSettings {
  theme: "system" | "light" | "dark";
  language: "zh-CN" | "en-US";
  backends: Record<BackendId, BackendPreference>;
}

export interface WorkbenchProject {
  id: string;
  name: string;
  path: string;
  createdAt: number;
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
  turnId?: string;
  attachments?: Attachment[];
  tools?: ToolActivity[];
}

export interface WorkbenchSession {
  id: string;
  projectId: string;
  backend: BackendId;
  title: string;
  createdAt: number;
  updatedAt: number;
  status: SessionStatus;
  parentSessionId?: string;
  nativeSessionId?: string;
  nativeSessionFile?: string;
  model: string;
  permissionMode: string;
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
  options?: Choice[];
  multiple?: boolean;
  secret?: boolean;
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

export interface ChangeSummary {
  source: "git" | "unavailable";
  description: string;
  diff: string;
  files: { path: string; status: string }[];
}

export interface WorkbenchApi {
  snapshot(): Promise<WorkbenchSnapshot>;
  subscribe(callback: (snapshot: WorkbenchSnapshot) => void): () => void;
  detectBackends(): Promise<BackendInfo[]>;
  saveSettings(settings: WorkbenchSettings): Promise<void>;
  pickProject(): Promise<WorkbenchProject | null>;
  addProject(path: string): Promise<WorkbenchProject>;
  removeProject(id: string): Promise<void>;
  createSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode?: string;
  }): Promise<WorkbenchSession>;
  renameSession(id: string, title: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  send(input: { sessionId: string; text: string; attachments?: Attachment[] }): Promise<void>;
  stop(sessionId: string): Promise<void>;
  respondApproval(id: string, answer: ApprovalAnswer): Promise<void>;
  pickAttachments(): Promise<Attachment[]>;
  importAttachments(paths: string[]): Promise<Attachment[]>;
  filePath(file: File): string;
  changes(projectId: string): Promise<ChangeSummary>;
  openPath(path: string): Promise<void>;
  window(action: "minimize" | "maximize" | "close" | "quit"): Promise<void>;
}

export const WORKBENCH_IPC = {
  invoke: "oint:workbench:invoke",
  snapshot: "oint:workbench:snapshot",
} as const;
