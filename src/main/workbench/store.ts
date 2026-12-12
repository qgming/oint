import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  migratePermissionMode,
} from "@/shared/permissions";
import { isThemeStyle } from "@/shared/themes";
import {
  BACKEND_IDS,
  type BackendId,
  type DelegationTask,
  type NativeUsageIdentity,
  type StoredUsageBucket,
  type Team,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { workbenchPerformance } from "./performance";
import { isProjectIcon } from "./project-appearance";

export interface WorkbenchData {
  version: 1;
  revision: number;
  settings: WorkbenchSettings;
  projects: WorkbenchProject[];
  sessions: StoredWorkbenchSession[];
  tasks: StoredDelegationTask[];
  /** Team metadata only; task boards and mailboxes live in per-team files. */
  teams: Team[];
  /** Additive day/session/model ledger. */
  usage: StoredUsageBucket[];
}

export interface StoredDelegationTask extends DelegationTask {
  inputFingerprint?: string;
}

export interface NativeConnection {
  backend: BackendId;
  executable: string;
  transport:
    | "claude-agent-sdk"
    | "codex-app-server"
    | "pi-rpc"
    | "antigravity-acp"
    | "opencode-acp";
  createdVersion: string | null;
  lastVersion: string | null;
  createdAt: number;
}

/** Installation identity is host-only; renderer contracts stay backend-neutral. */
export interface StoredWorkbenchSession extends WorkbenchSession {
  nativeConnection?: NativeConnection;
  /** Native histories retained when a conversation changes CLI or resets context. */
  nativeUsageSessions?: NativeUsageIdentity[];
  /** Last historical message to inject into the next CLI's first native turn. */
  handoffMessageId?: string;
}

export function defaultWorkbenchSettings(): WorkbenchSettings {
  return {
    theme: "system",
    themeStyles: { light: "classic", dark: "classic" },
    language: "zh-CN",
    defaultPermissionMode: DEFAULT_PERMISSION_MODE,
    backends: {
      claude: { executable: "", model: "", permissionMode: DEFAULT_PERMISSION_MODE },
      codex: { executable: "", model: "", permissionMode: DEFAULT_PERMISSION_MODE },
      pi: { executable: "", model: "", permissionMode: DEFAULT_PERMISSION_MODE },
      antigravity: { executable: "", model: "", permissionMode: DEFAULT_PERMISSION_MODE },
      opencode: { executable: "", model: "", permissionMode: DEFAULT_PERMISSION_MODE, agent: "" },
    },
    tools: { delegation: true, teams: true },
  };
}

export function emptyWorkbenchData(): WorkbenchData {
  return {
    version: 1,
    revision: 0,
    settings: defaultWorkbenchSettings(),
    projects: [],
    sessions: [],
    tasks: [],
    teams: [],
    usage: [],
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function messageNotice(value: unknown): boolean {
  return (
    record(value) &&
    [
      "cancelled",
      "interrupted",
      "failed",
      "model",
      "agent",
      "agent-mode",
      "compaction",
      "retry",
      "extension",
      "warning",
      "info",
    ].includes(String(value.kind)) &&
    (value.status === undefined ||
      ["running", "completed", "interrupted", "error"].includes(String(value.status))) &&
    optionalString(value.detail) &&
    optionalString(value.from) &&
    optionalString(value.to) &&
    (value.backend === undefined || BACKEND_IDS.includes(value.backend as BackendId))
  );
}

function attachments(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (item) =>
          record(item) &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          typeof item.path === "string" &&
          path.isAbsolute(item.path) &&
          typeof item.mimeType === "string" &&
          typeof item.size === "number" &&
          Number.isFinite(item.size) &&
          item.size >= 0,
      ))
  );
}

function commandReference(value: unknown): boolean {
  return (
    value === undefined ||
    (record(value) &&
      BACKEND_IDS.includes(value.backend as BackendId) &&
      typeof value.invocation === "string" &&
      /^[/$][^\s]+$/u.test(value.invocation) &&
      optionalString(value.path))
  );
}

