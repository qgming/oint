import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
  type AssistantTextPhase,
  type Attachment,
  BACKEND_IDS,
  BACKEND_LABELS,
  type BackendId,
  type BackendInfo,
  type DelegationInput,
  type DelegationResult,
  type DelegationTask,
  type MessagePart,
  type ProjectAppearance,
  type SessionConfiguration,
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
import { projectAppearance } from "./project-appearance";
import { cancelledError, DirectoryScheduler, directoryKey, resolveDirectory } from "./scheduler";
import {
  type NativeConnection,
  type StoredDelegationTask,
  type StoredWorkbenchSession,
  validateSettings,
  type WorkbenchData,
  WorkbenchStore,
} from "./store";

export interface WorkbenchHostOptions {
  dataDir: string;
  factory: BackendFactory;
  onChange?: (snapshot: WorkbenchSnapshot) => void;
}

interface RunOutcome {
  status: DelegationResult["status"];
  text: string;
}

interface ActiveRun {
  sessionId: string;
  turnId: string;
  cwd: string;
  key: string;
  prompt: string;
  attachments: Attachment[];
  controller: AbortController;
  adapter?: BackendAdapter;
  task?: StoredDelegationTask;
  childId?: string;
  assistant?: WorkbenchMessage;
  finished: boolean;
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

const ACTIVE_SESSION_STATUSES = new Set([
  "queued",
  "running",
  "waiting-child",
  "waiting-approval",
  "stopping",
]);
const ACTIVE_TASK_STATUSES = new Set(["queued", "running", "waiting-approval", "stopping"]);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function backendId(value: unknown): asserts value is BackendId {
  if (!BACKEND_IDS.includes(value as BackendId)) throw new Error("不支持的 Agent 后端。");
}

function restrictedDelegation(session: WorkbenchSession): boolean {
  return (
    (["claude", "antigravity"].includes(session.backend) && session.permissionMode === "plan") ||
    (session.backend === "opencode" && session.agent === "plan") ||
    (session.backend === "codex" && ["read-only", ":read-only"].includes(session.permissionMode))
  );
}

function titleSource(session: WorkbenchSession): NonNullable<WorkbenchSession["titleSource"]> {
  if (session.titleSource) return session.titleSource;
  // Preserve custom names in older records while allowing their automatic placeholders
  // to be replaced by real CLI metadata on the next native connection.
  const first = session.messages.find((message) => message.role === "user");
  if (!first)
    return session.title === `新 ${BACKEND_LABELS[session.backend]} 会话` ? "default" : "manual";
  const promptTitle =
    first.text.trim().split(/\r?\n/, 1)[0]?.slice(0, 60) || first.attachments?.[0]?.name;
  const delegatedTitle =
    session.parentSessionId && first.text.startsWith("任务：\n")
      ? first.text.slice("任务：\n".length).trim().split(/\r?\n/, 1)[0]?.slice(0, 60)
      : undefined;
  return session.title === promptTitle || session.title === delegatedTitle ? "prompt" : "manual";
}

function normalizedTitle(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 160);
}

function delegationPrompt(input: DelegationInput): string {
  const sections = [`任务：\n${input.task.trim()}`];
  if (input.context?.trim()) sections.push(`背景：\n${input.context.trim()}`);
  if (input.files?.length) sections.push(`相关文件：\n${input.files.join("\n")}`);
  if (input.expectedResult?.trim()) sections.push(`预期结果：\n${input.expectedResult.trim()}`);
  sections.push(
    "请完成任务并回报结论、文件修改、验证结果和未解决的问题。你是子代理，不要再次派遣其他 Agent。",
  );
  return sections.join("\n\n");
}

function fingerprint(input: DelegationInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        backend: input.backend,
        task: input.task,
        context: input.context ?? "",
        files: input.files ?? [],
        expectedResult: input.expectedResult ?? "",
        childSessionId: input.childSessionId ?? "",
      }),
    )
    .digest("hex");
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
  await host.recover();
  return host;
}

