import { homedir } from "node:os";
import path from "node:path";
import {
  type AgentCommandCatalog,
  type AgentCommandCatalogUpdate,
  type BackendId,
  type BackendInfo,
  backendCommandCatalogIdentity,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { startAntigravity } from "./adapters/antigravity-launch";
import { antigravityError, initializeAntigravity } from "./adapters/antigravity-protocol";
import { claudeQuery, claudeSpawnCommand, claudeSpawnEnvironment } from "./adapters/claude-command";
import { initializeCodex } from "./adapters/codex-protocol";
import { acpCommands, claudeCommands, codexCommands, piCommands } from "./adapters/commands";
import { initializeOpenCode, opencodeError } from "./adapters/opencode-protocol";
import {
  deferred,
  JsonTransport,
  OwnedProcess,
  object,
  spawnOwned,
  string,
  timeout,
} from "./adapters/process";
import { type BackendMetadataCache, backendMetadataCache } from "./backend-metadata-cache";
import { CommandSourceWatcher } from "./command-sources";
import { executableCommand } from "./discovery";
import { metadataContext, metadataScopeKey, metadataSources } from "./metadata-context";
import { sharedMetadataScheduler } from "./metadata-scheduler";
import { workbenchPerformance } from "./performance";
import { cancelledError, directoryKey } from "./scheduler";

const nativeClosers = new Set<() => Promise<void>>();
let runtimeGeneration = 0;

async function readClaude(
  executable: string,
  cwd: string,
  signal: AbortSignal,
): Promise<AgentCommandCatalog> {
  const generation = runtimeGeneration;
  const command = await executableCommand(executable, [], signal);
  signal.throwIfAborted();
  if (generation !== runtimeGeneration) throw cancelledError();
  const closed = deferred<void>();
  const aborted = deferred<never>();
  let process: OwnedProcess | undefined;
  async function* prompt(): AsyncGenerator<never> {
    await closed.promise;
    yield* [];
  }
  const active = claudeQuery({
    prompt: prompt(),
    options: {
      cwd,
      env: command.env,
      pathToClaudeCodeExecutable: command.args[0] || command.executable,
      persistSession: false,
      settingSources: ["user", "project", "local"],
      spawnClaudeCodeProcess: (options) => {
        signal.throwIfAborted();
        if (generation !== runtimeGeneration) throw cancelledError();
        const spawn = claudeSpawnCommand(command, options);
        process = new OwnedProcess(
          spawnOwned(
            spawn.executable,
            spawn.args,
            options.cwd || cwd,
            claudeSpawnEnvironment(command, options),
          ),
        );
        return process.child;
      },
    },
  });
  let activeClosed = false;
  const closeActive = () => {
    if (activeClosed) return;
    activeClosed = true;
    active.close();
  };
  const close = async () => {
    try {
      await process?.stop();
    } finally {
      closed.resolve();
      closeActive();
    }
    nativeClosers.delete(close);
  };
  nativeClosers.add(close);
  const abort = () => {
    aborted.reject(cancelledError());
    closed.resolve();
    closeActive();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const initialized = await timeout(
      Promise.race([active.initializationResult(), aborted.promise]),
      30_000,
      "Claude Code 命令读取超时。",
    );
    return claudeCommands(initialized.commands);
  } finally {
    signal.removeEventListener("abort", abort);
    await close();
  }
}

async function readCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  refresh: boolean,
  signal: AbortSignal,
): Promise<AgentCommandCatalog> {
  signal.throwIfAborted();
  const generation = runtimeGeneration;
  const executable = info.path;
  if (!executable) throw new Error("CLI 不可用。");
  workbenchPerformance.count("metadata.commands.native_reads");
  if (id === "claude") return readClaude(executable, cwd, signal);
  const process =
    id === "antigravity"
      ? await startAntigravity(executable, cwd, info, "", false, signal)
      : await (async () => {
          const command = await executableCommand(
            executable,
            id === "codex"
              ? ["app-server", "--listen", "stdio://"]
              : id === "pi"
                ? ["--mode", "rpc", "--no-session"]
                : ["acp"],
            signal,
          );
          signal.throwIfAborted();
          return new OwnedProcess(spawnOwned(command.executable, command.args, cwd, command.env));
        })();
  if (signal.aborted || generation !== runtimeGeneration) {
    await process.stop();
    throw cancelledError();
  }
  const close = async () => {
    await process.stop();
    nativeClosers.delete(close);
  };
  nativeClosers.add(close);
  const aborted = deferred<never>();
  const abort = () => aborted.reject(cancelledError());
  signal.addEventListener("abort", abort, { once: true });
  const rpc = new JsonTransport(process, id === "pi" ? "pi" : id === "codex" ? "jsonrpc" : "acp");
  let sessionId = "";
  let dispose = "";
  const reading = (async () => {
    try {
      signal.throwIfAborted();
      if (id === "pi") return piCommands((await rpc.request("get_commands")).commands);
      if (id === "codex") {
        await initializeCodex(rpc, executable, cwd, undefined, signal);
        rpc.send({ method: "initialized", params: {} });
        return codexCommands(
          await rpc.request("skills/list", { cwds: [cwd], forceReload: refresh }),
        );
      }
      const updates = new Map<string, AgentCommandCatalog>();
      const received = deferred<AgentCommandCatalog>();
      rpc.onMessage = (message) => {
        if (message.method !== "session/update") return;
        const params = object(message.params);
        const update = object(params.update);
        if (update.sessionUpdate !== "available_commands_update") return;
        const catalog = acpCommands(update.availableCommands);
        updates.set(string(params.sessionId), catalog);
        if (sessionId && params.sessionId === sessionId) received.resolve(catalog);
      };
      const capabilities =
        id === "antigravity"
          ? await initializeAntigravity(rpc, info)
          : await initializeOpenCode(rpc);
      const sessions = object(capabilities.sessionCapabilities);
      dispose =
        sessions.delete !== undefined
          ? "session/delete"
          : sessions.close !== undefined
            ? "session/close"
            : "";
      const session = await rpc.request("session/new", { cwd, mcpServers: [] });
      sessionId = string(session.sessionId);
      if (!sessionId) throw new Error("CLI 未返回命令会话 ID。");
      if (Array.isArray(session.availableCommands)) return acpCommands(session.availableCommands);
      const initial = updates.get(sessionId);
      if (initial) return initial;
      return await timeout(
        Promise.race([received.promise, aborted.promise]),
        3000,
        "CLI 未提供可用命令列表。 / CLI did not provide an available command list.",
      );
    } catch (error) {
      throw id === "antigravity"
        ? antigravityError(error, info)
        : id === "opencode"
          ? opencodeError(error)
          : error;
    } finally {
      if (sessionId && dispose && !signal.aborted) await rpc.request(dispose, { sessionId }, 3000);
    }
  })();
  try {
    signal.throwIfAborted();
    return await Promise.race([reading, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      await close();
    } finally {
      // Codex --version releases its slot only after the helper closes.
      await reading.catch(() => undefined);
    }
  }
}

const CATALOG_TTL = 24 * 60 * 60 * 1000;

interface CommandCatalogEntry {
  key: string;
  id: BackendId;
  info: BackendInfo;
  cwd: string;
  runtimeGeneration: number;
  generation: number;
  controllers: Set<AbortController>;
  value?: AgentCommandCatalog;
  identity: string;
  updatedAt: number;
  dirty: boolean;
  error: string;
  failedIdentity?: string;
  retryAt: number;
  failures: number;
  verifyAgain: boolean;
  pending?: Promise<AgentCommandCatalog>;
  forced?: boolean;
  checking?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  published?: string;
}

const catalogs = new Map<string, CommandCatalogEntry>();
const listeners = new Set<(update: AgentCommandCatalogUpdate) => void>();
const watches = new Map<string, CommandSourceWatcher>();
const retiredRequests = new Map<string, Promise<unknown>>();
let cache: BackendMetadataCache | undefined;

function catalogKey(id: BackendId, info: BackendInfo, cwd: string) {
  return metadataScopeKey(id, info.path ?? "", cwd, info);
}

function current(entry: CommandCatalogEntry) {
  return entry.runtimeGeneration === runtimeGeneration && catalogs.get(entry.key) === entry;
}

function retire(entry: CommandCatalogEntry) {
  for (const controller of entry.controllers) controller.abort();
  if (entry.timer) clearTimeout(entry.timer);
  watches.get(entry.key)?.close();
  watches.delete(entry.key);
  if (catalogs.get(entry.key) === entry) catalogs.delete(entry.key);
  if (entry.pending) {
    const pending = entry.pending;
    retiredRequests.set(entry.key, pending);
    void pending
      .finally(() => {
        if (retiredRequests.get(entry.key) === pending) retiredRequests.delete(entry.key);
      })
      .catch(() => undefined);
  }
}

function syncCache() {
  const configured = backendMetadataCache();
  if (configured === cache) return;
  for (const entry of catalogs.values()) retire(entry);
  cache = configured;
}

function getEntry(id: BackendId, info: BackendInfo, cwd: string): CommandCatalogEntry {
  syncCache();
  const key = catalogKey(id, info, cwd);
  let entry = catalogs.get(key);
  if (
    entry &&
    info.available &&
    backendCommandCatalogIdentity(entry.info, cwd) !== backendCommandCatalogIdentity(info, cwd)
  ) {
    retire(entry);
    entry = undefined;
  }
  if (!entry) {
    const saved = cache?.peek("commands", key);
    entry = {
      key,
      id,
      info: structuredClone(info),
      cwd,
      runtimeGeneration,
      generation: 0,
      controllers: new Set(),
      value: saved?.value,
      identity: saved?.identity ?? "",
      updatedAt: saved?.updatedAt ?? 0,
      dirty: !saved,
      error: "",
      retryAt: 0,
      failures: 0,
      verifyAgain: false,
    };
    catalogs.set(key, entry);
  } else entry.info = structuredClone(info);
  return entry;
}

function catalog(entry: CommandCatalogEntry): AgentCommandCatalog {
  if (!entry.value)
    throw new Error("CLI 尚未提供命令目录。 / CLI has not provided a command catalog.");
  return {
    commands: entry.value.commands,
    metadata: {
      identity: entry.identity,
      updatedAt: entry.updatedAt,
      stale: entry.dirty || Date.now() - entry.updatedAt >= CATALOG_TTL,
      refreshing: Boolean(entry.pending),
      ...(entry.error ? { error: entry.error } : {}),
    },
  };
}

function publish(entry: CommandCatalogEntry) {
  if (!current(entry) || !entry.value) return;
  const value = catalog(entry);
  const serialized = JSON.stringify(value);
  if (entry.published === serialized) return;
  entry.published = serialized;
  const update = {
    backend: entry.id,
    identity: backendCommandCatalogIdentity(entry.info, entry.cwd),
    catalog: value,
  };
  for (const listener of listeners) {
    try {
      listener(update);
    } catch (error) {
      console.warn("CLI 命令目录订阅失败：", error);
    }
  }
}

function schedule(entry: CommandCatalogEntry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = undefined;
  if (!current(entry) || (!entry.value && !entry.retryAt)) return;
  const at = entry.value ? Math.max(entry.updatedAt + CATALOG_TTL, entry.retryAt) : entry.retryAt;
  entry.timer = setTimeout(
    () => {
      entry.timer = undefined;
      if (Date.now() < at) {
        schedule(entry);
        return;
      }
      void check(entry);
    },
    Math.max(1, at - Date.now()),
  );
  entry.timer.unref?.();
}

export interface BackendCommandSourcesState
  extends Pick<WorkbenchSnapshot, "backends" | "settings"> {
  projects: Array<{ path: string }>;
  sessions: Array<{ cwd?: string }>;
}

/** Stop observing removed projects and CLI identities that are no longer enabled. */
export function syncBackendCommandSources(snapshot: BackendCommandSourcesState) {
  const directories = new Set([
    homedir(),
    ...snapshot.projects.map((project) => project.path),
    ...snapshot.sessions.flatMap((session) => (session.cwd ? [session.cwd] : [])),
  ]);
  const valid = new Map(
    snapshot.backends.flatMap((info) =>
      info.path && snapshot.settings.backends[info.id].enabled !== false
        ? [...directories].map((cwd) => [catalogKey(info.id, info, cwd), info] as const)
        : [],
    ),
  );
  for (const entry of catalogs.values()) {
    const info = valid.get(entry.key);
    if (
      !info ||
      (info.available &&
        backendCommandCatalogIdentity(info, entry.cwd) !==
          backendCommandCatalogIdentity(entry.info, entry.cwd))
    )
      retire(entry);
    else entry.info = structuredClone(info);
  }
}

/** A failed installation restores only previously loaded, still-valid command contexts. */
export function captureBackendCommandRecovery(): (state: BackendCommandSourcesState) => void {
  syncCache();
  const saved = [...catalogs.values()].map((entry) =>
    structuredClone({
      key: entry.key,
      id: entry.id,
      info: entry.info,
      cwd: entry.cwd,
      value: entry.value,
      identity: entry.identity,
      updatedAt: entry.updatedAt,
      dirty: entry.dirty,
      error: entry.error,
      failedIdentity: entry.failedIdentity,
      retryAt: entry.retryAt,
      failures: entry.failures,
    }),
  );
  let restored = false;
  return (state) => {
    if (restored) return;
    restored = true;
    syncCache();
    const directories = new Set([
      directoryKey(homedir()),
      ...state.projects.map((project) => directoryKey(project.path)),
      ...state.sessions.flatMap((session) => (session.cwd ? [directoryKey(session.cwd)] : [])),
    ]);
    for (const snapshot of saved) {
      const info = state.backends.find((backend) => backend.id === snapshot.id);
      const preference = state.settings.backends[snapshot.id];
      const configured = preference.executable.trim();
      if (
        !info?.path ||
        preference.enabled === false ||
        !directories.has(directoryKey(snapshot.cwd)) ||
        directoryKey(info.path) !== directoryKey(snapshot.info.path ?? "") ||
        (path.isAbsolute(configured) &&
          directoryKey(configured) !== directoryKey(snapshot.info.path ?? "")) ||
        (snapshot.info.version && info.version && snapshot.info.version !== info.version) ||
        (snapshot.info.catalogIdentity &&
          info.catalogIdentity &&
          snapshot.info.catalogIdentity !== info.catalogIdentity)
      )
        continue;
      if (snapshot.id === "antigravity") {
        if ((preference.launchMode ?? "direct") !== (snapshot.info.launchMode ?? "direct"))
          continue;
        if (snapshot.info.launchMode === "magpie") {
          const launcher = info.magpieExecutable;
          const configuredLauncher = preference.magpieExecutable?.trim() ?? "";
          if (
            (launcher &&
              directoryKey(launcher) !== directoryKey(snapshot.info.magpieExecutable ?? "")) ||
            (path.isAbsolute(configuredLauncher) &&
              directoryKey(configuredLauncher) !==
                directoryKey(snapshot.info.magpieExecutable ?? ""))
          )
            continue;
        }
      }
      const latest = {
        ...snapshot.info,
        ...info,
        version: info.version ?? snapshot.info.version,
        catalogIdentity: info.catalogIdentity ?? snapshot.info.catalogIdentity,
        launchMode: snapshot.info.launchMode,
        magpieExecutable: snapshot.info.magpieExecutable,
      };
      const existing = catalogs.get(snapshot.key);
      const entry = getEntry(snapshot.id, latest, snapshot.cwd);
      if (
        !existing &&
        (!entry.value || (snapshot.value && snapshot.updatedAt >= entry.updatedAt))
      ) {
        Object.assign(entry, snapshot, { info: latest });
      }
      publish(entry);
      // Reattach watches even for failed initial reads, and restore the original TTL/backoff.
      void observeCommands(entry).catch(() => undefined);
      schedule(entry);
      void check(entry, true);
    }
  };
}

export function subscribeBackendCommands(listener: (update: AgentCommandCatalogUpdate) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      for (const watcher of watches.values()) watcher.close();
      watches.clear();
    }
  };
}