function tools(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (item) =>
          record(item) &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          typeof item.input === "string" &&
          typeof item.output === "string" &&
          ["running", "completed", "error"].includes(String(item.status)) &&
          (item.nativeAgent === undefined ||
            (record(item.nativeAgent) &&
              typeof item.nativeAgent.id === "string" &&
              optionalString(item.nativeAgent.title) &&
              optionalString(item.nativeAgent.parentToolId))),
      ))
  );
}

function nonNegative(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function usageBuckets(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (bucket) =>
        record(bucket) &&
        typeof bucket.date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(bucket.date) &&
        typeof bucket.sessionId === "string" &&
        typeof bucket.projectId === "string" &&
        BACKEND_IDS.includes(bucket.backend as BackendId) &&
        typeof bucket.model === "string" &&
        (bucket.nativeSessionId === undefined ||
          (typeof bucket.nativeSessionId === "string" && bucket.nativeSessionId.length > 0)) &&
        nonNegative(bucket.inputTokens) &&
        nonNegative(bucket.outputTokens) &&
        nonNegative(bucket.cachedInputTokens) &&
        nonNegative(bucket.reasoningTokens) &&
        nonNegative(bucket.firstAt) &&
        nonNegative(bucket.lastAt) &&
        Number.isSafeInteger(bucket.updates) &&
        Number(bucket.updates) >= 0,
    )
  );
}

function nativeConnection(value: unknown): boolean {
  return (
    value === undefined ||
    (record(value) &&
      BACKEND_IDS.includes(value.backend as BackendId) &&
      typeof value.executable === "string" &&
      [
        "claude-agent-sdk",
        "codex-app-server",
        "pi-rpc",
        "antigravity-acp",
        "opencode-acp",
      ].includes(String(value.transport)) &&
      (value.createdVersion === null || typeof value.createdVersion === "string") &&
      (value.lastVersion === null || typeof value.lastVersion === "string") &&
      Number.isFinite(value.createdAt))
  );
}

export function validateSettings(value: unknown): asserts value is WorkbenchSettings {
  if (
    !record(value) ||
    !["system", "light", "dark"].includes(String(value.theme)) ||
    (value.themeStyles !== undefined &&
      (!record(value.themeStyles) ||
        (value.themeStyles.light !== undefined && !isThemeStyle(value.themeStyles.light)) ||
        (value.themeStyles.dark !== undefined && !isThemeStyle(value.themeStyles.dark)))) ||
    !["zh-CN", "en-US"].includes(String(value.language)) ||
    (value.defaultBackend !== undefined &&
      !BACKEND_IDS.includes(value.defaultBackend as BackendId)) ||
    (value.defaultPermissionMode !== undefined &&
      (typeof value.defaultPermissionMode !== "string" ||
        !isPermissionMode(value.defaultPermissionMode))) ||
    (value.tools !== undefined &&
      (!record(value.tools) ||
        (value.tools.delegation !== undefined && typeof value.tools.delegation !== "boolean") ||
        (value.tools.teams !== undefined && typeof value.tools.teams !== "boolean"))) ||
    !record(value.backends)
  ) {
    throw new Error("工作台设置格式无效。");
  }
  for (const backend of BACKEND_IDS) {
    const item = value.backends[backend];
    if (
      !record(item) ||
      typeof item.executable !== "string" ||
      typeof item.model !== "string" ||
      typeof item.permissionMode !== "string" ||
      (item.enabled !== undefined && typeof item.enabled !== "boolean") ||
      (item.agent !== undefined && (backend !== "opencode" || typeof item.agent !== "string")) ||
      (item.launchMode !== undefined &&
        (backend !== "antigravity" || !["direct", "magpie"].includes(String(item.launchMode)))) ||
      (item.magpieExecutable !== undefined &&
        (backend !== "antigravity" || typeof item.magpieExecutable !== "string"))
    ) {
      throw new Error(`后端 ${backend} 的设置格式无效。`);
    }
  }
}

