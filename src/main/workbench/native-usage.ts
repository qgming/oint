import { createReadStream, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { dayKeyOf } from "@/shared/local-day";
import type {
  BackendId,
  NativeUsageIdentity,
  StoredUsageBucket,
  UsageSessionRecord,
  WorkbenchProject,
} from "@/shared/workbench";

/**
 * Native history scan for the "all CLIs" usage scope.
 *
 * Reads the session files each CLI already keeps on disk — never launches a
 * CLI and never writes to its storage. Files are parsed incrementally: a file
 * is re-read only when its size or mtime changes, and parsed contributions are
 * cached on disk so the first scan is the only expensive one.
 */

/** Backends whose own history files are readable on this platform. */
export const NATIVE_SCAN_BACKENDS: readonly BackendId[] = ["claude", "codex", "pi", "opencode"];

interface Reading {
  /** Stable per-backend message identity, used to drop replayed lines. */
  id: string;
  at: number;
  backend: BackendId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  sessionId: string;
  parentSessionId?: string;
  cwd?: string;
}

/** One file's contribution, already folded by day/session/model. */
interface FileBucket {
  date: string;
  sessionId: string;
  backend: BackendId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  firstAt: number;
  lastAt: number;
  updates: number;
  cwd?: string;
}

interface FileScan {
  buckets: FileBucket[];
  sessions: UsageSessionRecord[];
  cwd?: string;
}

interface CachedFile {
  size: number;
  mtimeMs: number;
  scan: FileScan;
}

export interface NativeUsageOptions {
  /** Home directory override, mainly for tests. */
  home?: string;
  claudeRoot?: string;
  codexRoot?: string;
  piRoot?: string;
  opencodeData?: string;
  /** Persistent parse cache; omit to keep everything in memory. */
  cacheFile?: string;
}

export interface NativeUsageScan {
  buckets: StoredUsageBucket[];
  sessions: UsageSessionRecord[];
  /** Synthetic projects for working directories no Oint project owns. */
  projects: WorkbenchProject[];
}

const FILE_CACHE = new Map<string, CachedFile>();
const SCAN_CACHE = new Map<string, { at: number; value: NativeUsageScan }>();
const INFLIGHT = new Map<string, Promise<NativeUsageScan>>();
const SCAN_TTL = 15_000;
const UNKNOWN_PROJECT = "native:unknown";
let loadedCacheFile: string | null = null;

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function atOf(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Date.parse(str(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizePath(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function walk(root: string, extension: string, depth = 0): Promise<string[]> {
  if (depth > 12) return [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full, extension, depth + 1)));
    else if (entry.isFile() && entry.name.endsWith(extension)) files.push(full);
  }
  return files;
}

async function forEachLine(file: string, visit: (line: string) => void): Promise<void> {
  const input = createReadStream(file, { encoding: "utf8" });
  const reader = readline.createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const line of reader) {
      if (line) visit(line);
    }
  } catch {
    // A partially written or unreadable file must not fail the whole report.
  } finally {
    reader.close();
    input.destroy();
  }
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function foldReadings(readings: Iterable<Reading>): FileBucket[] {
  const buckets = new Map<string, FileBucket>();
  for (const reading of readings) {
    const date = dayKeyOf(reading.at);
    const key = `${date}\u0000${reading.sessionId}\u0000${reading.backend}\u0000${reading.model}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.inputTokens += reading.inputTokens;
      bucket.outputTokens += reading.outputTokens;
      bucket.cachedInputTokens += reading.cachedInputTokens;
      bucket.reasoningTokens += reading.reasoningTokens;
      bucket.firstAt = Math.min(bucket.firstAt, reading.at);
      bucket.lastAt = Math.max(bucket.lastAt, reading.at);
      bucket.updates += 1;
      bucket.cwd ??= reading.cwd;
    } else {
      buckets.set(key, {
        date,
        sessionId: reading.sessionId,
        backend: reading.backend,
        model: reading.model,
        inputTokens: reading.inputTokens,
        outputTokens: reading.outputTokens,
        cachedInputTokens: reading.cachedInputTokens,
        reasoningTokens: reading.reasoningTokens,
        firstAt: reading.at,
        lastAt: reading.at,
        updates: 1,
        ...(reading.cwd ? { cwd: reading.cwd } : {}),
      });
    }
  }
  return [...buckets.values()];
}

async function cachedFileScan(
  file: string,
  scan: (file: string) => Promise<FileScan>,
): Promise<FileScan> {
  let stat: import("node:fs").Stats;
  try {
    stat = await fs.stat(file);
  } catch {
    return { buckets: [], sessions: [] };
  }
  const cached = FILE_CACHE.get(file);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.scan;
  const value = await scan(file);
  FILE_CACHE.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, scan: value });
  return value;
}

/* ── Claude Code ─────────────────────────────────────────────────────────── */

async function scanClaudeFile(file: string): Promise<FileScan> {
  // Claude rewrites the same assistant message while streaming; message ids
  // keep the final reading only once.
  const readings = new Map<string, Reading>();
  const sessions = new Map<string, UsageSessionRecord>();
  let sessionId = "";
  let cwd: string | undefined;
  await forEachLine(file, (line) => {
    if (!line.includes('"usage"')) return;
    const entry = parseLine(line);
    if (entry?.type !== "assistant") return;
    const message = entry.message as Record<string, unknown> | undefined;
    const usage = message?.usage as Record<string, unknown> | undefined;
    if (!usage) return;
    const at = atOf(entry.timestamp);
    if (!at) return;
    sessionId = str(entry.sessionId) || sessionId;
    if (str(entry.cwd)) cwd = str(entry.cwd);
    const subagent = entry.isSidechain === true || file.includes(`${path.sep}subagents${path.sep}`);
    const agentId = str(entry.agentId);
    const parent = sessionId ? `claude:${sessionId}` : "";
    const owner =
      subagent && agentId && parent
        ? `${parent}:agent:${agentId}`
        : parent || `claude:${path.basename(file, ".jsonl")}`;
    const id = `claude:${str(message?.id) || str(entry.uuid) || `${owner}:${readings.size}`}`;
    readings.set(id, {
      id,
      at,
      backend: "claude",
      model: str(message?.model) || str(entry.requestedModel) || "unknown",
      inputTokens:
        num(usage.input_tokens) +
        num(usage.cache_creation_input_tokens) +
        num(usage.cache_read_input_tokens),
      outputTokens: num(usage.output_tokens),
      cachedInputTokens: num(usage.cache_read_input_tokens),
      reasoningTokens: num(
        (usage.output_tokens_details as Record<string, unknown>)?.thinking_tokens,
      ),
      sessionId: owner,
      parentSessionId: subagent && parent ? parent : undefined,
      cwd,
    });
    sessions.set(owner, {
      id: owner,
      ...(subagent && parent ? { parentSessionId: parent } : {}),
    });
  });
  return { buckets: foldReadings(readings.values()), sessions: [...sessions.values()], cwd };
}

/* ── Codex ───────────────────────────────────────────────────────────────── */

interface CodexUsage {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

async function scanCodexFile(file: string): Promise<FileScan> {
  const readings: Reading[] = [];
  let sessionId = "";
  let parentSessionId: string | undefined;
  let cwd: string | undefined;
  let model = "unknown";
  let previous: CodexUsage | undefined;
  const seen = new Set<string>();
  let index = 0;
  await forEachLine(file, (line) => {
    if (
      !line.includes("token_count") &&
      !line.includes("turn_context") &&
      !line.includes("session_meta")
    )
      return;
    const entry = parseLine(line);
    if (!entry) return;
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    if (entry.type === "session_meta") {
      sessionId = str(payload.session_id) || str(payload.id) || sessionId;
      if (str(payload.parent_thread_id)) parentSessionId = `codex:${str(payload.parent_thread_id)}`;
      if (str(payload.cwd)) cwd = str(payload.cwd);
      return;
    }
    if (entry.type === "turn_context") {
      if (str(payload.model)) model = str(payload.model);
      if (str(payload.cwd)) cwd = str(payload.cwd);
      return;
    }
    if (entry.type !== "event_msg" || payload.type !== "token_count") return;
    const info = payload.info as Record<string, unknown> | undefined;
    if (!info) return;
    const at = atOf(entry.timestamp) || atOf(payload.timestamp);
    if (!at) return;
    const last = info.last_token_usage as Record<string, unknown> | undefined;
    const total = info.total_token_usage as Record<string, unknown> | undefined;
    const fields = [
      "input_tokens",
      "output_tokens",
      "cached_input_tokens",
      "reasoning_output_tokens",
    ] as const;
    let delta: Record<string, unknown> | undefined = last;
    if (total) {
      const current: CodexUsage = {
        input_tokens: num(total.input_tokens),
        output_tokens: num(total.output_tokens),
        cached_input_tokens: num(total.cached_input_tokens),
        reasoning_output_tokens: num(total.reasoning_output_tokens),
        total_tokens: num(total.total_tokens) || num(total.input_tokens) + num(total.output_tokens),
      };
      // token_count is also emitted for context/status changes. An unchanged
      // cumulative snapshot is a replay, even when last_token_usage is present.
      const reset = previous !== undefined && current.total_tokens < previous.total_tokens;
      if (previous && current.total_tokens === previous.total_tokens) {
        previous = current;
        return;
      }
      delta = Object.fromEntries(
        fields.map((field) => [
          field,
          reset
            ? num((last ?? total)[field])
            : Math.max(0, current[field] - (previous?.[field] ?? 0)),
        ]),
      );
      // Some older histories only expose total_tokens. Keep that usage as
      // output rather than dropping it, without mixing cumulative and last.
      if (total.input_tokens === undefined && total.output_tokens === undefined)
        delta.output_tokens = reset
          ? num(last?.total_tokens) || current.total_tokens
          : current.total_tokens - (previous?.total_tokens ?? 0);
      previous = current;
    } else if (last) {
      const key = JSON.stringify([at, model, last]);
      if (seen.has(key)) return;
      seen.add(key);
    }
    if (!delta) return;
    if (!fields.some((field) => num(delta[field]) > 0)) return;
    const owner = `codex:${sessionId || path.basename(file, ".jsonl")}`;
    index += 1;
    readings.push({
      id: `codex:${owner}:${index}`,
      at,
      backend: "codex",
      model,
      inputTokens: num(delta.input_tokens),
      outputTokens: num(delta.output_tokens),
      cachedInputTokens: num(delta.cached_input_tokens),
      reasoningTokens: num(delta.reasoning_output_tokens),
      sessionId: owner,
      cwd,
    });
  });
  return {
    buckets: foldReadings(readings),
    sessions: sessionId
      ? [{ id: `codex:${sessionId}`, ...(parentSessionId ? { parentSessionId } : {}) }]
      : [],
    cwd,
  };
}

/* ── Pi ──────────────────────────────────────────────────────────────────── */

async function scanPiFile(file: string): Promise<FileScan> {
  const readings: Reading[] = [];
  let sessionId = "";
  let cwd: string | undefined;
  await forEachLine(file, (line) => {
    if (!line.includes('"usage"') && !line.includes('"session"')) return;
    const entry = parseLine(line);
    if (!entry) return;
    if (entry.type === "session") {
      sessionId = str(entry.id) || sessionId;
      if (str(entry.cwd)) cwd = str(entry.cwd);
      return;
    }
    if (entry.type !== "message") return;
    const message = entry.message as Record<string, unknown> | undefined;
    const usage = message?.usage as Record<string, unknown> | undefined;
    if (message?.role !== "assistant" || !usage) return;
    const at = atOf(entry.timestamp);
    if (!at) return;
    const owner = `pi:${sessionId || path.basename(file, ".jsonl")}`;
    readings.push({
      id: `pi:${owner}:${str(entry.id) || readings.length}`,
      at,
      backend: "pi",
      model: str(message.model) || str(message.provider) || "unknown",
      inputTokens: num(usage.input) + num(usage.cacheRead) + num(usage.cacheWrite),
      outputTokens: num(usage.output),
      cachedInputTokens: num(usage.cacheRead),
      reasoningTokens: num(usage.reasoning),
      sessionId: owner,
      cwd,
    });
  });
  return {
    buckets: foldReadings(readings),
    sessions: sessionId ? [{ id: `pi:${sessionId}` }] : [],
    cwd,
  };
}

/* ── OpenCode ────────────────────────────────────────────────────────────── */

interface OpenCodeRow {
  id: string;
  session_id: string;
  time_created: number;
  data: string;
  parent_id: string | null;
  directory: string | null;
  title: string | null;
}

async function scanOpenCodeDatabase(dbPath: string): Promise<FileScan> {
  let db: import("node:sqlite").DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `select m.id, m.session_id, m.time_created, m.data,
                s.parent_id, s.directory, s.title
           from session_message m
           join session_v2 s on s.id = m.session_id
          where m.type = 'assistant'`,
      )
      .all() as unknown as OpenCodeRow[];
    const readings: Reading[] = [];
    const sessions = new Map<string, UsageSessionRecord>();
    for (const row of rows) {
      const data = parseLine(row.data) ?? {};
      const tokens = (data.tokens ?? {}) as Record<string, unknown>;
      const cache = (tokens.cache ?? {}) as Record<string, unknown>;
      const model = (data.model ?? {}) as Record<string, unknown>;
      const created = num((data.time as Record<string, unknown> | undefined)?.created);
      const at = created || num(row.time_created);
      if (!at) continue;
      const owner = `opencode:${row.session_id}`;
      const parent = row.parent_id ? `opencode:${row.parent_id}` : undefined;
      readings.push({
        id: `opencode:${row.id}`,
        at,
        backend: "opencode",
        model: str(model.id) || str(data.modelID) || "unknown",
        inputTokens: num(tokens.input) + num(cache.read) + num(cache.write),
        outputTokens: num(tokens.output),
        cachedInputTokens: num(cache.read),
        reasoningTokens: num(tokens.reasoning),
        sessionId: owner,
        parentSessionId: parent,
        cwd: row.directory ?? undefined,
      });
      sessions.set(owner, {
        id: owner,
        ...(parent ? { parentSessionId: parent } : {}),
        ...(row.title ? { title: row.title } : {}),
      });
    }
    return { buckets: foldReadings(readings), sessions: [...sessions.values()] };
  } catch {
    return { buckets: [], sessions: [] };
  } finally {
    db?.close();
  }
}

/** Older OpenCode releases stored sessions as JSON files. */
async function scanOpenCodeJson(root: string): Promise<FileScan> {
  const sessions = new Map<string, UsageSessionRecord & { directory?: string }>();
  for (const file of await walk(path.join(root, "storage", "session"), ".json")) {
    const entry = parseLine(await fs.readFile(file, "utf8").catch(() => ""));
    const id = entry ? str(entry.id) : "";
    if (!entry || !id) continue;
    const parent = str(entry.parentID);
    sessions.set(id, {
      id: `opencode:${id}`,
      ...(parent ? { parentSessionId: `opencode:${parent}` } : {}),
      ...(str(entry.title) ? { title: str(entry.title) } : {}),
      ...(str(entry.directory) ? { directory: str(entry.directory) } : {}),
    });
  }
  const readings: Reading[] = [];
  for (const file of await walk(path.join(root, "storage", "message"), ".json")) {
    const entry = parseLine(await fs.readFile(file, "utf8").catch(() => ""));
    if (entry?.role !== "assistant") continue;
    const tokens = (entry.tokens ?? {}) as Record<string, unknown>;
    const cache = (tokens.cache ?? {}) as Record<string, unknown>;
    const time = (entry.time ?? {}) as Record<string, unknown>;
    const at = num(time.created) || num(time.completed);
    const session = str(entry.sessionID) || path.basename(path.dirname(file));
    if (!at || !session) continue;
    const owner = `opencode:${session}`;
    readings.push({
      id: `opencode:${str(entry.id) || `${session}:${readings.length}`}`,
      at,
      backend: "opencode",
      model: str(entry.modelID) || "unknown",
      inputTokens: num(tokens.input) + num(cache.read) + num(cache.write),
      outputTokens: num(tokens.output),
      cachedInputTokens: num(cache.read),
      reasoningTokens: num(tokens.reasoning),
      sessionId: owner,
      parentSessionId: sessions.get(session)?.parentSessionId,
      cwd: sessions.get(session)?.directory,
    });
  }
  return {
    buckets: foldReadings(readings),
    sessions: [...sessions.values()].map(({ directory: _directory, ...record }) => record),
  };
}

/* ── Scan orchestration ──────────────────────────────────────────────────── */

function roots(options: NativeUsageOptions): Required<Omit<NativeUsageOptions, "cacheFile">> {
  const home = options.home ?? homedir();
  return {
    home,
    claudeRoot:
      options.claudeRoot ??
      path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects"),
    codexRoot:
      options.codexRoot ??
      path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "sessions"),
    piRoot: options.piRoot ?? path.join(home, ".pi", "agent", "sessions"),
    opencodeData:
      options.opencodeData ??
      path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "opencode"),
  };
}

interface CacheDocument {
  version: 2;
  files: Record<string, { size: number; mtimeMs: number; scan: FileScan }>;
}

async function loadCache(file: string | undefined): Promise<void> {
  if (!file || loadedCacheFile === file) return;
  loadedCacheFile = file;
  try {
    const document = JSON.parse(await fs.readFile(file, "utf8")) as CacheDocument;
    if (document.version !== 2) return;
    for (const [target, entry] of Object.entries(document.files)) {
      if (!FILE_CACHE.has(target))
        FILE_CACHE.set(target, { size: entry.size, mtimeMs: entry.mtimeMs, scan: entry.scan });
    }
  } catch {
    // A missing or corrupt cache only costs one full scan.
  }
}

async function saveCache(file: string | undefined, seen: ReadonlySet<string>): Promise<void> {
  if (!file) return;
  const files: CacheDocument["files"] = {};
  for (const [target, entry] of FILE_CACHE)
    if (seen.has(target))
      files[target] = { size: entry.size, mtimeMs: entry.mtimeMs, scan: entry.scan };
  const temporary = `${file}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ version: 2, files } satisfies CacheDocument));
    await fs.rename(temporary, file);
  } catch {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function scanNativeUsage(
  options: NativeUsageOptions = {},
  projects: readonly WorkbenchProject[] = [],
): Promise<NativeUsageScan> {
  const dirs = roots(options);
  const cacheKey = JSON.stringify([dirs, projects.map((project) => [project.id, project.path])]);
  const memo = SCAN_CACHE.get(cacheKey);
  if (memo && Date.now() - memo.at < SCAN_TTL) return memo.value;
  const running = INFLIGHT.get(cacheKey);
  if (running) return running;

  const work = (async () => {
    await loadCache(options.cacheFile);
    const scans: FileScan[] = [];
    const seen = new Set<string>();
    const collect = async (file: string, scanner: (file: string) => Promise<FileScan>) => {
      seen.add(file);
      scans.push(await cachedFileScan(file, scanner));
    };
    for (const file of await walk(dirs.claudeRoot, ".jsonl")) await collect(file, scanClaudeFile);
    for (const file of await walk(dirs.codexRoot, ".jsonl")) await collect(file, scanCodexFile);
    for (const file of await walk(dirs.piRoot, ".jsonl")) await collect(file, scanPiFile);

    const dbPath = path.join(dirs.opencodeData, "opencode.db");
    const hasDatabase = await fs
      .stat(dbPath)
      .then((stat) => stat.isFile())
      .catch(() => false);
    const databaseScan = hasDatabase ? await scanOpenCodeDatabase(dbPath) : undefined;
    scans.push(
      databaseScan?.buckets.length ? databaseScan : await scanOpenCodeJson(dirs.opencodeData),
    );

    const value = fold(scans, projects);
    SCAN_CACHE.set(cacheKey, { at: Date.now(), value });
    await saveCache(options.cacheFile, seen);
    return value;
  })().finally(() => INFLIGHT.delete(cacheKey));

  INFLIGHT.set(cacheKey, work);
  return work;
}

function fold(scans: readonly FileScan[], projects: readonly WorkbenchProject[]): NativeUsageScan {
  const projectByPath = new Map<string, WorkbenchProject>();
  for (const project of projects) projectByPath.set(normalizePath(project.path), project);
  const synthetic = new Map<string, WorkbenchProject>();
  const sessionCwd = new Map<string, string>();
  for (const scan of scans) {
    if (!scan.cwd) continue;
    for (const bucket of scan.buckets) if (!bucket.cwd) sessionCwd.set(bucket.sessionId, scan.cwd);
  }

  const resolveProject = (cwd: string | undefined): string => {
    if (!cwd) return UNKNOWN_PROJECT;
    const owned = projectByPath.get(normalizePath(cwd));
    if (owned) return owned.id;
    const id = `native:${normalizePath(cwd)}`;
    if (!synthetic.has(id))
      synthetic.set(id, {
        id,
        name: path.basename(cwd) || cwd,
        path: cwd,
        createdAt: 0,
      });
    return id;
  };

  const buckets = new Map<string, StoredUsageBucket>();
  const sessions = new Map<string, UsageSessionRecord>();
  for (const scan of scans) {
    for (const session of scan.sessions) sessions.set(session.id, session);
    for (const bucket of scan.buckets) {
      const projectId = resolveProject(bucket.cwd ?? sessionCwd.get(bucket.sessionId) ?? scan.cwd);
      const key = `${bucket.date}\u0000${bucket.sessionId}\u0000${bucket.backend}\u0000${bucket.model}\u0000${projectId}`;
      const target = buckets.get(key);
      if (target) {
        target.inputTokens += bucket.inputTokens;
        target.outputTokens += bucket.outputTokens;
        target.cachedInputTokens += bucket.cachedInputTokens;
        target.reasoningTokens += bucket.reasoningTokens;
        target.firstAt = Math.min(target.firstAt, bucket.firstAt);
        target.lastAt = Math.max(target.lastAt, bucket.lastAt);
        target.updates += bucket.updates;
      } else {
        buckets.set(key, {
          date: bucket.date,
          sessionId: bucket.sessionId,
          projectId,
          backend: bucket.backend,
          model: bucket.model,
          inputTokens: bucket.inputTokens,
          outputTokens: bucket.outputTokens,
          cachedInputTokens: bucket.cachedInputTokens,
          reasoningTokens: bucket.reasoningTokens,
          firstAt: bucket.firstAt,
          lastAt: bucket.lastAt,
          updates: bucket.updates,
        });
      }
    }
  }

  return {
    buckets: [...buckets.values()],
    sessions: [...sessions.values()],
    projects: [...synthetic.values()],
  };
}

/** The subset of an Oint session needed to tie native history back to it. */
export interface OintUsageSession {
  id: string;
  projectId: string;
  backend: BackendId;
  nativeSessionId?: string;
  nativeUsageSessions?: NativeUsageIdentity[];
  parentSessionId?: string;
  title?: string;
}

export interface OintUsageFoldInput {
  scan: NativeUsageScan;
  sessions: readonly OintUsageSession[];
  ledger: readonly StoredUsageBucket[];
  /** Restrict the result to one project, matching the default tab. */
  projectId?: string;
}

export interface OintUsageFold {
  buckets: StoredUsageBucket[];
  sessions: UsageSessionRecord[];
}

/**
 * Default-scope fold: only sessions Oint itself produced count.
 *
 * A native file is matched by the session id Oint recorded when it launched
 * the conversation; sessions the user ran directly in the same project
 * directory are someone else's history and stay out. Native history is the
 * source of truth for each native execution/day it covers, so the live ledger
 * remains for other backends, previous contexts and missing history files.
 * That keeps a counted turn from appearing twice while still
 * backfilling everything the app recorded before the ledger existed.
 */
export function foldOintUsage(input: OintUsageFoldInput): OintUsageFold {
  const owners = new Map<string, OintUsageSession>();
  for (const session of input.sessions) {
    for (const identity of session.nativeUsageSessions ?? [])
      owners.set(`${identity.backend}:${identity.nativeSessionId}`, session);
    if (session.nativeSessionId)
      owners.set(`${session.backend}:${session.nativeSessionId}`, session);
  }
  const identityCounts = new Map<string, number>();
  for (const [identity, owner] of owners) {
    const key = `${owner.id}\u0000${identity.slice(0, identity.indexOf(":"))}`;
    identityCounts.set(key, (identityCounts.get(key) ?? 0) + 1);
  }
  const nativeParents = new Map(
    input.scan.sessions
      .filter((session) => session.parentSessionId)
      .map((session) => [session.id, session.parentSessionId as string]),
  );
  const resolve = (nativeSessionId: string, seen = new Set<string>()): OintUsageSession[] => {
    if (seen.has(nativeSessionId)) return [];
    seen.add(nativeSessionId);
    const direct = owners.get(nativeSessionId);
    if (direct) return [direct];
    const marker = nativeSessionId.indexOf(":agent:");
    if (marker < 0) {
      const parent = nativeParents.get(nativeSessionId);
      return parent ? resolve(parent, seen) : [];
    }
    const parentKey = nativeSessionId.slice(0, marker);
    const parent = owners.get(parentKey);
    const backend = parentKey.slice(0, parentKey.indexOf(":"));
    const child = owners.get(`${backend}:${nativeSessionId.slice(marker + 7)}`);
    return [parent, child].filter((session): session is OintUsageSession => session !== undefined);
  };

  const covered = new Set<string>();
  const legacyCovered = new Set<string>();
  const coverageKey = (sessionId: string, backend: BackendId, date: string, nativeId?: string) =>
    JSON.stringify([sessionId, backend, date, nativeId]);
  const nativeBuckets: StoredUsageBucket[] = [];
  for (const bucket of input.scan.buckets) {
    const appSessions = resolve(bucket.sessionId);
    if (appSessions.length === 0) continue;
    const marker = bucket.sessionId.indexOf(":agent:");
    const identity =
      marker < 0 ? bucket.sessionId : `${bucket.backend}:${bucket.sessionId.slice(marker + 7)}`;
    for (const app of appSessions) {
      // A native subagent belongs to its parent's project, but must not
      // suppress the parent's own ledger if the parent history is missing.
      if (owners.get(identity) !== app) continue;
      covered.add(
        coverageKey(app.id, bucket.backend, bucket.date, identity.slice(bucket.backend.length + 1)),
      );
      // Pre-identity ledgers cannot be split across native contexts. Only
      // replace them when the backend has one unambiguous execution identity.
      if (identityCounts.get(`${app.id}\u0000${bucket.backend}`) === 1)
        legacyCovered.add(coverageKey(app.id, bucket.backend, bucket.date));
    }
    // Worktrees scan under their own directory; attribute them to the app
    // project the session actually belongs to.
    nativeBuckets.push({ ...bucket, projectId: appSessions[0]?.projectId ?? bucket.projectId });
  }

  const ledger = input.ledger.filter((bucket) => {
    const key = coverageKey(bucket.sessionId, bucket.backend, bucket.date, bucket.nativeSessionId);
    return !(bucket.nativeSessionId === undefined ? legacyCovered : covered).has(key);
  });
  const keep = (bucket: StoredUsageBucket) =>
    input.projectId === undefined || bucket.projectId === input.projectId;
  const buckets = [...nativeBuckets, ...ledger].filter(keep);
  const ledgerIds = new Set(ledger.filter(keep).map((bucket) => bucket.sessionId));

  return {
    buckets,
    sessions: [
      ...input.scan.sessions.map((session) => {
        const owner = owners.get(session.id);
        if (!owner) return session;
        // Oint starts delegated sessions as independent native conversations.
        // Keep their app parent marker when native usage replaces the ledger;
        // descendants without a direct owner retain their native parent links.
        return {
          ...session,
          ...(owner.parentSessionId === undefined
            ? {}
            : { parentSessionId: owner.parentSessionId }),
          ...(owner.title === undefined ? {} : { title: owner.title }),
        };
      }),
      ...input.sessions
        .filter((session) => ledgerIds.has(session.id))
        .map(({ id, parentSessionId, title }) => ({
          id,
          ...(parentSessionId === undefined ? {} : { parentSessionId }),
          ...(title === undefined ? {} : { title }),
        })),
    ],
  };
}