async function observeCommands(entry: CommandCatalogEntry) {
  if (!listeners.size || !current(entry)) return;
  let watcher = watches.get(entry.key);
  if (!watcher) {
    watcher = new CommandSourceWatcher(() => {
      if (!current(entry)) return;
      // Windows may report creation, rename and write for the same edit.
      // Re-check actual markers after an active read rather than counting events.
      entry.verifyAgain = true;
      entry.retryAt = 0;
      void check(entry);
    });
    watches.set(entry.key, watcher);
  }
  await watcher.update(
    metadataSources(entry.id, entry.cwd, entry.value).filter((source) => !source.volatile),
  );
}

export function observeBackendCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  value: AgentCommandCatalog,
) {
  seedBackendCommands(id, info, cwd, value);
  return observeCommands(getEntry(id, info, cwd));
}

/** A restored session list is immediately readable; only a verified disk entry is fresh. */
export function seedBackendCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  value: AgentCommandCatalog,
) {
  const entry = getEntry(id, info, cwd);
  if (entry.value) return;
  entry.value = { commands: structuredClone(value.commands) };
  entry.identity = value.metadata?.identity ?? "";
  entry.updatedAt = value.metadata?.updatedAt ?? 0;
  entry.dirty = true;
}

async function check(entry: CommandCatalogEntry, verifySources = false): Promise<void> {
  if (
    !current(entry) ||
    entry.checking ||
    entry.pending ||
    (Date.now() < entry.retryAt && !verifySources)
  )
    return;
  entry.verifyAgain = false;
  let checking!: Promise<void>;
  checking = (async () => {
    try {
      const context = await metadataContext(
        entry.id,
        entry.info.path ?? "",
        entry.cwd,
        entry.info,
        entry.value,
      );
      if (!current(entry)) return;
      entry.dirty ||= context.identity !== entry.identity;
      const attemptedIdentity = entry.failedIdentity ?? (entry.value ? entry.identity : undefined);
      if (verifySources && attemptedIdentity && context.identity !== attemptedIdentity)
        entry.retryAt = 0;
      if (
        (entry.dirty || Date.now() - entry.updatedAt >= CATALOG_TTL) &&
        Date.now() >= entry.retryAt
      )
        void fetchCatalog(entry, false).catch(() => undefined);
      else {
        await observeCommands(entry);
        schedule(entry);
      }
    } catch (error) {
      if (!current(entry)) return;
      entry.error = error instanceof Error ? error.message : String(error);
      entry.dirty = true;
      entry.retryAt = Date.now() + 30_000;
      publish(entry);
      schedule(entry);
    } finally {
      if (entry.checking === checking) entry.checking = undefined;
      if (entry.verifyAgain && current(entry) && !entry.pending) void check(entry);
    }
  })();
  entry.checking = checking;
  await checking;
}