function validateData(value: unknown): asserts value is WorkbenchData {
  if (
    !record(value) ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    !Array.isArray(value.projects) ||
    !Array.isArray(value.sessions) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.teams) ||
    !usageBuckets(value.usage)
  ) {
    throw new Error("工作台数据格式或版本不受支持。");
  }
  validateSettings(value.settings);
  for (const project of value.projects) {
    if (
      !record(project) ||
      typeof project.id !== "string" ||
      typeof project.name !== "string" ||
      (project.icon !== undefined && !isProjectIcon(project.icon)) ||
      typeof project.path !== "string" ||
      !path.isAbsolute(project.path) ||
      !Number.isFinite(project.createdAt)
    ) {
      throw new Error("项目记录损坏。");
    }
  }
  for (const session of value.sessions) {
    if (
      !record(session) ||
      typeof session.id !== "string" ||
      typeof session.projectId !== "string" ||
      !BACKEND_IDS.includes(session.backend as (typeof BACKEND_IDS)[number]) ||
      typeof session.title !== "string" ||
      !["default", "prompt", "native", "manual"].includes(String(session.titleSource)) ||
      ![
        "idle",
        "queued",
        "running",
        "waiting-child",
        "waiting-approval",
        "stopping",
        "interrupted",
        "error",
      ].includes(String(session.status)) ||
      typeof session.model !== "string" ||
      typeof session.permissionMode !== "string" ||
      !(
        session.permissionCeiling === undefined ||
        [0, 1, 2].includes(session.permissionCeiling as number)
      ) ||
      !optionalString(session.reasoningEffort) ||
      !optionalString(session.agent) ||
      !(
        session.pendingConfiguration === undefined ||
        (record(session.pendingConfiguration) &&
          (session.pendingConfiguration.backend === undefined ||
            BACKEND_IDS.includes(
              session.pendingConfiguration.backend as (typeof BACKEND_IDS)[number],
            )) &&
          typeof session.pendingConfiguration.model === "string" &&
          typeof session.pendingConfiguration.permissionMode === "string" &&
          typeof session.pendingConfiguration.reasoningEffort === "string" &&
          optionalString(session.pendingConfiguration.agent))
      ) ||
      !(
        session.contextUsage === undefined ||
        (record(session.contextUsage) &&
          Object.entries(session.contextUsage).every(([key, value]) =>
            key === "estimated"
              ? typeof value === "boolean"
              : typeof value === "number" && Number.isFinite(value) && value >= 0,
          ))
      ) ||
      !(
        session.processStatus === undefined ||
        (record(session.processStatus) &&
          ["compacting", "retrying", "requesting"].includes(String(session.processStatus.phase)) &&
          optionalString(session.processStatus.label))
      ) ||
      !(
        session.cwd === undefined ||
        (typeof session.cwd === "string" && path.isAbsolute(session.cwd))
      ) ||
      !(
        session.orchestrationPaused === undefined ||
        typeof session.orchestrationPaused === "boolean"
      ) ||
      !(
        session.workspace === undefined ||
        (record(session.workspace) &&
          ["shared", "worktree"].includes(String(session.workspace.mode)) &&
          optionalString(session.workspace.branch) &&
          optionalString(session.workspace.baseCommit))
      ) ||
      !(
        session.pendingMessages === undefined ||
        (Array.isArray(session.pendingMessages) &&
          session.pendingMessages.every(
            (item) =>
              record(item) &&
              typeof item.id === "string" &&
              typeof item.text === "string" &&
              Number.isFinite(item.createdAt) &&
              attachments(item.attachments) &&
              commandReference(item.command) &&
              optionalString(item.taskId) &&
              optionalString(item.approvalId) &&
              (item.freshContext === undefined || typeof item.freshContext === "boolean") &&
              (item.receiptTaskIds === undefined ||
                (Array.isArray(item.receiptTaskIds) &&
                  item.receiptTaskIds.every((id) => typeof id === "string"))),
          ))
      ) ||
      !(
        session.turns === undefined ||
        (Array.isArray(session.turns) &&
          session.turns.every(
            (turn) =>
              record(turn) &&
              typeof turn.id === "string" &&
              optionalString(turn.taskId) &&
              (turn.internal === undefined ||
                ["subagent-results", "subagent-attention"].includes(String(turn.internal))) &&
              ["queued", "running", "completed", "failed", "cancelled", "interrupted"].includes(
                String(turn.status),
              ) &&
              Number.isFinite(turn.createdAt),
          ))
      ) ||
      !optionalString(session.parentSessionId) ||
      !optionalString(session.teamLeadSessionId) ||
      !optionalString(session.teamId) ||
      !(
        session.teamRole === undefined || ["lead", "teammate"].includes(String(session.teamRole))
      ) ||
      !optionalString(session.nativeSessionId) ||
      !(
        session.nativeUsageSessions === undefined ||
        (Array.isArray(session.nativeUsageSessions) &&
          session.nativeUsageSessions.every(
            (identity) =>
              record(identity) &&
              BACKEND_IDS.includes(identity.backend as BackendId) &&
              typeof identity.nativeSessionId === "string" &&
              identity.nativeSessionId.length > 0,
          ))
      ) ||
      !optionalString(session.nativeSessionFile) ||
      !optionalString(session.handoffMessageId) ||
      !optionalString(session.activeTurnId) ||
      !optionalString(session.error) ||
      !nativeConnection(session.nativeConnection) ||
      !Number.isFinite(session.createdAt) ||
      !Number.isFinite(session.updatedAt) ||
      !(session.archivedAt === undefined || Number.isFinite(session.archivedAt)) ||
      !Array.isArray(session.messages)
    ) {
      throw new Error("会话记录损坏。");
    }
    for (const message of session.messages) {
      if (
        !record(message) ||
        typeof message.id !== "string" ||
        !["user", "assistant", "system"].includes(String(message.role)) ||
        typeof message.text !== "string" ||
        !optionalString(message.reasoning) ||
        !optionalString(message.turnId) ||
        !(
          message.outcome === undefined ||
          ["completed", "cancelled", "error"].includes(String(message.outcome))
        ) ||
        !(message.notice === undefined || messageNotice(message.notice)) ||
        !attachments(message.attachments) ||
        !tools(message.tools) ||
        !(
          message.nativeMessages === undefined ||
          (Array.isArray(message.nativeMessages) &&
            message.nativeMessages.every(
              (item) =>
                record(item) &&
                typeof item.id === "string" &&
                typeof item.agentId === "string" &&
                optionalString(item.parentToolId) &&
                optionalString(item.title) &&
                ["text", "reasoning"].includes(String(item.kind)) &&
                typeof item.text === "string" &&
                Number.isFinite(item.createdAt),
            ))
        ) ||
        !(
          message.parts === undefined ||
          (Array.isArray(message.parts) &&
            message.parts.every(
              (part) =>
                record(part) &&
                (part.type === "user-message"
                  ? typeof part.messageId === "string"
                  : part.type === "tool"
                    ? typeof part.toolId === "string"
                    : part.type === "notice"
                      ? typeof part.id === "string" && messageNotice(part.notice)
                      : ["text", "reasoning"].includes(String(part.type)) &&
                        typeof part.text === "string" &&
                        (part.type !== "text" ||
                          (optionalString(part.sourceId) &&
                            (part.phase === undefined ||
                              ["commentary", "partial_answer", "final_answer"].includes(
                                String(part.phase),
                              ))))),
            ))
        ) ||
        !Number.isFinite(message.createdAt) ||
        !(
          message.completedAt === undefined ||
          (typeof message.completedAt === "number" &&
            Number.isFinite(message.completedAt) &&
            message.completedAt >= 0)
        )
      ) {
        throw new Error("消息记录损坏。");
      }
    }
  }
  for (const task of value.tasks) {
    if (
      !record(task) ||
      typeof task.id !== "string" ||
      typeof task.parentSessionId !== "string" ||
      typeof task.parentTurnId !== "string" ||
      typeof task.childSessionId !== "string" ||
      typeof task.attemptId !== "string" ||
      typeof task.requestId !== "string" ||
      !BACKEND_IDS.includes(task.backend as (typeof BACKEND_IDS)[number]) ||
      typeof task.task !== "string" ||
      ![
        "queued",
        "running",
        "waiting-child",
        "waiting-approval",
        "stopping",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ].includes(String(task.status)) ||
      !optionalString(task.childTurnId) ||
      !optionalString(task.notificationTurnId) ||
      !(task.notifyParent === undefined || typeof task.notifyParent === "boolean") ||
      !(
        task.notification === undefined ||
        ["none", "pending", "claimed", "delivered", "acknowledged", "disposed"].includes(
          String(task.notification),
        )
      ) ||
      !optionalString(task.result) ||
      !optionalString(task.inputFingerprint) ||
      !Number.isFinite(task.createdAt) ||
      !Number.isFinite(task.updatedAt)
    ) {
      throw new Error("派遣任务记录损坏。");
    }
  }
  for (const team of value.teams) {
    if (
      !record(team) ||
      typeof team.id !== "string" ||
      typeof team.projectId !== "string" ||
      typeof team.leadSessionId !== "string" ||
      typeof team.name !== "string" ||
      !["active", "paused", "closed"].includes(String(team.status)) ||
      !Number.isFinite(team.createdAt) ||
      !Number.isFinite(team.updatedAt) ||
      !Array.isArray(team.members) ||
      !optionalString(team.minutes)
    ) {
      throw new Error("团队记录损坏。");
    }
    for (const member of team.members) {
      if (
        !record(member) ||
        typeof member.id !== "string" ||
        typeof member.sessionId !== "string" ||
        typeof member.name !== "string" ||
        !["lead", "teammate"].includes(String(member.role)) ||
        !BACKEND_IDS.includes(member.backend as BackendId) ||
        typeof member.model !== "string" ||
        !["starting", "idle", "running", "waiting", "offline", "failed", "stopped"].includes(
          String(member.status),
        ) ||
        !Number.isFinite(member.joinedAt) ||
        !Number.isFinite(member.lastActiveAt) ||
        !(
          member.tokenUsage === undefined ||
          (record(member.tokenUsage) &&
            nonNegative(member.tokenUsage.inputTokens) &&
            nonNegative(member.tokenUsage.outputTokens) &&
            nonNegative(member.tokenUsage.totalTokens))
        )
      ) {
        throw new Error("团队成员记录损坏。");
      }
    }
  }
  const projects = value.projects as WorkbenchProject[];
  const sessions = value.sessions as StoredWorkbenchSession[];
  const tasks = value.tasks as StoredDelegationTask[];
  const teams = value.teams as Team[];
  if (
    new Set(projects.map((project) => project.id)).size !== projects.length ||
    new Set(sessions.map((session) => session.id)).size !== sessions.length ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length ||
    new Set(teams.map((team) => team.id)).size !== teams.length
  ) {
    throw new Error("工作台记录标识重复。");
  }
  for (const session of sessions) {
    if (session.nativeConnection && session.nativeConnection.backend !== session.backend)
      throw new Error("原生会话的后端标识无效。");
    if (!projects.some((project) => project.id === session.projectId))
      throw new Error("会话关联的项目不存在。");
    if (session.teamId) {
      const team = teams.find((item) => item.id === session.teamId);
      const member = team?.members.find((item) => item.sessionId === session.id);
      if (!team || !member || member.role !== session.teamRole)
        throw new Error("会话关联的团队无效。");
      if (
        member.role === "teammate" &&
        session.teamLeadSessionId &&
        session.teamLeadSessionId !== team.leadSessionId
      )
        throw new Error("团队成员所属的 lead 无效。");
    } else if (session.teamRole) {
      throw new Error("会话的团队角色缺少团队。");
    }
    if (session.teamLeadSessionId) {
      const lead = sessions.find((item) => item.id === session.teamLeadSessionId);
      if (!lead || lead.id === session.id || lead.projectId !== session.projectId)
        throw new Error("团队成员所属的 lead 无效。");
    }
    if (!session.parentSessionId) continue;
    const parent = sessions.find((candidate) => candidate.id === session.parentSessionId);
    if (!parent || parent.id === session.id || parent.projectId !== session.projectId) {
      throw new Error("会话的父子关系损坏。");
    }
  }
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error("会话归属关系存在循环。");
    if (visited.has(id)) return;
    visiting.add(id);
    const session = byId.get(id);
    if (!session) throw new Error("会话归属关系损坏。");
    if (session.parentSessionId) visit(session.parentSessionId);
    if (session.teamLeadSessionId) visit(session.teamLeadSessionId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const session of sessions) visit(session.id);
  for (const task of tasks) {
    const child = sessions.find((session) => session.id === task.childSessionId);
    let ancestor = child?.parentSessionId;
    while (ancestor && ancestor !== task.parentSessionId)
      ancestor = sessions.find((session) => session.id === ancestor)?.parentSessionId;
    // A task records its own execution backend; its conversation can switch CLIs later.
    // Older versions also wrote the previous backend on the first turn after a switch.
    if (!child || !ancestor) {
      throw new Error("派遣任务关联的子会话无效。");
    }
  }
  for (const team of teams) {
    const lead = sessions.find((session) => session.id === team.leadSessionId);
    if (!lead || lead.projectId !== team.projectId) throw new Error("团队关联的 lead 会话无效。");
    if (!team.members.some((member) => member.role === "lead" && member.sessionId === lead.id))
      throw new Error("团队缺少 lead 成员。");
    if (new Set(team.members.map((member) => member.name)).size !== team.members.length)
      throw new Error("团队成员名称重复。");
    for (const member of team.members) {
      const session = sessions.find((item) => item.id === member.sessionId);
      if (!session || session.projectId !== team.projectId)
        throw new Error("团队成员关联的会话无效。");
    }
  }
}

