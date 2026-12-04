import {
  filterEscalatingDefaultMode,
  query,
  resolveSettings,
} from "@anthropic-ai/claude-agent-sdk";
import type { BackendId, BackendOptions, Choice, ModelChoice } from "@/shared/workbench";
import {
  array,
  deferred,
  type JsonObject,
  JsonTransport,
  OwnedProcess,
  object,
  spawnOwned,
  string,
  timeout,
} from "./adapters/process";
import { codexDefaultPermission, codexPermissionModes } from "./codex-permissions";
import { executableCommand, runLocalCommand } from "./discovery";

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

async function claudeOptions(executable: string, cwd: string): Promise<BackendOptions> {
  const command = await executableCommand(executable, []);
  const inputClosed = deferred<void>();
  let process: OwnedProcess | undefined;
  async function* prompt(): AsyncGenerator<never> {
    await inputClosed.promise;
    yield* [];
  }
  const active = query({
    prompt: prompt(),
    options: {
      cwd,
      pathToClaudeCodeExecutable: command.args[0] || command.executable,
      persistSession: false,
      settingSources: ["user", "project", "local"],
      // Catalog discovery never sends a prompt or connects project MCP servers.
      extraArgs: { "strict-mcp-config": null },
      spawnClaudeCodeProcess: (options) => {
        process = new OwnedProcess(
          spawnOwned(options.command, options.args, options.cwd || cwd, {
            ...options.env,
            ELECTRON_RUN_AS_NODE: undefined,
          }),
        );
        return process.child;
      },
    },
  });
  try {
    const [initialized, resolved, help] = await Promise.all([
      timeout(active.initializationResult(), 30_000, "Claude Code 配置读取超时。"),
      resolveSettings({ cwd, settingSources: ["user", "project", "local"] }),
      runLocalCommand(executable, ["--help"], { cwd }),
    ]);
    const settings = filterEscalatingDefaultMode(resolved);
    const models = initialized.models.filter((model) => model.value !== "default");
    const modes = claudePermissionModes(help).filter(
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
    try {
      await process?.stop();
    } finally {
      inputClosed.resolve();
      active.close();
    }
  }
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

async function codexOptions(executable: string, cwd: string): Promise<BackendOptions> {
  const process = await OwnedProcess.start(executable, ["app-server", "--listen", "stdio://"], cwd);
  const rpc = new JsonTransport(process, "jsonrpc");
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "oint", title: "Oint CLI Workbench", version: "0.2.0" },
      capabilities: { experimentalApi: true },
    });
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
  } finally {
    await process.stop();
  }
}

async function startPiCatalog(executable: string, cwd: string, model = ""): Promise<OwnedProcess> {
  return OwnedProcess.start(
    executable,
    [
      "--mode",
      "rpc",
      "--no-session",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      ...(model ? ["--model", model] : []),
    ],
    cwd,
  );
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

async function piOptions(executable: string, cwd: string): Promise<BackendOptions> {
  const process = await startPiCatalog(executable, cwd);
  const rpc = new JsonTransport(process, "pi");
  const modelId = (model: JsonObject) =>
    string(model.provider) && string(model.id)
      ? `${string(model.provider)}/${string(model.id)}`
      : "";
  try {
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
  } finally {
    await process.stop();
  }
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

const pending = new Map<string, Promise<BackendOptions>>();

export async function readBackendOptions(
  id: BackendId,
  executable: string,
  cwd: string,
): Promise<BackendOptions> {
  const key = JSON.stringify([id, executable, cwd]);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = (
    id === "claude"
      ? claudeOptions(executable, cwd)
      : id === "codex"
        ? codexOptions(executable, cwd)
        : piOptions(executable, cwd)
  ).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
