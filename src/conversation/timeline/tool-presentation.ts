import type { IconName } from "../../design/icons";
import { locale, t, type TranslationKey } from "../../i18n";
import type { Message } from "../../workbench";
import {
  contentTexts, field, managedOutput, nonEmptyField, numberField, outputRecord, parse, rawTextContent, record, structuredOutput, text,
} from "./tool-presentation-data";

export type ToolKind = "terminal" | "read" | "write" | "edit" | "delete" | "search" | "web" | "fetch" | "agent" | "capabilities" | "swarm" | "kanban" | "image" | "plan" | "message" | "mcp" | "compaction" | "clock" | "sleep" | "checkpoint" | "connection" | "tool";
export type ToolDiff = { path: string; lines: { kind: "context" | "added" | "removed"; text: string }[]; additions: number; deletions: number };
export type ToolPlan = { text: string; status: string }[];
export type ToolSearchResult = { url: string; title: string; snippet: string; sources?: string[] };
export type ToolImage = { source: string; name: string };
export type ToolFetch = { url: string; title: string; content: string; characters: number; deferred?: boolean };
export type ToolSearchFile = { path: string; snippet: string };
export type ToolClock = {
  currentTimeUtc: string; sessionElapsedSeconds?: number; turnElapsedSeconds?: number; budgetSeconds?: number; budgetRemainingSeconds?: number;
  budgetDeadlineUtc: string; compactionsObserved?: number;
  checkpoint?: { revision: number; status: string; goal: string; completedCount: number; nextStepsCount: number; updatedAtUtc: string };
};
export type ToolSleep = {
  requestedSeconds?: number; elapsedSeconds?: number; reason: string; state: "running" | "completed" | "woken" | "error";
  wokenBy: string; currentTimeUtc: string; budgetRemainingSeconds?: number;
};
export type ToolCheckpoint = {
  action: "save" | "read" | "clear"; exists: boolean; cleared?: boolean; goal: string; status: string;
  completed: string[]; nextSteps: string[]; notes: string; revision?: number; updatedAtUtc: string;
};
export type ToolReadMeta = { path: string; offset?: number; limit?: number };
export type ToolCompactionMeta = {
  compactionId?: string; trigger?: string; tokensBefore?: number; tokensAfter?: number; hasSummary?: boolean; backend?: string;
};
export type ToolDeliveryMode = "queue" | "steer" | "follow_up";
export type ToolCapabilityBackend = {
  id: string; label: string; enabled: boolean; available: boolean; status: string; defaultModel?: string; modelCount: number;
  models: string[]; liveSteering?: boolean; error?: string;
};
export type ToolCapabilities = { backends: ToolCapabilityBackend[]; sendModes: string[]; workspaces: string[]; defaultPermission?: string };
export type ToolDelegateTaskItem = { taskId: string; childSessionId: string; name: string; backend: string; status: string; task: string };
export type ToolDelegateAgentItem = { id: string; name: string; backend: string; role: string; status: string; model?: string };
export type ToolDelegateList = { tasks: ToolDelegateTaskItem[]; agents: ToolDelegateAgentItem[] };
export type ToolSwarmMember = { id: string; name: string; role: string; backend: string; status: string; model?: string; brief?: string };
export type ToolSwarmTask = { id: string; title: string; status: string; assignee?: string; description?: string };
export type ToolBoardPostItem = {
  seq?: number; channel: string; kind: string; author: string; text: string; mentions: string[];
  fyi?: boolean; mentioned?: boolean; createdAt?: number;
};
export type ToolSwarmPresentation = {
  action: string; swarmId?: string; status?: string; goal?: string; text?: string; minutes?: number; enabledClis?: string[];
  latestSeq?: number; readSeq?: number; unreadCount?: number; members: ToolSwarmMember[]; tasks: ToolSwarmTask[]; recentPosts: ToolBoardPostItem[];
};
export type ToolBoardPresentation = {
  mode: "post" | "read" | "wake"; channel?: string; kind?: string; text?: string; seq?: number; latestSeq?: number; readSeq?: number;
  hasMore?: boolean; mentions: string[]; woken: string[]; posts: ToolBoardPostItem[]; onboarding?: boolean;
};
export type ToolKanbanTask = { id: string; title: string; statusId?: string; statusTitle?: string; runStatus?: string; agent?: string; description?: string };
export type ToolKanbanPresentation = {
  action: string; target?: string; message?: string; laneCount?: number; taskCount?: number; task?: ToolKanbanTask; tasks?: ToolKanbanTask[];
};
export type ToolCodeIndexPresentation = { action: string; target?: string; output: string };
export type ToolAgentPresentation = {
  action: "dispatch" | "received" | "sent" | "other"; name: string; backend?: string; mode?: string; note?: string; content: string;
  task: string; taskId: string; requestId: string; childSessionId: string; status: string; result: string; source?: string;
  deliveryMode?: ToolDeliveryMode; degradedFrom?: ToolDeliveryMode; isAsync?: boolean; channel?: string; mentions?: string[];
  postCount?: number; latestSeq?: number; swarmAction?: string;
};
export type ToolStatus = "running" | "pending" | "error" | "stopped" | "completed";
export interface ToolPresentation {
  discovery?: "list" | "describe";
  kind: ToolKind; icon: IconName; title: string; label: string; displayLabel: string; status: ToolStatus; statusLabel: string; subtitle?: string; additions?: number; deletions?: number; input: unknown; output: unknown;
  outputText: string; shell?: { command: string; cwd: string; output: string; exitCode?: number };
  diffs: ToolDiff[]; plan?: ToolPlan; planExplanation: string; queries: string[]; page?: string; results: ToolSearchResult[]; files: ToolSearchFile[];
  warnings: string[]; note: string; deferred?: boolean; fetch?: ToolFetch;
  clock?: ToolClock; sleep?: ToolSleep; checkpoint?: ToolCheckpoint; readMeta?: ToolReadMeta; compaction?: ToolCompactionMeta;
  capabilities?: ToolCapabilities; delegateList?: ToolDelegateList; swarm?: ToolSwarmPresentation; board?: ToolBoardPresentation; kanban?: ToolKanbanPresentation; codeIndex?: ToolCodeIndexPresentation;
  images: ToolImage[]; imagePath?: string; agent?: ToolAgentPresentation;
}

type Fields = Record<string, unknown>;
type ManagedTool = "delegate" | "swarm" | "board_post" | "board_read";
type DiffLineKind = ToolDiff["lines"][number]["kind"];
type StructuredDetails = {
  capabilities?: ToolCapabilities; delegateList?: ToolDelegateList; swarm?: ToolSwarmPresentation; kanban?: ToolKanbanPresentation;
};

const icons: Record<ToolKind, IconName> = {
  terminal: "terminal", read: "fileText", write: "write", edit: "edit", delete: "trash", search: "search", web: "webSearch", fetch: "webFetch",
  agent: "inspectorAgents", capabilities: "cpu", swarm: "usersRound", kanban: "kanban", image: "images", plan: "plan", message: "messageSquare",
  mcp: "plug", compaction: "brain", clock: "clock", sleep: "clock3", checkpoint: "notebook", connection: "refresh", tool: "wrench",
};
const labels: Record<ToolKind, TranslationKey> = {
  terminal: "timeline.tool.terminal", read: "timeline.tool.read", write: "timeline.tool.write", edit: "timeline.tool.edit", delete: "timeline.tool.delete", search: "timeline.tool.search",
  web: "timeline.tool.web", fetch: "timeline.tool.fetch", agent: "timeline.tool.agent", capabilities: "timeline.tool.capabilities", swarm: "timeline.tool.swarm", kanban: "timeline.tool.kanban",
  image: "timeline.tool.image", plan: "timeline.tool.plan", message: "timeline.tool.message", mcp: "timeline.tool.mcp", compaction: "timeline.tool.compaction",
  clock: "timeline.tool.clock", sleep: "timeline.tool.sleep", checkpoint: "timeline.tool.checkpoint", connection: "timeline.tool.connectionRetry", tool: "timeline.tool.fallback",
};
const rasterTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const imageExtensions = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i;
const MAX_DIFF_TEXT = 160_000;
const MAX_DIFF_LINES = 1_200;
const MAX_IMAGE_BASE64 = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 4;