/** Old team members used the same parent link as delegated subagents. */
function migrateTeamSessions(data: WorkbenchData): void {
  const sessions = new Map(data.sessions.map((session) => [session.id, session]));
  let detached = false;
  for (const team of data.teams) {
    for (const member of team.members) {
      const session = sessions.get(member.sessionId);
      if (member.role !== "teammate" || !session) continue;
      session.teamLeadSessionId ??= team.leadSessionId;
      if (session.parentSessionId === team.leadSessionId) {
        delete session.parentSessionId;
        detached = true;
      }
    }
  }
  if (!detached) return;

  // Direct input to old teammates also produced delegation receipts for the lead.
  // Retire those links, keeping conversation history, queued input and each member's
  // own delegated tasks intact. Cross-member delegation links are no longer valid.
  const retired = new Set<string>();
  data.tasks = data.tasks.filter((task) => {
    let ancestor = sessions.get(task.childSessionId)?.parentSessionId;
    while (ancestor && ancestor !== task.parentSessionId)
      ancestor = sessions.get(ancestor)?.parentSessionId;
    if (ancestor) return true;
    retired.add(task.id);
    return false;
  });
  for (const session of data.sessions) {
    for (const turn of session.turns ?? [])
      if (turn.taskId && retired.has(turn.taskId)) delete turn.taskId;
    session.pendingMessages = session.pendingMessages?.filter((message) => {
      if (message.taskId && retired.has(message.taskId)) delete message.taskId;
      if (message.receiptTaskIds?.length) {
        message.receiptTaskIds = message.receiptTaskIds.filter((id) => !retired.has(id));
        if (!message.receiptTaskIds.length) return false;
      }
      return true;
    });
  }
}

