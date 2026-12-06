import { z } from "zod";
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
  type NativeAgentMessage,
  type NoticeTopic,
  type SessionProcessStatus,
  type ToolActivity,
} from "@/shared/workbench";

export type BackendEvent =
  | { type: "effective-permission"; permissionMode: string; agent?: string }
  | ({ type: "native-message"; replace?: boolean } & Omit<NativeAgentMessage, "createdAt">)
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
      nativeAgent?: ToolActivity["nativeAgent"];
    }
  | { type: "native-session"; id: string; file?: string }
  | { type: "session-title"; title: string }
  | { type: "notice"; text: string; topic?: NoticeTopic };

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
  permissionCeiling?: 0 | 1 | 2;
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
  /** Orchestration is host-owned; independent sessions may execute concurrently. */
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
  /** False means live steering is unavailable; auto mode queues instead. */
  steer?(text: string): Promise<boolean>;
}

export type BackendFactory = (id: BackendId, info: BackendInfo) => BackendAdapter;

export const DELEGATION_TOOL_NAME = "oint_delegate";
export const DELEGATION_DESCRIPTION =
  `Orchestrate local agents (${BACKEND_IDS.join(", ")}). action=delegate creates an independent child conversation; ` +
  "many children, the same backend and nested delegation are supported. Default mode=async returns IDs immediately; " +
  "unconsumed completion is durably delivered as an internal host notification after this conversation's current turn. " +
  "These notifications are not user messages; use the results without quoting receipt payloads or repeating an already delivered answer. " +
  "mode=wait waits up to timeoutMs (default 30000, max 45000), " +
  "then returns live status without cancelling. Use action=send with childSessionId and task to continue an existing child; " +
  "sendMode=auto steers when supported, otherwise queues; queue waits, steer requires native support, restart cancels then resumes. " +
  "freshContext resets native context. action=list/read/status/wait/cancel inspect or cancel owned descendants; capabilities discovers installed providers and model/options. " +
  "Retrieving terminal results acknowledges delivery to their intended parent, so they will not trigger another notification. " +
  "Use taskId for one execution attempt, childSessionId for a conversation. Shared workspace permits concurrent changes: coordinate disjoint files. " +
  "workspace=worktree creates an isolated Git worktree from HEAD, excluding uncommitted changes. Child permissions cannot exceed the parent's. " +
  "Return concise results and verification evidence. Never poll in a tight loop; asynchronous completion wakes the parent.";

export const ORCHESTRATION_INPUT = z.object({
  action: z
    .enum(["delegate", "send", "list", "read", "status", "wait", "cancel", "capabilities"])
    .optional(),
  backend: z.enum(BACKEND_IDS).optional(),
  task: z.string().max(1_000_000).optional(),
  context: z.string().optional(),
  files: z.array(z.string()).optional(),
  expectedResult: z.string().optional(),
  childSessionId: z.string().optional(),
  taskId: z.string().optional(),
  mode: z.enum(["async", "wait"]).optional(),
  sendMode: z.enum(["auto", "queue", "steer", "restart"]).optional(),
  timeoutMs: z.number().int().min(0).max(45_000).optional(),
  freshContext: z.boolean().optional(),
  workspace: z.enum(["shared", "worktree"]).optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  reasoningEffort: z.string().optional(),
  agent: z.string().optional(),
});
export const DELEGATION_SCHEMA = z.toJSONSchema(ORCHESTRATION_INPUT);
