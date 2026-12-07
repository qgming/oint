import { homedir } from "node:os";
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
import { CommandSourceWatcher, commandSources } from "./command-sources";
import { executableCommand } from "./discovery";
import { directoryKey } from "./scheduler";

async function readClaude(executable: string, cwd: string): Promise<AgentCommandCatalog> {
  const command = await executableCommand(executable, []);
  const closed = deferred<void>();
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
  try {
    const initialized = await timeout(
      active.initializationResult(),
      30_000,
      "Claude Code 命令读取超时。",
    );
    return claudeCommands(initialized.commands);
  } finally {
    try {
      await process?.stop();
    } finally {
      closed.resolve();
      active.close();
    }
  }
}

async function readCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  refresh: boolean,
): Promise<AgentCommandCatalog> {
  const executable = info.path;
  if (!executable) throw new Error("CLI 不可用。");
  if (id === "claude") return readClaude(executable, cwd);
  const process =
    id === "antigravity"
      ? await startAntigravity(executable, cwd, info)
      : await OwnedProcess.start(
          executable,
          id === "codex"
            ? ["app-server", "--listen", "stdio://"]
            : id === "pi"
              ? ["--mode", "rpc", "--no-session"]
              : ["acp"],
          cwd,
        );
  const rpc = new JsonTransport(process, id === "pi" ? "pi" : id === "codex" ? "jsonrpc" : "acp");
  let sessionId = "";
  let dispose = "";
  try {
    if (id === "pi") return piCommands((await rpc.request("get_commands")).commands);
    if (id === "codex") {
      await initializeCodex(rpc, executable, cwd);
      rpc.send({ method: "initialized", params: {} });
      return codexCommands(await rpc.request("skills/list", { cwds: [cwd], forceReload: refresh }));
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
      id === "antigravity" ? await initializeAntigravity(rpc, info) : await initializeOpenCode(rpc);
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
      received.promise,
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
    try {
      if (sessionId && dispose) await rpc.request(dispose, { sessionId }, 3000);
    } finally {
      await process.stop();
    }
  }
}

const catalogs = new Map<
  string,
  { value?: AgentCommandCatalog; pending?: Promise<AgentCommandCatalog>; refreshing?: boolean }
>();
const listeners = new Set<(update: AgentCommandCatalogUpdate) => void>();
const watches = new Map<string, CommandSourceWatcher>();

function catalogKey(id: BackendId, info: BackendInfo, cwd: string) {
  return JSON.stringify([
    id,
    info.path,
    info.version,
    directoryKey(cwd),
    info.launchMode,
    info.magpieExecutable,
  ]);
}

/** Stop observing removed projects and CLI identities that are no longer enabled. */
export function syncBackendCommandSources(
  snapshot: Pick<WorkbenchSnapshot, "backends" | "projects" | "sessions" | "settings">,
) {
  const directories = new Set([
    homedir(),
    ...snapshot.projects.map((project) => project.path),
    ...snapshot.sessions.flatMap((session) => (session.cwd ? [session.cwd] : [])),
  ]);
  const valid = new Set(
    snapshot.backends.flatMap((info) =>
      info.available && info.path && snapshot.settings.backends[info.id].enabled !== false
        ? [...directories].map((cwd) => catalogKey(info.id, info, cwd))
        : [],
    ),
  );
  for (const [key, watcher] of watches) {
    if (valid.has(key)) continue;
    watcher.close();
    watches.delete(key);
  }
  for (const key of catalogs.keys()) if (!valid.has(key)) catalogs.delete(key);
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

async function observeCommands(
  key: string,
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  value: AgentCommandCatalog,
) {
  if (!listeners.size) return;
  let watcher = watches.get(key);
  if (!watcher) {
    let reading = false;
    let dirty = false;
    const refresh = async () => {
      dirty = true;
      if (reading) return;
      reading = true;
      try {
        while (dirty && listeners.size && watches.get(key) === watcher) {
          dirty = false;
          const catalog = await readBackendCommands(id, info, cwd, true);
          // Further changes during discovery require one final fresh read.
          if (dirty || watches.get(key) !== watcher) continue;
          const update = {
            backend: id,
            identity: backendCommandCatalogIdentity(info, cwd),
            catalog,
          };
          for (const listener of listeners) listener(update);
        }
      } catch {
        // Keep the last good catalog; explicit refresh can retry a broken CLI.
      } finally {
        reading = false;
      }
    };
    watcher = new CommandSourceWatcher(() => void refresh());
    watches.set(key, watcher);
  }
  await watcher.update(commandSources(id, cwd, value));
}

export function observeBackendCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  value: AgentCommandCatalog,
) {
  return observeCommands(catalogKey(id, info, cwd), id, info, cwd, value);
}

export function readBackendCommands(
  id: BackendId,
  info: BackendInfo,
  cwd: string,
  refresh = false,
): Promise<AgentCommandCatalog> {
  const key = catalogKey(id, info, cwd);
  const existing = catalogs.get(key);
  if (existing?.pending && (!refresh || existing.refreshing)) return existing.pending;
  if (!refresh && existing?.value) {
    const value = existing.value;
    return observeCommands(key, id, info, cwd, value).then(() => value);
  }
  const entry: {
    value?: AgentCommandCatalog;
    pending?: Promise<AgentCommandCatalog>;
    refreshing: boolean;
  } = {
    value: existing?.value,
    refreshing: refresh,
  };
  catalogs.set(key, entry);
  entry.pending = readCommands(id, info, cwd, refresh).then(
    async (value) => {
      entry.value = value;
      if (catalogs.get(key) === entry) await observeCommands(key, id, info, cwd, value);
      entry.pending = undefined;
      return value;
    },
    (error) => {
      entry.pending = undefined;
      throw error;
    },
  );
  return entry.pending;
}