/** Atomic storage for the 0.1.0 workbench schema. */
export class WorkbenchStore {
  readonly filePath: string;
  private writes: Promise<void> = Promise.resolve();
  private waitingWrites = 0;
  private activeWrites = 0;

  constructor(
    readonly directory: string,
    private readonly diagnostics = workbenchPerformance,
  ) {
    this.filePath = path.join(directory, "workbench.json");
  }

  async load(): Promise<WorkbenchData> {
    return this.diagnostics.measure("store.load.total", async () => {
      await this.diagnostics.measure("store.load.directory", () =>
        mkdir(this.directory, { recursive: true }),
      );
      let source: string;
      try {
        source = await this.diagnostics.measure("store.load.read", () =>
          readFile(this.filePath, "utf8"),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyWorkbenchData();
        throw error;
      }
      try {
        const dimensions = this.diagnostics.enabled
          ? { bytes: Buffer.byteLength(source, "utf8") }
          : undefined;
        const parsed: unknown = this.diagnostics.measureSync(
          "store.load.parse",
          () => JSON.parse(source),
          dimensions,
        );
        // Older stores predate teams; an empty team list is a lossless migration.
        if (record(parsed) && parsed.teams === undefined) parsed.teams = [];
        const data = this.diagnostics.measureSync(
          "store.load.validate",
          () => {
            validateData(parsed);
            return parsed;
          },
          dimensions,
        );
        this.diagnostics.measureSync("store.load.migrate.teams", () => migrateTeamSessions(data));
        this.diagnostics.measureSync("store.load.validate.final", () => validateData(data));
        this.diagnostics.measureSync("store.load.migrate.permissions", () => {
          data.settings.defaultPermissionMode ??= DEFAULT_PERMISSION_MODE;
          for (const backend of BACKEND_IDS)
            data.settings.backends[backend].permissionMode = migratePermissionMode(
              backend,
              data.settings.backends[backend].permissionMode,
            );
          for (const session of data.sessions) {
            if (session.permissionCeiling !== 0)
              session.permissionMode = migratePermissionMode(
                session.backend,
                session.permissionMode,
              );
            if (session.pendingConfiguration && session.permissionCeiling !== 0) {
              const pending = session.pendingConfiguration;
              pending.permissionMode = migratePermissionMode(
                pending.backend ?? session.backend,
                pending.permissionMode,
              );
            }
          }
        });
        return data;
      } catch (error) {
        // Never replace a corrupt store with an empty one: preserve it for recovery.
        throw new Error(`无法读取工作台数据 ${this.filePath}：${String(error)}`);
      }
    });
  }

  save(data: WorkbenchData): Promise<void> {
    return this.diagnostics.measure("store.save.total", () => {
      // Serialize now so later streamed mutations cannot change this queued write.
      const payload = this.diagnostics.measureSync(
        "store.save.serialize",
        () => `${JSON.stringify(data)}\n`,
      );
      const dimensions = this.diagnostics.enabled
        ? { bytes: Buffer.byteLength(payload, "utf8"), sessions: data.sessions.length }
        : undefined;
      if (this.diagnostics.enabled) {
        this.waitingWrites++;
        this.diagnostics.count("store.save.enqueued");
        this.recordWriteQueue();
      }
      const previous = this.writes;
      const queue = this.diagnostics.measure("store.save.queue_wait", () => previous, dimensions);
      const write = queue.then(async () => {
        if (this.diagnostics.enabled) {
          this.waitingWrites--;
          this.activeWrites++;
          this.recordWriteQueue();
        }
        const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await this.diagnostics.measure(
            "store.save.write",
            () => writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 }),
            dimensions,
          );
          await this.diagnostics.measure("store.save.replace", async () => {
            for (let attempt = 0; ; attempt++) {
              try {
                await rename(temporary, this.filePath);
                break;
              } catch (error) {
                // Windows readers and scanners can briefly deny file replacement.
                // Keep the original snapshot intact and bound the retry to 1.5s.
                if (
                  process.platform !== "win32" ||
                  attempt >= 5 ||
                  !["EPERM", "EACCES", "EBUSY"].includes(
                    (error as NodeJS.ErrnoException).code ?? "",
                  )
                )
                  throw error;
                this.diagnostics.count("store.save.replace_retries");
                await delay(100 * (attempt + 1));
              }
            }
          });
        } catch (error) {
          await rm(temporary, { force: true }).catch(() => undefined);
          throw error;
        } finally {
          if (this.diagnostics.enabled) {
            this.activeWrites--;
            this.recordWriteQueue();
          }
        }
      });
      this.writes = write.catch(() => undefined);
      return write;
    });
  }

  private recordWriteQueue(): void {
    this.diagnostics.record("store.save.queue_depth", 0, {
      waiting: this.waitingWrites,
      active: this.activeWrites,
    });
  }

  async flush(): Promise<void> {
    await this.writes;
  }
}
