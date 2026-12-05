import {
  type ApprovalAnswer,
  type ApprovalQuestion,
  type AssistantTextPhase,
  type Attachment,
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type Choice,
  type ContextUsage,
  type DelegationInput,
  type DelegationResult,
  type SessionProcessStatus,
} from "@/shared/workbench";

export type BackendEvent =
  | { type: "usage"; usage: ContextUsage }
  | { type: "process-status"; status: SessionProcessStatus | null }
  | {
      type: "text";
      text: string;
      /** With sourceId, replace targets only that native message item. */
      replace?: boolean;
      sourceId?: string;
      phase?: AssistantTextPhase;
    }
  | { type: "reasoning"; text: string }
  | {
      type: "tool";
      id: string;
      name: string;
      input?: string;
      output?: string;
      status: "running" | "completed" | "error";
    }
  | { type: "native-session"; id: string; file?: string }
  | { type: "session-title"; title: string }
  | { type: "notice"; text: string };

export interface NativeTitleTarget {
  sessionId: string;
  backend: BackendId;
  nativeSessionId: string;
  nativeSessionFile?: string;
  cwd: string;
  executable: string;
}

export type NativeTitleReader = (targets: NativeTitleTarget[]) => Promise<Map<string, string>>;

export interface BackendApproval {
  title: string;
  description: string;
  kind: "permission" | "question";
  choices: Choice[];
  questions?: ApprovalQuestion[];
  form?: { errors?: string[] };
  url?: string;
}

export interface BackendRunInput {
  sessionId: string;
  turnId: string;
  cwd: string;
  prompt: string;
  model: string;
  permissionMode: string;
  reasoningEffort?: string;
  agent?: string;
  nativeSessionId?: string;
  nativeSessionFile?: string;
  attachments: Attachment[];
  allowDelegation: boolean;
  /** Codex registers dynamic tools at thread creation; later permission changes still gate execution. */
  registerDelegation?: boolean;
  dataDir: string;
}

export interface BackendHooks {
  signal: AbortSignal;
  event(event: BackendEvent): void;
  approve(request: BackendApproval): Promise<ApprovalAnswer>;
  /** Adapter must quiesce other native execution before entering this callback. */
  delegate(input: DelegationInput): Promise<DelegationResult>;
}

export interface BackendRunResult {
  text: string;
  nativeSessionId?: string;
  nativeSessionFile?: string;
}

export interface BackendAdapter {
  run(input: BackendRunInput, hooks: BackendHooks): Promise<BackendRunResult>;
  /** Resolves only when this adapter's active execution has actually stopped. */
  abort(): Promise<void>;
  dispose(): Promise<void>;
}

export type BackendFactory = (id: BackendId, info: BackendInfo) => BackendAdapter;

export const DELEGATION_TOOL_NAME = "oint_delegate";
export const DELEGATION_DESCRIPTION =
  `Delegate a bounded task to another local coding agent (${BACKEND_IDS.join(", ")}). ` +
  "The child works in this same project and can edit files. This call waits for the child's result. " +
  "Provide the task, necessary context, file paths and expected result. " +
  "Only one child may run at once; children cannot delegate further. " +
  "Use childSessionId from a previous result to continue that child conversation. " +
  "Do not run background jobs or other tools concurrently with delegation.";

export const DELEGATION_SCHEMA = {
  type: "object",
  properties: {
    backend: { type: "string", enum: BACKEND_IDS },
    task: { type: "string", description: "The exact work to perform." },
    context: { type: "string", description: "Necessary background, not the entire conversation." },
    files: { type: "array", items: { type: "string" } },
    expectedResult: { type: "string" },
    childSessionId: { type: "string", description: "Optional child from an earlier delegation." },
  },
  required: ["backend", "task"],
  additionalProperties: false,
} as const;