/** Owns product state; native agent execution remains inside the supplied adapters. */
export class WorkbenchHost {
  readonly dataDir: string;
  private readonly scheduler = new DirectoryScheduler();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly taskPromises = new Map<string, Promise<DelegationResult>>();
  private readonly unconfirmedAdapters = new Set<BackendAdapter>();
  private backends: BackendInfo[] = [];
  private emitTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private persistenceError?: Error;
  private titleRefreshGeneration = 0;
  private disposed = false;
  private disposal?: Promise<void>;

  constructor(
    private readonly options: WorkbenchHostOptions,
    private readonly store: WorkbenchStore,
    private readonly data: WorkbenchData,
  ) {
    this.dataDir = options.dataDir;
  }

  async recover(): Promise<void> {
    let changed = false;
    for (const session of this.data.sessions) {
      if (session.processStatus) {
        delete session.processStatus;
        changed = true;
      }
      if (ACTIVE_SESSION_STATUSES.has(session.status) || session.activeTurnId) {
        session.status = "interrupted";
        session.error = "上次执行已中断。请确认项目状态后发送消息继续；不会自动重跑。";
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
      if (ACTIVE_TASK_STATUSES.has(task.status)) {
        task.status = "interrupted";
        task.result = "应用中断，未自动重新执行。";
        task.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) await this.commit();
  }

  snapshot(): WorkbenchSnapshot {
    return structuredClone({
      revision: this.data.revision,
      projects: this.data.projects,
      sessions: this.data.sessions,
      tasks: this.data.tasks,
      approvals: [...this.approvals.values()].map(({ request }) => request),
      backends: this.backends,
      settings: this.data.settings,
    });
  }

  setBackends(backends: BackendInfo[]): void {
    this.backends = structuredClone(backends);
    this.data.revision++;
    this.publish();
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
        this.runs.has(session.id) ||
        titleSource(session) === "manual"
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
          cwd: project.path,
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
        titleSource(session) === "manual" ||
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
    if (this.data.sessions.some((session) => session.projectId === id)) {
      throw new Error("请先删除项目中的会话，再移除项目。项目文件不会被删除。");
    }
    this.data.projects = this.data.projects.filter((project) => project.id !== id);
    await this.commit();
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
    const session = this.newSession(input);
    await this.commit();
    return structuredClone(session);
  }

  async renameSession(id: string, title: string): Promise<void> {
    this.assertWritable();
    if (typeof title !== "string" || !title.trim()) throw new Error("会话名称不能为空。");
    const session = this.session(id);
    session.title = title.trim().slice(0, 160);
    session.titleSource = "manual";
    session.updatedAt = Date.now();
    await this.commit();
  }

  async configureSession(
    id: string,
    configuration: SessionConfiguration,
  ): Promise<WorkbenchSession> {
    this.assertWritable();
    const session = this.session(id);
    if (session.parentSessionId) throw new Error("请通过父会话配置子代理。");
    if (this.runs.has(id)) throw new Error("请等待当前任务结束后再修改配置。");
    if (!configuration || typeof configuration !== "object") throw new Error("会话配置无效。");
    for (const key of ["model", "permissionMode", "reasoningEffort"] as const) {
      if (typeof configuration[key] !== "string" || configuration[key].length > 500)
        throw new Error("会话配置无效。");
    }
    if (
      configuration.agent !== undefined &&
      (session.backend !== "opencode" ||
        typeof configuration.agent !== "string" ||
        configuration.agent.length > 500)
    )
      throw new Error("会话 Agent 设置无效。");
    if (session.model !== configuration.model) delete session.contextUsage;
    Object.assign(session, configuration, { updatedAt: Date.now() });
    await this.commit();
    return structuredClone(session);
  }

  async deleteSession(id: string): Promise<void> {
    this.assertWritable();
    const session = this.session(id);
    if (session.parentSessionId && this.runs.has(session.parentSessionId)) {
      throw new Error("父会话仍在执行，请等待它结束后再删除子会话。");
    }
    const ids = new Set([
      id,
      ...this.data.sessions
        .filter((session) => session.parentSessionId === id)
        .map((session) => session.id),
    ]);
    if ([...ids].some((sessionId) => this.runs.has(sessionId))) {
      throw new Error("请先停止运行中的会话及其子任务。");
    }
    this.data.sessions = this.data.sessions.filter((session) => !ids.has(session.id));
    this.data.tasks = this.data.tasks.filter(
      (task) => !ids.has(task.parentSessionId) && !ids.has(task.childSessionId),
    );
    await this.commit();
  }

  async send(input: {
    sessionId: string;
    text: string;
    attachments?: Attachment[];
  }): Promise<void> {
    this.assertWritable();
    const session = this.session(input.sessionId);
    if (session.parentSessionId) throw new Error("请通过父会话继续派遣此子代理。");
    if (this.runs.has(session.id)) throw new Error("该会话仍在执行，请等待结束或先停止。");
    if (typeof input.text !== "string") throw new Error("消息内容格式无效。");
    const attachments = structuredClone(input.attachments ?? []);
    if (!input.text.trim() && attachments.length === 0) throw new Error("请输入消息或添加附件。");
    this.validateAttachments(attachments, this.backend(session.backend));
    const cwd = await resolveDirectory(this.project(session.projectId).path);
    this.assertWritable();
    this.session(session.id); // Deletion may have occurred while resolving the path.
    // Another send may have completed its path check in the meantime.
    if (this.runs.has(session.id)) throw new Error("该会话仍在执行，请等待结束或先停止。");
    const previousTitleSource = titleSource(session);
    const run = this.prepareRun(session, cwd, input.text.trim(), attachments);
    if (
      session.messages.filter((message) => message.role === "user").length === 1 &&
      previousTitleSource === "default"
    ) {
      session.title =
        input.text.trim().split(/\r?\n/, 1)[0]?.slice(0, 60) ||
        attachments[0]?.name ||
        session.title;
      session.titleSource = "prompt";
    }
    try {
      await this.commit();
    } catch (error) {
      this.runs.delete(session.id);
      session.status = "error";
      session.error = errorText(error);
      delete session.activeTurnId;
      run.finished = true;
      run.resolveDone();
      throw error;
    }
    void this.executeRoot(run);
  }

  async stop(sessionId: string): Promise<void> {
    this.session(sessionId);
    const run = this.runs.get(sessionId);
    if (!run) return;
    if (run.stopPromise) return run.stopPromise;
    if (run.finished) return run.done;
    run.controller.abort();
    this.setRunStatus(run, "stopping");
    this.changed();
    // Defer adapter callbacks until both barrier promises have been recorded.
    run.abortPromise = Promise.resolve().then(async () => {
      try {
        await Promise.all([
          run.childId ? this.stop(run.childId) : Promise.resolve(),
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
    return this.runs.size > 0;
  }

  async waitForIdle(): Promise<void> {
    while (this.runs.size) await Promise.all([...this.runs.values()].map((run) => run.done));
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

  private async close(): Promise<void> {
    const roots = [...this.runs.values()].filter(
      (run) => !this.session(run.sessionId).parentSessionId,
    );
    await Promise.all(roots.map((run) => this.stop(run.sessionId)));
    await this.waitForIdle();
    // An earlier failed stop must not turn a later exit click into a false success.
    for (const adapter of this.unconfirmedAdapters) {
      await adapter.dispose();
      this.unconfirmedAdapters.delete(adapter);
    }
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = undefined;
    await this.store.flush();
  }

  private newSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode?: string;
    reasoningEffort?: string;
    agent?: string;
    parentSessionId?: string;
  }): WorkbenchSession {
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
      permissionMode: input.permissionMode ?? preference.permissionMode,
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.backend === "opencode" ? { agent: input.agent ?? preference.agent ?? "" } : {}),
      messages: [],
      ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
    };
    this.data.sessions.push(session);
    return session;
  }

  private prepareRun(
    session: WorkbenchSession,
    cwd: string,
    prompt: string,
    attachments: Attachment[],
    task?: StoredDelegationTask,
  ): ActiveRun {
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const turnId = randomUUID();
    const run: ActiveRun = {
      sessionId: session.id,
      turnId,
      cwd,
      key: directoryKey(cwd),
      prompt,
      attachments,
      controller: new AbortController(),
      task,
      done,
      resolveDone,
      finished: false,
    };
    session.status = "queued";
    session.activeTurnId = turnId;
    session.updatedAt = Date.now();
    delete session.error;
    delete session.processStatus;
    session.messages.push({
      id: randomUUID(),
      role: "user",
      text: prompt,
      createdAt: Date.now(),
      turnId,
      ...(attachments.length ? { attachments } : {}),
    });
    this.runs.set(session.id, run);
    return run;
  }

  private async executeRoot(run: ActiveRun): Promise<void> {
    try {
      await this.scheduler.run(run.key, run.controller.signal, () => this.execute(run));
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
      const info = {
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
      this.validateAttachments(run.attachments, info);
      this.bindNativeConnection(session, info);
      if (session.nativeSessionId && !info.capabilities.resume)
        throw new Error("此后端版本不支持恢复原生会话。");
      run.adapter = this.options.factory(session.backend, info);
      this.setRunStatus(run, "running");
      await this.commit();
      if (run.controller.signal.aborted) throw cancelledError();
      const result = await run.adapter.run(
        {
          sessionId: session.id,
          turnId: run.turnId,
          cwd: run.cwd,
          prompt: promptWithFiles(run.prompt, run.attachments),
          model: session.model,
          permissionMode: session.permissionMode,
          reasoningEffort: session.reasoningEffort,
          agent: session.agent,
          nativeSessionId: session.nativeSessionId,
          nativeSessionFile: session.nativeSessionFile,
          attachments: run.attachments.filter((attachment) =>
            attachment.mimeType.startsWith("image/"),
          ),
          allowDelegation:
            !session.parentSessionId &&
            info.capabilities.delegation &&
            !restrictedDelegation(session),
          registerDelegation: !session.parentSessionId && info.capabilities.delegation,
          dataDir: this.dataDir,
        },
        {
          signal: run.controller.signal,
          event: (event) => this.applyEvent(run, event),
          approve: (request) => this.requestApproval(run, request),
          delegate: (input) => this.delegate(run, input),
        },
      );
      this.applyResult(run, result);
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
    // A malformed adapter must not let its child's live execution outlast the chain.
    if (run.childId && this.runs.has(run.childId)) {
      try {
        await this.stop(run.childId);
      } catch (error) {
        outcome = { status: "interrupted", text: errorText(error) };
      }
    }
    // A turn settling does not by itself confirm the separately requested stop.
    try {
      await run.abortPromise;
    } catch (error) {
      outcome = { status: "interrupted", text: errorText(error) };
    }
    try {
      await run.adapter?.dispose();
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

  private async finish(run: ActiveRun, outcome: RunOutcome): Promise<void> {
    if (run.finished) return;
    const session = this.session(run.sessionId);
    run.finished = true;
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
      run.assistant.completedAt = completedAt;
      run.assistant.outcome =
        outcome.status === "completed"
          ? "completed"
          : outcome.status === "cancelled"
            ? "cancelled"
            : "error";
    }
    if (outcome.status !== "completed") {
      const text =
        outcome.status === "cancelled" ? "执行已取消。已经写入的文件不会自动回滚。" : outcome.text;
      if (outcome.status !== "cancelled") session.error = text;
      session.messages.push({
        id: randomUUID(),
        role: "system",
        text,
        createdAt: Date.now(),
        turnId: run.turnId,
      });
    }
    if (run.task) {
      run.task.status = outcome.status;
      run.task.result = outcome.status === "cancelled" ? "子任务已取消。" : outcome.text;
      run.task.updatedAt = Date.now();
    }
    try {
      await this.commit();
    } catch (error) {
      this.recordPersistenceFailure(error);
    } finally {
      this.runs.delete(session.id);
      run.resolveDone();
      this.publish();
    }
  }

  private delegate(parent: ActiveRun, rawInput: DelegationInput): Promise<DelegationResult> {
    try {
      this.assertWritable();
      if (!this.isCurrent(parent) || parent.controller.signal.aborted) throw cancelledError();
      const parentSession = this.session(parent.sessionId);
      if (parentSession.parentSessionId)
        throw new Error("子代理不能再次派遣。请将需要的后续工作报告给父代理。");
      if (!this.backend(parentSession.backend).capabilities.delegation)
        throw new Error("该后端版本不支持派遣。");
      if (restrictedDelegation(parentSession))
        throw new Error("当前计划或只读模式不能派遣可能修改文件的其他 CLI。");
      const input = structuredClone(rawInput);
      backendId(input.backend);
      if (typeof input.task !== "string" || !input.task.trim())
        throw new Error("派遣任务不能为空。");
      if (
        [input.context, input.expectedResult, input.childSessionId, input.requestId].some(
          (value) => value !== undefined && typeof value !== "string",
        ) ||
        (input.files !== undefined &&
          (!Array.isArray(input.files) || input.files.some((file) => typeof file !== "string")))
      ) {
        throw new Error("派遣的背景、文件或会话标识格式无效。");
      }
      if (input.backend === parentSession.backend) throw new Error("请选择另一种 CLI 后端。");
      const target = this.backend(input.backend);
      if (!target.capabilities.resume && input.childSessionId)
        throw new Error("该后端不支持继续已有子会话。");
      const requestId = input.requestId || randomUUID();
      const inputFingerprint = fingerprint(input);
      const previous = this.data.tasks.find(
        (task) => task.parentTurnId === parent.turnId && task.requestId === requestId,
      );
      if (previous) {
        if (previous.inputFingerprint && previous.inputFingerprint !== inputFingerprint)
          throw new Error("同一派遣请求不能改变任务内容。");
        const promise = this.taskPromises.get(previous.id);
        if (promise) return promise;
        if (ACTIVE_TASK_STATUSES.has(previous.status))
          throw new Error("任务状态尚未确认，请勿重复执行。");
        return Promise.resolve(this.taskResult(previous));
      }
      if (
        parent.childId ||
        this.data.tasks.some(
          (task) =>
            task.parentSessionId === parentSession.id && ACTIVE_TASK_STATUSES.has(task.status),
        )
      ) {
        throw new Error("此父会话已有子任务，请等待它完成后再派遣。");
      }
      let child: WorkbenchSession;
      if (input.childSessionId) {
        child = this.session(input.childSessionId);
        if (
          child.parentSessionId !== parentSession.id ||
          child.backend !== input.backend ||
          child.projectId !== parentSession.projectId
        ) {
          throw new Error("只能继续当前父会话在同一项目中创建的同后端子会话。");
        }
        if (this.runs.has(child.id)) throw new Error("该子会话仍在执行。");
      } else {
        child = this.newSession({
          projectId: parentSession.projectId,
          backend: input.backend,
          parentSessionId: parentSession.id,
        });
        child.title =
          input.task.trim().split(/\r?\n/, 1)[0]?.slice(0, 60) ||
          `${BACKEND_LABELS[input.backend]} 子任务`;
        child.titleSource = "prompt";
      }
      const now = Date.now();
      const task: StoredDelegationTask = {
        id: randomUUID(),
        parentSessionId: parentSession.id,
        parentTurnId: parent.turnId,
        childSessionId: child.id,
        attemptId: randomUUID(),
        requestId,
        inputFingerprint,
        backend: input.backend,
        task: input.task.trim(),
        status: "queued",
        createdAt: now,
        updatedAt: now,
      };
      this.data.tasks.push(task);
      parent.childId = child.id;
      this.setRunStatus(parent, "waiting-child");
      const childRun = this.prepareRun(child, parent.cwd, delegationPrompt(input), [], task);
      // The child inherits the parent's directory lease. Reacquiring would deadlock.
      const promise = this.executeDelegation(parent, childRun, task);
      this.taskPromises.set(task.id, promise);
      return promise;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private async executeDelegation(
    parent: ActiveRun,
    child: ActiveRun,
    task: StoredDelegationTask,
  ): Promise<DelegationResult> {
    try {
      await this.commit(); // Persist identity before any native execution starts.
      if (parent.controller.signal.aborted) child.controller.abort();
      await this.execute(child);
      return this.taskResult(task);
    } catch (error) {
      if (!child.finished)
        await this.finish(child, {
          status: child.controller.signal.aborted ? "cancelled" : "failed",
          text: errorText(error),
        });
      return this.taskResult(task);
    } finally {
      delete parent.childId;
      if (this.isCurrent(parent) && !parent.controller.signal.aborted)
        this.setRunStatus(parent, this.restingRunStatus(parent));
      this.taskPromises.delete(task.id);
      this.changed();
    }
  }

  private taskResult(task: DelegationTask): DelegationResult {
    const status = ACTIVE_TASK_STATUSES.has(task.status)
      ? "interrupted"
      : (task.status as DelegationResult["status"]);
    return {
      taskId: task.id,
      childSessionId: task.childSessionId,
      status,
      text: task.result ?? "任务结局未确认。",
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
      this.changed();
    });
  }

  private applyEvent(run: ActiveRun, event: BackendEvent): void {
    if (!this.isCurrent(run) || (run.controller.signal.aborted && event.type !== "native-session"))
      return;
    const session = this.session(run.sessionId);
    if (event.type === "usage") {
      const reading = Object.fromEntries(
        Object.entries(event.usage).filter(([key, value]) =>
          key === "estimated"
            ? typeof value === "boolean"
            : typeof value === "number" && Number.isFinite(value) && value >= 0,
        ),
      );
      session.contextUsage = { ...session.contextUsage, ...reading };
    } else if (event.type === "process-status") {
      if (event.status) session.processStatus = structuredClone(event.status);
      else delete session.processStatus;
    } else if (event.type === "native-session") {
      session.nativeSessionId = event.id;
      if (event.file) session.nativeSessionFile = event.file;
    } else if (event.type === "session-title") {
      const title = normalizedTitle(event.title);
      if (!title || titleSource(session) === "manual") return;
      if (session.title === title && session.titleSource === "native") return;
      session.title = title;
      session.titleSource = "native";
    } else if (event.type === "notice") {
      session.messages.push({
        id: randomUUID(),
        role: "system",
        text: event.text,
        createdAt: Date.now(),
        turnId: run.turnId,
      });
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
        } else {
          assistant.parts.push({ type: "tool", toolId: event.id });
          tools.push({
            id: event.id,
            name: event.name,
            input: event.input ?? "",
            output: event.output ?? "",
            status: event.status,
          });
        }
      }
    }
    session.updatedAt = Date.now();
    this.changed();
  }

  private applyResult(run: ActiveRun, result: BackendRunResult): void {
    const session = this.session(run.sessionId);
    if (result.nativeSessionId) session.nativeSessionId = result.nativeSessionId;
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
      const last = existing.at(-1);
      if (last && text.startsWith(previous)) {
        last.text += text.slice(previous.length);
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
    } else {
      message.parts = message.parts.filter((part) => part.type !== "text");
      message.parts.push({ type: "text", text });
    }
    message.text = text;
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
    return run.childId ? "waiting-child" : "running";
  }

  private project(id: string): WorkbenchProject {
    const project = this.data.projects.find((entry) => entry.id === id);
    if (!project) throw new Error("项目不存在。");
    return project;
  }

  private session(id: string): StoredWorkbenchSession {
    const session = this.data.sessions.find((entry) => entry.id === id);
    if (!session) throw new Error("会话不存在。");
    return session;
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
    const info = this.backends.find((entry) => entry.id === id);
    if (!info?.available || !info.path)
      throw new Error(info?.error || `未找到可运行的 ${BACKEND_LABELS[id]}，请检查后端设置。`);
    return info;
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
    if (this.persistenceError) throw this.persistenceError;
  }

  private changed(): void {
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
    if (this.emitTimer || !this.options.onChange) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      try {
        this.options.onChange?.(this.snapshot());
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
      void this.stop(run.sessionId).catch(() => undefined);
    }
    this.publish();
  }

  private blockExecution(run: ActiveRun, reason: string): void {
    run.stopError = reason;
    if (run.adapter) this.unconfirmedAdapters.add(run.adapter);
    this.scheduler.block(run.key, reason);
    const session = this.session(run.sessionId);
    session.error = reason;
    // A child that has not confirmed its exit cannot give execution back to its parent.
    const parent = session.parentSessionId ? this.runs.get(session.parentSessionId) : undefined;
    if (parent) {
      parent.stopError = reason;
      void this.stop(parent.sessionId).catch(() => undefined);
    }
    this.changed();
  }
}
