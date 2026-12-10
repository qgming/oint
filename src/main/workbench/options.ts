import { homedir } from "node:os";
import path from "node:path";
import { filterEscalatingDefaultMode, resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import type {
  BackendId,
  BackendInfo,
  BackendLaunchConfiguration,
  BackendOptions,
  Choice,
  ModelChoice,
  WorkbenchProject,
  WorkbenchSession,
  WorkbenchSettings,
} from "@/shared/workbench";
import { startAntigravity } from "./adapters/antigravity-launch";
import {
  antigravityError,
  antigravityOptions,
  configureAntigravity,
  initializeAntigravity,
} from "./adapters/antigravity-protocol";
import { claudeQuery, claudeSpawnCommand, claudeSpawnEnvironment } from "./adapters/claude-command";
import { initializeCodex } from "./adapters/codex-protocol";
import { readOpenCodeOptions } from "./adapters/opencode-options";
import {
  array,
  cancelled,
  deferred,
  type JsonObject,
  JsonTransport,
  OwnedProcess,
  object,
  spawnOwned,
  string,
  timeout,
} from "./adapters/process";
import { type BackendMetadataCache, backendMetadataCache } from "./backend-metadata-cache";
import { codexDefaultPermission, codexPermissionModes } from "./codex-permissions";
import { CommandSourceWatcher } from "./command-sources";
import { backendInfo, executableCommand, runLocalCommand } from "./discovery";
import { metadataContext, metadataScopeKey, metadataSources } from "./metadata-context";
import { sharedMetadataScheduler } from "./metadata-scheduler";
import { workbenchPerformance } from "./performance";
import { directoryKey } from "./scheduler";

function choices<T extends Choice>(items: T[]): T[] {
  return [...new Map(items.filter((item) => item.id).map((item) => [item.id, item])).values()];
}

export function claudePermissionModes(help: string): Choice[] {
  const section = help.match(/--permission-mode\s+<[^>]+>([\s\S]*?)(?=\r?\n\s+--|$)/)?.[1];
  const supported = section?.match(/choices:\s*([\s\S]*?)\)/)?.[1] ?? "";
  return choices(
    [...supported.matchAll(/"([^"]+)"/g)].map((match) => {
      const id = match[1] === "manual" ? "default" : (match[1] ?? "");
      return { id, label: id };
    }),
  );
}

async function claudeOptions(
  executable: string,
  cwd: string,
  signal: AbortSignal,
): Promise<BackendOptions> {
  const command = await executableCommand(executable, [], signal);
  signal.throwIfAborted();
  const inputClosed = deferred<void>();
  const aborted = deferred<never>();
  let process: OwnedProcess | undefined;
  async function* prompt(): AsyncGenerator<never> {
    await inputClosed.promise;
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
      // Catalog discovery never sends a prompt or connects project MCP servers.
      extraArgs: { "strict-mcp-config": null },
      spawnClaudeCodeProcess: (options) => {
        signal.throwIfAborted();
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
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    active.close();
  };
  const abort = () => {
    aborted.reject(signal.reason ?? cancelled());
    inputClosed.resolve();
    close();
  };
  signal.addEventListener("abort", abort, { once: true });
  const help = runLocalCommand(executable, ["--help"], { cwd, signal });
  try {
    signal.throwIfAborted();
    const [initialized, resolved, output] = await Promise.race([
      Promise.all([
        timeout(
          Promise.race([active.initializationResult(), aborted.promise]),
          30_000,
          "Claude Code 配置读取超时。",
        ),
        resolveSettings({ cwd, settingSources: ["user", "project", "local"] }),
        help,
      ]),
      aborted.promise,
    ]);
    const settings = filterEscalatingDefaultMode(resolved);
    const models = initialized.models.filter((model) => model.value !== "default");
    const modes = claudePermissionModes(output).filter(
      (mode) =>
        !(
          mode.id === "bypassPermissions" &&
          settings.permissions?.disableBypassPermissionsMode === "disable"
        ) &&
        !(
          mode.id === "auto" &&
          (settings.disableAutoMode === "disable" ||
            settings.permissions?.disableAutoMode === "disable" ||
            !models.some((model) => model.supportsAutoMode === true))
        ),
    );
    const configured =
      string(settings.env?.ANTHROPIC_MODEL) || processEnvModel() || settings.model || "";
    return {
      models: choices(
        models.map((model) => ({
          id: model.value,
          label: model.displayName,
          description: model.description,
          aliases: model.resolvedModel ? [model.resolvedModel] : [],
          reasoningEfforts: model.supportedEffortLevels ?? [],
          ...(typeof model.supportsAutoMode === "boolean"
            ? { supportsAutoMode: model.supportsAutoMode }
            : {}),
        })),
      ),
      permissionModes: modes,
      defaultModel:
        configured ||
        initialized.models.find((model) => model.value === "default")?.resolvedModel ||
        "",
      defaultPermission:
        string(settings.permissions?.defaultMode) === "manual"
          ? "default"
          : settings.permissions?.defaultMode || "default",
      defaultReasoningEffort: String(settings.effortLevel ?? ""),
    };
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      await process?.stop();
    } finally {
      inputClosed.resolve();
      close();
      // A cancelled --help probe must close before releasing the scheduler slot.
      await help.catch(() => undefined);
    }
  }
}

