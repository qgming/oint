import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type AgentCommand,
  type AgentCommandCatalog,
  BACKEND_IDS,
  type BackendInfo,
  type BackendOptions,
  type Choice,
  type ModelChoice,
} from "@/shared/workbench";

export type BackendMetadataKind = "installation" | "options" | "commands";

export interface BackendMetadataValues {
  installation: BackendInfo;
  options: BackendOptions;
  commands: AgentCommandCatalog;
}

export interface BackendMetadataEntry<K extends BackendMetadataKind = BackendMetadataKind> {
  kind: K;
  key: string;
  identity: string;
  value: BackendMetadataValues[K];
  updatedAt: number;
  lastUsedAt: number;
}

export interface BackendMetadataCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  maxAge?: number;
  now?: () => number;
}

const SCHEMA_VERSION = 1;
const DAY = 24 * 60 * 60 * 1000;
const KINDS: BackendMetadataKind[] = ["installation", "options", "commands"];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, limit = 16_384): value is string {
  return typeof value === "string" && value.length <= limit;
}

function optionalText(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: string[],
) {
  for (const key of keys) if (text(source[key])) target[key] = source[key];
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length <= 256 && value.every((item) => text(item, 2_048))
    ? [...value]
    : undefined;
}

function cleanChoice(value: unknown): Choice | undefined {
  if (!record(value) || !text(value.id, 2_048) || !value.id || !text(value.label, 2_048))
    return undefined;
  return {
    id: value.id,
    label: value.label,
    ...(text(value.description) ? { description: value.description } : {}),
  };
}

function cleanModel(value: unknown): ModelChoice | undefined {
  const choice = cleanChoice(value);
  if (!choice || !record(value)) return undefined;
  const aliases = strings(value.aliases);
  const efforts = strings(value.reasoningEfforts);
  return {
    ...choice,
    ...(aliases ? { aliases } : {}),
    ...(efforts ? { reasoningEfforts: efforts } : {}),
    ...(text(value.defaultReasoningEffort, 2_048)
      ? { defaultReasoningEffort: value.defaultReasoningEffort }
      : {}),
    ...(typeof value.supportsAutoMode === "boolean"
      ? { supportsAutoMode: value.supportsAutoMode }
      : {}),
  };
}

function cleanOptions(value: unknown): BackendOptions | undefined {
  if (
    !record(value) ||
    !Array.isArray(value.models) ||
    value.models.length > 10_000 ||
    !Array.isArray(value.permissionModes) ||
    value.permissionModes.length > 512 ||
    !text(value.defaultModel, 2_048) ||
    !text(value.defaultPermission, 2_048)
  )
    return undefined;
  const models = value.models.map(cleanModel);
  const permissionModes = value.permissionModes.map(cleanChoice);
  if (models.some((item) => !item) || permissionModes.some((item) => !item)) return undefined;
  const result: BackendOptions = {
    models: models as ModelChoice[],
    permissionModes: permissionModes as Choice[],
    defaultModel: value.defaultModel,
    defaultPermission: value.defaultPermission,
  };
  if (Array.isArray(value.agentModes) && value.agentModes.length <= 512) {
    const agents = value.agentModes.map(cleanChoice);
    if (agents.every((item) => item)) result.agentModes = agents as Choice[];
  }
  if (text(value.defaultAgent, 2_048)) result.defaultAgent = value.defaultAgent;
  if (text(value.defaultReasoningEffort, 2_048))
    result.defaultReasoningEffort = value.defaultReasoningEffort;
  return result;
}

function cleanCommand(value: unknown): AgentCommand | undefined {
  if (
    !record(value) ||
    !text(value.name, 2_048) ||
    !text(value.invocation, 2_048) ||
    !value.invocation ||
    !text(value.description) ||
    !["builtin", "command", "skill", "prompt", "extension"].includes(String(value.kind))
  )
    return undefined;
  const command: Record<string, unknown> = {
    name: value.name,
    invocation: value.invocation,
    description: value.description,
    kind: value.kind,
  };
  optionalText(command, value, ["shortDescription", "argumentHint", "path"]);
  const aliases = strings(value.aliases);
  if (aliases) command.aliases = aliases;
  if (["user", "project", "system", "temporary"].includes(String(value.scope)))
    command.scope = value.scope;
  return command as unknown as AgentCommand;
}

