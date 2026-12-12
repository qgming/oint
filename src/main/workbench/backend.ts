import { z } from "zod";
import {
  type AgentCommandCatalog,
  type AgentCommandReference,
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
  type MessageNotice,
  type NativeAgentMessage,
  type NoticeTopic,
  type SessionProcessStatus,
  type TeamInput,
  type TeamResult,
  type ToolActivity,
} from "@/shared/workbench";

export type BackendEvent =
  | ({ type: "commands" } & AgentCommandCatalog)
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
  | {
      type: "notice";
      text: string;
      topic?: NoticeTopic;
      id?: string;
      status?: MessageNotice["status"];
    };

/** One turn's native lifecycle entries; terminal updates retain their diagnostics. */
export class BackendNotices {
  private readonly entries = new Map<
    string,
    { status: MessageNotice["status"]; diagnostics: string[] }
  >();

  constructor(
    private readonly turnId: string,
    private readonly hooks: Pick<BackendHooks, "event">,
  ) {}

  set(
    key: string,
    topic: "compaction" | "retry",
    status: NonNullable<MessageNotice["status"]>,
    diagnostic?: string,
  ): void {
    const previous = this.entries.get(key);
    // Duplicate/stale native starts must not reopen an already settled entry.
    if (previous && previous.status !== "running") return;
    const diagnostics = previous?.diagnostics ?? [];
    if (diagnostic && !diagnostics.includes(diagnostic)) diagnostics.push(diagnostic);
    this.entries.set(key, { status, diagnostics });
    const text =
      topic === "compaction"
        ? {
            running: "Compacting context.",
            completed: "Context compaction completed.",
            interrupted: "Context compaction interrupted.",
            error: "Context compaction failed.",
          }[status]
        : {
            running: "Retrying request.",
            completed: "Request resumed after retry.",
            interrupted: "Request retry interrupted.",
            error: "Request retry failed.",
          }[status];
    this.hooks.event({
      type: "notice",
      id: `${this.turnId}:${key}`,
      topic,
      status,
      text: [...diagnostics, text].join("\n"),
    });
  }
}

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
  command?: AgentCommandReference;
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
  /** The oint_team tool: lead/teammate collaboration with tasks and mailboxes. */
  allowTeams?: boolean;
  /** Codex registers dynamic tools at thread creation; later permission changes still gate execution. */
  registerTeams?: boolean;
  dataDir: string;
  /** Retain the native connection until an Agent CLI switch or application exit. */
  keepAlive?: boolean;
}

export interface BuiltinTools {
  delegation: boolean;
  teams: boolean;
}

export interface BackendHooks {
  signal: AbortSignal;
  event(event: BackendEvent): void;
  approve(request: BackendApproval): Promise<ApprovalAnswer>;
  /** Orchestration is host-owned; independent sessions may execute concurrently. */
  delegate(input: DelegationInput): Promise<DelegationResult>;
  /** Team actions are host-owned; the caller's session decides the role. */
  team?(input: TeamInput): Promise<TeamResult>;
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
  /** A native connection (and its background commands) is still owned by this adapter. */
  hasSession?(): boolean;
  canReuse?(): boolean;
  /** Read-only native job identity for the status panel; never a global process scan. */
  backgroundJob?(): { name: string; rootPid?: number } | undefined;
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

export const TEAM_TOOL_NAME = "oint_team";
export const TEAM_DESCRIPTION =
  "Coordinate a small team of independent agent sessions. The calling conversation is the team lead; " +
  "action=spawn creates a named teammate (any installed CLI, up to 10) and starts it with a prompt. " +
  "Members share a task board (task_create/task_update/task_list/task_get) with owners and blockedBy dependencies. " +
  "Members exchange 1:1 messages with action=send; messages are queued and delivered at the recipient's turn boundary, " +
  "and every member can message the lead or any other member. There is no broadcast channel in this version. " +
  "action=status reports members, tasks and unread counts. The lead can pause/resume the whole team, resume a member, " +
  "respawn a member with its open tasks, shutdown one member (action=shutdown), and close the team (action=close). " +
  "Closing produces a draft minutes file; write the final minutes in your reply. " +
  "Only the lead may spawn, pause, resume, respawn, shutdown or close; teammates may create/claim tasks and send messages. " +
  "Use concise messages and keep the shared task board current so everyone can see the plan and progress.";

export const TEAM_INPUT = z.object({
  action: z.enum([
    "spawn",
    "send",
    "task_create",
    "task_update",
    "task_list",
    "task_get",
    "shutdown",
    "pause",
    "resume",
    "respawn",
    "close",
    "status",
  ]),
  /** Renderer actions address a team directly; native tools resolve it from the caller. */
  teamId: z.string().optional(),
  leadSessionId: z.string().optional(),
  name: z.string().max(64).optional(),
  cli: z.enum(BACKEND_IDS).optional(),
  model: z.string().optional(),
  prompt: z.string().max(1_000_000).optional(),
  to: z.union([z.string(), z.array(z.string())]).optional(),
  message: z.string().max(1_000_000).optional(),
  summary: z.string().max(2_000).optional(),
  taskId: z.string().optional(),
  subject: z.string().max(500).optional(),
  description: z.string().max(100_000).optional(),
  owner: z.string().optional(),
  blockedBy: z.array(z.string()).optional(),
  addBlockedBy: z.array(z.string()).optional(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
});
export const TEAM_SCHEMA = z.toJSONSchema(TEAM_INPUT);