async function catalogProcess<T>(
  start: () => Promise<OwnedProcess>,
  signal: AbortSignal,
  read: (process: OwnedProcess) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const process = await start();
  const aborted = deferred<never>();
  const abort = () => aborted.reject(signal.reason ?? cancelled());
  signal.addEventListener("abort", abort, { once: true });
  let reading: Promise<T> | undefined;
  try {
    signal.throwIfAborted();
    reading = read(process);
    return await Promise.race([reading, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
    await process.stop();
    // Initialization can also own an abortable --version probe. Keep the slot
    // until it and the remaining RPC promises have settled after native exit.
    await reading?.catch(() => undefined);
  }
}

async function startOwnedCatalog(
  executable: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
) {
  const command = await executableCommand(executable, args, signal);
  signal.throwIfAborted();
  return new OwnedProcess(spawnOwned(command.executable, command.args, cwd, command.env));
}

function processEnvModel(): string {
  return process.env.ANTHROPIC_MODEL || "";
}

async function pages(
  rpc: JsonTransport,
  method: string,
  params: JsonObject,
): Promise<JsonObject[]> {
  const items: JsonObject[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await rpc.request(method, {
      ...params,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...array(page.data).map(object));
    cursor = string(page.nextCursor) || undefined;
    if (cursor && (seen.has(cursor) || items.length > 10_000))
      throw new Error("CLI 列表分页无效。");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}

async function codexOptions(
  executable: string,
  cwd: string,
  signal: AbortSignal,
): Promise<BackendOptions> {
  return catalogProcess(
    () => startOwnedCatalog(executable, ["app-server", "--listen", "stdio://"], cwd, signal),
    signal,
    async (process) => {
      const rpc = new JsonTransport(process, "jsonrpc");
      await initializeCodex(rpc, executable, cwd, undefined, signal);
      rpc.send({ method: "initialized", params: {} });
      const [models, permissions, response, requirements, features] = await Promise.all([
        pages(rpc, "model/list", {}),
        pages(rpc, "permissionProfile/list", { cwd }).catch(() => undefined),
        rpc.request("config/read", { cwd, includeLayers: true }),
        rpc.request("configRequirements/read").catch(() => undefined),
        pages(rpc, "experimentalFeature/list", {}).catch(() => undefined),
      ]);
      const config = object(response.config);
      const defaultModel =
        string(config.model) || string(models.find((model) => model.isDefault)?.model);
      const listed: ModelChoice[] = models.map((model) => ({
        id: string(model.model) || string(model.id),
        label: string(model.displayName) || string(model.model),
        description: string(model.description),
        reasoningEfforts: array(model.supportedReasoningEfforts)
          .map((effort) => string(object(effort).reasoningEffort))
          .filter(Boolean),
        defaultReasoningEffort: string(model.defaultReasoningEffort),
      }));
      // A configured custom provider may select a model absent from its catalog.
      if (defaultModel && !listed.some((model) => model.id === defaultModel))
        listed.push({ id: defaultModel, label: defaultModel, description: "" });
      return {
        models: choices(listed),
        permissionModes: choices(codexPermissionModes(permissions, requirements, features, config)),
        defaultModel,
        defaultReasoningEffort: string(config.model_reasoning_effort),
        defaultPermission: codexDefaultPermission(config, response.layers, requirements),
      };
    },
  );
}

async function startPiCatalog(
  executable: string,
  cwd: string,
  model = "",
  signal?: AbortSignal,
): Promise<OwnedProcess> {
  const args = [
    "--mode",
    "rpc",
    "--no-session",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    ...(model ? ["--model", model] : []),
  ];
  return signal
    ? startOwnedCatalog(executable, args, cwd, signal)
    : OwnedProcess.start(executable, args, cwd);
}

/** A fresh, non-persisted Pi session resolves per-model defaults without old session overrides. */
export async function readPiDefaults(executable: string, cwd: string, model: string) {
  const process = await startPiCatalog(executable, cwd, model);
  try {
    const state = await new JsonTransport(process, "pi").request("get_state");
    const selected = object(state.model);
    return {
      model:
        string(selected.provider) && string(selected.id)
          ? `${string(selected.provider)}/${string(selected.id)}`
          : "",
      reasoningEffort: string(state.thinkingLevel),
    };
  } finally {
    await process.stop();
  }
}

async function piOptions(
  executable: string,
  cwd: string,
  signal: AbortSignal,
): Promise<BackendOptions> {
  const modelId = (model: JsonObject) =>
    string(model.provider) && string(model.id)
      ? `${string(model.provider)}/${string(model.id)}`
      : "";
  return catalogProcess(
    () => startPiCatalog(executable, cwd, "", signal),
    signal,
    async (process) => {
      const rpc = new JsonTransport(process, "pi");
      const [available, state] = await Promise.all([
        rpc.request("get_available_models"),
        rpc.request("get_state"),
      ]);
      const models = array(available.models).map(object);
      const selected = object(state.model);
      if (modelId(selected) && !models.some((model) => modelId(model) === modelId(selected)))
        models.push(selected);
      return {
        models: choices(
          models.map((model) => ({
            id: modelId(model),
            label: `${string(model.name) || string(model.id)} · ${string(model.provider)}`,
            reasoningEfforts: piReasoningEfforts(model),
          })),
        ),
        // Pi has no native permission-mode enumeration; extensions retain their own rules.
        permissionModes: [],
        defaultModel: modelId(selected),
        defaultPermission: "",
        defaultReasoningEffort: string(state.thinkingLevel),
      };
    },
  );
}

/** Mirrors Pi's getSupportedThinkingLevels over the CLI's own model metadata. */
export function piReasoningEfforts(model: JsonObject): string[] {
  if (!model.reasoning) return [];
  const mapping = object(model.thinkingLevelMap);
  return ["off", "minimal", "low", "medium", "high", "xhigh", "max"].filter(
    (level) =>
      mapping[level] !== null &&
      (!["xhigh", "max"].includes(level) || mapping[level] !== undefined),
  );
}

async function readAntigravityOptions(
  executable: string,
  cwd: string,
  launch: BackendLaunchConfiguration,
  signal: AbortSignal,
): Promise<BackendOptions> {
  try {
    return await catalogProcess(
      () => startAntigravity(executable, cwd, launch, "", false, signal),
      signal,
      async (process) => {
        const rpc = new JsonTransport(process, "acp");
        const capabilities = await initializeAntigravity(rpc, launch);
        const session = await rpc.request("session/new", { cwd, mcpServers: [] });
        if (!string(session.sessionId)) throw new Error("Antigravity CLI 未返回配置会话 ID。");
        const options = antigravityOptions(session);
        let current = session;
        // Model changes can alter thought-level choices. Read each model's actual
        // config in this empty session; the shared catalog caches the result.
        if (Array.isArray(session.configOptions)) {
          for (const model of options.models) {
            if (model.id !== options.defaultModel) {
              current = await configureAntigravity(rpc, string(session.sessionId), current, {
                model: model.id,
                permissionMode: "",
              });
            }
            const native = antigravityOptions(
              model.id === options.defaultModel ? session : current,
            );
            model.reasoningEfforts =
              native.models.find((item) => item.id === model.id)?.reasoningEfforts ?? [];
            model.defaultReasoningEffort = native.defaultReasoningEffort;
          }
        }
        if (object(capabilities.sessionCapabilities).close !== undefined)
          await rpc.request("session/close", { sessionId: session.sessionId });
        return options;
      },
    );
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? cancelled();
    throw antigravityError(error, launch);
  }
}

type CatalogLaunch = BackendLaunchConfiguration &
  Partial<Pick<BackendInfo, "version" | "catalogIdentity">>;

export interface OptionsCatalogUpdate {
  backend: BackendId;
  info: BackendInfo;
  cwd: string;
  options: BackendOptions;
}

export interface BackendOptionSourcesState {
  backends: BackendInfo[];
  projects: Array<Pick<WorkbenchProject, "path">>;
  sessions: Array<Pick<WorkbenchSession, "cwd">>;
  settings: WorkbenchSettings;
}

const CATALOG_TTL = 24 * 60 * 60 * 1000;
const MAX_CATALOGS = 256;

interface CatalogEntry {
  key: string;
  backend: BackendId;
  executable: string;
  cwd: string;
  launch: CatalogLaunch;
  controller: AbortController;
  retired: boolean;
  options?: BackendOptions;
  identity?: string;
  updatedAt: number;
  lastUsedAt: number;
  generation: number;
  stale: boolean;
  error?: string;
  failedIdentity?: string;
  cacheError?: string;
  cacheRetryAt: number;
  failures: number;
  retryAt: number;
  request?: Promise<BackendOptions>;
  forced?: Promise<BackendOptions>;
  validating?: Promise<void>;
  watcher?: CommandSourceWatcher;
  changedDuringRead?: boolean;
  verifyAgain: boolean;
}
const catalogs = new Map<string, CatalogEntry>();
const listeners = new Set<(update: OptionsCatalogUpdate) => void>();
const retired = new Set<Promise<void>>();
let owner: BackendMetadataCache | undefined;

function current(entry: CatalogEntry) {
  return catalogs.get(entry.key) === entry;
}

function launchSignature(launch: CatalogLaunch) {
  return JSON.stringify([
    launch.version,
    launch.catalogIdentity,
    launch.launchMode,
    launch.magpieExecutable,
  ]);
}

function metadata(entry: CatalogEntry): BackendOptions["metadata"] {
  const error = entry.error ?? entry.cacheError;
  return {
    identity: entry.identity ?? entry.key,
    updatedAt: entry.updatedAt,
    stale: entry.stale,
    refreshing: Boolean(entry.request || entry.forced),
    ...(error ? { error } : {}),
  };
}

function publish(entry: CatalogEntry) {
  if (!current(entry) || !entry.options) return;
  entry.options = { ...entry.options, metadata: metadata(entry) };
  const info: BackendInfo = {
    ...backendInfo(entry.backend),
    available: true,
    ...entry.launch,
    path: entry.executable,
  };
  for (const listener of listeners) {
    try {
      listener({ backend: entry.backend, info, cwd: entry.cwd, options: entry.options });
    } catch {
      // A renderer subscriber cannot break native discovery or persistence.
    }
  }
}

function closeEntry(entry: CatalogEntry) {
  if (entry.retired) return;
  entry.retired = true;
  entry.generation++;
  entry.controller.abort(cancelled());
  entry.watcher?.close();
  entry.watcher = undefined;
  const drain = Promise.allSettled(
    [entry.request, entry.forced, entry.validating].filter(Boolean),
  ).then(() => undefined);
  retired.add(drain);
  void drain.finally(() => retired.delete(drain));
}

function syncOwner() {
  const cache = backendMetadataCache();
  if (owner === cache) return;
  for (const entry of catalogs.values()) closeEntry(entry);
  catalogs.clear();
  owner = cache;
}

function getEntry(id: BackendId, executable: string, cwd: string, launch: CatalogLaunch) {
  syncOwner();
  const key = metadataScopeKey(id, executable, cwd, launch);
  let entry = catalogs.get(key);
  if (!entry) {
    const saved = owner?.peek("options", key);
    entry = {
      key,
      backend: id,
      executable,
      cwd,
      launch: { ...launch },
      controller: new AbortController(),
      retired: false,
      options: saved?.value,
      identity: saved?.identity,
      updatedAt: saved?.updatedAt ?? 0,
      lastUsedAt: Date.now(),
      generation: 0,
      stale: Boolean(saved && Date.now() - saved.updatedAt >= CATALOG_TTL),
      cacheRetryAt: 0,
      failures: 0,
      retryAt: 0,
      verifyAgain: false,
    };
    if (entry.options) entry.options = { ...entry.options, metadata: metadata(entry) };
    catalogs.set(key, entry);
    if (catalogs.size > MAX_CATALOGS) {
      const oldest = [...catalogs.values()]
        .filter((item) => item !== entry && !item.request && !item.forced)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      if (oldest) {
        closeEntry(oldest);
        catalogs.delete(oldest.key);
      }
    }
  } else if (launchSignature(entry.launch) !== launchSignature(launch)) {
    entry.launch = { ...launch };
    entry.generation++;
    entry.stale = true;
    entry.retryAt = 0;
    entry.changedDuringRead = Boolean(entry.request || entry.forced);
    publish(entry);
  }
  entry.lastUsedAt = Date.now();
  return entry;
}

function nativeOptions(entry: CatalogEntry, launch: CatalogLaunch, signal: AbortSignal) {
  if (workbenchPerformance.enabled) {
    workbenchPerformance.count("metadata.options.native_reads");
    workbenchPerformance.count(`metadata.options.${entry.backend}.native_reads`);
  }
  return entry.backend === "claude"
    ? claudeOptions(entry.executable, entry.cwd, signal)
    : entry.backend === "codex"
      ? codexOptions(entry.executable, entry.cwd, signal)
      : entry.backend === "antigravity"
        ? readAntigravityOptions(entry.executable, entry.cwd, launch, signal)
        : entry.backend === "opencode"
          ? readOpenCodeOptions(entry.executable, entry.cwd, signal)
          : piOptions(entry.executable, entry.cwd, signal);
}

async function observe(entry: CatalogEntry) {
  if (!current(entry) || !listeners.size) return;
  if (!entry.watcher) {
    entry.watcher = new CommandSourceWatcher(() => {
      if (!current(entry) || !listeners.size) return;
      // Re-check markers: native CLIs may touch authentication/configuration
      // while reading it, and an unchanged source must not cause another process.
      entry.verifyAgain = true;
      void validate(entry).catch(() => undefined);
    });
  }
  await entry.watcher.update(
    metadataSources(entry.backend, entry.cwd).filter((source) => !source.volatile),
  );
}

function requestOptions(
  entry: CatalogEntry,
  force: boolean,
  priority = force ? 0 : 1,
  followup = false,
): Promise<BackendOptions> {
  if (entry.forced) return entry.forced;
  if (entry.request && !force) return entry.request;
  const generation = ++entry.generation;
  const cache = owner;
  const cacheGeneration = cache?.begin("options", entry.key);
  entry.error = undefined;
  let attemptedIdentity: string | undefined;
  let request!: Promise<BackendOptions>;
  const queued = sharedMetadataScheduler().run(
    `options:${entry.key}`,
    async () => {
      if (!current(entry) || entry.generation !== generation) throw cancelled();
      const signal = entry.controller.signal;
      signal.throwIfAborted();
      const launch = { ...entry.launch };
      const signature = launchSignature(launch);
      const context = await metadataContext(entry.backend, entry.executable, entry.cwd, launch);
      signal.throwIfAborted();
      attemptedIdentity = context.identity;
      await observe(entry);
      signal.throwIfAborted();
      const options = await nativeOptions(entry, launch, signal);
      const after = await metadataContext(entry.backend, entry.executable, entry.cwd, launch);
      signal.throwIfAborted();
      const unchanged =
        context.installationFingerprint === after.installationFingerprint &&
        context.configurationFingerprint === after.configurationFingerprint &&
        signature === launchSignature(entry.launch);
      if (!unchanged) {
        attemptedIdentity = after.identity;
        if (current(entry) && entry.generation === generation) entry.changedDuringRead = true;
        throw new Error(
          "CLI 配置在读取期间发生变化，正在重新读取。 / CLI configuration changed during discovery.",
        );
      }
      let saveError: string | undefined;
      if (current(entry) && entry.generation === generation && owner === cache) {
        try {
          await cache?.put("options", entry.key, after.identity, options, cacheGeneration);
        } catch (error) {
          saveError = `目录已更新，但无法保存本地缓存。 / Catalog updated but could not be cached: ${error instanceof Error ? error.message : String(error)}`;
        }
        if (current(entry) && entry.generation === generation && owner === cache) {
          entry.options = options;
          entry.identity = after.identity;
          entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
          entry.stale = false;
          entry.error = undefined;
          entry.failedIdentity = undefined;
          entry.cacheError = saveError;
          entry.cacheRetryAt = saveError ? Date.now() + 30_000 : 0;
          entry.failures = 0;
          entry.retryAt = 0;
          entry.changedDuringRead = false;
          await observe(entry);
        }
      }
      return {
        ...options,
        metadata: {
          identity: after.identity,
          updatedAt: Date.now(),
          stale: false,
          refreshing: false,
          ...(saveError ? { error: saveError } : {}),
        },
      };
    },
    { force, priority },
  );
  const settled = () => {
    if (entry.request === request) entry.request = undefined;
    if (entry.forced === request) entry.forced = undefined;
    publish(entry);
    if (current(entry) && entry.changedDuringRead && !entry.request && !entry.forced) {
      entry.changedDuringRead = false;
      // A continuously changing source must not create a native discovery loop.
      // Retry once immediately, then wait for backoff or a genuinely newer edit.
      if (!followup) void requestOptions(entry, true, 2, true).catch(() => undefined);
    }
    verifyPending(entry);
  };
  request = queued.then(
    (value) => {
      settled();
      return current(entry) && entry.generation === generation && entry.options
        ? entry.options
        : value;
    },
    (error) => {
      if (current(entry) && entry.generation === generation) {
        entry.stale = true;
        entry.error = error instanceof Error ? error.message : String(error);
        entry.failedIdentity = attemptedIdentity;
        entry.failures++;
        entry.retryAt =
          Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(entry.failures - 1, 5));
      }
      settled();
      throw error;
    },
  );
  if (force) entry.forced = request;
  else entry.request = request;
  publish(entry);
  return request;
}

function validate(entry: CatalogEntry): Promise<void> {
  if (!current(entry)) return Promise.resolve();
  if (entry.validating || entry.request || entry.forced) {
    entry.verifyAgain = true;
    return entry.validating ?? Promise.resolve();
  }
  entry.verifyAgain = false;
  const signature = launchSignature(entry.launch);
  const generation = entry.generation;
  let validation!: Promise<void>;
  validation = metadataContext(entry.backend, entry.executable, entry.cwd, entry.launch)
    .then(async (context) => {
      if (!current(entry)) return;
      if (generation !== entry.generation || signature !== launchSignature(entry.launch)) {
        entry.verifyAgain = true;
        return;
      }
      if (entry.failedIdentity && context.identity !== entry.failedIdentity) entry.retryAt = 0;
      const stale =
        entry.identity !== context.identity || Date.now() - entry.updatedAt >= CATALOG_TTL;
      if (stale && entry.options) {
        entry.stale = true;
        publish(entry);
      }
      await observe(entry);
      if (!current(entry)) return;
      if (generation !== entry.generation || entry.request || entry.forced) {
        entry.verifyAgain = true;
        return;
      }
      if ((stale || entry.stale || entry.error) && Date.now() >= entry.retryAt) {
        await requestOptions(entry, false, 2);
      } else if (!stale && entry.cacheError && owner && Date.now() >= entry.cacheRetryAt) {
        const cache = owner;
        const generation = entry.generation;
        try {
          await cache.flush();
          if (current(entry) && owner === cache && entry.generation === generation) {
            entry.cacheError = undefined;
            entry.cacheRetryAt = 0;
            publish(entry);
          }
        } catch {
          entry.cacheRetryAt = Date.now() + 30_000;
        }
      }
    })
    .finally(() => {
      if (entry.validating === validation) entry.validating = undefined;
      verifyPending(entry);
    });
  entry.validating = validation;
  return validation;
}

function verifyPending(entry: CatalogEntry) {
  if (current(entry) && entry.verifyAgain && !entry.request && !entry.forced && !entry.validating) {
    // Notifications received during a source walk or disk save survive the read.
    // Fingerprints and failure backoff decide whether another native query is needed.
    void validate(entry).catch(() => undefined);
  }
}

/** Background updates contain the last good options and their local update status. */
export function subscribeBackendOptions(listener: (update: OptionsCatalogUpdate) => void) {
  listeners.add(listener);
  for (const entry of catalogs.values()) void observe(entry).catch(() => undefined);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      for (const entry of catalogs.values()) {
        entry.watcher?.close();
        entry.watcher = undefined;
      }
    }
  };
}

function sourceDirectories(state: BackendOptionSourcesState) {
  return new Set([
    directoryKey(homedir()),
    ...state.projects.map((project) => directoryKey(project.path)),
    ...state.sessions.flatMap((session) => (session.cwd ? [directoryKey(session.cwd)] : [])),
  ]);
}

function currentSource(
  entry: Pick<CatalogEntry, "backend" | "cwd" | "executable" | "launch">,
  state: BackendOptionSourcesState,
  directories: Set<string>,
) {
  const info = state.backends.find((backend) => backend.id === entry.backend);
  const preference = state.settings.backends[entry.backend];
  return (
    preference.enabled !== false &&
    directories.has(directoryKey(entry.cwd)) &&
    (!info?.path || directoryKey(info.path) === directoryKey(entry.executable)) &&
    (entry.backend !== "antigravity" ||
      (preference.launchMode ?? "direct") === (entry.launch.launchMode ?? "direct"))
  );
}

/** Stop watching removed contexts. Offline enabled CLIs retain their last good catalog. */
export function syncBackendOptionSources(state: BackendOptionSourcesState) {
  const directories = sourceDirectories(state);
  for (const [key, entry] of catalogs) {
    if (!currentSource(entry, state, directories)) {
      closeEntry(entry);
      catalogs.delete(key);
    }
  }
}

/** A failed installation restores only previously loaded, still-valid option contexts. */
export function captureBackendOptionRecovery(): (state: BackendOptionSourcesState) => void {
  syncOwner();
  const saved = [...catalogs.values()].map((entry) =>
    structuredClone({
      key: entry.key,
      backend: entry.backend,
      executable: entry.executable,
      cwd: entry.cwd,
      launch: entry.launch,
      options: entry.options,
      identity: entry.identity,
      updatedAt: entry.updatedAt,
      lastUsedAt: entry.lastUsedAt,
      stale: entry.stale,
      error: entry.error,
      failedIdentity: entry.failedIdentity,
      cacheError: entry.cacheError,
      cacheRetryAt: entry.cacheRetryAt,
      failures: entry.failures,
      retryAt: entry.retryAt,
    }),
  );
  let restored = false;
  return (state) => {
    if (restored) return;
    restored = true;
    syncOwner();
    const directories = sourceDirectories(state);
    for (const snapshot of saved) {
      const info = state.backends.find((backend) => backend.id === snapshot.backend);
      const preference = state.settings.backends[snapshot.backend];
      if (!info?.path || !currentSource(snapshot, state, directories)) continue;
      const configured = preference.executable.trim();
      if (
        (path.isAbsolute(configured) &&
          directoryKey(configured) !== directoryKey(snapshot.executable)) ||
        (snapshot.launch.version && info.version && snapshot.launch.version !== info.version) ||
        (snapshot.launch.catalogIdentity &&
          info.catalogIdentity &&
          snapshot.launch.catalogIdentity !== info.catalogIdentity)
      )
        continue;
      if (snapshot.backend === "antigravity" && snapshot.launch.launchMode === "magpie") {
        const launcher = info.magpieExecutable;
        const configuredLauncher = preference.magpieExecutable?.trim() ?? "";
        if (
          (launcher &&
            directoryKey(launcher) !== directoryKey(snapshot.launch.magpieExecutable ?? "")) ||
          (path.isAbsolute(configuredLauncher) &&
            directoryKey(configuredLauncher) !==
              directoryKey(snapshot.launch.magpieExecutable ?? ""))
        )
          continue;
      }
      const launch = {
        ...snapshot.launch,
        version: info.version ?? snapshot.launch.version,
        catalogIdentity: info.catalogIdentity ?? snapshot.launch.catalogIdentity,
      };
      const existing = catalogs.get(snapshot.key);
      const entry = getEntry(snapshot.backend, snapshot.executable, snapshot.cwd, launch);
      if (!existing && (!entry.options || snapshot.updatedAt >= entry.updatedAt)) {
        Object.assign(entry, snapshot, { launch });
        publish(entry);
      }
      // Ordinary validation preserves last-good choices and backoff, and reattaches watches.
      void validate(entry).catch(() => undefined);
    }
  };
}

/** In-flight reads may settle, but cannot publish or persist after disposal. */
export function disposeBackendOptions(): Promise<void> {
  for (const entry of catalogs.values()) closeEntry(entry);
  catalogs.clear();
  return Promise.allSettled([...retired]).then(() => undefined);
}

/** Read a catalog only when the picker already loaded it; never spawn a CLI. */
export function cachedBackendOptions(
  id: BackendId,
  executable: string,
  cwd: string,
  launch: CatalogLaunch = {},
): BackendOptions | undefined {
  syncOwner();
  return catalogs.get(metadataScopeKey(id, executable, cwd, launch))?.options;
}

export function readBackendOptions(
  id: BackendId,
  executable: string,
  cwd: string,
  refresh = false,
  launch: CatalogLaunch = {},
): Promise<BackendOptions> {
  const entry = getEntry(id, executable, cwd, launch);
  if (refresh) return requestOptions(entry, true);
  if (entry.options) {
    // The local result is available before any source walk or native process.
    void validate(entry).catch(() => undefined);
    return Promise.resolve(entry.options);
  }
  return requestOptions(entry, false);
}