function cleanCommands(value: unknown): AgentCommandCatalog | undefined {
  if (!record(value) || !Array.isArray(value.commands) || value.commands.length > 10_000)
    return undefined;
  const commands = value.commands.map(cleanCommand);
  return commands.every((command) => command)
    ? { commands: commands as AgentCommand[] }
    : undefined;
}

function cleanInstallation(value: unknown): BackendInfo | undefined {
  if (
    !record(value) ||
    !BACKEND_IDS.includes(value.id as BackendInfo["id"]) ||
    !text(value.label, 2_048) ||
    !text(value.path, 16_384) ||
    !value.path ||
    !path.isAbsolute(value.path) ||
    !text(value.version, 2_048) ||
    !value.version ||
    value.available !== true ||
    !record(value.capabilities)
  )
    return undefined;
  const capabilities = value.capabilities;
  if (
    [capabilities.images, capabilities.resume, capabilities.delegation].some(
      (item) => typeof item !== "boolean",
    )
  )
    return undefined;
  return {
    id: value.id as BackendInfo["id"],
    label: value.label,
    path: value.path,
    version: value.version,
    available: true,
    capabilities: {
      images: capabilities.images as boolean,
      resume: capabilities.resume as boolean,
      delegation: capabilities.delegation as boolean,
    },
    ...(value.launchMode === "direct" || value.launchMode === "magpie"
      ? { launchMode: value.launchMode }
      : {}),
    ...(text(value.magpieExecutable, 16_384) ? { magpieExecutable: value.magpieExecutable } : {}),
    ...(text(value.catalogIdentity, 32_768) ? { catalogIdentity: value.catalogIdentity } : {}),
  };
}

/** Allowlist public display metadata; native credentials/configuration never enter this file. */
function cleanValue<K extends BackendMetadataKind>(
  kind: K,
  value: unknown,
): BackendMetadataValues[K] | undefined {
  return (
    kind === "installation"
      ? cleanInstallation(value)
      : kind === "options"
        ? cleanOptions(value)
        : cleanCommands(value)
  ) as BackendMetadataValues[K] | undefined;
}

function entryKey(kind: BackendMetadataKind, key: string) {
  return JSON.stringify([kind, key]);
}

/** A bounded, rebuildable cache independent from the authoritative workbench store. */
export class BackendMetadataCache {
  readonly filePath: string;
  private readonly values = new Map<string, BackendMetadataEntry>();
  private readonly generations = new Map<string, number>();
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxAge: number;
  private writes: Promise<void> = Promise.resolve();
  private dirty = false;
  private closed = false;

  private constructor(
    readonly directory: string,
    options: BackendMetadataCacheOptions,
  ) {
    this.filePath = path.join(directory, "backend-metadata-cache.json");
    this.now = options.now ?? Date.now;
    this.maxEntries = Math.max(1, options.maxEntries ?? 256);
    this.maxBytes = Math.max(256, options.maxBytes ?? 8 * 1024 * 1024);
    this.maxAge = Math.max(0, options.maxAge ?? 90 * DAY);
  }

  static async open(directory: string, options: BackendMetadataCacheOptions = {}) {
    const cache = new BackendMetadataCache(directory, options);
    await cache.load();
    return cache;
  }

  peek<K extends BackendMetadataKind>(kind: K, key: string): BackendMetadataEntry<K> | undefined {
    const entry = this.values.get(entryKey(kind, key));
    if (!entry) return undefined;
    if (entry.lastUsedAt < this.now() - this.maxAge) {
      this.values.delete(entryKey(kind, key));
      this.dirty = true;
      return undefined;
    }
    if (!this.closed) {
      entry.lastUsedAt = this.now();
      this.dirty = true;
    }
    return structuredClone(entry) as BackendMetadataEntry<K>;
  }

  entries<K extends BackendMetadataKind>(kind: K): BackendMetadataEntry<K>[] {
    return [...this.values.values()]
      .filter((entry) => entry.kind === kind && entry.lastUsedAt >= this.now() - this.maxAge)
      .map((entry) => structuredClone(entry) as BackendMetadataEntry<K>);
  }

  begin(kind: BackendMetadataKind, key: string): number {
    if (this.closed) return -1;
    const id = entryKey(kind, key);
    const generation = (this.generations.get(id) ?? 0) + 1;
    this.generations.set(id, generation);
    return generation;
  }

  isCurrent(kind: BackendMetadataKind, key: string, generation: number): boolean {
    return !this.closed && this.generations.get(entryKey(kind, key)) === generation;
  }