function fetchCatalog(entry: CommandCatalogEntry, force: boolean): Promise<AgentCommandCatalog> {
  if (entry.pending && (!force || entry.forced)) return entry.pending;
  const generation = ++entry.generation;
  const controller = new AbortController();
  entry.controllers.add(controller);
  const activeCache = cache;
  const cacheGeneration = activeCache?.begin("commands", entry.key);
  const info = structuredClone(entry.info);
  let attemptedIdentity: string | undefined;
  entry.forced = force;
  entry.error = "";
  const request = (async () => {
    const retired = retiredRequests.get(entry.key);
    if (retired) await retired.catch(() => undefined);
    if (!current(entry)) throw cancelledError();
    const value = await sharedMetadataScheduler().run(
      `commands:${entry.key}`,
      async () => {
        if (!current(entry)) throw cancelledError();
        if (!info.available || !info.path)
          throw new Error(info.error || "CLI 不可用。 / CLI unavailable.");
        // Compare the same known source set around a read. Newly advertised
        // paths enter the saved identity only after their parent/config sources
        // have remained unchanged, avoiding false changes on every first read.
        for (let attempt = 0; ; attempt++) {
          const sources = entry.value;
          const before = await metadataContext(entry.id, info.path, entry.cwd, info, sources);
          if (!current(entry)) throw cancelledError();
          attemptedIdentity = before.identity;
          const value = await readCommands(
            entry.id,
            info,
            entry.cwd,
            force || entry.dirty,
            controller.signal,
          );
          const [after, savedContext] = await Promise.all([
            metadataContext(entry.id, info.path, entry.cwd, info, sources),
            metadataContext(entry.id, info.path, entry.cwd, info, value),
          ]);
          if (!current(entry)) throw cancelledError();
          if (
            before.installationFingerprint !== after.installationFingerprint ||
            before.configurationFingerprint !== after.configurationFingerprint
          ) {
            if (generation !== entry.generation) return value;
            if (attempt === 0) continue;
            throw new Error(
              "CLI 配置在读取期间发生变化，请重试。 / CLI configuration changed while reading. Retry.",
            );
          }
          if (generation === entry.generation) {
            if (!current(entry) || generation !== entry.generation) return value;
            entry.value = { commands: structuredClone(value.commands) };
            entry.identity = savedContext.identity;
            entry.updatedAt = Date.now();
            entry.dirty = false;
            entry.failedIdentity = undefined;
            entry.failures = 0;
            entry.retryAt = 0;
            if (activeCache === cache && cacheGeneration !== undefined) {
              try {
                const saved = await activeCache?.put(
                  "commands",
                  entry.key,
                  entry.identity,
                  entry.value,
                  cacheGeneration,
                );
                if (
                  saved &&
                  current(entry) &&
                  generation === entry.generation &&
                  activeCache === cache
                ) {
                  const persisted = activeCache?.peek("commands", entry.key);
                  if (persisted?.identity === entry.identity)
                    entry.updatedAt = Math.max(entry.updatedAt, persisted.updatedAt);
                }
              } catch (error) {
                console.warn("CLI 命令目录缓存保存失败：", error);
              }
            }
          }
          return value;
        }
      },
      { force, priority: force ? 0 : entry.value ? 2 : 1 },
    );
    if (!current(entry)) throw cancelledError();
    if (generation !== entry.generation) return { commands: value.commands };
    entry.pending = undefined;
    entry.forced = false;
    await observeCommands(entry);
    schedule(entry);
    publish(entry);
    if (entry.dirty || entry.verifyAgain) void check(entry);
    return catalog(entry);
  })()
    .catch(async (error: unknown) => {
      if (current(entry) && generation === entry.generation) {
        entry.pending = undefined;
        entry.forced = false;
        entry.error = error instanceof Error ? error.message : String(error);
        entry.failedIdentity = attemptedIdentity;
        entry.failures++;
        entry.retryAt = Date.now() + Math.min(5 * 60_000, 30_000 * 2 ** (entry.failures - 1));
        publish(entry);
        schedule(entry);
        await observeCommands(entry).catch(() => undefined);
      }
      throw error;
    })
    .finally(() => {
      entry.controllers.delete(controller);
    });
  entry.pending = request;
  // Mark the existing list as updating without replacing its contents.
  publish(entry);
  return request;
}

export function readBackendCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  refresh = false,
): Promise<AgentCommandCatalog> {
  const entry = getEntry(id, info, cwd);
  if (refresh) return fetchCatalog(entry, true);
  if (entry.value) {
    void observeCommands(entry).catch(() => undefined);
    void check(entry);
    return Promise.resolve(catalog(entry));
  }
  if (!entry.pending && Date.now() < entry.retryAt)
    return Promise.reject(new Error(entry.error || "CLI 不可用。 / CLI unavailable."));
  return fetchCatalog(entry, false);
}

/** Drain native catalog processes and watches; a cancelled update can read again. */
export async function disposeBackendCommands(): Promise<void> {
  runtimeGeneration++;
  for (const entry of catalogs.values()) retire(entry);
  const pending = [...retiredRequests.values()];
  const results = await Promise.allSettled([...nativeClosers].map((close) => close()));
  await Promise.allSettled(pending);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
