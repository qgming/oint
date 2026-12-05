import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BACKEND_IDS,
  type BackendId,
  type DelegationTask,
  type WorkbenchProject,
  type WorkbenchSession,
  type WorkbenchSettings,
} from "@/shared/workbench";
import { isProjectIcon } from "./project-appearance";

export interface WorkbenchData {
  version: 1;
  revision: number;
  settings: WorkbenchSettings;
  projects: WorkbenchProject[];
  sessions: StoredWorkbenchSession[];
  tasks: StoredDelegationTask[];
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
}

export function defaultWorkbenchSettings(): WorkbenchSettings {
  return {
    theme: "system",
    language: "zh-CN",
    backends: {
      claude: { executable: "", model: "", permissionMode: "" },
      codex: { executable: "", model: "", permissionMode: "" },
      pi: { executable: "", model: "", permissionMode: "" },
      antigravity: { executable: "", model: "", permissionMode: "" },
      opencode: { executable: "", model: "", permissionMode: "", agent: "" },
    },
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
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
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
          ["running", "completed", "error"].includes(String(item.status)),
      ))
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
    !["zh-CN", "en-US"].includes(String(value.language)) ||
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
    !Array.isArray(value.tasks)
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
      !(
        session.titleSource === undefined ||
        ["default", "prompt", "native", "manual"].includes(String(session.titleSource))
      ) ||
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
      !optionalString(session.reasoningEffort) ||
      !optionalString(session.agent) ||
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
      !optionalString(session.parentSessionId) ||
      !optionalString(session.nativeSessionId) ||
      !optionalString(session.nativeSessionFile) ||
      !optionalString(session.activeTurnId) ||
      !optionalString(session.error) ||
      !nativeConnection(session.nativeConnection) ||
      !Number.isFinite(session.createdAt) ||
      !Number.isFinite(session.updatedAt) ||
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
        !attachments(message.attachments) ||
        !tools(message.tools) ||
        !(
          message.parts === undefined ||
          (Array.isArray(message.parts) &&
            message.parts.every(
              (part) =>
                record(part) &&
                (part.type === "tool"
                  ? typeof part.toolId === "string"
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
        "waiting-approval",
        "stopping",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ].includes(String(task.status)) ||
      !optionalString(task.result) ||
      !optionalString(task.inputFingerprint) ||
      !Number.isFinite(task.createdAt) ||
      !Number.isFinite(task.updatedAt)
    ) {
      throw new Error("派遣任务记录损坏。");
    }
  }
  const projects = value.projects as WorkbenchProject[];
  const sessions = value.sessions as StoredWorkbenchSession[];
  const tasks = value.tasks as StoredDelegationTask[];
  if (
    new Set(projects.map((project) => project.id)).size !== projects.length ||
    new Set(sessions.map((session) => session.id)).size !== sessions.length ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length
  ) {
    throw new Error("工作台记录标识重复。");
  }
  for (const session of sessions) {
    if (session.nativeConnection && session.nativeConnection.backend !== session.backend)
      throw new Error("原生会话的后端标识无效。");
    if (!projects.some((project) => project.id === session.projectId))
      throw new Error("会话关联的项目不存在。");
    if (!session.parentSessionId) continue;
    const parent = sessions.find((candidate) => candidate.id === session.parentSessionId);
    if (
      !parent ||
      parent.parentSessionId ||
      parent.id === session.id ||
      parent.projectId !== session.projectId
    ) {
      throw new Error("会话的父子关系损坏。");
    }
  }
  for (const task of tasks) {
    const child = sessions.find((session) => session.id === task.childSessionId);
    if (
      !child ||
      child.parentSessionId !== task.parentSessionId ||
      child.backend !== task.backend
    ) {
      throw new Error("派遣任务关联的子会话无效。");
    }
  }
}

/** The new host never reads the old sessions-v1 SQLite databases. */
export class WorkbenchStore {
  readonly filePath: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(readonly directory: string) {
    this.filePath = path.join(directory, "workbench-v1.json");
  }

  async load(): Promise<WorkbenchData> {
    await mkdir(this.directory, { recursive: true });
    let source: string;
    try {
      source = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyWorkbenchData();
      throw error;
    }
    try {
      const data: unknown = JSON.parse(source);
      // Older version 1 stores retain every preference/session when backends are added.
      if (
        record(data) &&
        data.version === 1 &&
        record(data.settings) &&
        record(data.settings.backends)
      ) {
        const defaults = defaultWorkbenchSettings();
        for (const id of ["antigravity", "opencode"] as const)
          if (data.settings.backends[id] === undefined)
            data.settings.backends[id] = defaults.backends[id];
      }
      validateData(data);
      return data;
    } catch (error) {
      // Never replace a corrupt store with an empty one: preserve it for recovery.
      throw new Error(`无法读取工作台数据 ${this.filePath}：${String(error)}`);
    }
  }

  save(data: WorkbenchData): Promise<void> {
    // Serialize now so later streamed mutations cannot change this queued write.
    const payload = `${JSON.stringify(data)}\n`;
    const write = this.writes.then(async () => {
      const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
        await rename(temporary, this.filePath);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  async flush(): Promise<void> {
    await this.writes;
  }
}