  async put<K extends BackendMetadataKind>(
    kind: K,
    key: string,
    identity: string,
    value: BackendMetadataValues[K],
    generation?: number,
  ): Promise<boolean> {
    if (this.closed || (generation !== undefined && !this.isCurrent(kind, key, generation)))
      return false;
    if (!text(key, 32_768) || !key || !text(identity, 32_768) || !identity)
      throw new Error("Invalid CLI metadata cache identity.");
    const cleaned = cleanValue(kind, value);
    if (!cleaned) throw new Error("Invalid CLI metadata cache value.");
    const at = this.now();
    this.values.set(entryKey(kind, key), {
      kind,
      key,
      identity,
      value: cleaned,
      updatedAt: at,
      lastUsedAt: at,
    });
    this.dirty = true;
    await this.save();
    return true;
  }

  async flush(): Promise<void> {
    if (this.dirty) await this.save();
    await this.writes;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.generations.clear();
    await this.flush();
  }

  private async load(): Promise<void> {
    try {
      if ((await stat(this.filePath)).size > this.maxBytes) return;
      const data: unknown = JSON.parse(await readFile(this.filePath, "utf8"));
      if (!record(data) || data.schemaVersion !== SCHEMA_VERSION || !Array.isArray(data.entries))
        return;
      if (data.entries.length > this.maxEntries * 4) return;
      for (const candidate of data.entries) {
        if (
          !record(candidate) ||
          !KINDS.includes(candidate.kind as BackendMetadataKind) ||
          !text(candidate.key, 32_768) ||
          !candidate.key ||
          !text(candidate.identity, 32_768) ||
          !candidate.identity ||
          typeof candidate.updatedAt !== "number" ||
          !Number.isFinite(candidate.updatedAt) ||
          typeof candidate.lastUsedAt !== "number" ||
          !Number.isFinite(candidate.lastUsedAt) ||
          candidate.updatedAt < 0 ||
          candidate.lastUsedAt < this.now() - this.maxAge ||
          candidate.updatedAt > this.now() + DAY ||
          candidate.lastUsedAt > this.now() + DAY
        )
          continue;
        const kind = candidate.kind as BackendMetadataKind;
        const value = cleanValue(kind, candidate.value);
        if (!value) continue;
        const entry: BackendMetadataEntry = {
          kind,
          key: candidate.key,
          identity: candidate.identity,
          value,
          updatedAt: candidate.updatedAt,
          lastUsedAt: candidate.lastUsedAt,
        };
        const id = entryKey(kind, candidate.key);
        if ((this.values.get(id)?.updatedAt ?? -1) < entry.updatedAt) this.values.set(id, entry);
      }
      this.prune();
    } catch {
      // Missing, incompatible and damaged caches are rebuildable. History is untouched.
    }
  }

  private prune(): string {
    const ordered = [...this.values.entries()].sort(
      ([aKey, a], [bKey, b]) =>
        b.lastUsedAt - a.lastUsedAt || b.updatedAt - a.updatedAt || aKey.localeCompare(bKey),
    );
    for (const [id, entry] of ordered)
      if (entry.lastUsedAt < this.now() - this.maxAge) this.values.delete(id);
    for (const [id] of ordered.slice(this.maxEntries)) this.values.delete(id);
    const serialize = () =>
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries: [...this.values.values()] });
    let payload = serialize();
    for (const [id] of [...ordered].reverse()) {
      if (Buffer.byteLength(payload) + 1 <= this.maxBytes) break;
      this.values.delete(id);
      payload = serialize();
    }
    return `${payload}\n`;
  }

  private save(): Promise<void> {
    const payload = this.prune();
    this.dirty = false;
    const write = this.writes.then(async () => {
      await mkdir(this.directory, { recursive: true });
      const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
        for (let attempt = 0; ; attempt++) {
          try {
            await rename(temporary, this.filePath);
            break;
          } catch (error) {
            if (
              process.platform !== "win32" ||
              attempt >= 5 ||
              !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")
            )
              throw error;
            await delay(100 * (attempt + 1));
          }
        }
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.writes = write.catch(() => {
      this.dirty = true;
    });
    return write;
  }
}

let configuredCache: BackendMetadataCache | undefined;

export function configureBackendMetadataCache(cache: BackendMetadataCache | undefined) {
  configuredCache = cache;
}

export function backendMetadataCache(): BackendMetadataCache | undefined {
  return configuredCache;
}
