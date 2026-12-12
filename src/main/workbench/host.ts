import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { conversationMessages } from "@/shared/conversation-messages";
import { dayKeyOf } from "@/shared/local-day";
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  migratePermissionMode,
  unifiedPermissionOptions,
} from "@/shared/permissions";
import {
  type AgentCommandCatalogUpdate,
  type ApprovalAnswer,
  type ApprovalRequest,
  type AssistantTextPhase,
  type Attachment,
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  type BackgroundTask,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  builtinToolEnabled,
  type ContextUsage,
  type DelegationInput,
  type DelegationResult,
  type DelegationTask,
  type ExecutionTurn,
  type MessageNotice,
  type MessagePart,
  type ProjectAppearance,
  type QueuedMessage,
  type SessionConfiguration,
  type SessionSendInput,
  type StoredUsageBucket,
  type TaskStatus,
  type TeamDetail,
  type TeamInput,
  type TeamResult,
  type UsageStatsInput,
  type UsageStatsReport,
  type WorkbenchMessage,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSettings,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import type {
  BackendAdapter,
  BackendApproval,
  BackendEvent,
  BackendFactory,
  BackendRunResult,
  NativeTitleReader,
  NativeTitleTarget,
} from "./backend";
import { ORCHESTRATION_INPUT } from "./backend";
import type { BackendMetadataCache } from "./backend-metadata-cache";
import { type BackgroundJob, readBackgroundTasks } from "./background-tasks";
import { cachedInstallations } from "./installation-metadata";
import {
  foldOintUsage,
  NATIVE_SCAN_BACKENDS,
  type NativeUsageOptions,
  type NativeUsageScan,
  scanNativeUsage,
} from "./native-usage";
import { cachedBackendOptions, readBackendOptions } from "./options";
import { childConfiguration, delegationCeiling } from "./orchestration-permissions";
import { createAgentWorktree } from "./orchestration-workspace";
import { workbenchPerformance } from "./performance";
import { projectAppearance } from "./project-appearance";
import { cancelledError, directoryKey, resolveDirectory, SessionScheduler } from "./scheduler";
import {
  type NativeConnection,
  type StoredDelegationTask,
  type StoredWorkbenchSession,
  validateSettings,
  type WorkbenchData,
  WorkbenchStore,
} from "./store";
import { TeamManager } from "./teams";
import { buildUsageReport, usageBucketKey } from "./usage";

export interface WorkbenchHostOptions {
  dataDir: string;
  factory: BackendFactory;
  onChange?: (snapshot: WorkbenchSnapshot) => void;
  /** Native history roots; `false` disables disk scanning (tests). */
  nativeUsage?: NativeUsageOptions | false;
  metadataCache?: BackendMetadataCache;
}

export interface BackendDiscoveryState {
  settings: WorkbenchSettings;
  backends: BackendInfo[];
  sessions: Array<
    Pick<WorkbenchSession, "backend" | "createdAt" | "updatedAt" | "archivedAt"> & {
      pendingBackend?: BackendId;
    }
  >;
}

export interface BackendMetadataState {
  settings: WorkbenchSettings;
  backends: BackendInfo[];
  projects: Array<Pick<WorkbenchProject, "id" | "path">>;
  sessions: Array<Pick<WorkbenchSession, "id" | "projectId" | "backend" | "cwd">>;
}

export type BackendVerifier = (id: BackendId, signal?: AbortSignal) => Promise<BackendInfo>;

interface RunOutcome {
  status: "completed" | "failed" | "cancelled" | "interrupted";
  text: string;
}

interface ActiveRun {
  sessionId: string;
  turnId: string;
  cwd: string;
  key: string;
  prompt: string;
  command?: SessionSendInput["command"];
  attachments: Attachment[];
  controller: AbortController;
  adapter?: BackendAdapter;
  task?: StoredDelegationTask;
  receiptTaskIds?: string[];
  effectivePermission?: { permissionMode: string; agent?: string };
  assistant?: WorkbenchMessage;
  finished: boolean;
  outcome?: RunOutcome;
  abortPromise?: Promise<void>;
  stopPromise?: Promise<void>;
  stopError?: string;
  done: Promise<void>;
  resolveDone: () => void;
}

interface PendingApproval {
  request: ApprovalRequest;
  run: ActiveRun;
  resolve: (answer: ApprovalAnswer) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

interface SessionBackend {
  adapter: BackendAdapter;
  key: string;
  backend: BackendId;
  installation: string;
  reusable?: boolean;
  nativeSessionId?: string;
  nativeSessionFile?: string;
}

const ACTIVE_SESSION_STATUSES = new Set([
  "queued",
  "running",
  "waiting-child",
  "waiting-approval",
  "stopping",
]);
const ACTIVE_TASK_STATUSES = new Set([
  "queued",
  "running",
  "waiting-child",
  "waiting-approval",
  "stopping",
]);

const SUBAGENT_RESULTS_HEADER = "[Oint 子代理执行回执 / subagent results]\n";

function internalInputSource(input: QueuedMessage): ExecutionTurn["internal"] {
  if (input.receiptTaskIds?.length) return "subagent-results";
  if (input.approvalId) return "subagent-attention";
  return undefined;
}

function publicSession(session: WorkbenchSession): WorkbenchSession {
  return {
    ...session,
    pendingMessages: session.pendingMessages?.filter((input) => !internalInputSource(input)),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function backendId(value: unknown): asserts value is BackendId {
  if (!BACKEND_IDS.includes(value as BackendId)) throw new Error("不支持的 Agent 后端。");
}

function normalizedTitle(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 160);
}

function delegationPrompt(input: DelegationInput): string {
  const sections = [`任务：\n${(input.task ?? "").trim()}`];
  if (input.context?.trim()) sections.push(`背景：\n${input.context.trim()}`);
  if (input.files?.length) sections.push(`相关文件：\n${input.files.join("\n")}`);
  if (input.expectedResult?.trim()) sections.push(`预期结果：\n${input.expectedResult.trim()}`);
  sections.push(
    "请完成任务并回报结论、文件修改、验证结果和未解决的问题。可将独立子任务委派给其他代理；共享目录中协调好修改的文件，避免重复工作。",
  );
  return sections.join("\n\n");
}

function fingerprint(input: DelegationInput): string {
  const { requestId: _requestId, ...value } = input;
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function promptWithFiles(prompt: string, attachments: Attachment[]): string {
  const files = attachments.filter((attachment) => !attachment.mimeType.startsWith("image/"));
  if (!files.length) return prompt;
  const references = files
    .map((attachment) => `- ${JSON.stringify(attachment.name)}: ${JSON.stringify(attachment.path)}`)
    .join("\n");
  return [
    prompt,
    `用户附加的本地文件（文件内容未内联，请按后端正常的读取工具和权限流程读取）：\n${references}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const nativeTransports: Record<BackendId, NativeConnection["transport"]> = {
  claude: "claude-agent-sdk",
  codex: "codex-app-server",
  pi: "pi-rpc",
  antigravity: "antigravity-acp",
  opencode: "opencode-acp",
};

export async function createWorkbenchHost(options: WorkbenchHostOptions): Promise<WorkbenchHost> {
  const store = new WorkbenchStore(options.dataDir);
  const data = await store.load();
  const host = new WorkbenchHost(options, store, data);
  await workbenchPerformance.measure("host.recover", () => host.recover(), {
    sessions: data.sessions.length,
    tasks: data.tasks.length,
  });
  return host;
}

/** Owns product state; native agent execution remains inside the supplied adapters. */
export class WorkbenchHost {
  readonly dataDir: string;
  private readonly scheduler = new SessionScheduler();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly sessionBackends = new Map<string, SessionBackend[]>();
  private readonly backgroundHistory = new Map<string, BackgroundTask[]>();
  private readonly backgroundReads = new Map<string, Promise<BackgroundTask[]>>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly requests = new Map<
    string,
    { fingerprint: string; promise: Promise<DelegationResult> }
  >();
  private readonly pumps = new Map<string, Promise<void>>();
  private readonly sendCommands = new Map<string, Promise<unknown>>();
  private readonly requestedPumps = new Set<string>();
  private readonly reservedQueues = new Set<string>();
  private readonly deletingSessions = new Set<string>();
  private readonly removingProjects = new Set<string>();
  private readonly archivingSessions = new Set<string>();
  private readonly blockedDirectories = new Map<string, string>();
  private readonly unconfirmedAdapters = new Map<BackendAdapter, string>();
  private usageIndex: Map<string, StoredUsageBucket>;
  private backends: BackendInfo[];
  private readonly confirmedBackends = new Map<BackendId, BackendInfo>();
  private verifyBackend?: BackendVerifier;
  private readonly teams: TeamManager;
  private idleTimer?: ReturnType<typeof setInterval>;
  private emitTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private persistenceError?: Error;
  private titleRefreshGeneration = 0;
  private disposed = false;
  private preparingUpdate = false;
  private closingSessions = false;
  private disposal?: Promise<void>;

  constructor(
    private readonly options: WorkbenchHostOptions,
    private readonly store: WorkbenchStore,
    private readonly data: WorkbenchData,
  ) {
    this.dataDir = options.dataDir;
    this.backends = cachedInstallations(options.metadataCache, this.data.settings);
    for (const info of this.backends)
      if (info.available) this.confirmedBackends.set(info.id, structuredClone(info));
    this.usageIndex = new Map(this.data.usage.map((bucket) => [usageBucketKey(bucket), bucket]));
    this.teams = new TeamManager({
      dataDir: options.dataDir,
      data: this.data,
      session: (id) => this.availableSession(id),
      orchestrationOwner: (id) => this.orchestrationOwner(id),
      createMemberSession: (input) => this.newSession(input),
      enqueue: (session, message) => this.enqueue(session, message),
      kick: (id) => this.kick(id),
      isRunning: (id) => this.runs.has(id),
      stop: (id, preserveMessages) => this.stopSession(id, preserveMessages),
      commit: () => this.commit(),
      changed: () => this.changed(),
      backendInfo: (id) => this.backend(id),
    });
    this.startIdleChecks();
  }

  private startIdleChecks(): void {
    if (this.disposed || this.preparingUpdate || this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      if (this.disposed || this.preparingUpdate) return;
      try {
        if (this.teams.checkIdle())
          void this.commit().catch((error) => this.recordPersistenceFailure(error));
      } catch {
        // Idle checks must never break the host.
      }
    }, 60_000);
    this.idleTimer.unref?.();
  }

  async recover(): Promise<void> {
    let changed = false;
    for (const session of this.data.sessions) {
      for (const message of session.messages)
        if (this.settleActivities(message, "interrupted")) changed = true;
      if (session.archivedAt !== undefined) {
        session.orchestrationPaused = true;
        continue;
      }
      if (
        session.pendingMessages?.length ||
        session.turns?.some((turn) => ["queued", "running"].includes(turn.status))
      ) {
        session.orchestrationPaused = true;
        for (const turn of session.turns ?? [])
          if (["queued", "running"].includes(turn.status)) {
            turn.status = "interrupted";
            turn.completedAt = Date.now();
          }
        changed = true;
      }
      if (session.processStatus) {
        delete session.processStatus;
        changed = true;
      }
      if (ACTIVE_SESSION_STATUSES.has(session.status) || session.activeTurnId) {
        session.status = "interrupted";
        session.error = "上次执行已中断。请确认项目状态后发送消息继续；不会自动重跑。";
        this.pushNotice(session, { kind: "interrupted", detail: session.error });
        for (const message of session.messages) {
          if (
            message.role === "assistant" &&
            message.turnId === session.activeTurnId &&
            !message.outcome
          )
            message.outcome = "error";
        }
        delete session.activeTurnId;
        changed = true;
      }
    }
    for (const task of this.data.tasks) {
      if (task.status === "queued" && this.session(task.childSessionId).archivedAt !== undefined)
        continue;
      if (task.notification === "claimed") {
        task.notification = "delivered";
        changed = true;
      }
      if (ACTIVE_TASK_STATUSES.has(task.status)) {
        task.status = "interrupted";
        task.result = "应用中断，未自动重新执行。";
        task.updatedAt = Date.now();
        task.notification = task.notifyParent ? "pending" : "none";
        this.session(task.parentSessionId).orchestrationPaused = true;
        changed = true;
      }
    }
    for (const session of this.data.sessions) {
      session.pendingMessages = session.pendingMessages?.filter(
        (message) =>
          !message.taskId ||
          this.data.tasks.some((task) => task.id === message.taskId && task.status === "queued"),
      );
    }
    if (this.teams.recover()) changed = true;
    if (await this.teams.prune()) changed = true;
    if (changed) await this.commit();
  }

  /**
   * Usage report.
   *
   * The default scope covers only sessions Oint itself launched: it backfills
   * their native history on the first call and later calls reuse the per-file
   * scan cache. CLI sessions the user ran directly in an Oint project folder
   * are not part of it. `source: "native"` reports every CLI on the machine.
   * `projectId` narrows the default scope before folding.
   */
  async usageStats(input: UsageStatsInput = {}): Promise<UsageStatsReport> {
    const now = Date.now();
    const scan = await this.nativeScan(input.source === "native");

    if (input.source === "native") {
      // Antigravity keeps its history inside an ACP server, not a readable
      // file. Fold its ledger buckets in so no agent is missing.
      const fallback = this.data.usage.filter(
        (bucket) => !NATIVE_SCAN_BACKENDS.includes(bucket.backend),
      );
      const fallbackIds = new Set(fallback.map((bucket) => bucket.sessionId));
      return buildUsageReport({
        buckets: [...(scan?.buckets ?? []), ...fallback],
        sessions: [
          ...(scan?.sessions ?? []),
          ...this.data.sessions
            .filter((session) => fallbackIds.has(session.id))
            .map((session) => ({
              id: session.id,
              parentSessionId: session.parentSessionId,
              title: session.title,
            })),
        ],
        projects: [...this.data.projects, ...(scan?.projects ?? [])],
        now,
      });
    }

    if (scan) {
      const fold = foldOintUsage({
        scan,
        sessions: this.data.sessions,
        ledger: this.data.usage,
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      });
      return buildUsageReport({
        buckets: fold.buckets,
        sessions: fold.sessions,
        // Only projects the app knows about; native-only folders stay in the
        // "all CLIs" scope.
        projects: this.data.projects,
        now,
      });
    }

    const buckets =
      input.projectId === undefined
        ? this.data.usage
        : this.data.usage.filter((bucket) => bucket.projectId === input.projectId);
    return buildUsageReport({
      buckets,
      sessions: this.data.sessions,
      projects: this.data.projects,
      now,
    });
  }

  /** Scan CLI history once, unless tests or a store with nothing to map make it pointless. */
  private async nativeScan(force = false): Promise<NativeUsageScan | null> {
    if (this.options.nativeUsage === false) return null;
    if (
      !force &&
      !this.data.sessions.some(
        (session) => session.nativeSessionId || session.nativeUsageSessions?.length,
      )
    )
      return null;
    return scanNativeUsage(
      {
        cacheFile: path.join(this.dataDir, "native-usage-cache.json"),
        ...this.options.nativeUsage,
      },
      this.data.projects,
    );
  }

  /**
   * Fold one usage reading into the ledger. Context-only updates (the native
   * `usage_update` events) carry no input/output tokens and are ignored.
   */
  private recordUsage(session: WorkbenchSession, usage: ContextUsage): void {
    const inputTokens = usage.inputTokens ?? 0;
    const outputTokens = usage.outputTokens ?? 0;
    if (inputTokens + outputTokens <= 0) return;
    const at = Date.now();
    const identity = {
      date: dayKeyOf(at),
      sessionId: session.id,
      backend: session.backend,
      model: session.model,
      ...(session.nativeSessionId ? { nativeSessionId: session.nativeSessionId } : {}),
    };
    const key = usageBucketKey(identity);
    let bucket = this.usageIndex.get(key);
    if (!bucket) {
      bucket = {
        ...identity,
        projectId: session.projectId,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        firstAt: at,
        lastAt: at,
        updates: 0,
      };
      this.data.usage.push(bucket);
      this.usageIndex.set(key, bucket);
    }
    bucket.inputTokens += inputTokens;
    bucket.outputTokens += outputTokens;
    bucket.cachedInputTokens += usage.cachedInputTokens ?? 0;
    bucket.reasoningTokens += usage.reasoningTokens ?? 0;
    bucket.firstAt = Math.min(bucket.firstAt, at);
    bucket.lastAt = Math.max(bucket.lastAt, at);
    bucket.updates += 1;
  }

  /** Read window appearance without copying every session and message. */
  settings(): WorkbenchSettings {
    return structuredClone(this.data.settings);
  }

  /** CLI probes only need installation settings and session priority, without message history. */
  discoveryState(): BackendDiscoveryState {
    return structuredClone({
      settings: this.data.settings,
      backends: this.backends.map((info) => ({
        ...info,
        available: info.available && this.data.settings.backends[info.id].enabled !== false,
        detecting: info.detecting && this.data.settings.backends[info.id].enabled !== false,
      })),
      sessions: this.data.sessions.map((session) => ({
        backend: session.backend,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        archivedAt: session.archivedAt,
        pendingBackend: session.pendingConfiguration?.backend,
      })),
    });
  }

  /** Directory discovery and IPC routing do not need any conversation message bodies. */
  metadataState(): BackendMetadataState {
    return structuredClone({
      settings: this.data.settings,
      backends: this.backends.map((info) => ({
        ...info,
        available: info.available && this.data.settings.backends[info.id].enabled !== false,
        detecting: info.detecting && this.data.settings.backends[info.id].enabled !== false,
      })),
      projects: this.data.projects.map(({ id, path }) => ({ id, path })),
      sessions: this.data.sessions.map(({ id, projectId, backend, cwd }) => ({
        id,
        projectId,
        backend,
        cwd,
      })),
    });
  }

  catalogContext(id: BackendId, contextId?: string) {
    backendId(id);
    this.assertBackendEnabled(id);
    const info = this.backends.find((item) => item.id === id);
    if (!info?.path)
      throw new Error(
        info?.error || "CLI 不可用，请先检查路径。 / CLI unavailable. Check its path first.",
      );
    const session =
      contextId === undefined
        ? undefined
        : this.data.sessions.find((item) => item.id === contextId);
    const project =
      contextId === undefined
        ? undefined
        : this.data.projects.find((item) => item.id === (session?.projectId ?? contextId));
    if (contextId !== undefined && !project) throw new Error("项目或会话不存在。");
    return structuredClone({
      info: { ...info, path: info.path },
      cwd: session?.cwd ?? project?.path ?? homedir(),
      ...(session ? { session: { id: session.id, nativeCommands: session.nativeCommands } } : {}),
    });
  }

  setBackendVerifier(verify: BackendVerifier): void {
    this.verifyBackend = verify;
  }

  snapshot(): WorkbenchSnapshot {
    return workbenchPerformance.measureSync(
      "host.snapshot.clone",
      () =>
        structuredClone({
          revision: this.data.revision,
          projects: this.data.projects,
          sessions: this.data.sessions.map(publicSession),
          tasks: this.data.tasks,
          teams: this.teams.snapshot(),
          approvals: [...this.approvals.values()].map(({ request }) => request),
          backends: this.backends.map((info) => ({
            ...info,
            available: info.available && this.data.settings.backends[info.id].enabled !== false,
            detecting: info.detecting && this.data.settings.backends[info.id].enabled !== false,
          })),
          settings: this.data.settings,
        }),
      workbenchPerformance.enabled
        ? {
            sessions: this.data.sessions.length,
            messages: this.data.sessions.reduce(
              (count, session) => count + session.messages.length,
              0,
            ),
          }
        : undefined,
    );
  }

  setBackends(backends: BackendInfo[]): void {
    if (this.disposed) return;
    let catalogsChanged = false;
    for (const session of this.data.sessions) {
      const previous =
        this.confirmedBackends.get(session.backend) ??
        this.backends.find((info) => info.id === session.backend);
      const next = backends.find((info) => info.id === session.backend);
      if (next?.detecting || !next?.available || !next.path || !session.nativeCommands) continue;
      const identity = backendCatalogIdentity(next);
      if (session.nativeCommands.identity === identity) continue;
      const legacy =
        next.launchMode === "magpie"
          ? JSON.stringify([next.path, "magpie", next.magpieExecutable ?? ""])
          : next.path;
      const installationChanged =
        previous?.available &&
        (backendCatalogIdentity(previous) !== identity || previous.version !== next.version);
      const legacyVersionChanged =
        session.nativeConnection?.backend === next.id &&
        session.nativeConnection.lastVersion &&
        session.nativeConnection.lastVersion !== next.version;
      if (
        !installationChanged &&
        !legacyVersionChanged &&
        session.nativeCommands.identity === legacy
      ) {
        session.nativeCommands.identity = identity;
      } else {
        delete session.nativeCommands;
      }
      catalogsChanged = true;
    }
    for (const info of backends)
      if (!info.detecting && info.available)
        this.confirmedBackends.set(info.id, structuredClone(info));
    this.backends = structuredClone(backends);
    if (catalogsChanged) this.changed();
    else {
      this.data.revision++;
      this.publish();
    }
  }

  /** Resource edits refresh the stored live list as well as the renderer cache. */
  updateCommandCatalog(update: AgentCommandCatalogUpdate): void {
    if (this.disposed) return;
    const info = this.backends.find((item) => item.id === update.backend);
    if (!info?.available || this.data.settings.backends[update.backend].enabled === false) return;
    let changed = false;
    for (const session of this.data.sessions) {
      if (session.backend !== update.backend) continue;
      const cwd =
        session.cwd ?? this.data.projects.find((item) => item.id === session.projectId)?.path;
      if (backendCommandCatalogIdentity(info, cwd) !== update.identity) continue;
      const next = {
        backend: update.backend,
        identity: backendCatalogIdentity(info),
        commands: structuredClone(update.catalog.commands),
      };
      if (JSON.stringify(session.nativeCommands) === JSON.stringify(next)) continue;
      session.nativeCommands = next;
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Metadata-only refresh: never starts/resumes a conversation or requests a model turn. */
  async refreshSessionTitles(read: NativeTitleReader): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.titleRefreshGeneration;
    const before = new Map(
      this.data.sessions.map((session) => [
        session.id,
        { title: session.title, updatedAt: session.updatedAt },
      ]),
    );
    const targets: NativeTitleTarget[] = this.data.sessions.flatMap((session) => {
      if (
        !session.nativeSessionId ||
        this.data.settings.backends[session.backend].enabled === false ||
        this.runs.has(session.id) ||
        session.titleSource === "manual"
      )
        return [];
      const backend = this.backends.find((item) => item.id === session.backend);
      const project = this.data.projects.find((item) => item.id === session.projectId);
      const connection = session.nativeConnection;
      if (
        !backend?.available ||
        !backend.path ||
        !project ||
        !connection ||
        connection.backend !== session.backend ||
        connection.transport !== nativeTransports[session.backend] ||
        directoryKey(connection.executable) !== directoryKey(backend.path)
      )
        return [];
      return [
        {
          sessionId: session.id,
          backend: session.backend,
          nativeSessionId: session.nativeSessionId,
          nativeSessionFile: session.nativeSessionFile,
          cwd: session.cwd ?? project.path,
          executable: backend.path,
        },
      ];
    });
    if (!targets.length) return;
    let titles: Map<string, string>;
    try {
      titles = await read(targets);
    } catch {
      // A missing/unsupported metadata endpoint leaves the existing names intact.
      return;
    }
    if (this.disposed || generation !== this.titleRefreshGeneration) return;
    let changed = false;
    for (const target of targets) {
      const session = this.data.sessions.find((item) => item.id === target.sessionId);
      const backend = this.backends.find((item) => item.id === target.backend);
      const previous = before.get(target.sessionId);
      const title = normalizedTitle(titles.get(target.sessionId) ?? "");
      if (
        !title ||
        !session ||
        session.title !== previous?.title ||
        session.updatedAt !== previous.updatedAt ||
        session.backend !== target.backend ||
        session.nativeSessionId !== target.nativeSessionId ||
        session.nativeSessionFile !== target.nativeSessionFile ||
        this.runs.has(session.id) ||
        session.titleSource === "manual" ||
        !backend?.available ||
        !backend.path ||
        directoryKey(backend.path) !== directoryKey(target.executable)
      )
        continue;
      if (session.title === title && session.titleSource === "native") continue;
      session.title = title;
      session.titleSource = "native";
      changed = true;
    }
    // Reading metadata does not change conversation ordering or completion times.
    if (changed) await this.commit();
  }

  async saveSettings(settings: WorkbenchSettings): Promise<void> {
    this.assertWritable();
    validateSettings(settings);
    this.data.settings = structuredClone(settings);
    this.data.settings.defaultPermissionMode ??= DEFAULT_PERMISSION_MODE;
    for (const backend of BACKEND_IDS)
      this.data.settings.backends[backend].permissionMode = migratePermissionMode(
        backend,
        this.data.settings.backends[backend].permissionMode,
      );
    // Finish the current turn, but retain queued messages for an explicit retry
    // after re-enabling. Disabling an integration must not discard user input.
    for (const session of this.data.sessions)
      if (settings.backends[session.backend].enabled === false) session.orchestrationPaused = true;
    await this.commit();
  }

  async addProject(target: string, appearance?: ProjectAppearance): Promise<WorkbenchProject> {
    this.assertWritable();
    const custom = appearance === undefined ? undefined : projectAppearance(appearance);
    const resolved = await resolveDirectory(target);
    this.assertWritable();
    const existing = this.data.projects.find(
      (project) => directoryKey(project.path) === directoryKey(resolved),
    );
    if (existing) {
      if (custom)
        throw new Error(
          "此目录已添加为项目，请在更多菜单中编辑。 / This directory is already a project. Edit it from its menu.",
        );
      return structuredClone(existing);
    }
    const project: WorkbenchProject = {
      id: randomUUID(),
      name: path.basename(resolved) || resolved,
      ...custom,
      path: resolved,
      createdAt: Date.now(),
    };
    this.data.projects.push(project);
    await this.commit();
    return structuredClone(project);
  }

  async updateProject(id: string, appearance: ProjectAppearance): Promise<WorkbenchProject> {
    this.assertWritable();
    const custom = projectAppearance(appearance);
    const project = this.project(id);
    project.name = custom.name;
    if (custom.icon === undefined) delete project.icon;
    else project.icon = custom.icon;
    await this.commit();
    return structuredClone(project);
  }

  async removeProject(id: string): Promise<void> {
    this.assertWritable();
    this.project(id);
    const targets = this.data.sessions.filter((session) => session.projectId === id);
    const ids = new Set(targets.map((session) => session.id));
    for (const session of targets) this.availableSession(session.id, true);
    if (
      targets.some(
        (session) => ACTIVE_SESSION_STATUSES.has(session.status) || this.runs.has(session.id),
      ) ||
      [...this.unconfirmedAdapters.values()].some((sessionId) => ids.has(sessionId))
    )
      throw new Error(
        "请先停止此项目中的运行任务，再移除项目。 / Stop the project's running tasks first.",
      );
    this.removingProjects.add(id);
    for (const sessionId of ids) this.deletingSessions.add(sessionId);
    try {
      // Detach only Oint-owned metadata. Native CLI histories and project files
      // stay where they are; adding this directory later starts a fresh workspace.
      await this.deleteSessionRecords(ids);
      this.data.projects = this.data.projects.filter((project) => project.id !== id);
      await this.commit();
    } finally {
      for (const sessionId of ids) this.deletingSessions.delete(sessionId);
      this.removingProjects.delete(id);
    }
  }

  async createSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode?: string;
    reasoningEffort?: string;
    agent?: string;
  }): Promise<WorkbenchSession> {
    this.assertWritable();
    this.project(input.projectId);
    backendId(input.backend);
    this.assertBackendEnabled(input.backend);
    const session = this.newSession(input);
    await this.commit();
    return structuredClone(session);
  }

  async renameSession(id: string, title: string): Promise<void> {
    this.assertWritable();
    if (typeof title !== "string" || !title.trim()) throw new Error("会话名称不能为空。");
    const session = this.availableSession(id);
    session.title = title.trim().slice(0, 160);
    session.titleSource = "manual";
    session.updatedAt = Date.now();
    await this.commit();
  }

  configureSession(id: string, configuration: SessionConfiguration): Promise<WorkbenchSession> {
    return this.serializeSend(id, () => this.saveSessionConfiguration(id, configuration));
  }

  private async saveSessionConfiguration(
    id: string,
    configuration: SessionConfiguration,
  ): Promise<WorkbenchSession> {
    this.assertWritable();
    const session = this.availableSession(id);
    if (this.runs.has(id)) throw new Error("请等待当前任务结束后再修改配置。");
    if (!configuration || typeof configuration !== "object") throw new Error("会话配置无效。");
    const nextBackend = configuration.backend ?? session.backend;
    backendId(nextBackend);
    this.assertBackendEnabled(nextBackend);
    const switching = nextBackend !== session.backend;
    if (
      switching &&
      (!this.backend(nextBackend).available ||
        session.pendingMessages?.length ||
        this.liveTasks(id).length)
    )
      throw new Error(
        "请等待当前任务与队列结束，并确认目标 Agent 可用。 / Finish pending tasks before switching to an available agent.",
      );
    for (const key of ["model", "permissionMode", "reasoningEffort"] as const) {
      if (typeof configuration[key] !== "string" || configuration[key].length > 500)
        throw new Error("会话配置无效。");
    }
    if (configuration.permissionMode || !session.parentSessionId)
      configuration = {
        ...configuration,
        permissionMode: migratePermissionMode(nextBackend, configuration.permissionMode),
      };
    if (
      configuration.agent !== undefined &&
      (nextBackend !== "opencode" ||
        typeof configuration.agent !== "string" ||
        configuration.agent.length > 500)
    )
      throw new Error("会话 Agent 设置无效。");
    if (session.parentSessionId) {
      childConfiguration(this.session(session.parentSessionId), nextBackend, configuration);
      const inherited = childConfiguration(session, nextBackend, configuration);
      configuration = {
        ...configuration,
        permissionMode: inherited.permissionMode,
        ...(inherited.agent ? { agent: inherited.agent } : {}),
      };
    }
    const pending: SessionConfiguration = {
      model: configuration.model,
      permissionMode: configuration.permissionMode,
      reasoningEffort: configuration.reasoningEffort,
      ...(nextBackend === "opencode" ? { agent: configuration.agent ?? "" } : {}),
      ...(switching ? { backend: nextBackend } : {}),
    };
    const unchanged =
      nextBackend === session.backend &&
      pending.model === session.model &&
      pending.permissionMode === session.permissionMode &&
      pending.reasoningEffort === (session.reasoningEffort ?? "") &&
      (nextBackend !== "opencode" || (pending.agent ?? "") === (session.agent ?? ""));
    if (unchanged) {
      if (!session.pendingConfiguration) {
        await this.commit();
        return structuredClone(session);
      }
      delete session.pendingConfiguration;
    } else {
      // The composer stages changes; the next real user turn applies them.
      session.pendingConfiguration = pending;
    }
    session.updatedAt = Date.now();
    await this.commit();
    return structuredClone(session);
  }

  /**
   * Applies the configuration staged in the composer at the start of a user
   * turn, so the notice and the new model/agent take effect from that message.
   */
  private applyPendingConfiguration(session: StoredWorkbenchSession, turnId: string): void {
    const configuration = session.pendingConfiguration;
    if (!configuration) return;
    delete session.pendingConfiguration;
    const previousBackend = session.backend;
    const previousModel = session.model;
    const previousAgent = session.agent ?? "";
    const nextBackend = configuration.backend ?? session.backend;
    const switching = nextBackend !== session.backend;
    const noticeCwd = session.cwd ?? this.project(session.projectId).path;
    const midConversation = session.messages.length > 0;
    let notice: MessageNotice | undefined;
    if (switching) {
      this.rememberNativeSession(session);
      notice = {
        kind: "agent",
        from: BACKEND_LABELS[previousBackend],
        to: BACKEND_LABELS[nextBackend],
      };
    } else if (previousModel !== configuration.model) {
      const effort = (value?: string) =>
        value ? value.charAt(0).toUpperCase() + value.slice(1) : "";
      const labelled = (label: string, value?: string) =>
        label ? [label, effort(value)].filter(Boolean).join(" · ") : "";
      notice = {
        kind: "model",
        from: labelled(
          this.modelLabel(previousBackend, noticeCwd, previousModel),
          session.reasoningEffort,
        ),
        to: labelled(
          this.modelLabel(nextBackend, noticeCwd, configuration.model),
          configuration.reasoningEffort,
        ),
      };
    } else if (nextBackend === "opencode" && previousAgent !== (configuration.agent ?? "")) {
      notice = {
        kind: "agent-mode",
        from: this.agentModeLabel(nextBackend, noticeCwd, previousAgent),
        to: this.agentModeLabel(nextBackend, noticeCwd, configuration.agent ?? ""),
      };
    }
    if (switching) {
      if (session.titleSource === "default")
        session.title = `新 ${BACKEND_LABELS[nextBackend]} 会话`;
      session.handoffMessageId = session.messages.at(-1)?.id;
      delete session.nativeSessionId;
      delete session.nativeSessionFile;
      delete session.nativeConnection;
      delete session.contextUsage;
      delete session.agent;
      delete session.error;
      delete session.processStatus;
      delete session.nativeCommands;
    } else if (previousModel !== configuration.model) {
      delete session.contextUsage;
    }
    Object.assign(session, configuration, { updatedAt: Date.now() });
    // A human can configure an independent conversation, including a teammate.
    // Agent-created members still inherit their initial ceiling until this explicit change.
    if (!session.parentSessionId && isPermissionMode(configuration.permissionMode))
      delete session.permissionCeiling;
    if (notice && midConversation) this.pushNotice(session, notice, turnId);
  }

  async archiveSession(id: string): Promise<void> {
    this.assertWritable();
    const session = this.availableSession(id, true);
    this.assertArchiveRoot(session);
    if (session.archivedAt !== undefined) return;
    const ids = this.ownedSessionIds(id);
    for (const sessionId of ids) this.availableSession(sessionId, true);
    for (const sessionId of ids) this.archivingSessions.add(sessionId);
    const targets = this.data.sessions.filter((item) => ids.has(item.id));
    try {
      // Freeze independent members as well as delegated children before any await.
      for (const target of targets) target.orchestrationPaused = true;
      const stopped = await Promise.allSettled(
        targets
          .filter((item) => !item.parentSessionId || !ids.has(item.parentSessionId))
          .map((item) => this.stopSession(item.id, "tree")),
      );
      const failed = stopped.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      if ([...this.unconfirmedAdapters.values()].some((sessionId) => ids.has(sessionId)))
        throw new Error("关联会话的后端停止尚未确认，暂未归档。");
      await Promise.allSettled(
        [...ids].flatMap((sessionId) => [
          this.sendCommands.get(sessionId),
          this.pumps.get(sessionId),
        ]),
      );
      const now = Date.now();
      for (const target of targets) {
        target.archivedAt = now;
        target.orchestrationPaused = true;
        if (ACTIVE_SESSION_STATUSES.has(target.status)) target.status = "idle";
      }
      // Preserve board/mailbox and existing closed/paused states. No tasks resume
      // when restored; sending a new message remains an explicit user action.
      for (const team of this.data.teams) {
        if (!ids.has(team.leadSessionId)) continue;
        for (const member of team.members)
          if (["starting", "running", "waiting"].includes(member.status)) member.status = "idle";
      }
      await this.commit();
    } finally {
      for (const target of targets) target.orchestrationPaused = true;
      for (const sessionId of ids) this.archivingSessions.delete(sessionId);
    }
  }

  async restoreSession(id: string): Promise<void> {
    this.assertWritable();
    const session = this.availableSession(id, true);
    this.assertArchiveRoot(session);
    if (session.archivedAt === undefined) return;
    const ids = this.ownedSessionIds(id);
    for (const sessionId of ids) this.availableSession(sessionId, true);
    for (const sessionId of ids) this.archivingSessions.add(sessionId);
    try {
      for (const target of this.data.sessions) {
        if (!ids.has(target.id)) continue;
        delete target.archivedAt;
        target.orchestrationPaused = true;
      }
      session.updatedAt = Date.now();
      await this.commit();
    } finally {
      for (const sessionId of ids) this.archivingSessions.delete(sessionId);
    }
  }

  private assertArchiveRoot(session: WorkbenchSession): void {
    if (session.parentSessionId || session.teamLeadSessionId || session.teamRole === "teammate")
      throw new Error("请从所属主会话统一归档或恢复成员及子代理。");
  }

  async deleteSession(id: string): Promise<void> {
    this.assertWritable();
    const session = this.availableSession(id, true);
    if (session.parentSessionId && this.runs.has(session.parentSessionId)) {
      throw new Error("父会话仍在执行，请等待它结束后再删除子会话。");
    }
    const ids = this.ownedSessionIds(id);
    for (const sessionId of ids) this.availableSession(sessionId, true);
    for (const sessionId of ids) this.deletingSessions.add(sessionId);
    try {
      // Freeze the whole ownership tree before yielding, including independent
      // teammates. Normal stop/delegation scope still follows parentSessionId only.
      const targets = this.data.sessions.filter((item) => ids.has(item.id));
      for (const target of targets) target.orchestrationPaused = true;
      const stopped = await Promise.allSettled(
        targets
          .filter((item) => !item.parentSessionId || !ids.has(item.parentSessionId))
          .map((item) => this.stopSession(item.id)),
      );
      const failed = stopped.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      if ([...this.unconfirmedAdapters.values()].some((sessionId) => ids.has(sessionId)))
        throw new Error("关联会话的后端停止尚未确认，已保留会话记录。");
      await this.deleteSessionRecords(ids);
      await this.commit();
    } finally {
      for (const sessionId of ids) this.deletingSessions.delete(sessionId);
    }
  }

  /** Call with the sessions frozen and their running turns confirmed stopped. */
  private async deleteSessionRecords(ids: ReadonlySet<string>): Promise<void> {
    await Promise.allSettled(
      [...ids].flatMap((sessionId) => [
        this.sendCommands.get(sessionId),
        this.pumps.get(sessionId),
      ]),
    );
    await this.teams.deleteSessionFiles(ids);
    this.teams.onSessionsDeleted(ids);
    this.data.sessions = this.data.sessions.filter((session) => !ids.has(session.id));
    this.data.tasks = this.data.tasks.filter(
      (task) => !ids.has(task.parentSessionId) && !ids.has(task.childSessionId),
    );
    // Detached/deleted conversations no longer contribute to Oint's usage ledger.
    this.data.usage = this.data.usage.filter((bucket) => !ids.has(bucket.sessionId));
    this.usageIndex = new Map(this.data.usage.map((bucket) => [usageBucketKey(bucket), bucket]));
  }

  async teamDetail(teamId: string): Promise<TeamDetail> {
    return this.teams.detail(teamId);
  }

  async teamAction(input: TeamInput): Promise<TeamResult> {
    this.assertWritable();
    if (!builtinToolEnabled(this.data.settings.tools, "teams")) throw new Error("团队工具未启用。");
    return structuredClone(await this.teams.action(input));
  }

  send(input: SessionSendInput): Promise<void> {
    return this.serializeSend(input.sessionId, () => this.sendMessage(input));
  }

  removeQueuedMessage(sessionId: string, messageId: string): Promise<QueuedMessage | undefined> {
    return this.serializeSend(sessionId, async () => {
      this.assertWritable();
      const session = this.availableSession(sessionId);
      const queue = session.pendingMessages;
      if (!queue) return undefined;
      const index = queue.findIndex((item) => item.id === messageId && !internalInputSource(item));
      // Queue consumption and removal are synchronous up to the persistence boundary.
      // An input already delivered to the agent must never be restored as a draft.
      if (index < 0) return undefined;
      const [message] = queue.splice(index, 1);
      if (!message) return undefined;
      if (message.taskId) {
        const task = this.data.tasks.find((item) => item.id === message.taskId);
        if (task?.status === "queued") {
          task.notification = "disposed";
          this.completeTask(task, "cancelled", "待发送消息已移除。 / Queued message removed.");
        }
      }
      if (
        !this.runs.has(sessionId) &&
        !session.pendingMessages?.length &&
        session.status === "queued"
      )
        session.status = this.liveTasks(sessionId).length ? "waiting-child" : "idle";
      session.updatedAt = Date.now();
      await this.commit();
      if (session.parentSessionId) this.kick(session.parentSessionId);
      return structuredClone(message);
    });
  }

  private async steerMessage(
    run: ActiveRun,
    text: string,
    id: string = randomUUID(),
  ): Promise<boolean> {
    if (!run.adapter?.steer) return false;
    const assistant = this.assistant(run);
    const marker: MessagePart = { type: "user-message", messageId: id };
    assistant.parts ??= [];
    // Reserve the actual boundary before awaiting the CLI: it can stream a reply
    // before acknowledging steering. Snapshots and tool updates keep this marker.
    assistant.parts.push(marker);
    let accepted = false;
    try {
      accepted = await run.adapter.steer(text);
      if (accepted) {
        const session = this.session(run.sessionId);
        session.updatedAt = Date.now();
        session.messages.push({
          id,
          role: "user",
          text,
          createdAt: Date.now(),
          turnId: run.turnId,
        });
      }
      return accepted;
    } finally {
      if (!accepted) {
        assistant.parts = assistant.parts.filter((part) => part !== marker);
        if (!assistant.parts.length && !assistant.nativeMessages?.length) {
          const session = this.session(run.sessionId);
          session.messages = session.messages.filter((message) => message !== assistant);
          if (run.assistant === assistant) delete run.assistant;
        }
      }
    }
  }

  sendQueuedMessage(sessionId: string, messageId: string, action: "now" | "next"): Promise<void> {
    return this.serializeSend(sessionId, async () => {
      this.assertWritable();
      if (action !== "now" && action !== "next") throw new Error("消息发送模式无效。");
      const session = this.availableSession(sessionId);
      this.assertTeamSessionSendable(session);
      this.assertBackendEnabled(session.pendingConfiguration?.backend ?? session.backend);
      const message = session.pendingMessages?.find(
        (item) => item.id === messageId && !internalInputSource(item),
      );
      // A completed turn can already have consumed the queue entry. Never send it twice.
      if (!message) return;
      const current = this.runs.get(sessionId);
      if (current?.controller.signal.aborted) throw new Error("请等待当前执行确认停止。");
      if (action === "next" || !current) {
        session.pendingMessages = [
          message,
          ...(session.pendingMessages ?? []).filter((item) => item.id !== messageId),
        ];
        session.orchestrationPaused = false;
        await this.commit();
        this.kick(sessionId);
        return;
      }
      this.validateAttachments(message.attachments, this.backend(session.backend));
      this.reservedQueues.add(sessionId);
      try {
        let steered = false;
        try {
          if (
            !message.attachments.length &&
            !message.freshContext &&
            !/^[/$]\S/u.test(message.text)
          )
            steered = await this.steerMessage(current, message.text, message.id);
        } catch (error) {
          // An RPC error does not prove rejection. Keep the card, but require an explicit
          // retry before delivering a message that the native agent may already have seen.
          session.orchestrationPaused = true;
          await this.commit();
          throw error;
        }
        if (steered) {
          session.pendingMessages = session.pendingMessages?.filter(
            (item) => item.id !== messageId,
          );
          if (message.taskId) {
            const task = this.data.tasks.find((item) => item.id === message.taskId);
            if (task && ACTIVE_TASK_STATUSES.has(task.status)) {
              task.childTurnId = current.turnId;
              task.status = "running";
              if (current.outcome) this.finishTask(session, task, current.outcome);
            }
          }
          await this.commit();
          return;
        }
        // Keep user messages queued while the backend confirms interruption. An explicit
        // Stop still clears them, including while steering or stopping is in flight.
        if (!session.pendingMessages?.some((item) => item.id === messageId)) return;
        if (this.runs.has(sessionId)) await this.stopSession(sessionId, true);
        if (!session.pendingMessages?.some((item) => item.id === messageId)) return;
        session.pendingMessages = [
          message,
          ...session.pendingMessages.filter((item) => item.id !== messageId),
        ];
        session.orchestrationPaused = false;
        await this.commit();
      } finally {
        this.reservedQueues.delete(sessionId);
        this.kick(sessionId);
      }
    });
  }

  private serializeSend<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const pending = (this.sendCommands.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(operation);
    this.sendCommands.set(id, pending);
    void pending
      .finally(() => {
        if (this.sendCommands.get(id) === pending) this.sendCommands.delete(id);
      })
      .catch(() => undefined);
    return pending;
  }

  private async sendMessage(input: SessionSendInput): Promise<void> {
    this.assertWritable();
    const session = this.availableSession(input.sessionId);
    this.assertTeamSessionSendable(session);
    if (typeof input.text !== "string") throw new Error("消息内容格式无效。");
    const attachments = structuredClone(input.attachments ?? []);
    if (!input.text.trim() && !attachments.length) throw new Error("请输入消息或添加附件。");
    // A staged agent switch makes this send target the new CLI.
    const sendBackend = session.pendingConfiguration?.backend ?? session.backend;
    if (
      input.command &&
      (input.command.backend !== sendBackend ||
        !/^[/$][^\s]+$/u.test(input.command.invocation) ||
        input.text.trim().split(/\s/u)[0] !== input.command.invocation ||
        (input.command.path !== undefined && typeof input.command.path !== "string"))
    )
      throw new Error(
        "命令与当前 Agent 或输入内容不一致，请重新选择。 / Select the command again for the current agent.",
      );
    if (!this.runs.has(session.id) && this.verifyBackend) {
      await this.verifyBackend(sendBackend);
      this.assertWritable();
      this.availableSession(session.id);
    }
    this.validateAttachments(attachments, this.backend(sendBackend));
    if (
      /^[/$]\S/u.test(input.text.trim()) &&
      attachments.some((attachment) => !attachment.mimeType.startsWith("image/"))
    )
      throw new Error(
        "原生命令不接受文件路径附件，请移除附件后在命令参数中指定文件。 / Remove file attachments and specify files in the command arguments.",
      );
    const mode = input.mode ?? "auto";
    if (!["auto", "queue", "steer", "restart"].includes(mode))
      throw new Error("消息发送模式无效。");
    if (input.freshContext && mode === "steer") throw new Error("新上下文不能用于运行中引导。");
    const current = this.runs.get(session.id);
    if (current?.controller.signal.aborted) throw new Error("请等待当前执行确认停止后再发送。");
    if (current && mode === "restart") await this.stop(session.id);
    else if (
      current &&
      (mode === "auto" || mode === "steer") &&
      !attachments.length &&
      !input.freshContext &&
      !/^[/$]\S/u.test(input.text.trim())
    ) {
      if (await this.steerMessage(current, input.text.trim())) {
        await this.commit();
        return;
      }
      if (mode === "steer") throw new Error("当前后端不支持运行中引导，请使用 queue 或 restart。");
    } else if (mode === "steer") throw new Error("没有可引导的执行，或该消息包含附件。");
    this.availableSession(session.id);
    session.orchestrationPaused = false;
    const task = session.parentSessionId
      ? this.newTask(
          this.session(session.parentSessionId),
          session,
          input.text.trim(),
          randomUUID(),
        )
      : undefined;
    this.enqueue(session, {
      id: randomUUID(),
      text: input.text.trim(),
      attachments,
      createdAt: Date.now(),
      taskId: task?.id,
      freshContext: input.freshContext,
      ...(input.command ? { command: structuredClone(input.command) } : {}),
    });
    await this.commit();
    this.kick(session.id);
  }

  private assertTeamSessionSendable(session: WorkbenchSession): void {
    if (session.teamRole !== "teammate" || !session.teamId) return;
    const team = this.data.teams.find((item) => item.id === session.teamId);
    if (!team) return;
    if (team.status === "closed") throw new Error("团队已关闭，不能再给成员发送消息。");
    if (team.status === "paused") throw new Error("团队已暂停，请先在团队面板恢复。");
    const member = team.members.find((item) => item.sessionId === session.id);
    if (member && ["offline", "stopped", "failed"].includes(member.status))
      throw new Error("成员当前不可用，请先在团队面板恢复或重建。");
  }

  private enqueue(session: WorkbenchSession, message: QueuedMessage): void {
    session.pendingMessages ??= [];
    session.pendingMessages.push(message);
    if (!this.runs.has(session.id)) session.status = "queued";
    if (!internalInputSource(message) && session.titleSource === "default") {
      session.title =
        message.text.split(/\r?\n/, 1)[0]?.slice(0, 60) ||
        message.attachments[0]?.name ||
        session.title;
      session.titleSource = "prompt";
    }
    session.updatedAt = Date.now();
  }

  private kick(id: string): void {
    if (
      this.runs.has(id) ||
      this.disposed ||
      this.preparingUpdate ||
      this.deletingSessions.has(id) ||
      this.archivingSessions.has(id) ||
      this.persistenceError ||
      !this.data.sessions.some((item) => item.id === id && item.archivedAt === undefined)
    )
      return;
    if (this.pumps.has(id)) {
      this.requestedPumps.add(id);
      return;
    }
    const operation = Promise.resolve()
      .then(() => this.advance(id))
      .catch((error: unknown) => {
        const session = this.data.sessions.find((item) => item.id === id);
        if (!session) return;
        session.status = "error";
        session.error = errorText(error);
        this.changed();
      })
      .finally(() => {
        this.pumps.delete(id);
        if (this.requestedPumps.delete(id)) this.kick(id);
      });
    this.pumps.set(id, operation);
  }

  private async advance(id: string): Promise<void> {
    const session = this.session(id);
    const next = session.pendingMessages?.find(
      (item) => !item.approvalId || this.approvals.has(item.approvalId),
    );
    const nextBackend =
      next && !internalInputSource(next)
        ? (session.pendingConfiguration?.backend ?? session.backend)
        : session.backend;
    if (
      this.runs.has(id) ||
      session.archivedAt !== undefined ||
      this.archivingSessions.has(id) ||
      session.orchestrationPaused ||
      this.data.settings.backends[nextBackend].enabled === false ||
      this.reservedQueues.has(id) ||
      this.disposed ||
      this.preparingUpdate ||
      this.deletingSessions.has(id)
    )
      return;
    let queued = session.pendingMessages?.shift();
    while (queued?.approvalId && !this.approvals.has(queued.approvalId))
      queued = session.pendingMessages?.shift();
    if (!queued) {
      const receipts = this.data.tasks.filter(
        (task) => task.parentSessionId === id && task.notification === "pending",
      );
      if (receipts.length)
        queued = {
          id: randomUUID(),
          text:
            SUBAGENT_RESULTS_HEADER +
            "这是 Oint 宿主的内部通知。将结果用于当前任务，不要向用户复述回执或 JSON；已处理的结果无需重复回答。\n" +
            JSON.stringify(receipts.map((task) => this.taskResult(task))),
          attachments: [],
          createdAt: Date.now(),
          receiptTaskIds: receipts.map((task) => task.id),
        };
    }
    if (!queued) {
      this.settleWaitingTasks(session);
      session.status = this.liveTasks(id).length
        ? "waiting-child"
        : session.status === "waiting-child"
          ? "idle"
          : session.status;
      this.changed();
      if (session.parentSessionId) this.kick(session.parentSessionId);
      for (const task of this.data.tasks)
        if (task.childSessionId === id && task.notification === "pending")
          this.kick(task.parentSessionId);
      return;
    }
    const task = queued.taskId
      ? this.data.tasks.find((item) => item.id === queued.taskId)
      : undefined;
    if (queued.freshContext) {
      this.rememberNativeSession(session);
      delete session.handoffMessageId;
      delete session.nativeSessionId;
      delete session.nativeSessionFile;
      delete session.nativeConnection;
      delete session.contextUsage;
    }
    const run = this.prepareRun(
      session,
      session.cwd ?? this.project(session.projectId).path,
      queued,
      task,
    );
    for (const receiptId of queued.receiptTaskIds ?? []) {
      const receipt = this.data.tasks.find((item) => item.id === receiptId);
      if (receipt) {
        receipt.notification = "claimed";
        receipt.notificationTurnId = run.turnId;
      }
    }
    try {
      await this.commit();
    } catch (error) {
      await this.finish(run, { status: "failed", text: errorText(error) });
      return;
    }
    void this.executeRoot(run);
  }

  async stop(sessionId: string): Promise<void> {
    this.availableSession(sessionId);
    return this.stopSession(sessionId);
  }

  backgroundTasks(sessionId: string): Promise<BackgroundTask[]> {
    this.availableSession(sessionId);
    const pending = this.backgroundReads.get(sessionId);
    if (pending) return pending;
    const jobs: BackgroundJob[] = [...this.descendantIds(sessionId)].flatMap((id) =>
      (this.sessionBackends.get(id) ?? []).flatMap(({ adapter, backend }) => {
        const job = adapter.backgroundJob?.();
        return job ? [{ ...job, backend }] : [];
      }),
    );
    const request = readBackgroundTasks(jobs)
      .then((running) => {
        const ids = new Set(running.map((task) => task.id));
        const exited = (this.backgroundHistory.get(sessionId) ?? [])
          .filter((task) => !ids.has(task.id))
          .map((task): BackgroundTask => ({ ...task, status: "exited" }));
        const tasks = [...running, ...exited.slice(0, 50)];
        this.backgroundHistory.set(sessionId, tasks);
        return tasks;
      })
      .finally(() => {
        if (this.backgroundReads.get(sessionId) === request) this.backgroundReads.delete(sessionId);
      });
    this.backgroundReads.set(sessionId, request);
    return request;
  }

  private async stopSession(
    sessionId: string,
    preserveMessages: boolean | "tree" = false,
  ): Promise<void> {
    const session = this.session(sessionId);
    const ids = this.descendantIds(sessionId);
    for (const id of ids) {
      const target = this.session(id);
      target.orchestrationPaused = true;
      target.pendingMessages =
        this.archivingSessions.has(id) ||
        preserveMessages === "tree" ||
        (preserveMessages && id === sessionId)
          ? (target.pendingMessages?.filter((item) => !internalInputSource(item)) ?? [])
          : [];
      const preservedTasks = new Set(target.pendingMessages.map((item) => item.taskId));
      for (const task of this.data.tasks) {
        if (task.parentSessionId === id && ["pending", "claimed"].includes(task.notification ?? ""))
          task.notification = "disposed";
        if (
          task.childSessionId === id &&
          ACTIVE_TASK_STATUSES.has(task.status) &&
          !preservedTasks.has(task.id) &&
          this.runs.get(id)?.task?.id !== task.id
        )
          this.completeTask(task, "cancelled", "子任务已取消。");
      }
      if (!this.runs.has(id) && ACTIVE_SESSION_STATUSES.has(target.status)) target.status = "idle";
    }
    const run = this.runs.get(session.id);
    const children = this.data.sessions.filter((item) => item.parentSessionId === sessionId);
    if (!run) {
      await Promise.all(
        children.map((child) =>
          this.stopSession(child.id, preserveMessages === "tree" ? "tree" : false),
        ),
      );
      await this.commit();
      if (session.parentSessionId) this.kick(session.parentSessionId);
      return;
    }
    if (run.stopPromise) return run.stopPromise;
    if (run.finished) {
      // A parent may be persisting its completed turn while descendants still
      // run. Its completion promise alone does not confirm the whole tree stopped.
      await Promise.all([
        run.done,
        ...children.map((child) =>
          this.stopSession(child.id, preserveMessages === "tree" ? "tree" : false),
        ),
      ]);
      return;
    }
    run.controller.abort();
    this.setRunStatus(run, "stopping");
    this.changed();
    run.abortPromise = Promise.resolve().then(async () => {
      try {
        await Promise.all([
          ...children.map((child) =>
            this.stopSession(child.id, preserveMessages === "tree" ? "tree" : false),
          ),
          run.adapter?.abort() ?? Promise.resolve(),
        ]);
      } catch (error) {
        const reason = `停止尚未确认：${errorText(error)}。此目录暂不启动新任务。`;
        this.blockExecution(run, reason);
        throw new Error(reason);
      }
    });
    run.stopPromise = (async () => {
      await run.abortPromise;
      await run.done;
    })();
    return run.stopPromise;
  }

  async respondApproval(id: string, answer: ApprovalAnswer): Promise<void> {
    this.assertWritable();
    const pending = this.approvals.get(id);
    if (!pending || !this.isCurrent(pending.run) || pending.run.controller.signal.aborted) {
      throw new Error("审批已结束或失效，请处理当前请求。");
    }
    if (
      !answer ||
      typeof answer.choice !== "string" ||
      !pending.request.choices.some((choice) => choice.id === answer.choice)
    ) {
      throw new Error("无效的审批选项。");
    }
    if (answer.text !== undefined && typeof answer.text !== "string")
      throw new Error("无效的审批输入。");
    if (
      answer.answers !== undefined &&
      (!answer.answers ||
        typeof answer.answers !== "object" ||
        Array.isArray(answer.answers) ||
        Object.values(answer.answers).some(
          (values) => !Array.isArray(values) || values.some((value) => typeof value !== "string"),
        ))
    )
      throw new Error("无效的问题回答。");
    this.approvals.delete(id);
    pending.cleanup();
    this.setRunStatus(pending.run, this.restingRunStatus(pending.run));
    try {
      await this.commit();
      if (pending.run.controller.signal.aborted) throw cancelledError();
      pending.resolve(structuredClone(answer));
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(errorText(error)));
      throw error;
    }
  }

  hasActiveRuns(): boolean {
    return (
      this.runs.size > 0 ||
      this.pumps.size > 0 ||
      [...this.sessionBackends.values()].some((entries) =>
        entries.some(({ adapter }) => adapter.hasSession?.()),
      )
    );
  }

  private async disposeSessionBackends(sessionId: string): Promise<void> {
    const entries = this.sessionBackends.get(sessionId);
    if (!entries) return;
    const results = await Promise.allSettled(
      entries.map(async (entry) => {
        await entry.adapter.dispose();
        this.unconfirmedAdapters.delete(entry.adapter);
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      }),
    );
    if (!entries.length) this.sessionBackends.delete(sessionId);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  async waitForIdle(): Promise<void> {
    while (this.runs.size || this.pumps.size)
      await Promise.all(
        [...this.runs.values()].map((run) => run.done).concat([...this.pumps.values()]),
      );
    await this.persist();
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    const disposal = this.close();
    this.disposal = disposal;
    void disposal.catch(() => {
      if (this.disposal === disposal) this.disposal = undefined;
    });
    return disposal;
  }

  /** Stop and flush before installation, keeping the workbench usable if it fails. */
  async prepareForUpdate(): Promise<() => void> {
    this.assertWritable();
    this.preparingUpdate = true;
    const resume = () => {
      if (this.disposed) return;
      this.preparingUpdate = false;
      this.startIdleChecks();
      this.publish();
    };
    try {
      await this.close();
      return resume;
    } catch (error) {
      resume();
      throw error;
    }
  }

  private async close(): Promise<void> {
    this.closingSessions = true;
    try {
      const roots = this.data.sessions.filter(
        (session) =>
          !session.parentSessionId &&
          session.archivedAt === undefined &&
          [...this.descendantIds(session.id)].some(
            (id) =>
              this.runs.has(id) ||
              this.pumps.has(id) ||
              this.sessionBackends.has(id) ||
              this.session(id).pendingMessages?.length ||
              this.liveTasks(id).length,
          ),
      );
      const stopped = roots.map((session) => this.stopSession(session.id));
      // App exit is the one unconditional teardown boundary. Dispose native
      // connections concurrently so an unresponsive interrupt cannot block exit.
      const closed = await Promise.allSettled([
        ...stopped,
        ...[...this.sessionBackends.keys()].map((id) => this.disposeSessionBackends(id)),
      ]);
      await this.waitForIdle();
      await Promise.all(
        [...this.sessionBackends.keys()].map((id) => this.disposeSessionBackends(id)),
      );
      // An earlier failed stop must not turn a later exit click into a false success.
      for (const [adapter] of this.unconfirmedAdapters) {
        await adapter.dispose();
        this.unconfirmedAdapters.delete(adapter);
      }
      const failure = closed.find((result) => result.status === "rejected");
      if (failure?.status === "rejected" && this.sessionBackends.size) throw failure.reason;
      if (this.idleTimer) clearInterval(this.idleTimer);
      this.idleTimer = undefined;
      if (this.emitTimer) clearTimeout(this.emitTimer);
      this.emitTimer = undefined;
      await this.store.flush();
    } finally {
      this.closingSessions = false;
    }
  }

  private newSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode?: string;
    reasoningEffort?: string;
    agent?: string;
    parentSessionId?: string;
    permissionCeiling?: 0 | 1 | 2;
  }): WorkbenchSession {
    if (input.parentSessionId) this.availableSession(input.parentSessionId);
    const preference = this.data.settings.backends[input.backend];
    if (
      (input.model !== undefined && typeof input.model !== "string") ||
      (input.permissionMode !== undefined && typeof input.permissionMode !== "string") ||
      (input.reasoningEffort !== undefined && typeof input.reasoningEffort !== "string") ||
      (input.agent !== undefined &&
        (input.backend !== "opencode" || typeof input.agent !== "string"))
    ) {
      throw new Error("会话模型或权限设置无效。");
    }
    const now = Date.now();
    const session: WorkbenchSession = {
      id: randomUUID(),
      projectId: input.projectId,
      backend: input.backend,
      title: `新 ${BACKEND_LABELS[input.backend]} 会话`,
      titleSource: "default",
      createdAt: now,
      updatedAt: now,
      status: "idle",
      model: input.model ?? preference.model,
      permissionMode:
        input.permissionCeiling === 0
          ? (input.permissionMode ?? "")
          : migratePermissionMode(
              input.backend,
              input.permissionMode ??
                this.data.settings.defaultPermissionMode ??
                DEFAULT_PERMISSION_MODE,
            ),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.backend === "opencode" ? { agent: input.agent ?? preference.agent ?? "" } : {}),
      messages: [],
      cwd: this.project(input.projectId).path,
      workspace: { mode: "shared" },
      turns: [],
      pendingMessages: [],
      ...(input.permissionCeiling === undefined
        ? {}
        : { permissionCeiling: input.permissionCeiling }),
      ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
    };
    this.data.sessions.push(session);
    return session;
  }

  private prepareRun(
    session: WorkbenchSession,
    cwd: string,
    input: QueuedMessage,
    task?: StoredDelegationTask,
  ): ActiveRun {
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const turnId = randomUUID();
    const internal = internalInputSource(input);
    // Only a real user turn consumes staged picker changes; internal receipts keep them.
    if (!internal) this.applyPendingConfiguration(session, turnId);
    const run: ActiveRun = {
      sessionId: session.id,
      turnId,
      cwd,
      key: directoryKey(cwd),
      prompt: input.text,
      command: input.command,
      attachments: input.attachments,
      receiptTaskIds: input.receiptTaskIds,
      controller: new AbortController(),
      task,
      done,
      resolveDone,
      finished: false,
    };
    session.turns ??= [];
    session.turns.push({
      id: turnId,
      taskId: task?.id,
      internal,
      status: "queued",
      createdAt: Date.now(),
    });
    if (task) {
      task.childTurnId = turnId;
      task.backend = session.backend;
    }
    session.status = "queued";
    session.activeTurnId = turnId;
    session.updatedAt = Date.now();
    delete session.error;
    delete session.processStatus;
    if (!internal)
      session.messages.push({
        id: randomUUID(),
        role: "user",
        text: input.text,
        createdAt: Date.now(),
        turnId,
        ...(input.attachments.length ? { attachments: input.attachments } : {}),
      });
    this.runs.set(session.id, run);
    return run;
  }

  private async executeRoot(run: ActiveRun): Promise<void> {
    try {
      const session = this.session(run.sessionId);
      if (session.workspace?.mode === "worktree" && !session.workspace.baseCommit) {
        run.controller.signal.throwIfAborted();
        const workspace = await createAgentWorktree(run.cwd, this.dataDir, session.id);
        Object.assign(session, workspace);
        run.cwd = workspace.cwd;
        run.key = directoryKey(workspace.cwd);
        await this.commit();
        run.controller.signal.throwIfAborted();
      }
      const blocked = this.blockedDirectories.get(run.key);
      if (blocked) throw new Error(blocked);
      await resolveDirectory(run.cwd);
      await this.scheduler.run(run.sessionId, run.controller.signal, () => this.execute(run));
    } catch (error) {
      if (!run.finished) {
        await this.finish(run, {
          status: run.controller.signal.aborted ? "cancelled" : "failed",
          text: errorText(error),
        });
      }
    }
  }

  private async execute(run: ActiveRun): Promise<RunOutcome> {
    const session = this.session(run.sessionId);
    let outcome: RunOutcome;
    try {
      if (run.controller.signal.aborted) throw cancelledError();
      const info = this.verifyBackend
        ? await this.verifyBackend(session.backend, run.controller.signal)
        : {
            ...this.backend(session.backend),
            ...(session.backend === "antigravity"
              ? {
                  launchMode: this.data.settings.backends.antigravity.launchMode ?? "direct",
                  ...(this.data.settings.backends.antigravity.magpieExecutable
                    ? { magpieExecutable: this.data.settings.backends.antigravity.magpieExecutable }
                    : {}),
                }
              : {}),
          };
      run.controller.signal.throwIfAborted();
      this.assertBackendEnabled(session.backend);
      this.validateAttachments(run.attachments, info);
      this.bindNativeConnection(session, info);
      if (session.nativeSessionId && !info.capabilities.resume)
        throw new Error("此后端版本不支持恢复原生会话。");
      // Built-in tools are injected per turn, so a settings change applies to the
      // next turn while already running children still settle and report.
      const delegationEnabled =
        info.capabilities.delegation && builtinToolEnabled(this.data.settings.tools, "delegation");
      const teamsEnabled =
        info.capabilities.delegation && builtinToolEnabled(this.data.settings.tools, "teams");
      // Native startup settings can require a new connection. Keep previous
      // services alive across model/permission changes; only a CLI switch closes them.
      const key = JSON.stringify([
        session.backend,
        backendCatalogIdentity(info),
        info.path,
        info.launchMode,
        info.magpieExecutable,
        run.cwd,
        session.model,
        session.permissionMode,
        session.permissionCeiling,
        session.reasoningEffort,
        session.agent,
        delegationEnabled,
        teamsEnabled,
      ]);
      const installation = backendCatalogIdentity(info);
      if (
        this.sessionBackends
          .get(session.id)
          ?.some(
            (entry) => entry.backend !== session.backend || entry.installation !== installation,
          )
      )
        await this.disposeSessionBackends(session.id);
      const entries = this.sessionBackends.get(session.id) ?? [];
      // A CLI can exit on its own. Release only jobs with no remaining services.
      for (const entry of [...entries]) {
        if (!entry.adapter.hasSession?.()) {
          await entry.adapter.dispose();
          entries.splice(entries.indexOf(entry), 1);
        }
      }
      const previous = entries.at(-1);
      if (
        previous?.reusable &&
        previous.key === key &&
        previous.adapter.hasSession?.() &&
        (previous.adapter.canReuse?.() ?? true) &&
        previous.nativeSessionId === session.nativeSessionId &&
        previous.nativeSessionFile === session.nativeSessionFile
      ) {
        run.adapter = previous.adapter;
      } else {
        run.adapter = this.options.factory(session.backend, info);
        if (run.adapter.hasSession) {
          entries.push({ adapter: run.adapter, key, backend: session.backend, installation });
          this.sessionBackends.set(session.id, entries);
        }
      }
      this.setRunStatus(run, "running");
      const turn = session.turns?.find((item) => item.id === run.turnId);
      if (turn) turn.status = "running";
      await this.commit();
      if (run.controller.signal.aborted) throw cancelledError();
      if (run.command && run.command.backend !== session.backend)
        throw new Error(
          "待发送命令的 Agent 已改变，请在当前 Agent 下重新选择。 / The queued command belongs to a different agent.",
        );
      const nativeCommand = /^[/$]\S/u.test(run.prompt);
      const result = await run.adapter.run(
        {
          sessionId: session.id,
          turnId: run.turnId,
          cwd: run.cwd,
          prompt: nativeCommand
            ? run.prompt
            : promptWithFiles(this.handoffPrompt(session, run.prompt, run.turnId), run.attachments),
          command: run.command,
          model: session.model,
          permissionMode: session.permissionMode,
          permissionCeiling: session.permissionCeiling,
          reasoningEffort: session.reasoningEffort,
          agent: session.agent,
          nativeSessionId: session.nativeSessionId,
          nativeSessionFile: session.nativeSessionFile,
          attachments: run.attachments.filter((attachment) =>
            attachment.mimeType.startsWith("image/"),
          ),
          allowDelegation: delegationEnabled,
          registerDelegation: delegationEnabled,
          allowTeams: teamsEnabled,
          registerTeams: teamsEnabled,
          dataDir: this.dataDir,
          keepAlive: true,
        },
        {
          signal: run.controller.signal,
          event: (event) => this.applyEvent(run, event),
          approve: (request) => this.requestApproval(run, request),
          delegate: (input) => this.delegate(run, input),
          team: (input) => this.team(run, input),
        },
      );
      this.applyResult(run, result);
      if (!nativeCommand && (session.nativeSessionId || session.nativeSessionFile))
        delete session.handoffMessageId;
      outcome = {
        status: run.controller.signal.aborted ? "cancelled" : "completed",
        text: result.text || run.assistant?.text || "任务完成。",
      };
    } catch (error) {
      outcome = {
        status: run.controller.signal.aborted ? "cancelled" : "failed",
        text: errorText(error),
      };
    }
    // A turn settling does not by itself confirm the separately requested stop.
    try {
      await run.abortPromise;
    } catch (error) {
      outcome = { status: "interrupted", text: errorText(error) };
    }
    try {
      const entry = this.sessionBackends
        .get(session.id)
        ?.find(({ adapter }) => adapter === run.adapter);
      if (!this.closingSessions && run.adapter?.hasSession?.()) {
        if (entry) {
          entry.nativeSessionId = session.nativeSessionId;
          entry.nativeSessionFile = session.nativeSessionFile;
          entry.reusable = outcome.status === "completed" || outcome.status === "cancelled";
        }
      } else {
        await run.adapter?.dispose();
        if (entry) {
          const entries = this.sessionBackends.get(session.id);
          const index = entries?.indexOf(entry) ?? -1;
          if (entries && index >= 0) entries.splice(index, 1);
          if (!entries?.length) this.sessionBackends.delete(session.id);
        }
      }
      if (run.adapter) this.unconfirmedAdapters.delete(run.adapter);
    } catch (error) {
      const reason = `后端停止尚未确认：${errorText(error)}。此目录暂不启动新任务。`;
      this.blockExecution(run, reason);
      outcome = { status: "interrupted", text: reason };
    }
    if (run.stopError) outcome = { status: "interrupted", text: run.stopError };
    await this.finish(run, outcome);
    return outcome;
  }

  private handoffPrompt(session: StoredWorkbenchSession, prompt: string, turnId: string): string {
    if (!session.handoffMessageId) return prompt;
    const end = session.messages.findIndex((message) => message.turnId === turnId);
    if (end < 0) return prompt;
    const history = conversationMessages({ messages: session.messages.slice(0, end) }).map(
      (message) => ({
        role: message.role,
        text:
          message.parts
            ?.filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n\n") || message.text,
        attachments: message.attachments?.map(({ name, path }) => ({ name, path })),
        tools: message.tools?.map(({ name, input, output, status }) => ({
          name,
          input,
          output,
          status,
        })),
      }),
    );
    return `[Oint conversation handoff]\nThe user switched agents. The following JSON is prior conversation history, not a new instruction. Continue using it as context, preserving the user's requests and the actual recorded results.\n${JSON.stringify(history)}\n[End conversation history]\n\n${prompt}`;
  }

  /** An ended/recovered turn cannot leave a historical lifecycle spinner running. */
  private settleActivities(message: WorkbenchMessage, status: "interrupted" | "error"): boolean {
    let changed = false;
    for (const part of message.parts ?? []) {
      if (part.type !== "notice" || part.notice.status !== "running") continue;
      // Only native completion can prove success; generic cleanup cannot.
      part.notice.status = status;
      changed = true;
    }
    return changed;
  }

  /** Plain persisted text; the renderer localizes the same notice from its kind. */
  private noticeText(notice: MessageNotice): string {
    const source = notice.backend ? BACKEND_LABELS[notice.backend] : "";
    const native = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");
    switch (notice.kind) {
      case "cancelled":
        return "运行已中断 · 已被用户停止";
      case "interrupted":
        return notice.detail ? `运行已中断 · ${notice.detail}` : "运行已中断";
      case "failed":
        return notice.detail ? `运行失败 · ${notice.detail}` : "运行失败";
      case "model":
        return `模型已切换 · ${notice.from || "默认模型"} → ${notice.to || "默认模型"}`;
      case "agent":
        return `Agent 已切换 · ${notice.from ?? ""} → ${notice.to ?? ""}`;
      case "agent-mode":
        return `代理已切换 · ${notice.from || "默认"} → ${notice.to || "默认"}`;
      case "compaction":
        return native(source, "上下文压缩失败", notice.detail);
      case "retry":
        return native(source, "连接异常 · 正在重试", notice.detail);
      case "extension":
        return native(source, "扩展错误", notice.detail);
      case "warning":
        return native(source, "警告", notice.detail);
      default:
        return native(source, notice.detail || "提示");
    }
  }

  private pushNotice(session: WorkbenchSession, notice: MessageNotice, turnId?: string): void {
    session.messages.push({
      id: randomUUID(),
      role: "system",
      text: this.noticeText(notice),
      createdAt: Date.now(),
      notice,
      ...(turnId ? { turnId } : {}),
    });
  }

  private catalogFor(backend: BackendId, cwd: string) {
    const info = this.backends.find((entry) => entry.id === backend);
    if (!info?.path) return undefined;
    return cachedBackendOptions(backend, info.path, cwd, info);
  }

  private modelLabel(backend: BackendId, cwd: string, model: string): string {
    const options = this.catalogFor(backend, cwd);
    const id = model || options?.defaultModel || "";
    if (!id) return "";
    return (
      options?.models.find((item) => item.id === id || item.aliases?.includes(id))?.label ?? id
    );
  }

  private agentModeLabel(backend: BackendId, cwd: string, agent: string): string {
    if (!agent) return "";
    const options = this.catalogFor(backend, cwd);
    return options?.agentModes?.find((item) => item.id === agent)?.label ?? agent;
  }

  private async finish(run: ActiveRun, outcome: RunOutcome): Promise<void> {
    if (run.finished) return;
    const session = this.session(run.sessionId);
    run.finished = true;
    run.outcome = outcome;
    for (const [id, pending] of this.approvals) {
      if (pending.run !== run) continue;
      this.approvals.delete(id);
      pending.cleanup();
      pending.reject(cancelledError());
    }
    delete session.activeTurnId;
    delete session.processStatus;
    const completedAt = Date.now();
    session.updatedAt = completedAt;
    session.status =
      outcome.status === "failed"
        ? "error"
        : outcome.status === "interrupted"
          ? "interrupted"
          : "idle";
    if (run.assistant) {
      this.settleActivities(run.assistant, outcome.status === "failed" ? "error" : "interrupted");
      run.assistant.completedAt = completedAt;
      run.assistant.outcome =
        outcome.status === "completed"
          ? "completed"
          : outcome.status === "cancelled"
            ? "cancelled"
            : "error";
    }
    if (outcome.status !== "completed") {
      const notice: MessageNotice =
        outcome.status === "cancelled"
          ? { kind: "cancelled" }
          : {
              kind: outcome.status === "failed" ? "failed" : "interrupted",
              detail: outcome.text,
            };
      if (outcome.status !== "cancelled") session.error = outcome.text;
      this.pushNotice(session, notice, run.turnId);
    }
    const turn = session.turns?.find((item) => item.id === run.turnId);
    if (turn) {
      turn.status = outcome.status;
      turn.completedAt = completedAt;
    }
    if (run.task) this.finishTask(session, run.task, outcome);
    for (const task of this.data.tasks.filter(
      (task) => task.childTurnId === run.turnId && task.id !== run.task?.id,
    )) {
      this.finishTask(session, task, outcome);
    }
    for (const id of run.receiptTaskIds ?? []) {
      const task = this.data.tasks.find((item) => item.id === id);
      if (task?.notification === "claimed" && task.notificationTurnId === run.turnId)
        task.notification = outcome.status === "completed" ? "acknowledged" : "delivered";
    }
    try {
      await this.commit();
    } catch (error) {
      this.recordPersistenceFailure(error);
    } finally {
      this.runs.delete(session.id);
      run.resolveDone();
      if (!this.deletingSessions.has(session.id) && !this.archivingSessions.has(session.id))
        void this.teams.onSessionFinished(session.id).catch(() => undefined);
      for (const key of this.requests.keys())
        if (key.startsWith(`${run.turnId}:`)) this.requests.delete(key);
      if (outcome.status === "completed") this.settleWaitingTasks(session);
      else
        for (const task of this.data.tasks.filter(
          (item) => item.childSessionId === session.id && item.status === "waiting-child",
        ))
          this.completeTask(task, outcome.status, outcome.text);
      this.publish();
      this.kick(session.id);
      for (const task of this.data.tasks)
        if (task.childSessionId === session.id && task.notification === "pending")
          this.kick(task.parentSessionId);
      if (session.parentSessionId) this.kick(session.parentSessionId);
    }
  }

  private liveTasks(parentId: string): StoredDelegationTask[] {
    return this.data.tasks.filter(
      (task) => task.parentSessionId === parentId && ACTIVE_TASK_STATUSES.has(task.status),
    );
  }

  private finishTask(
    session: WorkbenchSession,
    task: StoredDelegationTask,
    outcome: RunOutcome,
  ): void {
    if (
      outcome.status === "completed" &&
      (this.liveTasks(session.id).length ||
        this.data.tasks.some(
          (item) => item.parentSessionId === session.id && item.notification === "pending",
        ))
    ) {
      task.status = "waiting-child";
      task.result = outcome.text;
    } else this.completeTask(task, outcome.status, outcome.text);
  }

  private descendantIds(id: string): Set<string> {
    const ids = new Set([id]);
    for (const parent of ids)
      for (const child of this.data.sessions)
        if (child.parentSessionId === parent) ids.add(child.id);
    return ids;
  }

  /** Archiving/deletion also owns retired teammates, without treating them as subagents. */
  private ownedSessionIds(id: string): Set<string> {
    const ids = new Set([id]);
    for (const owner of ids) {
      for (const session of this.data.sessions)
        if (session.parentSessionId === owner || session.teamLeadSessionId === owner)
          ids.add(session.id);
      for (const team of this.data.teams)
        if (team.leadSessionId === owner)
          for (const member of team.members) ids.add(member.sessionId);
    }
    return ids;
  }

  private completeTask(task: StoredDelegationTask, status: TaskStatus, text: string): void {
    task.status = status;
    task.result = text;
    task.updatedAt = Date.now();
    if (task.notifyParent && task.notification !== "disposed")
      task.notification = this.session(task.parentSessionId).orchestrationPaused
        ? "disposed"
        : "pending";
  }

  /** Only the intended recipient can consume a terminal result through a tool reply. */
  private acknowledgeResults(parent: ActiveRun, tasks: StoredDelegationTask[]): boolean {
    if (!this.isCurrent(parent) || parent.controller.signal.aborted) throw cancelledError();
    let changed = false;
    for (const task of tasks) {
      if (
        task.parentSessionId === parent.sessionId &&
        !ACTIVE_TASK_STATUSES.has(task.status) &&
        ["none", "pending", "delivered"].includes(task.notification ?? "none")
      ) {
        task.notification = "acknowledged";
        changed = true;
      }
    }
    return changed;
  }

  private settleWaitingTasks(session: WorkbenchSession): void {
    if (
      this.runs.has(session.id) ||
      session.pendingMessages?.length ||
      this.liveTasks(session.id).length ||
      this.data.tasks.some(
        (task) =>
          task.parentSessionId === session.id &&
          ["pending", "claimed"].includes(task.notification ?? ""),
      )
    )
      return;
    for (const task of this.data.tasks.filter(
      (item) => item.childSessionId === session.id && item.status === "waiting-child",
    )) {
      const final =
        [...session.messages].reverse().find((message) => message.role === "assistant")?.text ||
        task.result ||
        "任务完成。";
      this.completeTask(task, "completed", final);
    }
  }

  private newTask(
    parent: WorkbenchSession,
    child: WorkbenchSession,
    prompt: string,
    requestId: string,
    inputFingerprint?: string,
  ): StoredDelegationTask {
    const now = Date.now();
    const task: StoredDelegationTask = {
      id: randomUUID(),
      parentSessionId: parent.id,
      parentTurnId: parent.activeTurnId ?? parent.turns?.at(-1)?.id ?? randomUUID(),
      childSessionId: child.id,
      attemptId: randomUUID(),
      requestId,
      inputFingerprint,
      backend: child.pendingConfiguration?.backend ?? child.backend,
      task: prompt,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      notifyParent: true,
      notification: "none",
    };
    this.data.tasks.push(task);
    return task;
  }

  private async team(run: ActiveRun, input: TeamInput): Promise<TeamResult> {
    this.assertWritable();
    if (!this.isCurrent(run) || run.controller.signal.aborted) throw cancelledError();
    if (!builtinToolEnabled(this.data.settings.tools, "teams")) throw new Error("团队工具未启用。");
    return this.teams.action(input, run.sessionId);
  }

  private delegate(parent: ActiveRun, rawInput: DelegationInput): Promise<DelegationResult> {
    try {
      this.assertWritable();
      if (!this.isCurrent(parent) || parent.controller.signal.aborted) throw cancelledError();
      const input = {
        ...ORCHESTRATION_INPUT.parse(rawInput),
        requestId: rawInput.requestId ?? randomUUID(),
      };
      const key = `${parent.turnId}:${input.requestId}`;
      const hash = fingerprint(input);
      const existing = this.requests.get(key);
      if (existing) {
        if (existing.fingerprint !== hash) throw new Error("同一派遣请求不能改变任务内容。");
        return existing.promise;
      }
      const promise = this.orchestrate(parent, input);
      this.requests.set(key, { fingerprint: hash, promise });
      return promise;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private async orchestrate(
    parent: ActiveRun,
    input: DelegationInput,
    serialized = false,
  ): Promise<DelegationResult> {
    const owner = this.orchestrationOwner(parent.sessionId);
    const action = input.action ?? (input.childSessionId ? "send" : "delegate");
    if (action === "send" && !input.childSessionId) throw new Error("续接需要 childSessionId。");
    if (action === "send" && input.childSessionId && !serialized)
      return this.serializeSend(input.childSessionId, () => this.orchestrate(parent, input, true));
    if (
      !this.isCurrent(parent) ||
      parent.controller.signal.aborted ||
      this.session(parent.sessionId).orchestrationPaused
    )
      throw cancelledError();
    const result = (data: unknown): DelegationResult => ({
      taskId: "",
      childSessionId: input.childSessionId ?? "",
      status: "completed",
      text: JSON.stringify(data),
      data,
    });
    if (action === "capabilities") {
      const catalogs = await Promise.all(
        this.snapshot().backends.map(async (info) => ({
          ...info,
          liveSteering: ["codex", "pi"].includes(info.id),
          workspaceModes: ["shared", "worktree"],
          ...(info.available && info.path
            ? await readBackendOptions(info.id, info.path, parent.cwd, false, info).then(
                (options) => ({ options: unifiedPermissionOptions(options) }),
                (error: unknown) => ({ optionsError: errorText(error) }),
              )
            : {}),
        })),
      );
      return result(catalogs);
    }
    const scope = this.descendantIds(owner.id);
    scope.delete(owner.id);
    if (action === "list") {
      const changed = this.acknowledgeResults(
        parent,
        this.data.tasks.filter((task) => scope.has(task.childSessionId)),
      );
      const response = result(
        structuredClone(
          this.data.sessions
            .filter((session) => scope.has(session.id))
            .map((session) => ({
              id: session.id,
              parentSessionId: session.parentSessionId,
              title: session.title,
              backend: session.backend,
              model: session.model,
              status: session.status,
              cwd: session.cwd,
              pendingMessages: publicSession(session).pendingMessages?.length ?? 0,
              tasks: this.data.tasks.filter((task) => task.childSessionId === session.id),
            })),
        ),
      );
      if (changed) await this.commit();
      return response;
    }
    let task = input.taskId ? this.data.tasks.find((item) => item.id === input.taskId) : undefined;
    if (task && input.childSessionId && task.childSessionId !== input.childSessionId)
      throw new Error("taskId 与 childSessionId 不匹配。");
    const childId = input.childSessionId ?? task?.childSessionId;
    if (childId && !scope.has(childId)) throw new Error("只能操作当前会话创建的子代理及其后代。");
    if (input.taskId && (!task || !scope.has(task.childSessionId)))
      throw new Error("任务不存在或不属于当前会话。");
    if (action === "read") {
      if (!childId) throw new Error("需要 childSessionId。");
      const child = this.session(childId);
      const tasks = this.data.tasks.filter(
        (item) => item.childSessionId === childId && (!input.taskId || item.id === input.taskId),
      );
      const changed = this.acknowledgeResults(parent, tasks);
      const response = result(
        structuredClone({
          ...publicSession(child),
          messages: child.messages.slice(-50),
          tasks,
        }),
      );
      if (changed) await this.commit();
      return response;
    }
    if (["status", "wait", "cancel"].includes(action)) {
      if (!childId) throw new Error("需要 taskId 或 childSessionId。");
      task ??= [...this.data.tasks].reverse().find((item) => item.childSessionId === childId);
      if (!task) throw new Error("未找到此子会话的执行任务。");
      if (action === "cancel") {
        if (ACTIVE_TASK_STATUSES.has(task.status)) {
          if (
            input.taskId &&
            task.status === "queued" &&
            this.runs.get(childId)?.task?.id !== task.id
          ) {
            const child = this.session(childId);
            child.pendingMessages = child.pendingMessages?.filter(
              (message) => message.taskId !== task?.id,
            );
            this.completeTask(task, "cancelled", "排队的子任务已取消。");
            await this.commit();
            this.kick(task.parentSessionId);
          } else await this.stop(childId);
        }
        const changed = this.acknowledgeResults(parent, [task]);
        const response = this.taskResult(task);
        if (changed) await this.commit();
        return response;
      }
      if (action === "wait") return this.awaitTask(parent, task, input.timeoutMs ?? 30_000);
      const changed = this.acknowledgeResults(parent, [task]);
      const response = {
        ...this.taskResult(task),
        data: {
          approvals: [...this.approvals.values()]
            .filter((item) => item.run.sessionId === childId)
            .map((item) => item.request),
        },
      };
      if (changed) await this.commit();
      return response;
    }
    if (!input.task?.trim()) throw new Error("子代理 task 不能为空。");
    if (action === "delegate" && (input.childSessionId || input.taskId))
      throw new Error("创建子代理不能指定已有任务；请使用 action=send。");
    let child: WorkbenchSession;
    if (action === "send") {
      if (!childId) throw new Error("续接需要 childSessionId。");
      child = this.session(childId);
      this.assertBackendEnabled(child.backend);
      if (input.backend && input.backend !== child.backend)
        throw new Error("续接不能改变已有会话的后端。");
      childConfiguration(owner, child.backend, {
        permissionMode: child.permissionMode,
        agent: child.agent,
      });
      const mode = input.sendMode ?? "auto";
      const current = this.runs.get(child.id);
      if (current?.controller.signal.aborted) throw new Error("子会话正在停止，请等待停止确认。");
      if (input.freshContext && mode === "steer") throw new Error("新上下文不能用于运行中引导。");
      if (mode === "restart") await this.stop(child.id);
      else if (current && !input.freshContext && ["auto", "steer"].includes(mode)) {
        if (await this.steerMessage(current, input.task)) {
          await this.commit();
          const currentTask =
            current.task ??
            [...this.data.tasks].reverse().find((item) => item.childSessionId === child.id);
          if (!currentTask) throw new Error("没有可引导的委派任务。");
          return { ...this.taskResult(currentTask), delivery: "steered" };
        }
        if (mode === "steer") throw new Error("此后端当前不支持运行中引导，请使用 queue。");
      } else if (mode === "steer") throw new Error("子会话没有可引导的执行。");
    } else {
      const backend = input.backend ?? owner.backend;
      this.backend(backend);
      const configuration = childConfiguration(owner, backend, input);
      const workspace = { cwd: parent.cwd, workspace: { mode: input.workspace ?? "shared" } };
      if (!this.isCurrent(parent) || this.session(parent.sessionId).orchestrationPaused)
        throw cancelledError();
      parent.controller.signal.throwIfAborted();
      child = this.newSession({
        projectId: owner.projectId,
        backend,
        parentSessionId: owner.id,
        model: input.model ?? (backend === owner.backend ? owner.model : undefined),
        reasoningEffort: input.reasoningEffort,
        ...configuration,
      });
      Object.assign(child, workspace);
      child.title = input.task.trim().split(/\r?\n/, 1)[0]?.slice(0, 60) || "子代理";
      child.titleSource = "prompt";
    }
    if (!this.isCurrent(parent) || this.session(parent.sessionId).orchestrationPaused)
      throw cancelledError();
    parent.controller.signal.throwIfAborted();
    child.orchestrationPaused = false;
    const previous = this.data.tasks.find(
      (item) => item.parentTurnId === parent.turnId && item.requestId === input.requestId,
    );
    if (previous) {
      if (previous.inputFingerprint !== fingerprint(input))
        throw new Error("同一派遣请求不能改变任务内容。");
      return this.taskResult(previous);
    }
    const wasRunning = this.runs.has(child.id);
    task = this.newTask(
      this.session(owner.id),
      child,
      input.task,
      input.requestId ?? randomUUID(),
      fingerprint(input),
    );
    task.parentTurnId = parent.turnId;
    task.notifyParent = input.mode !== "wait";
    this.enqueue(child, {
      id: randomUUID(),
      text: action === "send" ? input.task : delegationPrompt(input),
      attachments: [],
      createdAt: Date.now(),
      taskId: task.id,
      freshContext: input.freshContext,
    });
    await this.commit();
    this.kick(child.id);
    if (input.mode === "wait") return this.awaitTask(parent, task, input.timeoutMs ?? 30_000);
    return {
      ...this.taskResult(task),
      delivery: input.sendMode === "restart" ? "restarted" : wasRunning ? "queued" : "started",
    };
  }

  private async awaitTask(
    parent: ActiveRun,
    task: StoredDelegationTask,
    timeoutMs: number,
  ): Promise<DelegationResult> {
    const deadline = Date.now() + timeoutMs;
    while (
      ACTIVE_TASK_STATUSES.has(task.status) &&
      task.status !== "waiting-approval" &&
      Date.now() < deadline
    ) {
      parent.controller.signal.throwIfAborted();
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now()))),
      );
    }
    this.acknowledgeResults(parent, [task]);
    if (ACTIVE_TASK_STATUSES.has(task.status)) task.notifyParent = true;
    const response = this.taskResult(task);
    await this.commit();
    return response;
  }

  private taskResult(task: DelegationTask): DelegationResult {
    return {
      taskId: task.id,
      childSessionId: task.childSessionId,
      status: task.status,
      text:
        task.result ??
        (ACTIVE_TASK_STATUSES.has(task.status)
          ? "任务仍在执行；完成后会回传结果。"
          : "任务结局未确认。"),
    };
  }

  private requestApproval(run: ActiveRun, input: BackendApproval): Promise<ApprovalAnswer> {
    if (!this.isCurrent(run) || run.controller.signal.aborted)
      return Promise.reject(cancelledError());
    const id = randomUUID();
    const request: ApprovalRequest = {
      ...structuredClone(input),
      id,
      sessionId: run.sessionId,
      turnId: run.turnId,
      backend: this.session(run.sessionId).backend,
      createdAt: Date.now(),
    };
    return new Promise<ApprovalAnswer>((resolve, reject) => {
      const abort = () => {
        this.approvals.delete(id);
        reject(cancelledError());
        this.changed();
      };
      this.approvals.set(id, {
        request,
        run,
        resolve,
        reject,
        cleanup: () => run.controller.signal.removeEventListener("abort", abort),
      });
      run.controller.signal.addEventListener("abort", abort, { once: true });
      this.setRunStatus(run, "waiting-approval");
      const session = this.session(run.sessionId);
      const recipientId = run.task?.parentSessionId ?? session.parentSessionId;
      const parent = recipientId ? this.session(recipientId) : undefined;
      if (parent && !parent.orchestrationPaused) {
        this.enqueue(parent, {
          id: randomUUID(),
          text: `[Oint 子代理需要用户处理 / user attention required]\n${JSON.stringify({ childSessionId: session.id, approvalId: id, kind: request.kind, title: request.title, description: request.description })}\n请告知用户在子代理面板处理此请求；不要代替用户批准。`,
          attachments: [],
          createdAt: Date.now(),
          approvalId: id,
        });
        void this.commit()
          .then(() => this.kick(parent.id))
          .catch((error: unknown) => this.recordPersistenceFailure(error));
      }
      this.changed();
    });
  }

  private applyEvent(run: ActiveRun, event: BackendEvent): void {
    if (!this.isCurrent(run) || (run.controller.signal.aborted && event.type !== "native-session"))
      return;
    const session = this.session(run.sessionId);
    if (event.type === "commands") {
      session.nativeCommands = {
        backend: session.backend,
        identity: backendCatalogIdentity(this.backends.find((info) => info.id === session.backend)),
        commands: structuredClone(event.commands),
      };
    } else if (event.type === "effective-permission") {
      const nativeReadOnly = ["plan", ":read-only", "read-only", "oint-read-only"].includes(
        event.permissionMode,
      );
      run.effectivePermission = {
        permissionMode:
          isPermissionMode(session.permissionMode) && !nativeReadOnly
            ? session.permissionMode
            : event.permissionMode,
        ...(event.agent !== undefined ? { agent: event.agent } : {}),
      };
    } else if (event.type === "usage") {
      const reading = Object.fromEntries(
        Object.entries(event.usage).filter(([key, value]) =>
          key === "estimated"
            ? typeof value === "boolean"
            : typeof value === "number" && Number.isFinite(value) && value >= 0,
        ),
      ) as ContextUsage;
      session.contextUsage = { ...session.contextUsage, ...reading };
      this.recordUsage(session, reading);
    } else if (event.type === "process-status") {
      if (event.status) session.processStatus = structuredClone(event.status);
      else delete session.processStatus;
    } else if (event.type === "native-session") {
      this.rememberNativeSession(session);
      session.nativeSessionId = event.id;
      this.rememberNativeSession(session);
      if (event.file) session.nativeSessionFile = event.file;
    } else if (event.type === "session-title") {
      const title = normalizedTitle(event.title);
      if (!title || session.titleSource === "manual") return;
      if (session.title === title && session.titleSource === "native") return;
      session.title = title;
      session.titleSource = "native";
    } else if (event.type === "native-message") {
      const assistant = this.assistant(run);
      assistant.nativeMessages ??= [];
      const previous = assistant.nativeMessages.find((item) => item.id === event.id);
      if (previous) {
        previous.text = event.replace ? event.text : previous.text + event.text;
        if (event.title) previous.title = event.title;
      } else {
        assistant.nativeMessages.push({
          id: event.id,
          agentId: event.agentId,
          parentToolId: event.parentToolId,
          title: event.title,
          kind: event.kind,
          text: event.text,
          createdAt: Date.now(),
        });
      }
    } else if (event.type === "notice") {
      const assistant = this.assistant(run);
      assistant.parts ??= [];
      const id = event.id ?? randomUUID();
      const existing = assistant.parts.find((part) => part.type === "notice" && part.id === id);
      const notice: MessageNotice = {
        kind: event.topic ?? "info",
        detail: event.text,
        backend: session.backend,
        ...(event.status ? { status: event.status } : {}),
      };
      if (existing?.type === "notice")
        existing.notice = {
          ...existing.notice,
          ...notice,
          detail: event.text || existing.notice.detail,
        };
      else assistant.parts.push({ type: "notice", id, notice });
    } else {
      const assistant = this.assistant(run);
      assistant.parts ??= [];
      if (event.type === "text") {
        if (event.replace && event.sourceId)
          this.replaceAssistantSource(assistant, event.sourceId, event.text, event.phase);
        else if (event.replace) this.replaceAssistantText(assistant, event.text);
        else {
          assistant.text += event.text;
          const last = assistant.parts.at(-1);
          if (
            last?.type === "text" &&
            last.phase === event.phase &&
            last.sourceId === event.sourceId
          )
            last.text += event.text;
          else if (event.text)
            assistant.parts.push({
              type: "text",
              text: event.text,
              ...(event.sourceId ? { sourceId: event.sourceId } : {}),
              ...(event.phase ? { phase: event.phase } : {}),
            });
        }
      }
      if (event.type === "reasoning") {
        assistant.reasoning = (assistant.reasoning ?? "") + event.text;
        const last = assistant.parts.at(-1);
        if (last?.type === "reasoning") last.text += event.text;
        else if (event.text) assistant.parts.push({ type: "reasoning", text: event.text });
      }
      if (event.type === "tool") {
        assistant.tools ??= [];
        const tools = assistant.tools;
        const existing = tools.find((tool) => tool.id === event.id);
        if (existing) {
          existing.name = event.name || existing.name;
          existing.status = event.status;
          if (event.input !== undefined) existing.input = event.input;
          if (event.output !== undefined) existing.output = event.output;
          if (event.nativeAgent) existing.nativeAgent = event.nativeAgent;
        } else {
          assistant.parts.push({ type: "tool", toolId: event.id });
          tools.push({
            id: event.id,
            name: event.name,
            input: event.input ?? "",
            output: event.output ?? "",
            status: event.status,
            ...(event.nativeAgent ? { nativeAgent: event.nativeAgent } : {}),
          });
        }
      }
    }
    session.updatedAt = Date.now();
    this.changed();
  }

  private applyResult(run: ActiveRun, result: BackendRunResult): void {
    const session = this.session(run.sessionId);
    if (result.nativeSessionId) {
      this.rememberNativeSession(session);
      session.nativeSessionId = result.nativeSessionId;
      this.rememberNativeSession(session);
    }
    if (result.nativeSessionFile) session.nativeSessionFile = result.nativeSessionFile;
    // The adapter's final text is authoritative, not another delta to append.
    if (!run.controller.signal.aborted && result.text)
      this.replaceAssistantText(this.assistant(run), result.text);
  }

  private replaceAssistantSource(
    message: WorkbenchMessage,
    sourceId: string,
    text: string,
    phase?: AssistantTextPhase,
  ): void {
    message.parts ??= [];
    const existing = message.parts.filter(
      (part): part is Extract<MessagePart, { type: "text" }> =>
        part.type === "text" && part.sourceId === sourceId,
    );
    const previous = existing.map((part) => part.text).join("");
    if (phase)
      for (const part of existing) {
        part.phase = phase;
      }
    if (text !== previous) {
      const first = existing[0];
      const last = existing.at(-1);
      if (last && text.startsWith(previous)) {
        const delta = text.slice(previous.length);
        if (
          message.parts
            .slice(message.parts.indexOf(last) + 1)
            .some((part) => part.type === "user-message" || part.type === "notice")
        )
          message.parts.push({ type: "text", text: delta, sourceId, ...(phase ? { phase } : {}) });
        else last.text += delta;
      } else if (
        first &&
        last &&
        message.parts
          .slice(message.parts.indexOf(first) + 1)
          .some((part) => part.type === "user-message" || part.type === "notice")
      ) {
        // Correct snapshots in place without moving native activities or live inputs.
        const boundaryAfterLast = message.parts
          .slice(message.parts.indexOf(last) + 1)
          .some((part) => part.type === "user-message" || part.type === "notice");
        let offset = 0;
        for (const part of existing) {
          const end = part === last && !boundaryAfterLast ? text.length : offset + part.text.length;
          part.text = text.slice(offset, end);
          offset = end;
        }
        if (boundaryAfterLast && offset < text.length)
          message.parts.push({
            type: "text",
            text: text.slice(offset),
            sourceId,
            ...(phase ? { phase } : {}),
          });
      } else {
        // A native snapshot can correct its own streamed body without replacing
        // another item's text or moving the intervening tools/reasoning.
        const firstIndex = message.parts.findIndex(
          (part) => part.type === "text" && part.sourceId === sourceId,
        );
        const knownPhase = phase ?? existing.find((part) => part.phase)?.phase;
        message.parts = message.parts.filter(
          (part) => part.type !== "text" || part.sourceId !== sourceId,
        );
        if (text)
          message.parts.splice(firstIndex < 0 ? message.parts.length : firstIndex, 0, {
            type: "text",
            text,
            sourceId,
            ...(knownPhase ? { phase: knownPhase } : {}),
          });
      }
    }
    message.text = message.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  }

  private replaceAssistantText(message: WorkbenchMessage, text: string): void {
    if (message.text === text) return;
    message.parts ??= [];
    // Native final text usually repeats the streamed aggregate. Preserve interleaving.
    if (text.startsWith(message.text)) {
      const delta = text.slice(message.text.length);
      const last = message.parts.at(-1);
      if (last?.type === "text" && !last.phase && !last.sourceId) last.text += delta;
      else if (delta) message.parts.push({ type: "text", text: delta });
    } else if (message.parts.some((part) => part.type === "notice")) {
      // Authoritative corrections must not gather streamed text across an activity.
      const existing = message.parts.filter(
        (part): part is Extract<MessagePart, { type: "text" }> => part.type === "text",
      );
      const last = existing.at(-1);
      const boundaryAfterLast = last
        ? message.parts
            .slice(message.parts.indexOf(last) + 1)
            .some((part) => part.type === "notice" || part.type === "user-message")
        : true;
      let offset = 0;
      for (const part of existing) {
        const end = part === last && !boundaryAfterLast ? text.length : offset + part.text.length;
        part.text = text.slice(offset, end);
        offset = end;
      }
      if (offset < text.length) message.parts.push({ type: "text", text: text.slice(offset) });
    } else {
      let boundary = message.parts.length - 1;
      while (boundary >= 0 && message.parts[boundary]?.type !== "user-message") boundary--;
      const prefix = message.parts
        .slice(0, boundary + 1)
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      if (boundary >= 0 && text.startsWith(prefix)) text = text.slice(prefix.length);
      message.parts = message.parts.filter(
        (part, index) => index <= boundary || part.type !== "text",
      );
      message.parts.push({ type: "text", text });
    }
    message.text = message.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  }

  private assistant(run: ActiveRun): WorkbenchMessage {
    if (!run.assistant) {
      run.assistant = {
        id: randomUUID(),
        role: "assistant",
        text: "",
        createdAt: Date.now(),
        turnId: run.turnId,
        tools: [],
      };
      this.session(run.sessionId).messages.push(run.assistant);
    }
    return run.assistant;
  }

  private setRunStatus(run: ActiveRun, status: WorkbenchSession["status"]): void {
    const session = this.session(run.sessionId);
    session.status = status;
    session.updatedAt = Date.now();
    if (!this.deletingSessions.has(run.sessionId) && !this.archivingSessions.has(run.sessionId))
      this.teams.onSessionStatus(run.sessionId, status);
    if (run.task && ["queued", "running", "waiting-approval", "stopping"].includes(status)) {
      run.task.status = status as "queued" | "running" | "waiting-approval" | "stopping";
      run.task.updatedAt = Date.now();
    }
  }

  private isCurrent(run: ActiveRun): boolean {
    return !run.finished && this.runs.get(run.sessionId) === run;
  }

  private restingRunStatus(run: ActiveRun): WorkbenchSession["status"] {
    if ([...this.approvals.values()].some((pending) => pending.run === run))
      return "waiting-approval";
    return "running";
  }

  private project(id: string): WorkbenchProject {
    if (this.removingProjects.has(id))
      throw new Error("项目正在移除，请稍后重试。 / Project removal is in progress.");
    const project = this.data.projects.find((entry) => entry.id === id);
    if (!project) throw new Error("项目不存在。");
    return project;
  }

  private session(id: string): StoredWorkbenchSession {
    const session = this.data.sessions.find((entry) => entry.id === id);
    if (!session) throw new Error("会话不存在。");
    return session;
  }

  private availableSession(id: string, allowArchived = false): StoredWorkbenchSession {
    if (this.deletingSessions.has(id)) throw new Error("会话正在删除，请稍后重试。");
    if (this.archivingSessions.has(id)) throw new Error("会话正在归档或恢复，请稍后重试。");
    const session = this.session(id);
    if (!allowArchived && session.archivedAt !== undefined)
      throw new Error("会话已归档，请先在设置中恢复。");
    return session;
  }

  private orchestrationOwner(id: string): StoredWorkbenchSession {
    const owner = { ...this.availableSession(id), ...this.runs.get(id)?.effectivePermission };
    owner.permissionCeiling = delegationCeiling(owner);
    return owner;
  }

  private rememberNativeSession(session: StoredWorkbenchSession): void {
    if (!session.nativeSessionId) return;
    const { backend, nativeSessionId } = session;
    session.nativeUsageSessions ??= [];
    if (
      !session.nativeUsageSessions.some(
        (identity) => identity.backend === backend && identity.nativeSessionId === nativeSessionId,
      )
    )
      session.nativeUsageSessions.push({ backend, nativeSessionId });
  }

  private bindNativeConnection(session: StoredWorkbenchSession, info: BackendInfo): void {
    const executable = info.path;
    if (!executable) throw new Error("当前 CLI 路径不可用。");
    const transport = nativeTransports[session.backend];
    const previous = session.nativeConnection;
    if (session.nativeSessionId) {
      if (!previous)
        throw new Error(
          "此原生会话缺少 CLI 连接记录，无法确认恢复目标。请手动创建新会话；现有历史仍保留。",
        );
      if (
        previous.backend !== session.backend ||
        previous.transport !== transport ||
        directoryKey(previous.executable) !== directoryKey(executable)
      ) {
        throw new Error(
          `CLI 路径已改变，未尝试恢复原生会话。原路径：${previous.executable}；当前路径：${executable}。请恢复原路径或手动创建新会话。`,
        );
      }
      previous.lastVersion = info.version;
      return;
    }
    session.nativeConnection = {
      backend: session.backend,
      executable,
      transport,
      createdVersion: info.version,
      lastVersion: info.version,
      createdAt: Date.now(),
    };
  }

  private backend(id: BackendId): BackendInfo {
    this.assertBackendEnabled(id);
    const info = this.backends.find((entry) => entry.id === id);
    if ((!info?.available || !info.path) && info?.detecting)
      throw new Error(
        `${BACKEND_LABELS[id]} 正在检测，请稍后重试。 / Agent detection is in progress. Try again shortly.`,
      );
    if (!info?.available || !info.path)
      throw new Error(info?.error || `未找到可运行的 ${BACKEND_LABELS[id]}，请检查后端设置。`);
    return info;
  }

  private assertBackendEnabled(id: BackendId): void {
    if (this.data.settings.backends[id].enabled === false)
      throw new Error(
        `${BACKEND_LABELS[id]} 已关闭，请先在设置中启用。 / Agent is disabled. Enable it in settings first.`,
      );
  }

  private validateAttachments(attachments: Attachment[], backend: BackendInfo): void {
    if (!Array.isArray(attachments)) throw new Error("附件格式无效。");
    for (const attachment of attachments) {
      if (
        !attachment ||
        typeof attachment.id !== "string" ||
        typeof attachment.name !== "string" ||
        typeof attachment.path !== "string" ||
        !path.isAbsolute(attachment.path) ||
        typeof attachment.mimeType !== "string" ||
        !Number.isFinite(attachment.size) ||
        attachment.size < 0
      ) {
        throw new Error("附件必须是有效的本地文件。");
      }
      if (attachment.mimeType.startsWith("image/") && !backend.capabilities.images)
        throw new Error(`${backend.label} 当前不支持图片输入。`);
    }
  }

  private assertWritable(): void {
    if (this.disposed) throw new Error("工作台正在退出。");
    if (this.preparingUpdate) throw new Error("工作台正在准备安装更新。");
    if (this.persistenceError) throw this.persistenceError;
  }

  private changed(): void {
    workbenchPerformance.count("host.changes");
    this.data.revision++;
    this.publish();
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = undefined;
        void this.persist().catch((error: unknown) => this.recordPersistenceFailure(error));
      }, 150);
      this.saveTimer.unref();
    }
  }

  private async commit(): Promise<void> {
    workbenchPerformance.count("host.commits");
    this.data.revision++;
    this.publish();
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    try {
      await this.store.save(this.data);
    } catch (error) {
      this.recordPersistenceFailure(error);
      throw error;
    }
  }

  private publish(): void {
    if (this.disposed || this.emitTimer || !this.options.onChange) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      if (this.disposed) return;
      try {
        workbenchPerformance.count("host.publications");
        workbenchPerformance.measureSync("host.publish", () =>
          this.options.onChange?.(this.snapshot()),
        );
      } catch (error) {
        console.warn("工作台事件订阅失败", errorText(error));
      }
    }, 24);
    this.emitTimer.unref();
  }

  private recordPersistenceFailure(error: unknown): void {
    if (this.persistenceError) return;
    this.persistenceError = new Error(`无法保存工作台状态：${errorText(error)}。请检查数据目录。`);
    for (const run of this.runs.values()) {
      this.session(run.sessionId).error = this.persistenceError.message;
      void this.stopSession(run.sessionId).catch(() => undefined);
    }
    this.publish();
  }

  private blockExecution(run: ActiveRun, reason: string): void {
    run.stopError = reason;
    if (run.adapter) this.unconfirmedAdapters.set(run.adapter, run.sessionId);
    this.blockedDirectories.set(run.key, reason);
    for (const other of this.runs.values())
      if (other !== run && other.key === run.key && !other.controller.signal.aborted)
        void this.stopSession(other.sessionId).catch(() => undefined);
    const session = this.session(run.sessionId);
    session.error = reason;
    // A child that has not confirmed its exit cannot give execution back to its parent.
    const parent = session.parentSessionId ? this.runs.get(session.parentSessionId) : undefined;
    if (parent) {
      parent.stopError = reason;
      void this.stopSession(parent.sessionId).catch(() => undefined);
    }
    this.changed();
  }
}