const MANAGED_TOOL_PATTERNS: [ManagedTool, RegExp][] = [
  ["delegate", /(?:^|__|\s*\/\s*|\.)oint_delegate$/i],
  ["swarm", /(?:^|__|\s*\/\s*|\.)oint_swarm$/i],
  ["board_post", /(?:^|__|\s*\/\s*|\.)oint_board_post$/i],
  ["board_read", /(?:^|__|\s*\/\s*|\.)oint_board_read$/i],
];
const CONTEXT_WRAPPER_TOOLS = ["execute", "ctx_execute", "ctx_search", "search_context"];
const FETCH_TOOLS = ["oint_fetch", "webfetch", "web_fetch", "fetch", "read_url", "browse", "open_url"];
const SEARCH_FILES_RE = /^(?:glob|grep|search|find|codebase_search|search_files|file_search|ripgrep)$/i;
const PI_EDIT_RE = /^(?:edit|multiedit|multi_edit)$/i;
const SUFFIX_KINDS: [string, ToolKind][] = [["oint_clock", "clock"], ["oint_sleep", "sleep"], ["oint_checkpoint", "checkpoint"], ["oint_kanban", "kanban"]];
const JSON_BODY_RE = /^\s*[\[{]/;
const PATH_KEYS = ["file_path", "filePath", "target_file", "path", "file"];
const AGENT_METADATA_TYPES = ["collabAgentToolCall", "subAgentActivity"];

function isString(value: unknown): value is string { return typeof value === "string"; }
function defined<T>(value: T | undefined): value is T { return value !== undefined; }

/** Spreads as `...(value !== undefined ? { key: value } : {})` for each entry (keeps false, 0 and ""). */
function definedProps<T extends Fields>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** Spreads as `...(value ? { key: value } : {})` for each entry. */
function truthyProps<T extends Fields>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function boolField(value: unknown, ...names: string[]): boolean | undefined {
  const fields = record(value);
  if (fields) for (const name of names) if (typeof fields[name] === "boolean") return fields[name] as boolean;
  return undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function nonBlankStrings(value: unknown): string[] {
  return strings(value).filter((item) => !!item.trim());
}

function stringList(value: unknown): string[] {
  return nonBlankStrings(value).slice(0, 64);
}

function mapItems<T>(value: unknown, map: (entry: unknown) => T | undefined): T[] {
  return Array.isArray(value) ? value.map(map).filter(defined) : [];
}

function firstArray(...values: unknown[]): unknown[] {
  for (const value of values) if (Array.isArray(value)) return value;
  return [];
}

const arrayLength = (value: unknown): number => Array.isArray(value) ? value.length : 0;
const lowerToolName = (name: string) => name.toLowerCase().replace(/^functions\./, "");
const isAgentMetadataType = (value: unknown) => AGENT_METADATA_TYPES.includes(field(value, "type"));
const isSwarmWakeName = (name: string) => name.toLowerCase() === "oint_swarm.wake";

function managedTool(name: string): ManagedTool | undefined {
  return MANAGED_TOOL_PATTERNS.find(([, pattern]) => pattern.test(name))?.[0];
}

function extractBalancedJson(source: string, start: number): string | undefined {
  if (source[start] !== "{") return undefined;
  let depth = 0;
  let inString = false;
  let escape = false;
  const limit = Math.min(source.length, start + 500_000);
  for (let index = start; index < limit; index += 1) {
    const character = source[index];
    if (inString) {
      if (escape) escape = false;
      else if (character === "\\") escape = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return source.slice(start, index + 1);
  }
  return undefined;
}

function embeddedOintPayloads(source: string): { searches: Fields[]; fetches: Fields[] } {
  const searches: Fields[] = [];
  const fetches: Fields[] = [];
  if (!source) return { searches, fetches };
  const collect = (fields: Fields) => {
    const search = record(fields.search);
    const fetched = record(fields.fetch);
    if (search && Array.isArray(search.results)) searches.push(search);
    if (Array.isArray(fields.results) && ("count" in fields || "query" in fields)) searches.push(fields);
    if (fetched && isString(fetched.url) && isString(fetched.content)) fetches.push(fetched);
    if (isString(fields.url) && isString(fields.content) && typeof fields.characters === "number") fetches.push(fields);
  };
  const pattern = /\{\s*"(?:search|fetch|count|characters|query)"/g;
  const starts: number[] = [];
  for (let match = pattern.exec(source); match && starts.length < 8; match = pattern.exec(source)) starts.push(match.index);
  let consumedUntil = -1;
  for (const start of starts) {
    if (start < consumedUntil) continue;
    const raw = extractBalancedJson(source, start);
    if (!raw) continue;
    const fields = record(parse(raw));
    if (!fields) continue;
    consumedUntil = start + raw.length;
    collect(fields);
  }
  return { searches, fetches };
}

function contextPayloads(name: string, output: unknown): { wrapper: boolean; searches: Fields[]; fetches: Fields[] } {
  if (!matchesAnySuffix(name, CONTEXT_WRAPPER_TOOLS)) return { wrapper: false, searches: [], fetches: [] };
  return { wrapper: true, ...embeddedOintPayloads(rawTextContent(output)) };
}

function mergeSearchPayloads(payloads: Fields[]): Fields {
  if (payloads.length === 1) return payloads[0]!;
  const results: unknown[] = [];
  const warnings: string[] = [];
  let query = "";
  let note = "";
  for (const payload of payloads) {
    if (!query) query = field(payload, "query");
    if (!note) note = field(payload, "note");
    if (Array.isArray(payload.results)) results.push(...payload.results.slice(0, 64));
    warnings.push(...strings(payload.warnings));
  }
  return { query, note, results, warnings: warnings.slice(0, 20), count: results.length };
}

const propertyPatterns = new Map<string, RegExp>();
const toolSuffixPatterns = new Map<string, RegExp>();

function jsStringProperty(code: string, functionName: string, key: string): string {
  const start = code.indexOf(functionName);
  if (start < 0) return "";
  const segment = code.slice(start, start + 800);
  let pattern = propertyPatterns.get(key);
  if (!pattern) {
    pattern = new RegExp(`${key}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`);
    propertyPatterns.set(key, pattern);
  }
  const match = segment.match(pattern);
  if (!match) return "";
  return (match[1] ?? "").replace(/\\(["'`\\])/g, "$1").slice(0, 8_192);
}

function matchesToolSuffix(name: string, tool: string): boolean {
  let pattern = toolSuffixPatterns.get(tool);
  if (!pattern) {
    const escaped = tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}$`, "i");
    toolSuffixPatterns.set(tool, pattern);
  }
  return pattern.test(name.trim());
}

function matchesAnySuffix(name: string, tools: readonly string[]): boolean {
  return tools.some((tool) => matchesToolSuffix(name, tool));
}

function executeIntent(name: string, input: unknown): { query: string; url: string } | undefined {
  if (!matchesAnySuffix(name, ["execute", "ctx_execute"])) return undefined;
  const code = field(record(input), "code", "script", "command");
  if (!code) return undefined;
  const query = code.includes("oint_search") ? jsStringProperty(code, "oint_search", "query") : "";
  const url = code.includes("oint_fetch") ? jsStringProperty(code, "oint_fetch", "url") : "";
  return query || url ? { query, url } : undefined;
}

export function safeUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 16_384 || /[\u0000-\u0020\u007f]/.test(value)) return "";
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

function outputBody(value: unknown): string {
  const arrayChunks = Array.isArray(value) ? contentTexts(value) : [];
  if (arrayChunks.length) return arrayChunks.join("\n");
  const fields = record(value);
  for (const key of ["aggregatedOutput", "aggregated_output", "output", "stdout", "stderr", "content"]) {
    if (typeof fields?.[key] === "string") return fields[key] as string;
  }
  if (Array.isArray(fields?.content)) {
    const chunks = contentTexts(fields.content);
    if (chunks.length) return chunks.join("\n");
  }
  return text(value);
}

function shellArguments(value: unknown): string {
  if (!Array.isArray(value) || !value.length || !value.every(isString)) return "";
  return value.map((item: string) => /[\s\"'`]/.test(item) ? JSON.stringify(item) : item).join(" ");
}

function shellCommand(input: unknown): string {
  const fields = record(input);
  if (!fields) return "";
  for (const name of ["command", "cmd", "CommandLine", "script", "code"]) {
    if (isString(fields[name]) && fields[name]) return fields[name] as string;
    const command = shellArguments(fields[name]);
    if (command) return command;
  }
  return shellArguments(fields.argv) || shellArguments(fields.args);
}

function shellDetails(name: string, input: unknown, output: unknown) {
  if (!/^(?:bash|shell|exec_command|terminal|run_command|local_shell|execute_command)$/i.test(name.replace(/^functions\./i, ""))) return undefined;
  const command = typeof input === "string" ? input : shellCommand(input);
  if (!command) return undefined;
  const fields = structuredOutput(output) ?? record(output);
  const stdout = field(fields, "stdout", "standardOutput", "standard_output");
  const stderr = field(fields, "stderr", "standardError", "standard_error");
  const resultText = outputBody(output);
  const exitCode = numberField(fields, "exitCode", "exit_code", "code", "returnCode", "return_code");
  const outputText = field(fields, "aggregatedOutput", "aggregated_output", "output") || [stdout, stderr].filter((part) => part !== "").join("\n") || resultText;
  return { command, cwd: field(input, "cwd", "workdir", "workingDirectory", "Cwd"), output: outputText, ...definedProps({ exitCode }) };
}

function displayShellCommand(command: string): string {
  const invocation = command.match(/^\s*(?:&\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/);
  const executable = (invocation?.[1] || invocation?.[2] || invocation?.[3] || "").split(/[\\/]/).at(-1);
  if (!/^(?:pwsh|powershell|cmd|bash|zsh|sh)(?:\.exe)?$/i.test(executable ?? "")) return command;
  const args = invocation?.[4] ?? "";
  const shell = executable?.replace(/\.exe$/i, "").toLowerCase();
  const commandOption = shell === "pwsh" || shell === "powershell"
    ? args.match(/^(?:(?:-NoLogo|-NoProfile|-NonInteractive|-NoExit)\s+|(?:-ExecutionPolicy|-InputFormat|-OutputFormat)\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*-(?:command|c)\s+([\s\S]*)$/i)
    : shell === "cmd" ? args.match(/^(?:(?:\/d|\/s|\/q)\s+)*\/c\s+([\s\S]*)$/i) : args.match(/^(?:(?:-l|-i|--login)\s+)*-(?:[il]*c)\s+([\s\S]*)$/i);
  const payload = commandOption?.[1];
  if (!payload) return command;
  let inner = payload.trim();
  if (inner.startsWith('"') || inner.startsWith("'")) {
    const quote = inner[0];
    let end = 1;
    for (; end < inner.length; end += 1) {
      if (inner[end] === quote && inner[end - 1] !== "\\") break;
    }
    if (end !== inner.length - 1) return command;
    inner = inner.slice(1, end);
  }
  inner = inner.replace(/^\s*&\s*\{([\s\S]*)\}\s*$/, "$1").trim();
  return inner || command;
}

const normalizeNewlines = (raw: string) => raw.replace(/\r\n/g, "\n");
const splitBodyLines = (raw: string) => normalizeNewlines(raw).replace(/\n$/, "").split("\n");
const diffLineKind = (marker: string | undefined): DiffLineKind => marker === "+" ? "added" : marker === "-" ? "removed" : "context";

function diff(path: string, lines: ToolDiff["lines"]): ToolDiff | null {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.kind === "added") additions += 1;
    else if (line.kind === "removed") deletions += 1;
  }
  return additions + deletions ? { path, lines, additions, deletions } : null;
}

function patchDiff(raw: string, filename = ""): ToolDiff[] {
  if (raw.length > MAX_DIFF_TEXT) return [];
  const lines = normalizeNewlines(raw).split("\n");
  if (lines.length > MAX_DIFF_LINES) return [];
  const applyPatch = lines[0] === "*** Begin Patch" && lines.at(-1)?.trim() === "*** End Patch";
  if (!applyPatch && !lines.some((line) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line))) return [];
  const result: ToolDiff[] = [];
  let path = filename;
  let current: ToolDiff["lines"] = [];
  let inHunk = false;
  const flush = () => { const item = diff(path, current); if (item && result.length < 12) result.push(item); current = []; };
  for (const line of lines) {
    const file = line.match(/^\*\*\* (Update|Add|Delete) File: (.+)$/);
    if (applyPatch && file) { flush(); path = file[2] ?? path; inHunk = file[1] !== "Update"; }
    else if (!applyPatch && line.startsWith("--- ")) { flush(); path = line.slice(4).split("\t")[0]?.replace(/^a\//, "") || path; inHunk = false; }
    else if (!applyPatch && line.startsWith("+++ ")) { if (line.slice(4) !== "/dev/null") path = line.slice(4).split("\t")[0]?.replace(/^b\//, "") || path; inHunk = false; }
    else if (line.startsWith("@@")) { inHunk = true; current.push({ kind: "context", text: line }); }
    else if (inHunk && /^[+\- ]/.test(line)) current.push({ kind: diffLineKind(line[0]), text: line.slice(1) });
    else if (line === "\\ No newline at end of file") current.push({ kind: "context", text: line });
    else if (applyPatch && line.startsWith("*** Move to: ")) path = line.slice(13);
    else if (line && !line.startsWith("*** ")) inHunk = false;
  }
  flush();
  return result;
}

function piDiff(raw: string, filename: string): ToolDiff | null {
  if (raw.length > MAX_DIFF_TEXT) return null;
  const rawLines = splitBodyLines(raw);
  if (!rawLines.length || rawLines.length > MAX_DIFF_LINES) return null;
  const lines: ToolDiff["lines"] = [];
  for (const line of rawLines) {
    if (/^ +\.\.\.$/.test(line)) { lines.push({ kind: "context", text: "…" }); continue; }
    const match = line.match(/^([+\- ])( *[1-9]\d*) (.*)$/);
    if (!match) return null;
    lines.push({ kind: diffLineKind(match[1]), text: match[3] ?? "" });
  }
  return diff(filename, lines);
}

function parsePatchText(raw: string, filename: string, allowPi: boolean): ToolDiff[] {
  const parsed = patchDiff(raw, filename);
  if (parsed.length) return parsed;
  const parsedPi = allowPi ? piDiff(raw, filename) : null;
  return parsedPi ? [parsedPi] : [];
}

function replacement(value: Fields, filename: string): ToolDiff | null {
  const oldText = value.old_string ?? value.oldText ?? value.old_text;
  const newText = value.new_string ?? value.newText ?? value.new_text;
  if (typeof oldText !== "string" || typeof newText !== "string" || oldText === newText || oldText.length + newText.length > MAX_DIFF_TEXT) return null;
  const before = oldText ? splitBodyLines(oldText) : [];
  const after = newText ? splitBodyLines(newText) : [];
  if (before.length + after.length > MAX_DIFF_LINES) return null;
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix += 1;
  const tag = (items: string[], kind: DiffLineKind) => items.map((text) => ({ kind, text }));
  const lines: ToolDiff["lines"] = [
    ...tag(before.slice(Math.max(0, prefix - 4), prefix), "context"), ...tag(before.slice(prefix, before.length - suffix), "removed"),
    ...tag(after.slice(prefix, after.length - suffix), "added"), ...tag(after.slice(after.length - suffix, after.length - suffix + 4), "context"),
  ];
  return diff(filename || field(value, ...PATH_KEYS), lines);
}

function editDiffs(name: string, input: unknown, output: unknown): ToolDiff[] {
  if (!/(?:edit|write|patch|file.?change|apply_patch|multiedit|replace|create_file)/i.test(name)) return [];
  const args = record(input), result = record(output), filename = field(args, ...PATH_KEYS), allowPi = PI_EDIT_RE.test(name);
  const nativeDiff = field(result?.details, "diff") || field(result, "patch", "diff");
  if (nativeDiff) { const parsed = parsePatchText(nativeDiff, filename, allowPi); if (parsed.length) return parsed; }
  const entries = Array.isArray(input) ? input : Array.isArray(args?.changes) ? args.changes : Array.isArray(args?.edits) ? args.edits : [input];
  const diffs: ToolDiff[] = [];
  for (const entry of entries.slice(0, 12)) {
    const item = record(entry);
    const path = field(item, ...PATH_KEYS) || filename;
    const patch = typeof entry === "string" ? entry : field(item, "patch", "diff", "input", "unified_diff");
    if (patch) diffs.push(...patchDiff(patch, path));
    const changes = Array.isArray(item?.edits) ? item.edits : [item];
    for (const change of changes.slice(0, 12)) { const parsed = replacement(record(change) ?? {}, path); if (parsed) diffs.push(parsed); }
    if (diffs.length >= 12) break;
  }
  if (diffs.length) return diffs.slice(0, 12);
  const resultPatch = field(result, "patch", "diff");
  if (resultPatch) { const parsed = parsePatchText(resultPatch, filename, allowPi); if (parsed.length) return parsed; }
  const bodyDiff = (keys: string[], kind: DiffLineKind) => {
    const contents = field(args, ...keys);
    return contents && contents.length <= MAX_DIFF_TEXT ? diff(filename, splitBodyLines(contents).map((text) => ({ kind, text }))) : null;
  };
  if (/(?:write|create_file)/i.test(name)) { const created = bodyDiff(["content", "contents", "text", "new_string", "newText"], "added"); return created ? [created] : []; }
  if (/(?:delete|remove|unlink)/i.test(name)) { const removed = bodyDiff(["content", "contents", "old_string", "oldText"], "removed"); return removed ? [removed] : []; }
  return [];
}

const RASTER_SIGNATURES: Record<string, (signature: string, bytes: number[]) => boolean> = {
  "image/png": (_s, b) => b.slice(0, 8).join() === "137,80,78,71,13,10,26,10",
  "image/jpeg": (_s, b) => b[0] === 255 && b[1] === 216 && b[2] === 255,
  "image/gif": (s) => s.startsWith("GIF87a") || s.startsWith("GIF89a"),
  "image/webp": (s) => s.startsWith("RIFF") && s.slice(8, 12) === "WEBP",
  "image/avif": (s) => s.slice(4, 8) === "ftyp" && /avif|avis/.test(s.slice(8, 40)),
  "image/bmp": (s) => s.startsWith("BM"),
};

function validRaster(mime: string, data: string): boolean {
  if (!rasterTypes.has(mime) || !data || data.length > MAX_IMAGE_BASE64 || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return false;
  try {
    const signature = atob(data.slice(0, 64));
    return RASTER_SIGNATURES[mime]!(signature, [...signature].map((character) => character.charCodeAt(0)));
  } catch { return false; }
}

function inlineRaster(value: unknown): string {
  if (typeof value !== "string") return "";
  const comma = value.indexOf(",");
  const match = comma >= 0 && comma <= 80 ? value.slice(0, comma).match(/^data:(image\/[a-z0-9.+-]+);base64$/i) : null;
  const mime = match?.[1]?.toLowerCase() ?? "";
  return mime && validRaster(mime, value.slice(comma + 1)) ? value : "";
}

function imageResults(value: unknown): ToolImage[] {
  const images: ToolImage[] = [];
  const seen = new Set<unknown>();
  const visit = (item: unknown, depth: number) => {
    if (depth > 4 || seen.size > 80 || images.length >= 8) return;
    const direct = inlineRaster(item);
    if (direct) { images.push({ source: direct, name: "" }); return; }
    if (typeof item !== "object" || item === null || seen.has(item)) return;
    seen.add(item);
    if (Array.isArray(item)) { for (const child of item.slice(0, 32)) visit(child, depth + 1); return; }
    const fields = record(item)!;
    const source = record(fields.source);
    const mime = (field(source, "media_type", "mimeType") || field(fields, "mimeType", "mime_type", "media_type", "type")).toLowerCase();
    const data = field(source, "data") || field(fields, "data");
    const rawImage = typeof fields.image === "string" ? fields.image : typeof fields.url === "string" && fields.url.startsWith("data:") ? fields.url : typeof fields.data === "string" ? fields.data : "";
    const embedded = inlineRaster(rawImage) || (validRaster(mime, data) ? "data:" + mime + ";base64," + data : "");
    if (embedded) images.push({ source: embedded, name: field(fields, "filename", "name", "alt") });
    for (const key of ["content", "images", "result", "tool_use_result"]) if (fields[key] !== undefined) visit(fields[key], depth + 1);
  };
  visit(value, 0);
  return images;
}

function planSteps(name: string, input: unknown, output: unknown): { steps: ToolPlan; explanation: string } | undefined {
  if (!/(?:plan|todo)/i.test(name)) return undefined;
  const result = structuredOutput(output) ?? record(record(output)?.tool_use_result) ?? record(output);
  const args = record(input);
  const claude = /todowrite|oint_todo/i.test(name);
  const steps = result?.plan ?? result?.newTodos ?? result?.items ?? args?.plan ?? args?.todos ?? args?.items;
  if (!Array.isArray(steps) || steps.length > 128) return undefined;
  const mapped = steps.map((item) => ({ text: field(item, claude ? "content" : "step", "content", "text"), status: field(item, "status") || "pending" }));
  if (!mapped.every((step) => step.text.trim() && ["pending", "in_progress", "inProgress", "completed"].includes(step.status))) return undefined;
  return { steps: mapped.map((step) => ({ ...step, status: step.status === "inProgress" ? "in_progress" : step.status })), explanation: field(result, "explanation") || field(args, "explanation") };
}

const isFetchPayload = (value: Fields | undefined): value is Fields =>
  !!value && isString(value.url) && isString(value.content) && typeof value.characters === "number";

function searchResults(name: string, input: unknown, output: unknown) {
  const lowered = lowerToolName(name);
  const searchFiles = SEARCH_FILES_RE.test(lowered);
  const embedded = contextPayloads(name, output);
  const result = structuredOutput(output);
  const directWeb = !!result && Array.isArray(result.results)
    && ("count" in result || "query" in result || "note" in result || "warnings" in result)
    && result.results.some((row) => isString(record(row)?.url) && isString(record(row)?.title));
  const intent = embedded.wrapper ? executeIntent(name, input) : undefined;
  const searchPayload = directWeb ? result : (embedded.searches.length ? mergeSearchPayloads(embedded.searches) : undefined);
  const isWebPayload = directWeb || !!searchPayload;
  const searchLike = matchesToolSuffix(name, "oint_search") || /(?:websearch|web_search|search_web)/i.test(lowered) || isWebPayload || !!intent?.query;
  if (!searchLike && !searchFiles) return { queries: [] as string[], page: "", results: [] as ToolSearchResult[], files: [] as ToolSearchFile[], warnings: [] as string[], note: "", web: false, deferred: false };
  const args = record(input);
  const native = result?.type === "webSearch" ? result : args;
  const action = record(native?.action);
  const payload = searchPayload ?? result;
  const actionQueries = Array.isArray(action?.queries) ? action.queries.slice(0, 20).filter(isString) : [];
  const queryValues = [field(payload, "query") || field(result, "query") || field(args, "query", "pattern", "glob", "regex"), intent?.query || "", field(action, "query"), ...actionQueries];
  const queries = queryValues.filter((item, index, all) => !!item && item.length <= 8_192 && all.indexOf(item) === index).slice(0, 20);
  const page = safeUrl(field(action, "url") || (searchLike ? "" : field(args, "url")));
  const sourceRows = firstArray(payload?.results, result?.results, args?.results, record(result?.tool_use_result)?.results);
  const sources: ToolSearchResult[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = safeUrl(field(value, "url", "uri"));
    if (!url || seen.has(url) || sources.length >= 24) return;
    seen.add(url);
    const names = strings(record(value)?.sources).slice(0, 6);
    sources.push({ url, title: field(value, "title", "name") || new URL(url).hostname, snippet: field(value, "snippet", "description", "text").slice(0, 8_192), ...definedProps({ sources: names.length ? names : undefined }) });
  };
  for (const item of sourceRows.slice(0, 64)) {
    add(item);
    const group = record(item);
    if (Array.isArray(group?.content)) for (const hit of group.content.slice(0, 64)) add(hit);
  }
  const files = firstArray(result?.files, result?.matches, args?.files).slice(0, 64).flatMap((value): ToolSearchFile[] => {
    const path = field(value, "path", "file_path", "filePath", "name");
    if (!path || path.length > 4_096 || path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.split(/[\\/]/).includes("..")) return [];
    return [{ path, snippet: field(value, "snippet", "text", "content").slice(0, 8_192) }];
  });
  const warnings = nonBlankStrings(payload?.warnings).slice(0, 20);
  const deferred = !searchPayload && !!intent?.query && sources.length === 0;
  return { queries, page, results: sources, files, warnings, note: field(payload, "note"), web: searchLike, deferred };
}

function fetchDetails(name: string, input: unknown, output: unknown): ToolFetch | undefined {
  const converted = structuredOutput(output);
  const directFetch = isFetchPayload(converted);
  const embedded = contextPayloads(name, output);
  const result = directFetch ? converted : embedded.fetches[0];
  const intent = embedded.wrapper ? executeIntent(name, input) : undefined;
  if (!isFetchToolName(name) && !isFetchPayload(result) && !intent?.url) return undefined;
  const args = record(input);
  const rawUrl = field(args, "url", "uri").slice(0, 4_096);
  const resultUrl = result ? field(result, "url", "uri") : "";
  const url = safeUrl(resultUrl) || safeUrl(intent?.url ?? "") || safeUrl(rawUrl) || rawUrl;
  if (!result && !url) return undefined;
  const content = result ? field(result, "content", "text", "markdown").slice(0, 2_000_000) : "";
  const title = result ? field(result, "title").slice(0, 250) : "";
  const characters = (result ? numberField(result, "characters") : undefined) ?? [...content].length;
  const deferred = !content && !!intent?.url && !result;
  return { url: url || intent?.url || rawUrl, title, content, characters, ...(deferred ? { deferred: true } : {}) };
}

function isFetchToolName(name: string): boolean {
  return matchesAnySuffix(name, FETCH_TOOLS);
}

function clockDetails(output: unknown): ToolClock | undefined {
  const result = structuredOutput(output);
  if (!result) return undefined;
  const currentTimeUtc = field(result, "currentTimeUtc", "current_time_utc", "now_utc"), budgetDeadlineUtc = field(result, "budgetDeadlineUtc", "budget_deadline_utc");
  const sessionElapsedSeconds = numberField(result, "sessionElapsedSeconds", "session_elapsed_seconds"), turnElapsedSeconds = numberField(result, "turnElapsedSeconds", "turn_elapsed_seconds");
  const budgetSeconds = numberField(result, "budgetSeconds", "budget_seconds"), budgetRemainingSeconds = numberField(result, "budgetRemainingSeconds", "budget_remaining_seconds");
  const compactionsObserved = numberField(result, "compactionsObserved", "compactions_observed", "compactionCount");
  if (!currentTimeUtc && sessionElapsedSeconds === undefined && budgetRemainingSeconds === undefined) return undefined;
  const cp = record(result.checkpoint);
  const checkpoint = cp ? {
    revision: numberField(cp, "revision") ?? 0, status: field(cp, "status") || "in_progress", goal: field(cp, "goal"),
    completedCount: numberField(cp, "completedCount", "completed_count") ?? arrayLength(cp.completed),
    nextStepsCount: numberField(cp, "nextStepsCount", "next_steps_count") ?? arrayLength(cp.nextSteps),
    updatedAtUtc: field(cp, "updatedAtUtc", "updated_at_utc"),
  } : undefined;
  return { currentTimeUtc, sessionElapsedSeconds, turnElapsedSeconds, budgetSeconds, budgetRemainingSeconds, budgetDeadlineUtc, compactionsObserved, ...definedProps({ checkpoint }) };
}

function sleepDetails(input: unknown, output: unknown, status: ToolStatus): ToolSleep | undefined {
  const args = record(input), result = structuredOutput(output);
  const requestedSeconds = numberField(result, "requestedSeconds", "requested_seconds") ?? numberField(args, "seconds", "duration");
  const elapsedSeconds = numberField(result, "elapsedSeconds", "elapsed_seconds"), reason = field(result, "reason") || field(args, "reason");
  const wokenBy = field(result, "wokenBy", "woken_by"), currentTimeUtc = field(result, "currentTimeUtc", "current_time_utc");
  const budgetRemainingSeconds = numberField(result, "budgetRemainingSeconds", "budget_remaining_seconds"), resultStatus = field(result, "status").toLowerCase();
  if (requestedSeconds === undefined && elapsedSeconds === undefined && !reason && !resultStatus) return undefined;
  const state: ToolSleep["state"] = status === "error" ? "error" : resultStatus === "woken" || !!wokenBy ? "woken" : resultStatus === "completed" || status === "completed" ? "completed" : "running";
  return { requestedSeconds, elapsedSeconds, reason, state, wokenBy, currentTimeUtc, budgetRemainingSeconds };
}

function checkpointDetails(input: unknown, output: unknown): ToolCheckpoint | undefined {
  const args = record(input), result = structuredOutput(output), cp = record(result?.checkpoint);
  const rawAction = (field(result, "action") || field(args, "action")).toLowerCase();
  const action: ToolCheckpoint["action"] = rawAction === "clear" || rawAction === "save" || rawAction === "read" ? rawAction
    : args && ("goal" in args || "status" in args || "completed" in args || "nextSteps" in args || "notes" in args) ? "save" : "read";
  const goal = field(cp, "goal") || field(args, "goal"), status = field(cp, "status") || field(args, "status");
  const completed = cp ? stringList(cp.completed) : stringList(args?.completed);
  const nextSteps = cp ? stringList(cp.nextSteps ?? cp.next_steps) : stringList(args?.nextSteps ?? args?.next_steps);
  const notes = field(cp, "notes") || field(args, "notes"), updatedAtUtc = field(cp, "updatedAtUtc", "updated_at_utc"), revision = numberField(cp, "revision");
  const exists = boolField(result, "exists") ?? Boolean(cp || goal || completed.length || nextSteps.length || notes);
  return { action, exists, ...definedProps({ cleared: boolField(result, "cleared") }), goal, status, completed, nextSteps, notes, ...definedProps({ revision }), updatedAtUtc };
}

function readMetaDetails(input: unknown): ToolReadMeta | undefined {
  const args = record(input), path = field(args, ...PATH_KEYS);
  if (!path) return undefined;
  return { path, ...definedProps({ offset: numberField(args, "offset", "start_line", "startLine", "line"), limit: numberField(args, "limit", "lines", "max_lines", "maxLines") }) };
}

type ParsedToolMeta = { kind: "agent"; fields: Fields } | { kind: "compaction"; meta: ToolCompactionMeta };

function parseDeliveryMode(value: unknown): ToolDeliveryMode | undefined {
  return value === "queue" || value === "steer" || value === "follow_up" ? value : undefined;
}

function parseToolMeta(raw?: string): ParsedToolMeta | undefined {
  const parsed = raw ? record(parse(raw)) : undefined;
  if (!parsed) return undefined;
  if (parsed.kind === "agent") return { kind: "agent", fields: parsed };
  if (parsed.kind !== "compaction") return undefined;
  return {
    kind: "compaction",
    meta: {
      ...truthyProps({ compactionId: nonEmptyField(parsed, "compactionId"), trigger: nonEmptyField(parsed, "trigger"), backend: nonEmptyField(parsed, "backend") }),
      ...definedProps({ tokensBefore: numberField(parsed, "tokensBefore"), tokensAfter: numberField(parsed, "tokensAfter"), hasSummary: boolField(parsed, "hasSummary") }),
    },
  };
}

function parseCapabilityBackend(entry: unknown): ToolCapabilityBackend | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const id = nonEmptyField(item, "id", "backend");
  if (!id) return undefined;
  const rawModels = Array.isArray(item.models) ? item.models : [];
  const models = rawModels.map((model) => typeof model === "string" ? model.trim() : nonEmptyField(model, "label", "id")).filter(Boolean).slice(0, 12);
  return {
    id, label: nonEmptyField(item, "label") || id, enabled: item.enabled !== false, available: item.available !== false,
    status: nonEmptyField(item, "status") || (item.available !== false ? "ready" : "unavailable"), modelCount: rawModels.length, models,
    ...truthyProps({ defaultModel: nonEmptyField(item, "defaultModel", "default_model"), error: nonEmptyField(item, "error", "optionsError") }),
    ...definedProps({ liveSteering: boolField(item, "liveSteering") }),
  };
}

function capabilitiesDetails(output: unknown): ToolCapabilities | undefined {
  const result = managedOutput(output);
  if (!result || !Array.isArray(result.backends)) return undefined;
  const backends = mapItems(result.backends, parseCapabilityBackend);
  if (!backends.length) return undefined;
  return { backends, sendModes: stringList(result.sendModes), workspaces: stringList(result.workspaces), ...truthyProps({ defaultPermission: nonEmptyField(result, "defaultPermission", "default_permission") }) };
}

function parseDelegateTaskItem(entry: unknown): ToolDelegateTaskItem | undefined {
  const item = record(entry);
  if (!item) return undefined;
  return {
    taskId: nonEmptyField(item, "taskId", "task_id", "id"), childSessionId: nonEmptyField(item, "childSessionId", "child_session_id"),
    name: nonEmptyField(item, "agentName", "name"), backend: nonEmptyField(item, "backend"),
    status: nonEmptyField(item, "status") || "unknown", task: nonEmptyField(item, "task", "prompt", "description"),
  };
}

function parseDelegateAgentItem(entry: unknown): ToolDelegateAgentItem | undefined {
  const item = record(entry);
  if (!item) return undefined;
  return {
    id: nonEmptyField(item, "id", "sessionId"), name: nonEmptyField(item, "name") || nonEmptyField(item, "id"), backend: nonEmptyField(item, "backend"),
    role: nonEmptyField(item, "role"), status: nonEmptyField(item, "status") || "idle", ...truthyProps({ model: nonEmptyField(item, "model") }),
  };
}

function delegateListDetails(output: unknown): ToolDelegateList | undefined {
  const result = managedOutput(output);
  if (!result || (!Array.isArray(result.tasks) && !Array.isArray(result.agents))) return undefined;
  return { tasks: mapItems(result.tasks, parseDelegateTaskItem), agents: mapItems(result.agents, parseDelegateAgentItem) };
}

function parseBoardPostItem(entry: unknown): ToolBoardPostItem | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const text = nonEmptyField(item, "text", "message", "body"), author = nonEmptyField(item, "authorName", "author_name", "author"), seq = numberField(item, "seq");
  if (!text && !author && seq === undefined) return undefined;
  return {
    channel: nonEmptyField(item, "channel") || "general", kind: nonEmptyField(item, "kind") || "update", author, text, mentions: stringList(item.mentions),
    ...definedProps({ seq, fyi: boolField(item, "fyi"), mentioned: boolField(item, "mentioned"), createdAt: numberField(item, "createdAt", "created_at") }),
  };
}

function parseSwarmMember(entry: unknown): ToolSwarmMember | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const id = nonEmptyField(item, "id", "sessionId", "childSessionId"), name = nonEmptyField(item, "name") || id;
  if (!id && !name) return undefined;
  return {
    id, name, role: nonEmptyField(item, "role"), backend: nonEmptyField(item, "backend"), status: nonEmptyField(item, "status") || "running",
    ...truthyProps({ model: nonEmptyField(item, "model"), brief: nonEmptyField(item, "brief", "task") }),
  };
}

function parseSwarmTask(entry: unknown): ToolSwarmTask | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const title = nonEmptyField(item, "title", "name", "description"), id = nonEmptyField(item, "id", "taskId"), description = nonEmptyField(item, "description", "notes");
  if (!id && !title) return undefined;
  return {
    id, title: title || id, status: nonEmptyField(item, "status") || "pending",
    ...truthyProps({ assignee: nonEmptyField(item, "assignee", "owner", "memberName") }), ...(description && description !== title ? { description } : {}),
  };
}

const singleAndList = (single: unknown, list: unknown): unknown[] => [...(single ? [single] : []), ...(Array.isArray(list) ? list : [])];

function swarmDetails(input: unknown, output: unknown, agentMeta?: Fields): ToolSwarmPresentation | undefined {
  const args = record(input), result = managedOutput(output), swarmObj = record(result?.swarm);
  const action = (nonEmptyField(args, "action") || nonEmptyField(agentMeta, "swarmAction") || "status").toLowerCase();
  const seenMembers = new Set<string>(), members: ToolSwarmMember[] = [];
  for (const entry of singleAndList(result?.member, result?.members)) {
    const parsed = parseSwarmMember(entry);
    if (!parsed || seenMembers.has(parsed.id || parsed.name)) continue;
    seenMembers.add(parsed.id || parsed.name);
    members.push(parsed);
  }
  const tasks = mapItems(singleAndList(result?.task, result?.tasks), parseSwarmTask), recentPosts = mapItems(result?.recentPosts, parseBoardPostItem);
  const swarmId = nonEmptyField(result, "swarmId") || nonEmptyField(swarmObj, "id"), status = nonEmptyField(result, "status") || nonEmptyField(swarmObj, "status");
  const goal = nonEmptyField(swarmObj, "goal") || nonEmptyField(swarmObj, "name") || nonEmptyField(args, "goal");
  const text = nonEmptyField(result, "text", "summary") || nonEmptyField(agentMeta, "resultPreview"), minutes = numberField(result, "minutes") ?? numberField(args, "minutes");
  const enabledClis = stringList(result?.enabledClis), latestSeq = numberField(result, "latestSeq") ?? numberField(record(result?.board), "nextSeq") ?? numberField(agentMeta, "latestSeq");
  return {
    action, members, tasks, recentPosts, ...truthyProps({ swarmId, status, goal, text }),
    ...definedProps({ minutes, latestSeq, readSeq: numberField(result, "readSeq"), unreadCount: numberField(result, "unreadCount") }),
    ...(enabledClis.length ? { enabledClis } : {}),
  };
}

function boardDetails(mode: "post" | "read" | "wake", input: unknown, output: unknown, agentMeta?: Fields): ToolBoardPresentation | undefined {
  const args = record(input), result = mode === "wake" ? record(output) : managedOutput(output);
  if (mode === "wake") {
    return { mode: "wake", mentions: [], woken: [], posts: mapItems(args?.posts, parseBoardPostItem), onboarding: args?.kind === "onboarding" };
  }
  if (mode === "post") {
    const post = record(result?.post), seq = numberField(post, "seq") ?? numberField(result, "seq") ?? numberField(result, "latestSeq") ?? numberField(agentMeta, "latestSeq");
    return {
      mode: "post", mentions: stringList(post?.mentions ?? result?.mentions ?? agentMeta?.mentions), woken: stringList(result?.woken), posts: [],
      channel: nonEmptyField(post, "channel") || nonEmptyField(args, "channel") || nonEmptyField(agentMeta, "channel") || "general",
      kind: nonEmptyField(post, "kind") || nonEmptyField(args, "kind") || "update",
      text: nonEmptyField(post, "text") || nonEmptyField(args, "text", "message") || nonEmptyField(agentMeta, "messagePreview"), ...definedProps({ seq }),
    };
  }
  return {
    mode: "read", mentions: [], woken: [], posts: mapItems(result?.posts, parseBoardPostItem),
    ...truthyProps({ channel: nonEmptyField(args, "channel") || nonEmptyField(agentMeta, "channel") }),
    ...definedProps({
      latestSeq: numberField(result, "latestSeq") ?? numberField(agentMeta, "latestSeq"), readSeq: numberField(result, "readSeq"), hasMore: boolField(result, "hasMore"),
    }),
  };
}

const KANBAN_ACTION_KEYS: Record<string, TranslationKey> = {
  get_board: "timeline.kanbanAction.get_board", list_tasks: "timeline.kanbanAction.list_tasks", get_task: "timeline.kanbanAction.get_task",
  create_task: "timeline.kanbanAction.create_task", update_task: "timeline.kanbanAction.update_task", move_task: "timeline.kanbanAction.move_task",
  add_status: "timeline.kanbanAction.add_status", update_status: "timeline.kanbanAction.update_status", delete_status: "timeline.kanbanAction.delete_status",
  delete_task: "timeline.kanbanAction.delete_task", run_task: "timeline.kanbanAction.run_task", stop_task: "timeline.kanbanAction.stop_task",
  report_progress: "timeline.kanbanAction.report_progress",
};

export function kanbanActionLabel(action: string): string {
  const normalized = action.trim().toLowerCase();
  return Object.hasOwn(KANBAN_ACTION_KEYS, normalized) ? t(KANBAN_ACTION_KEYS[normalized]!) : action;
}

const DEFAULT_LANE_IDS = ["backlog", "todo", "inProgress", "review", "blocked", "completed", "cancelled"] as const;

function kanbanDetails(input: unknown, output: unknown): ToolKanbanPresentation | undefined {
  const result = managedOutput(output);
  const action = (nonEmptyField(input, "action") || nonEmptyField(result, "action") || "get_board").trim().toLowerCase();
  if (!Object.hasOwn(KANBAN_ACTION_KEYS, action)) return undefined;
  const lanes = Array.isArray(result?.lanes) ? result.lanes : undefined;
  const tasks = Array.isArray(result?.tasks) ? result.tasks : undefined;
  const laneTitle = (statusId: string) => {
    const title = nonEmptyField(lanes?.find((lane) => field(lane, "id") === statusId), "title");
    const builtIn = DEFAULT_LANE_IDS.find((id) => id === statusId);
    if (!builtIn) return title;
    const key = `projectBoard.lane.${builtIn}` as const;
    return !title || title === t(key, { locale: "zh-CN" }) ? t(key) : title;
  };
  const parseTask = (value: unknown): ToolKanbanTask | undefined => {
    const id = nonEmptyField(value, "id");
    if (!id) return undefined;
    const statusId = nonEmptyField(value, "statusId") || undefined;
    return {
      id, title: nonEmptyField(value, "title") || id, statusId, statusTitle: statusId ? laneTitle(statusId) || undefined : undefined,
      runStatus: nonEmptyField(value, "runStatus") || undefined, agent: nonEmptyField(value, "agent") || undefined,
      description: action === "get_task" ? nonEmptyField(value, "description") || undefined : undefined,
    };
  };
  if (action === "get_board") return { action, laneCount: lanes?.length, taskCount: tasks?.length };
  if (action === "list_tasks") {
    return { action, target: nonEmptyField(input, "query") || undefined, taskCount: tasks?.length, tasks: tasks?.slice(0, 12).map(parseTask).filter(defined) };
  }
  const statusId = nonEmptyField(input, "statusId");
  if (action.endsWith("_status")) return { action, target: nonEmptyField(input, "title") || laneTitle(statusId) || statusId || undefined };
  const taskId = nonEmptyField(result, "taskId") || nonEmptyField(input, "taskId"), task = parseTask(result?.task ?? tasks?.find((entry) => field(entry, "id") === taskId));
  return {
    action, target: task?.title || nonEmptyField(input, "title") || taskId || undefined, task,
    message: action === "report_progress" ? nonEmptyField(input, "message") || undefined : undefined,
  };
}

function kindFor(
  name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[],
  plan: ReturnType<typeof planSteps>, search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined,
  images: ToolImage[], imagePath?: string, toolMeta?: ParsedToolMeta,
): ToolKind {
  const lowered = lowerToolName(name);
  const action = field(input, "action").toLowerCase();
  if (lowered === "connection_retry") return "connection";
  if (toolMeta?.kind === "compaction" || lowered === "context_compaction" || lowered === "contextcompaction") return "compaction";
  const suffixKind = SUFFIX_KINDS.find(([suffix]) => matchesToolSuffix(name, suffix))?.[1];
  if (suffixKind) return suffixKind;
  if (isSwarmWakeName(name)) return "agent";
  if (images.length || imagePath || /^(?:image|imageview|imagegeneration|view_image|read_image)$/.test(lowered)) return "image";
  if (shell) return "terminal";
  if (/^(?:delete|delete_file|remove|remove_file|unlink|trash)$/.test(lowered)) return "delete";
  if (/^(?:write|write_file|writefile|create_file|createfile)$/.test(lowered)) return "write";
  if (diffs.length || /^(?:edit|edit_file|multiedit|multi_edit|apply_patch|patch|file_change|replace)$/.test(lowered)) return "edit";
  if (plan || matchesToolSuffix(name, "oint_todo") || /^(?:todowrite|todoread|update_plan|updateplan|plan)$/i.test(lowered)) return "plan";
  if (matchesToolSuffix(name, "oint_code_index")) return "search";
  if (search.files.length) return "search";
  if (search.web || search.results.length || search.page) return "web";
  if (fetch || isFetchToolName(name)) return "fetch";
  if (/^(?:read|read_file|readfile|read_text_file|view_file|open_file)$/.test(lowered)) return "read";
  if (SEARCH_FILES_RE.test(lowered)) return "search";
  const managed = managedTool(name);
  if (managed === "delegate" && action === "capabilities") return "capabilities";
  if (managed === "board_post" || managed === "board_read") return "message";
  if (managed === "swarm") {
    const swarmAct = action || (toolMeta?.kind === "agent" ? nonEmptyField(toolMeta.fields, "swarmAction").toLowerCase() : "");
    return !swarmAct || swarmAct === "spawn" || swarmAct === "respawn" ? "agent" : "swarm";
  }
  if (managed === "delegate" || toolMeta?.kind === "agent" || lowered === "think" && !!field(input, "agent")) return "agent";
  const outputFields = outputRecord(output);
  if (/delegate|sub.?agent|spawn.?agent|send.?message|send.?input|follow.?up.?task|wait.?agent|collabagent|\bagent\b|^(?:task|wait)$/i.test(lowered)
    || field(outputFields, "childSessionId", "child_session_id", "taskId") || isAgentMetadataType(input) || isAgentMetadataType(outputFields)) return "agent";
  if (/(?:team|swarm).*send|board_post|board_read|message|send.*agent|receive.*agent/i.test(name) || /^(?:send|broadcast|message|receive|reply)$/.test(action)) return "message";
  if (lowered.startsWith("mcp__") || lowered.includes("mcp")) return "mcp";
  if (/file|read|view/i.test(name) && field(input, "path", "file_path", "filePath")) return "read";
  return "tool";
}

const RETRY_STATE_KEYS: Record<ToolStatus, TranslationKey> = {
  completed: "timeline.connectionRetry.resumed", error: "timeline.connectionRetry.failed", stopped: "timeline.connectionRetry.cancelled", running: "timeline.connectionRetry.running", pending: "timeline.connectionRetry.waiting",
};
const COMPACTION_TITLE_KEYS: Record<ToolStatus, TranslationKey> = {
  completed: "timeline.compaction.completed", error: "timeline.compaction.failed", stopped: "timeline.compaction.stopped", running: "timeline.compaction.running", pending: "timeline.compaction.running",
};
const retryStateLabel = (status: ToolStatus): string => t(RETRY_STATE_KEYS[status] ?? RETRY_STATE_KEYS.pending);

const simpleLine = (value: string) => (value.split(/\r?\n/, 1)[0] ?? "").trim().slice(0, 240);

function titleFor(
  kind: ToolKind, name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[],
  search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined, agentTask: string, rawPath: string, status: ToolStatus,
  agentMeta?: Fields, structured?: StructuredDetails,
): string {
  const item = record(input);
  const file = field(item, "file_path", "filePath", "target_file", "notebook_path", "path", "file");
  if (kind === "connection") {
    const attempt = numberField(item, "attempt"), maximum = numberField(item, "maxAttempts") ?? 5, delay = numberField(item, "delaySeconds");
    return [retryStateLabel(status), attempt && attempt > 0 ? t("timeline.connectionRetry.attempt", { count: attempt, max: maximum }) : "", status === "pending" && delay && delay > 0 ? t("timeline.connectionRetry.delay", { seconds: delay }) : ""].filter(Boolean).join(" · ");
  }
  if (kind === "compaction") return t(COMPACTION_TITLE_KEYS[status] ?? COMPACTION_TITLE_KEYS.running);
  if (kind === "capabilities") {
    const backends = structured?.capabilities?.backends ?? [];
    if (!backends.length) return "";
    const ready = backends.filter((b) => b.enabled && b.available);
    return ready.length ? ready.map((b) => b.label).join(" · ") : `${ready.length}/${backends.length}`;
  }
  if (kind === "swarm") {
    const sw = structured?.swarm;
    const act = sw?.action || field(item, "action") || "status";
    if (act === "status") {
      const parts = [sw?.members.length ? `${sw.members.length} ${t("timeline.detail.swarmMembers")}` : "", sw?.tasks.length ? `${sw.tasks.length} ${t("timeline.detail.swarmTasks")}` : "", sw?.unreadCount ? t("timeline.detail.swarmUnread", { count: sw.unreadCount }) : ""].filter(Boolean);
      return parts.join(" · ") || sw?.goal || sw?.status || "status";
    }
    if (act === "task_create" || act === "task_update" || act === "task_get") return simpleLine(sw?.tasks[0]?.title || field(item, "title", "taskId", "id")) || act;
    if (act === "task_list") return sw?.tasks.length ? `${sw.tasks.length} ${t("timeline.detail.swarmTasks")}` : t("timeline.detail.swarmNoTasks");
    if (act === "pause" && sw?.minutes) return `${act} · ${sw.minutes}m`;
    return simpleLine(sw?.text || field(item, "reason", "name")) || act;
  }
  if (kind === "kanban") {
    const kanban = structured?.kanban;
    const actLabel = kanbanActionLabel(kanban?.action || field(item, "action") || "get_board");
    const target = simpleLine(kanban?.target || "");
    return target ? `${actLabel} · ${target}` : actLabel;
  }
  if (kind === "clock") return field(structuredOutput(output), "currentTimeUtc", "now_utc") || "";
  if (kind === "sleep") {
    const seconds = numberField(item, "seconds");
    const reason = simpleLine(field(item, "reason"));
    if (reason && seconds !== undefined) return `${reason} (${seconds}s)`;
    return reason || (seconds !== undefined ? `${seconds}s` : "");
  }
  if (kind === "checkpoint") {
    const out = structuredOutput(output);
    return simpleLine(field(item, "goal") || field(out?.checkpoint, "goal")) || field(item, "action") || field(out, "action") || "";
  }
  if (kind === "terminal") return simpleLine(displayShellCommand(shell?.command ?? ""));
  if (kind === "edit" || kind === "write" || kind === "delete" || kind === "read") return file || diffs[0]?.path || name;
  if (kind === "web" || kind === "search") {
    if (matchesToolSuffix(name, "oint_code_index")) {
      const action = field(item, "action") || "status";
      const target = simpleLine(field(item, "query", "pattern", "name", "symbol", "path"));
      if (target) return `${action} · ${target}`;
      const batchCount = arrayLength(item?.symbolIds) + arrayLength(item?.names) + arrayLength(item?.ranges);
      if (action === "batch_symbols" && batchCount > 0) return `${action} · ${batchCount}`;
      const symId = numberField(item, "symbolId");
      return symId !== undefined ? `${action} · #${symId}` : action;
    }
    return search.queries[0] || search.page || search.files[0]?.path || field(item, "pattern", "glob", "regex") || name;
  }
  if (kind === "fetch") return safeUrl(field(item, "url", "uri")) || fetch?.url || name;
  if (kind === "image") return field(item, "path", "file_path", "filePath") || rawPath.split(/[\\/]/).at(-1) || "";
  if (kind === "agent") {
    if (structured?.delegateList) {
      const { tasks, agents } = structured.delegateList;
      const parts = [agents.length ? `${agents.length} ${t("timeline.detail.delegateAgents")}` : "", tasks.length ? `${tasks.length} ${t("timeline.detail.delegateTasks")}` : ""].filter(Boolean);
      return parts.join(" · ") || t("timeline.tool.delegateList");
    }
    return simpleLine(agentTask) || field(item, "description", "name") || field(agentMeta, "agentName", "swarmAction") || name;
  }
  if (kind === "plan") return "";
  if (kind === "message") {
    const managed = managedTool(name);
    if (managed === "board_post") {
      const channel = field(item, "channel") || field(agentMeta, "channel") || "general";
      const snippet = simpleLine(field(item, "text", "message") || field(agentMeta, "messagePreview"));
      return snippet ? `#${channel} · ${snippet}` : `#${channel}`;
    }
    if (managed === "board_read") {
      const channel = field(item, "channel") || field(agentMeta, "channel");
      const since = numberField(item, "sinceSeq", "since_seq");
      const latestSeq = numberField(agentMeta, "latestSeq");
      return [channel ? `#${channel}` : "#all", since ? `since #${since}` : latestSeq ? `#${latestSeq}` : ""].filter(Boolean).join(" · ");
    }
    return field(item, "to", "recipient", "agent", "target") || field(agentMeta, "agentName") || name;
  }
  if (kind === "mcp") return (name.split("__").slice(2).join(" ") || name).replace(/[-_]/g, " ");
  return field(item, "command", "cmd", "file_path", "filePath", "path", "pattern", "query", "url") || name || t("timeline.tool.fallback");
}

const DENIED_STATUS_VALUES = ["denied", "output-denied", "rejected"];
const DENIED_TEXT_RE = /(?:approval|permission).{0,24}(?:denied|rejected)|(?:denied|rejected).{0,24}(?:approval|permission)/i;
const ERROR_STATUS_VALUES = ["error", "failed", "errored", "failure"];
const STOPPED_STATUS_VALUES = ["cancelled", "canceled", "interrupted", "stopped", "killed"];
const RUNNING_STATUS_VALUES = new Set(["running", "in_progress", "inprogress"]);
const PENDING_STATUS_VALUES = new Set(["pending", "queued", "dispatching", "starting"]);
const COMPLETED_STATUS_VALUES = ["completed", "complete", "success", "succeeded", "done"];

function statusFor(message: Message, output: unknown, shell?: ToolPresentation["shell"]): { status: ToolStatus; label: string } {
  const fields = record(output);
  const native = field(fields?.native_task, "status");
  const explicit = (message.toolStatus || native || field(output, "status") || message.turnStatus).toLowerCase();
  if (DENIED_STATUS_VALUES.includes(explicit) || DENIED_TEXT_RE.test(text(output))) return { status: "error", label: t("timeline.status.rejected") };
  const exitCode = shell?.exitCode;
  if (message.role === "error" || ERROR_STATUS_VALUES.includes(explicit) || fields?.isError === true || fields?.is_error === true
    || !!field(output, "error") || (exitCode !== undefined && exitCode !== 0)) return { status: "error", label: t("timeline.status.toolFailed") };
  if (STOPPED_STATUS_VALUES.includes(explicit)) return { status: "stopped", label: t("timeline.status.toolStopped") };
  if (RUNNING_STATUS_VALUES.has(explicit)) return { status: "running", label: t("timeline.status.toolRunning") };
  if (PENDING_STATUS_VALUES.has(explicit)) return { status: "pending", label: t("timeline.status.toolWaiting") };
  if (COMPLETED_STATUS_VALUES.includes(explicit) || exitCode === 0) return { status: "completed", label: t("timeline.status.completed") };
  return { status: "pending", label: t("timeline.status.unknown") };
}

type ToolSnapshot = Pick<Message, "toolName" | "toolInput" | "text" | "textTruncated" | "role" | "toolStatus" | "turnStatus" | "toolCallId" | "toolCompletedAt" | "toolMeta"> & { presentation: ToolPresentation; locale: string };
const presentations = new WeakMap<Message, ToolSnapshot>();

// Keep the message identity (and its cached presentation) until a chunk is loaded.
export function toolWithBody(message: Message, toolInput: string, text: string, textTruncated: boolean): Message {
  if (message.toolInput === toolInput && message.text === text && message.textTruncated === textTruncated) return message;
  return { ...message, toolInput, text, textTruncated };
}

export function presentTool(message: Message): ToolPresentation {
  const { toolName, toolInput, text, textTruncated, role, toolStatus, turnStatus, toolCallId, toolCompletedAt, toolMeta } = message;
  const language = locale();
  const previous = presentations.get(message);
  if (previous && previous.locale === language && previous.toolName === toolName && previous.toolInput === toolInput && previous.text === text
    && previous.textTruncated === textTruncated && previous.role === role && previous.toolStatus === toolStatus && previous.turnStatus === turnStatus
    && previous.toolCallId === toolCallId && previous.toolCompletedAt === toolCompletedAt && previous.toolMeta === toolMeta) return previous.presentation;
  const presentation = createToolPresentation(message);
  presentations.set(message, { toolName, toolInput, text, textTruncated, role, toolStatus, turnStatus, toolCallId, toolCompletedAt, toolMeta, presentation, locale: language });
  return presentation;
}

function resolveAgentAction(metaAction: string, activityKind: string, agentOperation: string, item: Fields | undefined, managed: ManagedTool | undefined): ToolAgentPresentation["action"] {
  if (metaAction === "dispatch" || metaAction === "sent" || metaAction === "received") return metaAction;
  if (metaAction === "status") return managed === "delegate" ? "received" : "other";
  if (metaAction === "control" || metaAction === "other") return "other";
  if (activityKind === "started") return "dispatch";
  if (activityKind === "interacted") return "sent";
  if (activityKind === "completed") return "received";
  if (activityKind) return "other";
  if (/(?:spawnagent|delegate)$|^(?:agent|task)$/.test(agentOperation) || managed === "swarm" && ["spawn", "respawn"].includes(agentOperation) || agentOperation === "think" && !!field(item, "agent")) return "dispatch";
  if (/(?:sendmessage|sendinput|followuptask|send)$/.test(agentOperation)) return "sent";
  if (/(?:subagentresult|waitagent|wait)$/.test(agentOperation) || managed === "delegate" && ["read", "status"].includes(agentOperation)) return "received";
  return "other";
}

const SWARM_ACTION_ICONS = new Map<string, IconName>([
  ["status", "radar"], ["pause", "pause"], ["resume", "play"], ["shutdown", "userMinus"], ["close", "power"],
]);

function swarmBodyText(agent: ToolAgentPresentation | undefined, fallback: string): string {
  switch (agent?.action) {
    case "dispatch": return agent.task;
    case "received": return agent.result || agent.content;
    case "sent": return agent.content || agent.task;
    default: return agent?.result || agent?.content || agent?.task || fallback;
  }
}

function createToolPresentation(message: Message): ToolPresentation {
  const toolMeta = parseToolMeta(message.toolMeta);
  const agentMeta = toolMeta?.kind === "agent" ? toolMeta.fields : undefined;
  const compaction = toolMeta?.kind === "compaction" ? toolMeta.meta : undefined;
  const rawInput = parse(message.toolInput);
  const request = matchesToolSuffix(message.toolName, "oint_tools") ? record(rawInput) : undefined;
  const output = parse(message.text);
  if (request?.op === "list" || request?.op === "describe") {
    const status = statusFor(message, output);
    const label = "oint_tools · " + request.op;
    const target = field(request, "group", "tool");
    return {
      kind: "tool", discovery: request.op, icon: "wrench", title: target ? label + " · " + target : label,
      label, displayLabel: label, status: status.status, statusLabel: status.label,
      input: rawInput, output, outputText: outputBody(output), diffs: [], planExplanation: "",
      queries: [], results: [], files: [], warnings: [], note: "", images: [],
    };
  }
  const target = request?.op === "call" && typeof request.tool === "string" && /^oint_[a-z_]+$/.test(request.tool)
    && (request.input === undefined || record(request.input)) ? request.tool : undefined;
  const input = target ? request?.input ?? {} : rawInput;
  if (target) message = { ...message, toolName: target };
  const name = message.toolName, item = record(input), resultFields = record(output);
  const shell = shellDetails(name, input, output), diffs = editDiffs(name, input, output), planResult = planSteps(name, input, output);
  const search = searchResults(name, input, output), fetch = fetchDetails(name, input, output), images = imageResults(output);
  const rawPath = field(item, "file_path", "filePath", "path", "file", "image_path", "imagePath") || field(resultFields, "imagePath", "image_path", "path", "file_path");
  const imagePath = imageExtensions.test(rawPath) && (/image|screenshot|read|view|photo|picture|capture|render|generate/i.test(name) || /^(?:view_image|read_image|imageview|imagegeneration)$/i.test(name.replace(/^functions\./, ""))) ? rawPath : undefined;
  const kind = kindFor(name, input, output, shell, diffs, planResult, search, fetch, images, imagePath, toolMeta);
  // Retry output contains the original failure. Its text must not override the
  // host's actual pending/running/completed state.
  const status = statusFor(message, kind === "connection" ? undefined : output, shell);
  if (kind === "connection") status.label = retryStateLabel(status.status);
  const managed = managedTool(name), agentValue = managed ? managedOutput(output) : record(resultFields?.tool_use_result) ?? resultFields;
  const member = record(agentValue?.member) ?? (Array.isArray(agentValue?.members) ? record(agentValue.members[0]) : undefined);
  const agentActivity = field(agentValue, "type") === "subAgentActivity" ? agentValue : field(item, "type") === "subAgentActivity" ? item : undefined;
  const activityKind = field(agentActivity, "kind");
  const agentOperation = (nonEmptyField(item, "tool", "action") || nonEmptyField(agentValue, "tool", "action") || nonEmptyField(agentMeta, "swarmAction") || name).replace(/^functions\./i, "").replace(/[_-]/g, "").toLowerCase();
  const receiverIds = [...(Array.isArray(agentValue?.receiverThreadIds) ? agentValue.receiverThreadIds : []), ...(Array.isArray(item?.receiverThreadIds) ? item.receiverThreadIds : [])].find((id): id is string => isString(id) && !!id) ?? "";
  const agentStates = record(agentValue?.agentsStates) ?? record(item?.agentsStates);
  const childSessionId = nonEmptyField(agentMeta, "childSessionId")
    || nonEmptyField(agentValue, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "agentId", "agent_id") || nonEmptyField(member, "id")
    || nonEmptyField(agentValue?.metadata, "sessionID", "sessionId")
    || nonEmptyField(item, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "thread_id", "agent_id")
    || nonEmptyField(resultFields?.native_task, "session_id", "sessionId", "thread_id") || receiverIds || Object.keys(agentStates ?? {})[0] || "";
  const agentState = record(agentStates?.[childSessionId]);
  const isWake = isSwarmWakeName(name), resolvedAgentAction: ToolAgentPresentation["action"] = isWake ? "received" : resolveAgentAction(nonEmptyField(agentMeta, "action"), activityKind, agentOperation, item, managed);
  const sending = resolvedAgentAction === "dispatch" || resolvedAgentAction === "sent";
  const swarmNames = (Array.isArray(item?.names) ? nonBlankStrings(item.names) : Array.isArray(agentMeta?.memberNames) ? nonBlankStrings(agentMeta.memberNames) : []).join(", ");
  const deliveryMode = parseDeliveryMode(agentMeta?.deliveryMode) ?? parseDeliveryMode(agentValue?.deliveryMode);
  const degradedFrom = parseDeliveryMode(agentMeta?.degradedFrom) ?? parseDeliveryMode(agentValue?.degradedFrom);
  const mentions = nonBlankStrings(agentMeta?.mentions), agentStatus = (resolvedAgentAction === "received" ? nonEmptyField(agentState, "status") : "") || nonEmptyField(agentValue, "status", "kind") || activityKind;
  const agent: ToolAgentPresentation | undefined = kind === "agent" ? {
    action: resolvedAgentAction,
    name: nonEmptyField(item, "agentName", "agent_name", "agentPath", "agent_path", "name", "recipient") || swarmNames || nonEmptyField(agentMeta, "agentName") || nonEmptyField(agentValue, "agentName", "agent_name", "agentPath", "agent_path", "name") || nonEmptyField(member, "name") || nonEmptyField(item, "agent", "subagent_type"),
    content: sending
      ? nonEmptyField(item, "brief", "message", "prompt", "content", "task") || nonEmptyField(agentMeta, "messagePreview", "taskPreview") || nonEmptyField(agentActivity, "message", "prompt", "content", "task") || nonEmptyField(agentValue, "message", "prompt", "content", "task")
      : nonEmptyField(agentActivity, "message", "content", "summary") || nonEmptyField(agentValue, "message", "content", "summary") || field(agentState, "message") || nonEmptyField(agentMeta, "resultPreview", "messagePreview") || nonEmptyField(item, "message", "content"),
    task: nonEmptyField(item, "brief", "task", "prompt") || (sending ? nonEmptyField(item, "message", "content") : "") || field(item, "description") || (resolvedAgentAction === "dispatch" ? nonEmptyField(agentMeta, "taskPreview") || nonEmptyField(agentValue, "task", "prompt", "message", "content", "description") : ""),
    taskId: nonEmptyField(agentMeta, "taskId") || field(agentValue, "taskId", "task_id") || field(item, "taskId", "task_id"),
    requestId: nonEmptyField(agentMeta, "requestId") || field(item, "requestId", "request_id"), childSessionId, status: agentStatus,
    result: nonEmptyField(agentValue, "result", "message", "content") || field(agentState, "message") || nonEmptyField(agentMeta, "resultPreview") || (resolvedAgentAction === "dispatch" && !managed && typeof output === "string" && !JSON_BODY_RE.test(output) ? output.trim() : ""),
    ...truthyProps({
      backend: nonEmptyField(agentMeta, "backend") || nonEmptyField(item, "backend", "cli") || nonEmptyField(agentValue, "backend", "cli") || nonEmptyField(member, "backend"),
      mode: nonEmptyField(item, "mode"), note: nonEmptyField(agentValue, "note"), source: nonEmptyField(agentMeta, "source"), deliveryMode, degradedFrom,
      channel: nonEmptyField(agentMeta, "channel") || nonEmptyField(item, "channel"), swarmAction: nonEmptyField(agentMeta, "swarmAction") || (managed === "swarm" ? nonEmptyField(item, "action") : ""),
    }),
    ...definedProps({ isAsync: boolField(agentMeta, "isAsync"), postCount: numberField(agentMeta, "postCount"), latestSeq: numberField(agentMeta, "latestSeq") }),
    ...(mentions.length ? { mentions } : {}),
  } : undefined;
  const capabilities = kind === "capabilities" ? capabilitiesDetails(output) : undefined, delegateList = managed === "delegate" && agentOperation === "list" ? delegateListDetails(output) : undefined;
  const swarm = managed === "swarm" ? swarmDetails(input, output, agentMeta) : undefined, kanban = kind === "kanban" ? kanbanDetails(input, output) : undefined;
  const boardMode = managed === "board_post" ? "post" : managed === "board_read" ? "read" : isWake ? "wake" : undefined;
  const board = boardMode ? boardDetails(boardMode, input, output, agentMeta) : undefined;
  const isMetadataJson = isAgentMetadataType(agentValue) || isAgentMetadataType(item);
  const nativeAgentOutput = !!managed && kind === "agent" || isMetadataJson && (typeof output !== "string" || JSON_BODY_RE.test(output)) || kind === "agent" && message.textTruncated && JSON_BODY_RE.test(message.text);
  const boardReadText = managed === "board_read" && Array.isArray(agentValue?.posts)
    ? agentValue.posts.map((entry) => {
      const post = record(entry);
      if (!post) return "";
      const seq = numberField(post, "seq"), author = field(post, "authorName", "author");
      return [seq !== undefined ? `#${seq}` : "", author ? `[${author}]` : "", field(post, "text", "message")].filter(Boolean).join(" ");
    }).filter(Boolean).join("\n") : "";
  const rawFallbackOutput = !isMetadataJson && !message.textTruncated ? outputBody(output) : "";
  const outputText = nativeAgentOutput ? swarmBodyText(agent, managed ? rawFallbackOutput : "")
    : managed === "board_post" ? nonEmptyField(item, "text", "message") || nonEmptyField(agentMeta, "messagePreview") || outputBody(output)
      : managed === "board_read" && boardReadText ? boardReadText : kind === "swarm" && swarm?.text ? swarm.text : outputBody(output);
  const isCodeIndex = matchesToolSuffix(name, "oint_code_index"), codeIndexTarget = field(item, "query", "pattern", "name", "symbol", "path");
  const codeIndex: ToolCodeIndexPresentation | undefined = isCodeIndex ? { action: field(item, "action") || "status", ...truthyProps({ target: codeIndexTarget }), output: outputText } : undefined;
  const clock = kind === "clock" ? clockDetails(output) : undefined, sleep = kind === "sleep" ? sleepDetails(input, output, status.status) : undefined;
  const checkpoint = kind === "checkpoint" ? checkpointDetails(input, output) : undefined, readMeta = kind === "read" ? readMetaDetails(input) : undefined;
  const title = titleFor(kind, name, input, output, shell, diffs, search, fetch, agent?.task ?? "", rawPath, status.status, agentMeta, { capabilities, delegateList, swarm, kanban });
  const additions = diffs.reduce((sum, value) => sum + value.additions, 0), deletions = diffs.reduce((sum, value) => sum + value.deletions, 0);
  const planExplanation = planResult?.explanation ?? "", completed = planResult?.steps.filter((step) => step.status === "completed").length ?? 0;
  const counts = additions + deletions ? "+" + additions + " / −" + deletions : planResult ? completed + "/" + planResult.steps.length : shell?.exitCode !== undefined ? t("timeline.exitCodeSubtitle", { code: shell.exitCode }) : "";
  const isGlobSearch = kind === "search" && /^(?:glob|find|file_search|search_files)$/.test(lowerToolName(name)), swarmAction = swarm?.action ?? "";
  const swarmIcon: IconName | undefined = kind === "swarm" ? swarmAction ? SWARM_ACTION_ICONS.get(swarmAction) ?? (swarmAction.startsWith("task") ? "listChecks" : "usersRound") : "usersRound" : undefined;
  const iconOverrides: [boolean, IconName][] = [
    [isCodeIndex, "inspectorIndex"], [isGlobSearch, "folderSearch"], [isWake, "bell"], [managed === "board_post", "megaphone"], [managed === "board_read", "inbox"], [!!delegateList, "listChecks"],
  ];
  const resolvedIcon = iconOverrides.find(([match]) => match)?.[1] ?? swarmIcon ?? (kind === "agent" && agent?.action === "sent" ? "send" : kind === "agent" && agent?.action === "received" ? "mail" : icons[kind]);
  const baseLabel = isCodeIndex ? t("timeline.tool.codeIndex") : t(labels[kind]);
  const labelOverrides: [boolean, TranslationKey][] = [
    [isCodeIndex, "timeline.tool.codeIndex"], [isWake, "timeline.tool.swarmWake"], [managed === "board_post", "timeline.tool.boardPost"], [managed === "board_read", "timeline.tool.boardRead"],
    [!!delegateList, "timeline.tool.delegateList"], [kind === "swarm" && swarm?.action === "status", "timeline.tool.swarmStatus"], [kind === "swarm" && !!swarm?.action?.startsWith("task"), "timeline.tool.swarmTasks"],
  ];
  const overrideLabel = labelOverrides.find(([match]) => match)?.[1], resolvedLabel = overrideLabel ? t(overrideLabel) : baseLabel;
  return {
    kind, icon: resolvedIcon, title, label: baseLabel, displayLabel: resolvedLabel, status: status.status, statusLabel: status.label, images,
    ...truthyProps({ subtitle: counts, page: search.page, imagePath }), ...(diffs.length ? { additions, deletions } : {}),
    input, output, outputText, shell, diffs, ...(planResult ? { plan: planResult.steps } : {}),
    planExplanation, queries: search.queries, results: search.results, files: search.files, warnings: search.warnings, note: search.note,
    ...(search.deferred || fetch?.deferred ? { deferred: true } : {}),
    ...definedProps({ fetch, clock, sleep, checkpoint, readMeta, compaction, capabilities, delegateList, swarm, board, kanban, codeIndex, agent }),
  };
}

export function relativeProjectPath(projectRoot: string, target: string): string | null {
  if (!projectRoot || !target || /[\u0000-\u001f\u007f]/.test(projectRoot + target)) return null;
  const normalize = (path: string) => {
    const slashes = path.replace(/\\/g, "/"), trimmed = slashes.replace(/\/+$/, "");
    return trimmed || (slashes.startsWith("/") ? "/" : slashes);
  };
  const root = normalize(projectRoot), value = normalize(target), parts = value.split("/");
  if (/^[a-z]:[^/]/i.test(value) || parts.includes("..")) return null;
  if (!value.startsWith("/") && !/^[a-z]:\//i.test(value) && !value.startsWith("//")) return parts.filter((part) => part && part !== ".").join("/") || null;
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//"), prefix = root.endsWith("/") ? root : root + "/";
  const comparable = (text: string) => windows ? text.toLowerCase() : text;
  return comparable(value).startsWith(comparable(prefix)) ? value.slice(prefix.length) || null : null;
}
