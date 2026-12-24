import type { IconName } from "../../design/icons";
import { locale, t, type TranslationKey } from "../../i18n";
import type { Message } from "../../workbench";

export type ToolKind = "terminal" | "read" | "write" | "edit" | "delete" | "search" | "web" | "fetch" | "agent" | "capabilities" | "swarm" | "kanban" | "image" | "plan" | "message" | "mcp" | "compaction" | "clock" | "sleep" | "checkpoint" | "tool";
export type ToolDiff = { path: string; lines: { kind: "context" | "added" | "removed"; text: string }[]; additions: number; deletions: number };
export type ToolPlan = { text: string; status: string }[];
export type ToolSearchResult = { url: string; title: string; snippet: string; sources?: string[] };
export type ToolImage = { source: string; name: string };
export type ToolFetch = { url: string; title: string; content: string; characters: number; deferred?: boolean };
export type ToolSearchFile = { path: string; snippet: string };
export type ToolClock = {
  currentTimeUtc: string;
  sessionElapsedSeconds?: number;
  turnElapsedSeconds?: number;
  budgetSeconds?: number;
  budgetRemainingSeconds?: number;
  budgetDeadlineUtc: string;
  compactionsObserved?: number;
  checkpoint?: {
    revision: number;
    status: string;
    goal: string;
    completedCount: number;
    nextStepsCount: number;
    updatedAtUtc: string;
  };
};
export type ToolSleep = {
  requestedSeconds?: number;
  elapsedSeconds?: number;
  reason: string;
  state: "running" | "completed" | "woken" | "error";
  wokenBy: string;
  currentTimeUtc: string;
  budgetRemainingSeconds?: number;
};
export type ToolCheckpoint = {
  action: "save" | "read" | "clear";
  exists: boolean;
  cleared?: boolean;
  goal: string;
  status: string;
  completed: string[];
  nextSteps: string[];
  notes: string;
  revision?: number;
  updatedAtUtc: string;
};
export type ToolReadMeta = {
  path: string;
  offset?: number;
  limit?: number;
};
export type ToolCompactionMeta = {
  compactionId?: string;
  trigger?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  hasSummary?: boolean;
  backend?: string;
};
export type ToolDeliveryMode = "queue" | "steer" | "follow_up";
export type ToolCapabilityBackend = {
  id: string;
  label: string;
  enabled: boolean;
  available: boolean;
  status: string;
  defaultModel?: string;
  modelCount: number;
  models: string[];
  liveSteering?: boolean;
  error?: string;
};
export type ToolCapabilities = {
  backends: ToolCapabilityBackend[];
  sendModes: string[];
  workspaces: string[];
  defaultPermission?: string;
};
export type ToolDelegateTaskItem = {
  taskId: string;
  childSessionId: string;
  name: string;
  backend: string;
  status: string;
  task: string;
};
export type ToolDelegateAgentItem = {
  id: string;
  name: string;
  backend: string;
  role: string;
  status: string;
  model?: string;
};
export type ToolDelegateList = {
  tasks: ToolDelegateTaskItem[];
  agents: ToolDelegateAgentItem[];
};
export type ToolSwarmMember = {
  id: string;
  name: string;
  role: string;
  backend: string;
  status: string;
  model?: string;
  brief?: string;
};
export type ToolSwarmTask = {
  id: string;
  title: string;
  status: string;
  assignee?: string;
  description?: string;
};
export type ToolBoardPostItem = {
  seq?: number;
  channel: string;
  kind: string;
  author: string;
  text: string;
  mentions: string[];
  fyi?: boolean;
  mentioned?: boolean;
  createdAt?: number;
};
export type ToolSwarmPresentation = {
  action: string;
  swarmId?: string;
  status?: string;
  goal?: string;
  text?: string;
  minutes?: number;
  enabledClis?: string[];
  latestSeq?: number;
  readSeq?: number;
  unreadCount?: number;
  members: ToolSwarmMember[];
  tasks: ToolSwarmTask[];
  recentPosts: ToolBoardPostItem[];
};
export type ToolBoardPresentation = {
  mode: "post" | "read" | "wake";
  channel?: string;
  kind?: string;
  text?: string;
  seq?: number;
  latestSeq?: number;
  readSeq?: number;
  hasMore?: boolean;
  mentions: string[];
  woken: string[];
  posts: ToolBoardPostItem[];
  onboarding?: boolean;
};
export type ToolKanbanModule = {
  id: string;
  title: string;
  status: string;
  backend?: string;
  assignee?: string;
  summary?: string;
};
export type ToolKanbanStage = {
  id: string;
  title: string;
  status: string;
  modules: ToolKanbanModule[];
};
export type ToolKanbanPresentation = {
  action: string;
  title?: string;
  status?: string;
  summary?: string;
  backend?: string;
  stageCount?: number;
  moduleCount?: number;
  diff?: { filesChanged: number; insertions: number; deletions: number };
  conflictFiles?: string[];
  stages: ToolKanbanStage[];
};
export type ToolCodeIndexPresentation = {
  action: string;
  target?: string;
  output: string;
};
export type ToolAgentPresentation = {
  action: "dispatch" | "received" | "sent" | "other";
  name: string;
  backend?: string;
  mode?: string;
  note?: string;
  content: string;
  task: string;
  taskId: string;
  requestId: string;
  childSessionId: string;
  status: string;
  result: string;
  source?: string;
  deliveryMode?: ToolDeliveryMode;
  degradedFrom?: ToolDeliveryMode;
  isAsync?: boolean;
  channel?: string;
  mentions?: string[];
  postCount?: number;
  latestSeq?: number;
  swarmAction?: string;
};
export type ToolStatus = "running" | "pending" | "error" | "stopped" | "completed";
export interface ToolPresentation {
  kind: ToolKind; icon: IconName; title: string; label: string; displayLabel: string; status: ToolStatus; statusLabel: string; subtitle?: string; additions?: number; deletions?: number; input: unknown; output: unknown;
  outputText: string; shell?: { command: string; cwd: string; output: string; exitCode?: number };
  diffs: ToolDiff[]; plan?: ToolPlan; planExplanation: string; queries: string[]; page?: string; results: ToolSearchResult[]; files: ToolSearchFile[];
  warnings: string[]; note: string; deferred?: boolean; fetch?: ToolFetch;
  clock?: ToolClock; sleep?: ToolSleep; checkpoint?: ToolCheckpoint; readMeta?: ToolReadMeta; compaction?: ToolCompactionMeta;
  capabilities?: ToolCapabilities; delegateList?: ToolDelegateList; swarm?: ToolSwarmPresentation; board?: ToolBoardPresentation; kanban?: ToolKanbanPresentation; codeIndex?: ToolCodeIndexPresentation;
  images: ToolImage[]; imagePath?: string; agent?: ToolAgentPresentation;
}

const icons: Record<ToolKind, IconName> = {
  terminal: "terminal", read: "fileText", write: "write", edit: "edit", delete: "trash",
  search: "search", web: "webSearch", fetch: "webFetch", agent: "inspectorAgents",
  capabilities: "cpu", swarm: "usersRound", kanban: "kanban",
  image: "images", plan: "plan", message: "messageSquare", mcp: "plug", compaction: "brain",
  clock: "clock", sleep: "clock3", checkpoint: "notebook", tool: "wrench",
};
const labels: Record<ToolKind, TranslationKey> = {
  terminal: "timeline.tool.terminal", read: "timeline.tool.read", write: "timeline.tool.write", edit: "timeline.tool.edit", delete: "timeline.tool.delete",
  search: "timeline.tool.search", web: "timeline.tool.web", fetch: "timeline.tool.fetch", agent: "timeline.tool.agent",
  capabilities: "timeline.tool.capabilities", swarm: "timeline.tool.swarm", kanban: "timeline.tool.kanban",
  image: "timeline.tool.image", plan: "timeline.tool.plan", message: "timeline.tool.message", mcp: "timeline.tool.mcp", compaction: "timeline.tool.compaction",
  clock: "timeline.tool.clock", sleep: "timeline.tool.sleep", checkpoint: "timeline.tool.checkpoint", tool: "timeline.tool.fallback",
};
const rasterTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const imageExtensions = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i;
const MAX_PARSE_TEXT = 30 * 1024 * 1024;
const MAX_DIFF_TEXT = 160_000;
const MAX_DIFF_LINES = 1_200;
const MAX_IMAGE_BASE64 = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 4;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function outputRecord(value: unknown): Record<string, unknown> | undefined { return record(record(value)?.tool_use_result) ?? record(value); }

const DELEGATE_TOOL = /(?:^|__|\s*\/\s*|\.)oint_delegate$/i;
const SWARM_TOOL = /(?:^|__|\s*\/\s*|\.)oint_swarm$/i;
const BOARD_POST_TOOL = /(?:^|__|\s*\/\s*|\.)oint_board_post$/i;
const BOARD_READ_TOOL = /(?:^|__|\s*\/\s*|\.)oint_board_read$/i;

function managedTool(name: string): "delegate" | "swarm" | "board_post" | "board_read" | undefined {
  if (DELEGATE_TOOL.test(name)) return "delegate";
  if (SWARM_TOOL.test(name)) return "swarm";
  if (BOARD_POST_TOOL.test(name)) return "board_post";
  if (BOARD_READ_TOOL.test(name)) return "board_read";
  return undefined;
}

function managedOutput(value: unknown): Record<string, unknown> | undefined {
  const fields = outputRecord(value);
  const content = Array.isArray(value) ? value : fields?.content;
  for (const text of contentTexts(content)) {
    const body = record(parse(text));
    if (body) return body;
  }
  return fields;
}

function contentItemText(item: unknown): string {
  const direct = field(item, "text");
  if (direct) return direct;
  const nested = record(item)?.content;
  return field(nested, "text") || field(nested, "content");
}

function contentTexts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const text = contentItemText(item);
      return text ? [text] : [];
    });
  }
  const single = contentItemText(value);
  return single ? [single] : [];
}

/** Unwraps structured tool output across Codex, Claude, OpenCode, Antigravity and Pi transports. */
function structuredOutput(value: unknown): Record<string, unknown> | undefined {
  let current = value;
  for (let depth = 0; depth < 6; depth += 1) {
    if (typeof current === "string") {
      if (!current.trim() || current.length > MAX_PARSE_TEXT) return undefined;
      const parsed = parse(current);
      if (parsed === current) return undefined;
      current = parsed;
      continue;
    }
    if (Array.isArray(current)) {
      const blocks = contentTexts(current);
      if (blocks.length) { current = blocks.join("\n"); continue; }
      return undefined;
    }
    const fields = record(current);
    if (!fields) return undefined;
    const wrapped = record(fields.tool_use_result);
    if (wrapped) { current = wrapped; continue; }
    if (Array.isArray(fields.content) && !("results" in fields) && !("warnings" in fields) && !("characters" in fields)) {
      const blocks = contentTexts(fields.content);
      if (blocks.length) { current = blocks.join("\n"); continue; }
    }
    return fields;
  }
  return record(current);
}

function rawTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return contentTexts(value).join("\n");
  const fields = record(value);
  if (!fields) return "";
  const wrapped = record(fields.tool_use_result);
  if (wrapped) return rawTextContent(wrapped);
  if (Array.isArray(fields.content)) return contentTexts(fields.content).join("\n");
  if (typeof fields.text === "string") return fields.text;
  if (fields.content !== undefined) return rawTextContent(fields.content);
  return "";
}

function isContextWrapperName(name: string): boolean {
  return ["execute", "ctx_execute", "ctx_search", "search_context"].some((tool) => matchesToolSuffix(name, tool));
}

function extractBalancedJson(text: string, start: number): string | undefined {
  if (text[start] !== "{") return undefined;
  let depth = 0;
  let inString = false;
  let escape = false;
  const limit = Math.min(text.length, start + 500_000);
  for (let index = start; index < limit; index += 1) {
    const character = text[index];
    if (inString) {
      if (escape) escape = false;
      else if (character === "\\") escape = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; continue; }
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return undefined;
}

function embeddedOintPayloads(text: string): { searches: Record<string, unknown>[]; fetches: Record<string, unknown>[] } {
  const searches: Record<string, unknown>[] = [];
  const fetches: Record<string, unknown>[] = [];
  if (!text) return { searches, fetches };
  const collect = (fields: Record<string, unknown>) => {
    const search = record(fields.search);
    if (search && Array.isArray(search.results)) searches.push(search);
    if (Array.isArray(fields.results) && ("count" in fields || "query" in fields)) searches.push(fields);
    const fetched = record(fields.fetch);
    if (fetched && typeof fetched.url === "string" && typeof fetched.content === "string") fetches.push(fetched);
    if (typeof fields.url === "string" && typeof fields.content === "string" && typeof fields.characters === "number") fetches.push(fields);
  };
  const pattern = /\{\s*"(?:search|fetch|count|characters|query)"/g;
  const starts: number[] = [];
  while (starts.length < 8) {
    const match = pattern.exec(text);
    if (!match) break;
    starts.push(match.index);
  }
  let consumedUntil = -1;
  for (const start of starts) {
    if (start < consumedUntil) continue;
    const raw = extractBalancedJson(text, start);
    if (!raw) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { continue; }
    const fields = record(parsed);
    if (!fields) continue;
    consumedUntil = start + raw.length;
    collect(fields);
  }
  return { searches, fetches };
}

function mergeSearchPayloads(payloads: Record<string, unknown>[]): Record<string, unknown> {
  if (payloads.length === 1) return payloads[0]!;
  const results: unknown[] = [];
  const warnings: string[] = [];
  let query = "";
  let note = "";
  for (const payload of payloads) {
    if (!query) query = field(payload, "query");
    if (!note) note = field(payload, "note");
    if (Array.isArray(payload.results)) results.push(...payload.results.slice(0, 64));
    if (Array.isArray(payload.warnings)) warnings.push(...payload.warnings.filter((item): item is string => typeof item === "string"));
  }
  return { query, note, results, warnings: warnings.slice(0, 20), count: results.length };
}

function executeIntent(name: string, input: unknown): { query: string; url: string } | undefined {
  if (!matchesToolSuffix(name, "execute") && !matchesToolSuffix(name, "ctx_execute")) return undefined;
  const code = field(record(input), "code", "script", "command");
  if (!code) return undefined;
  const query = code.includes("oint_search") ? jsStringProperty(code, "oint_search", "query") : "";
  const url = code.includes("oint_fetch") ? jsStringProperty(code, "oint_fetch", "url") : "";
  return query || url ? { query, url } : undefined;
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

function isOintSearchName(name: string): boolean {
  return matchesToolSuffix(name, "oint_search");
}

function isOintCodeIndexName(name: string): boolean {
  return matchesToolSuffix(name, "oint_code_index");
}

function isOintClockName(name: string): boolean {
  return matchesToolSuffix(name, "oint_clock");
}

function isOintSleepName(name: string): boolean {
  return matchesToolSuffix(name, "oint_sleep");
}

function isOintCheckpointName(name: string): boolean {
  return matchesToolSuffix(name, "oint_checkpoint");
}

function isOintTodoName(name: string): boolean {
  return matchesToolSuffix(name, "oint_todo");
}

function isOintKanbanName(name: string): boolean {
  return matchesToolSuffix(name, "oint_kanban");
}

function isSwarmWakeName(name: string): boolean {
  return name.toLowerCase() === "oint_swarm.wake";
}

function isFetchToolName(name: string): boolean {
  return ["oint_fetch", "webfetch", "web_fetch", "fetch", "read_url", "browse", "open_url"].some((tool) => matchesToolSuffix(name, tool));
}

function parse(value: string): unknown {
  if (value.length > MAX_PARSE_TEXT) return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try { return JSON.parse(trimmed); } catch { return value; }
}

function field(value: unknown, ...names: string[]): string {
  const fields = record(value);
  for (const name of names) if (typeof fields?.[name] === "string") return fields[name] as string;
  return "";
}

function nonEmptyField(value: unknown, ...names: string[]): string {
  for (const name of names) {
    const content = field(value, name);
    if (content.trim()) return content;
  }
  return "";
}

function numberField(value: unknown, ...names: string[]): number | undefined {
  const fields = record(value);
  for (const name of names) if (typeof fields?.[name] === "number" && Number.isFinite(fields[name])) return fields[name] as number;
  return undefined;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

export function safeUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 16_384 || /[\u0000-\u0020\u007f]/.test(value)) return "";
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

function outputBody(value: unknown): string {
  if (Array.isArray(value)) {
    const chunks = contentTexts(value);
    if (chunks.length) return chunks.join("\n");
  }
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
  return { command, cwd: field(input, "cwd", "workdir", "workingDirectory", "Cwd"), output: outputText, ...(exitCode === undefined ? {} : { exitCode }) };
}

function shellArguments(value: unknown): string {
  if (!Array.isArray(value) || !value.length || !value.every((item) => typeof item === "string")) return "";
  return value.map((item: string) => /[\s\"'`]/.test(item) ? JSON.stringify(item) : item).join(" ");
}

function shellCommand(input: unknown): string {
  const fields = record(input);
  if (!fields) return "";
  for (const name of ["command", "cmd", "CommandLine", "script", "code"]) {
    if (typeof fields[name] === "string" && fields[name]) return fields[name];
    const command = shellArguments(fields[name]);
    if (command) return command;
  }
  return shellArguments(fields.argv) || shellArguments(fields.args);
}

function displayShellCommand(command: string): string {
  const invocation = command.match(/^\s*(?:&\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/);
  const executable = (invocation?.[1] || invocation?.[2] || invocation?.[3] || "").split(/[\\/]/).at(-1);
  if (!/^(?:pwsh|powershell|cmd|bash|zsh|sh)(?:\.exe)?$/i.test(executable ?? "")) return command;
  const args = invocation?.[4] ?? "";
  const shell = executable?.replace(/\.exe$/i, "").toLowerCase();
  const powershell = shell === "pwsh" || shell === "powershell";
  const commandOption = powershell
    ? args.match(/^(?:(?:-NoLogo|-NoProfile|-NonInteractive|-NoExit)\s+|(?:-ExecutionPolicy|-InputFormat|-OutputFormat)\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*-(?:command|c)\s+([\s\S]*)$/i)
    : shell === "cmd"
      ? args.match(/^(?:(?:\/d|\/s|\/q)\s+)*\/c\s+([\s\S]*)$/i)
      : args.match(/^(?:(?:-l|-i|--login)\s+)*-(?:[il]*c)\s+([\s\S]*)$/i);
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

function diff(path: string, lines: ToolDiff["lines"]): ToolDiff | null {
  const additions = lines.filter((line) => line.kind === "added").length;
  const deletions = lines.filter((line) => line.kind === "removed").length;
  return additions + deletions ? { path, lines, additions, deletions } : null;
}

function patchDiff(raw: string, filename = ""): ToolDiff[] {
  if (raw.length > MAX_DIFF_TEXT) return [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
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
    else if (inHunk && /^[+\- ]/.test(line)) current.push({ kind: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "context", text: line.slice(1) });
    else if (line === "\\ No newline at end of file") current.push({ kind: "context", text: line });
    else if (applyPatch && line.startsWith("*** Move to: ")) path = line.slice(13);
    else if (line && !line.startsWith("*** ")) inHunk = false;
  }
  flush();
  return result;
}

function piDiff(raw: string, filename: string): ToolDiff | null {
  if (raw.length > MAX_DIFF_TEXT) return null;
  const rawLines = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (!rawLines.length || rawLines.length > MAX_DIFF_LINES) return null;
  const lines: ToolDiff["lines"] = [];
  for (const line of rawLines) {
    if (/^ +\.\.\.$/.test(line)) { lines.push({ kind: "context", text: "…" }); continue; }
    const match = line.match(/^([+\- ])( *[1-9]\d*) (.*)$/);
    if (!match) return null;
    lines.push({ kind: match[1] === "+" ? "added" : match[1] === "-" ? "removed" : "context", text: match[3] ?? "" });
  }
  return diff(filename, lines);
}

function replacement(value: Record<string, unknown>, filename: string): ToolDiff | null {
  const oldText = value.old_string ?? value.oldText ?? value.old_text;
  const newText = value.new_string ?? value.newText ?? value.new_text;
  if (typeof oldText !== "string" || typeof newText !== "string" || oldText === newText || oldText.length + newText.length > MAX_DIFF_TEXT) return null;
  const before = oldText ? oldText.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const after = newText ? newText.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  if (before.length + after.length > MAX_DIFF_LINES) return null;
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix += 1;
  const lines: ToolDiff["lines"] = [
    ...before.slice(Math.max(0, prefix - 4), prefix).map((line) => ({ kind: "context" as const, text: line })),
    ...before.slice(prefix, before.length - suffix).map((line) => ({ kind: "removed" as const, text: line })),
    ...after.slice(prefix, after.length - suffix).map((line) => ({ kind: "added" as const, text: line })),
    ...after.slice(after.length - suffix, after.length - suffix + 4).map((line) => ({ kind: "context" as const, text: line })),
  ];
  return diff(filename || field(value, "path", "file_path", "file"), lines);
}

function editDiffs(name: string, input: unknown, output: unknown): ToolDiff[] {
  if (!/(?:edit|write|patch|file.?change|apply_patch|multiedit|replace|create_file)/i.test(name)) return [];
  const args = record(input);
  const filename = field(args, "file_path", "filePath", "target_file", "path", "file");
  const result = record(output);
  const nativeDiff = field(result?.details, "diff") || field(result, "patch", "diff");
  if (nativeDiff) { const parsed = patchDiff(nativeDiff, filename); if (parsed.length) return parsed; if (/^(?:edit|multiedit|multi_edit)$/i.test(name)) { const parsedPi = piDiff(nativeDiff, filename); if (parsedPi) return [parsedPi]; } }
  const entries = Array.isArray(input) ? input : Array.isArray(args?.changes) ? args.changes : Array.isArray(args?.edits) ? args.edits : [input];
  const diffs: ToolDiff[] = [];
  for (const entry of entries.slice(0, 12)) {
    const item = record(entry);
    const path = field(item, "file_path", "filePath", "target_file", "path", "file") || filename;
    const patch = typeof entry === "string" ? entry : field(item, "patch", "diff", "input", "unified_diff");
    if (patch) diffs.push(...patchDiff(patch, path));
    const changes = Array.isArray(item?.edits) ? item.edits : [item];
    for (const change of changes.slice(0, 12)) { const parsed = replacement(record(change) ?? {}, path); if (parsed) diffs.push(parsed); }
    if (diffs.length >= 12) break;
  }
  if (diffs.length) return diffs.slice(0, 12);
  const resultPatch = field(result, "patch", "diff");
  if (resultPatch) {
    const parsed = patchDiff(resultPatch, filename);
    if (parsed.length) return parsed;
    if (/^(?:edit|multiedit|multi_edit)$/i.test(name)) { const parsedPi = piDiff(resultPatch, filename); if (parsedPi) return [parsedPi]; }
  }
  if (/(?:write|create_file)/i.test(name)) {
    const contents = field(args, "content", "contents", "text", "new_string", "newText");
    if (contents.length <= MAX_DIFF_TEXT && contents) {
      const created = diff(filename, contents.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map((line) => ({ kind: "added" as const, text: line })));
      return created ? [created] : [];
    }
  }
  if (/(?:delete|remove|unlink)/i.test(name)) {
    const contents = field(args, "content", "contents", "old_string", "oldText");
    if (contents.length <= MAX_DIFF_TEXT && contents) return [diff(filename, contents.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map((line) => ({ kind: "removed" as const, text: line })))].filter((item): item is ToolDiff => item !== null);
  }
  return [];
}

function validRaster(mime: string, data: string): boolean {
  if (!rasterTypes.has(mime) || !data || data.length > MAX_IMAGE_BASE64 || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return false;
  try {
    const signature = atob(data.slice(0, 64));
    const bytes = [...signature].map((character) => character.charCodeAt(0));
    if (mime === "image/png") return bytes.slice(0, 8).join() === "137,80,78,71,13,10,26,10";
    if (mime === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (mime === "image/gif") return signature.startsWith("GIF87a") || signature.startsWith("GIF89a");
    if (mime === "image/webp") return signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP";
    if (mime === "image/avif") return signature.slice(4, 8) === "ftyp" && /avif|avis/.test(signature.slice(8, 40));
    if (mime === "image/bmp") return signature.startsWith("BM");
  } catch { return false; }
  return false;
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

function searchResults(name: string, input: unknown, output: unknown) {
  const lowered = name.toLowerCase().replace(/^functions\./, "");
  const searchFiles = /^(?:glob|grep|search|find|codebase_search|search_files|file_search|ripgrep)$/i.test(lowered);
  const contextWrapper = isContextWrapperName(name);
  const result = structuredOutput(output);
  const directWeb = !!result
    && Array.isArray(result.results)
    && ("count" in result || "query" in result || "note" in result || "warnings" in result)
    && result.results.some((row) => {
      const item = record(row);
      return !!item && typeof item.url === "string" && typeof item.title === "string";
    });
  const embedded = contextWrapper ? embeddedOintPayloads(rawTextContent(output)) : { searches: [], fetches: [] };
  const intent = contextWrapper ? executeIntent(name, input) : undefined;
  const searchPayload = directWeb ? result : (embedded.searches.length ? mergeSearchPayloads(embedded.searches) : undefined);
  const isWebPayload = directWeb || !!searchPayload;
  const searchLike = isOintSearchName(name) || /(?:websearch|web_search|search_web)/i.test(lowered) || isWebPayload || !!intent?.query;
  if (!searchLike && !searchFiles) return { queries: [] as string[], page: "", results: [] as ToolSearchResult[], files: [] as ToolSearchFile[], warnings: [] as string[], note: "", web: false, deferred: false };
  const args = record(input);
  const native = result?.type === "webSearch" ? result : args;
  const action = record(native?.action);
  const payload = searchPayload ?? result;
  const queryValues = [field(payload, "query") || field(result, "query") || field(args, "query", "pattern", "glob", "regex"), intent?.query || "", field(action, "query"), ...(Array.isArray(action?.queries) ? action.queries.slice(0, 20).filter((item): item is string => typeof item === "string") : [])];
  const queries = queryValues.filter((item, index, all) => !!item && item.length <= 8_192 && all.indexOf(item) === index).slice(0, 20);
  const page = safeUrl(field(action, "url") || (searchLike ? "" : field(args, "url")));
  const nested = record(result?.tool_use_result);
  const sourceRows = Array.isArray(payload?.results) ? payload.results : Array.isArray(result?.results) ? result.results : Array.isArray(args?.results) ? args.results : Array.isArray(nested?.results) ? nested.results : [];
  const sources: ToolSearchResult[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = safeUrl(field(value, "url", "uri"));
    if (!url || seen.has(url) || sources.length >= 24) return;
    seen.add(url);
    const item = record(value);
    const names = Array.isArray(item?.sources) ? item.sources.filter((source): source is string => typeof source === "string").slice(0, 6) : [];
    sources.push({ url, title: field(item, "title", "name") || new URL(url).hostname, snippet: field(item, "snippet", "description", "text").slice(0, 8_192), ...(names.length ? { sources: names } : {}) });
  };
  for (const item of sourceRows.slice(0, 64)) {
    add(item);
    const group = record(item);
    if (Array.isArray(group?.content)) for (const hit of group.content.slice(0, 64)) add(hit);
  }
  const fileRows = Array.isArray(result?.files) ? result.files : Array.isArray(result?.matches) ? result.matches : Array.isArray(args?.files) ? args.files : [];
  const files = fileRows.slice(0, 64).flatMap((value): ToolSearchFile[] => {
    const path = field(value, "path", "file_path", "filePath", "name");
    if (!path || path.length > 4_096 || path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.split(/[\\/]/).includes("..")) return [];
    return [{ path, snippet: field(value, "snippet", "text", "content").slice(0, 8_192) }];
  });
  const warnings = Array.isArray(payload?.warnings) ? payload.warnings.filter((item): item is string => typeof item === "string" && !!item.trim()).slice(0, 20) : [];
  const deferred = !searchPayload && !!intent?.query && sources.length === 0;
  return { queries, page, results: sources, files, warnings, note: field(payload, "note"), web: searchLike, deferred };
}

function fetchDetails(name: string, input: unknown, output: unknown): ToolFetch | undefined {
  const contextWrapper = isContextWrapperName(name);
  const converted = structuredOutput(output);
  const directFetch = !!converted
    && typeof converted.url === "string"
    && typeof converted.content === "string"
    && typeof converted.characters === "number";
  const embedded = contextWrapper ? embeddedOintPayloads(rawTextContent(output)) : { searches: [], fetches: [] };
  const result = directFetch ? converted : embedded.fetches[0];
  const intent = contextWrapper ? executeIntent(name, input) : undefined;
  const looksLikeFetch = !!result
    && typeof result.url === "string"
    && typeof result.content === "string"
    && typeof result.characters === "number";
  if (!isFetchToolName(name) && !looksLikeFetch && !intent?.url) return undefined;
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

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && !!item.trim()).slice(0, 64);
}

function clockDetails(output: unknown): ToolClock | undefined {
  const result = structuredOutput(output);
  if (!result) return undefined;
  const currentTimeUtc = field(result, "currentTimeUtc", "current_time_utc", "now_utc");
  const sessionElapsedSeconds = numberField(result, "sessionElapsedSeconds", "session_elapsed_seconds");
  const turnElapsedSeconds = numberField(result, "turnElapsedSeconds", "turn_elapsed_seconds");
  const budgetSeconds = numberField(result, "budgetSeconds", "budget_seconds");
  const budgetRemainingSeconds = numberField(result, "budgetRemainingSeconds", "budget_remaining_seconds");
  const budgetDeadlineUtc = field(result, "budgetDeadlineUtc", "budget_deadline_utc");
  const compactionsObserved = numberField(result, "compactionsObserved", "compactions_observed", "compactionCount");
  if (!currentTimeUtc && sessionElapsedSeconds === undefined && budgetRemainingSeconds === undefined) return undefined;
  const cp = record(result.checkpoint);
  const checkpoint = cp ? {
    revision: numberField(cp, "revision") ?? 0,
    status: field(cp, "status") || "in_progress",
    goal: field(cp, "goal"),
    completedCount: numberField(cp, "completedCount", "completed_count") ?? (Array.isArray(cp.completed) ? cp.completed.length : 0),
    nextStepsCount: numberField(cp, "nextStepsCount", "next_steps_count") ?? (Array.isArray(cp.nextSteps) ? cp.nextSteps.length : 0),
    updatedAtUtc: field(cp, "updatedAtUtc", "updated_at_utc"),
  } : undefined;
  return {
    currentTimeUtc,
    sessionElapsedSeconds,
    turnElapsedSeconds,
    budgetSeconds,
    budgetRemainingSeconds,
    budgetDeadlineUtc,
    compactionsObserved,
    ...(checkpoint ? { checkpoint } : {}),
  };
}

function sleepDetails(input: unknown, output: unknown, status: ToolStatus): ToolSleep | undefined {
  const args = record(input);
  const result = structuredOutput(output);
  const requestedSeconds = numberField(result, "requestedSeconds", "requested_seconds") ?? numberField(args, "seconds", "duration");
  const elapsedSeconds = numberField(result, "elapsedSeconds", "elapsed_seconds");
  const reason = field(result, "reason") || field(args, "reason");
  const wokenBy = field(result, "wokenBy", "woken_by");
  const currentTimeUtc = field(result, "currentTimeUtc", "current_time_utc");
  const budgetRemainingSeconds = numberField(result, "budgetRemainingSeconds", "budget_remaining_seconds");
  const resultStatus = field(result, "status").toLowerCase();
  if (requestedSeconds === undefined && elapsedSeconds === undefined && !reason && !resultStatus) return undefined;
  const state: ToolSleep["state"] = status === "error"
    ? "error"
    : resultStatus === "woken" || !!wokenBy
      ? "woken"
      : resultStatus === "completed" || status === "completed"
        ? "completed"
        : "running";
  return {
    requestedSeconds,
    elapsedSeconds,
    reason,
    state,
    wokenBy,
    currentTimeUtc,
    budgetRemainingSeconds,
  };
}

function checkpointDetails(input: unknown, output: unknown): ToolCheckpoint | undefined {
  const args = record(input);
  const result = structuredOutput(output);
  const cp = record(result?.checkpoint);
  const rawAction = (field(result, "action") || field(args, "action")).toLowerCase();
  const action: ToolCheckpoint["action"] = rawAction === "clear"
    ? "clear"
    : rawAction === "save"
      ? "save"
      : rawAction === "read"
        ? "read"
        : (args && ("goal" in args || "status" in args || "completed" in args || "nextSteps" in args || "notes" in args))
          ? "save"
          : "read";
  const goal = field(cp, "goal") || field(args, "goal");
  const status = field(cp, "status") || field(args, "status");
  const completed = cp ? stringList(cp.completed) : stringList(args?.completed);
  const nextSteps = cp ? stringList(cp.nextSteps ?? cp.next_steps) : stringList(args?.nextSteps ?? args?.next_steps);
  const notes = field(cp, "notes") || field(args, "notes");
  const revision = numberField(cp, "revision");
  const updatedAtUtc = field(cp, "updatedAtUtc", "updated_at_utc");
  const exists = typeof result?.exists === "boolean"
    ? result.exists
    : Boolean(cp || goal || completed.length || nextSteps.length || notes);
  const cleared = typeof result?.cleared === "boolean" ? result.cleared : undefined;
  return {
    action,
    exists,
    ...(cleared !== undefined ? { cleared } : {}),
    goal,
    status,
    completed,
    nextSteps,
    notes,
    ...(revision !== undefined ? { revision } : {}),
    updatedAtUtc,
  };
}

function readMetaDetails(input: unknown): ToolReadMeta | undefined {
  const args = record(input);
  const path = field(args, "file_path", "filePath", "target_file", "path", "file");
  if (!path) return undefined;
  const offset = numberField(args, "offset", "start_line", "startLine", "line");
  const limit = numberField(args, "limit", "lines", "max_lines", "maxLines");
  return { path, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) };
}

type ParsedToolMeta =
  | { kind: "agent"; fields: Record<string, unknown> }
  | { kind: "compaction"; meta: ToolCompactionMeta };

function parseDeliveryMode(value: unknown): ToolDeliveryMode | undefined {
  if (value === "queue" || value === "steer" || value === "follow_up") return value;
  return undefined;
}

function parseToolMeta(raw?: string): ParsedToolMeta | undefined {
  if (!raw) return undefined;
  const parsed = record(parse(raw));
  if (!parsed) return undefined;
  if (parsed.kind === "agent") return { kind: "agent", fields: parsed };
  if (parsed.kind === "compaction") {
    const compactionId = nonEmptyField(parsed, "compactionId") || undefined;
    const trigger = nonEmptyField(parsed, "trigger") || undefined;
    const tokensBefore = numberField(parsed, "tokensBefore");
    const tokensAfter = numberField(parsed, "tokensAfter");
    const hasSummary = typeof parsed.hasSummary === "boolean" ? parsed.hasSummary : undefined;
    const backend = nonEmptyField(parsed, "backend") || undefined;
    return {
      kind: "compaction",
      meta: {
        ...(compactionId ? { compactionId } : {}),
        ...(trigger ? { trigger } : {}),
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        ...(tokensAfter !== undefined ? { tokensAfter } : {}),
        ...(hasSummary !== undefined ? { hasSummary } : {}),
        ...(backend ? { backend } : {}),
      },
    };
  }
  return undefined;
}

function capabilitiesDetails(output: unknown): ToolCapabilities | undefined {
  const result = managedOutput(output);
  if (!result || !Array.isArray(result.backends)) return undefined;
  const backends: ToolCapabilityBackend[] = [];
  for (const entry of result.backends) {
    const item = record(entry);
    if (!item) continue;
    const id = nonEmptyField(item, "id", "backend");
    if (!id) continue;
    const rawModels = Array.isArray(item.models) ? item.models : [];
    const models = rawModels
      .map((model) => {
        if (typeof model === "string") return model.trim();
        const m = record(model);
        return m ? nonEmptyField(m, "label", "id") : "";
      })
      .filter(Boolean)
      .slice(0, 12);
    const defaultModel = nonEmptyField(item, "defaultModel", "default_model") || undefined;
    const error = nonEmptyField(item, "error", "optionsError") || undefined;
    backends.push({
      id,
      label: nonEmptyField(item, "label") || id,
      enabled: item.enabled !== false,
      available: item.available !== false,
      status: nonEmptyField(item, "status") || (item.available !== false ? "ready" : "unavailable"),
      ...(defaultModel ? { defaultModel } : {}),
      modelCount: rawModels.length,
      models,
      ...(typeof item.liveSteering === "boolean" ? { liveSteering: item.liveSteering } : {}),
      ...(error ? { error } : {}),
    });
  }
  if (!backends.length) return undefined;
  const defaultPermission = nonEmptyField(result, "defaultPermission", "default_permission") || undefined;
  return {
    backends,
    sendModes: stringList(result.sendModes),
    workspaces: stringList(result.workspaces),
    ...(defaultPermission ? { defaultPermission } : {}),
  };
}

function delegateListDetails(output: unknown): ToolDelegateList | undefined {
  const result = managedOutput(output);
  if (!result) return undefined;
  const rawTasks = Array.isArray(result.tasks) ? result.tasks : [];
  const rawAgents = Array.isArray(result.agents) ? result.agents : [];
  if (!Array.isArray(result.tasks) && !Array.isArray(result.agents)) return undefined;
  const tasks: ToolDelegateTaskItem[] = rawTasks
    .map((entry) => {
      const item = record(entry);
      if (!item) return undefined;
      return {
        taskId: nonEmptyField(item, "taskId", "task_id", "id"),
        childSessionId: nonEmptyField(item, "childSessionId", "child_session_id"),
        name: nonEmptyField(item, "agentName", "name"),
        backend: nonEmptyField(item, "backend"),
        status: nonEmptyField(item, "status") || "unknown",
        task: nonEmptyField(item, "task", "prompt", "description"),
      };
    })
    .filter((item): item is ToolDelegateTaskItem => Boolean(item));
  const agents: ToolDelegateAgentItem[] = rawAgents
    .map((entry) => {
      const item = record(entry);
      if (!item) return undefined;
      const model = nonEmptyField(item, "model") || undefined;
      return {
        id: nonEmptyField(item, "id", "sessionId"),
        name: nonEmptyField(item, "name") || nonEmptyField(item, "id"),
        backend: nonEmptyField(item, "backend"),
        role: nonEmptyField(item, "role"),
        status: nonEmptyField(item, "status") || "idle",
        ...(model ? { model } : {}),
      };
    })
    .filter((item): item is ToolDelegateAgentItem => Boolean(item));
  return { tasks, agents };
}

function parseBoardPostItem(entry: unknown): ToolBoardPostItem | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const text = nonEmptyField(item, "text", "message", "body");
  const channel = nonEmptyField(item, "channel") || "general";
  const author = nonEmptyField(item, "authorName", "author_name", "author") || "";
  const seq = numberField(item, "seq");
  const createdAt = numberField(item, "createdAt", "created_at");
  if (!text && !author && seq === undefined) return undefined;
  return {
    ...(seq !== undefined ? { seq } : {}),
    channel,
    kind: nonEmptyField(item, "kind") || "update",
    author,
    text,
    mentions: stringList(item.mentions),
    ...(typeof item.fyi === "boolean" ? { fyi: item.fyi } : {}),
    ...(typeof item.mentioned === "boolean" ? { mentioned: item.mentioned } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
}

function parseSwarmMember(entry: unknown): ToolSwarmMember | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const id = nonEmptyField(item, "id", "sessionId", "childSessionId");
  const name = nonEmptyField(item, "name") || id;
  if (!id && !name) return undefined;
  const model = nonEmptyField(item, "model") || undefined;
  const brief = nonEmptyField(item, "brief", "task") || undefined;
  return {
    id,
    name,
    role: nonEmptyField(item, "role"),
    backend: nonEmptyField(item, "backend"),
    status: nonEmptyField(item, "status") || "running",
    ...(model ? { model } : {}),
    ...(brief ? { brief } : {}),
  };
}

function parseSwarmTask(entry: unknown): ToolSwarmTask | undefined {
  const item = record(entry);
  if (!item) return undefined;
  const title = nonEmptyField(item, "title", "name", "description");
  const id = nonEmptyField(item, "id", "taskId");
  if (!id && !title) return undefined;
  const assignee = nonEmptyField(item, "assignee", "owner", "memberName") || undefined;
  const description = nonEmptyField(item, "description", "notes") || undefined;
  return {
    id,
    title: title || id,
    status: nonEmptyField(item, "status") || "pending",
    ...(assignee ? { assignee } : {}),
    ...(description && description !== title ? { description } : {}),
  };
}

function swarmDetails(input: unknown, output: unknown, agentMeta?: Record<string, unknown>): ToolSwarmPresentation | undefined {
  const args = record(input);
  const result = managedOutput(output);
  const action = (nonEmptyField(args, "action") || nonEmptyField(agentMeta, "swarmAction") || "status").toLowerCase();
  const swarmObj = record(result?.swarm);
  const rawMembers: unknown[] = [];
  if (result?.member) rawMembers.push(result.member);
  if (Array.isArray(result?.members)) rawMembers.push(...result.members);
  const seenMembers = new Set<string>();
  const members: ToolSwarmMember[] = [];
  for (const entry of rawMembers) {
    const parsed = parseSwarmMember(entry);
    if (!parsed) continue;
    const key = parsed.id || parsed.name;
    if (seenMembers.has(key)) continue;
    seenMembers.add(key);
    members.push(parsed);
  }
  const rawTasks: unknown[] = [];
  if (result?.task) rawTasks.push(result.task);
  if (Array.isArray(result?.tasks)) rawTasks.push(...result.tasks);
  const tasks = rawTasks.map(parseSwarmTask).filter((item): item is ToolSwarmTask => Boolean(item));
  const recentPosts = Array.isArray(result?.recentPosts)
    ? result.recentPosts.map(parseBoardPostItem).filter((item): item is ToolBoardPostItem => Boolean(item))
    : [];
  const swarmId = nonEmptyField(result, "swarmId") || nonEmptyField(swarmObj, "id") || undefined;
  const status = nonEmptyField(result, "status") || nonEmptyField(swarmObj, "status") || undefined;
  const goal = nonEmptyField(swarmObj, "goal") || nonEmptyField(swarmObj, "name") || nonEmptyField(args, "goal") || undefined;
  const text = nonEmptyField(result, "text", "summary") || nonEmptyField(agentMeta, "resultPreview") || undefined;
  const minutes = numberField(result, "minutes") ?? numberField(args, "minutes");
  const enabledClis = stringList(result?.enabledClis);
  const latestSeq = numberField(result, "latestSeq") ?? numberField(record(result?.board), "nextSeq") ?? numberField(agentMeta, "latestSeq");
  const readSeq = numberField(result, "readSeq");
  const unreadCount = numberField(result, "unreadCount");
  return {
    action,
    ...(swarmId ? { swarmId } : {}),
    ...(status ? { status } : {}),
    ...(goal ? { goal } : {}),
    ...(text ? { text } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
    ...(enabledClis.length ? { enabledClis } : {}),
    ...(latestSeq !== undefined ? { latestSeq } : {}),
    ...(readSeq !== undefined ? { readSeq } : {}),
    ...(unreadCount !== undefined ? { unreadCount } : {}),
    members,
    tasks,
    recentPosts,
  };
}

function boardDetails(mode: "post" | "read" | "wake", input: unknown, output: unknown, agentMeta?: Record<string, unknown>): ToolBoardPresentation | undefined {
  const args = record(input);
  const result = mode === "wake" ? record(output) : managedOutput(output);
  if (mode === "wake") {
    const rawPosts = Array.isArray(args?.posts) ? args.posts : [];
    const posts = rawPosts.map(parseBoardPostItem).filter((item): item is ToolBoardPostItem => Boolean(item));
    return {
      mode: "wake",
      mentions: [],
      woken: [],
      posts,
      onboarding: args?.kind === "onboarding",
    };
  }
  if (mode === "post") {
    const post = record(result?.post);
    const channel = nonEmptyField(post, "channel") || nonEmptyField(args, "channel") || nonEmptyField(agentMeta, "channel") || "general";
    const kind = nonEmptyField(post, "kind") || nonEmptyField(args, "kind") || "update";
    const text = nonEmptyField(post, "text") || nonEmptyField(args, "text", "message") || nonEmptyField(agentMeta, "messagePreview") || "";
    const seq = numberField(post, "seq") ?? numberField(result, "seq") ?? numberField(result, "latestSeq") ?? numberField(agentMeta, "latestSeq");
    const mentions = stringList(post?.mentions ?? result?.mentions ?? agentMeta?.mentions);
    const woken = stringList(result?.woken);
    return {
      mode: "post",
      channel,
      kind,
      text,
      ...(seq !== undefined ? { seq } : {}),
      mentions,
      woken,
      posts: [],
    };
  }
  const channel = nonEmptyField(args, "channel") || nonEmptyField(agentMeta, "channel") || undefined;
  const posts = Array.isArray(result?.posts)
    ? result.posts.map(parseBoardPostItem).filter((item): item is ToolBoardPostItem => Boolean(item))
    : [];
  const latestSeq = numberField(result, "latestSeq") ?? numberField(agentMeta, "latestSeq");
  const readSeq = numberField(result, "readSeq");
  const hasMore = typeof result?.hasMore === "boolean" ? result.hasMore : undefined;
  return {
    mode: "read",
    ...(channel ? { channel } : {}),
    ...(latestSeq !== undefined ? { latestSeq } : {}),
    ...(readSeq !== undefined ? { readSeq } : {}),
    ...(hasMore !== undefined ? { hasMore } : {}),
    mentions: [],
    woken: [],
    posts,
  };
}

function kanbanDetails(input: unknown, output: unknown): ToolKanbanPresentation | undefined {
  const args = record(input);
  const result = managedOutput(output);
  const action = nonEmptyField(args, "action") || nonEmptyField(result, "action") || "get_board";
  const board = record(result?.board) ?? result;
  const title = nonEmptyField(board, "title", "name") || nonEmptyField(args, "title", "name") || undefined;
  const status = nonEmptyField(board, "status") || nonEmptyField(result, "status", "boardStatus") || undefined;
  const summary = nonEmptyField(result, "summary", "note", "text", "message")
    || nonEmptyField(board, "goal", "plan", "description")
    || nonEmptyField(args, "handoffBrief", "summary", "message")
    || undefined;
  const backend = nonEmptyField(result, "cli", "backend") || nonEmptyField(args, "cli", "backend") || undefined;
  const stageCount = numberField(result, "stageCount");
  const moduleCount = numberField(result, "moduleCount");
  const diffObj = record(result?.diff);
  const diff = diffObj ? {
    filesChanged: numberField(diffObj, "filesChanged", "files_changed") ?? 0,
    insertions: numberField(diffObj, "insertions") ?? 0,
    deletions: numberField(diffObj, "deletions") ?? 0,
  } : undefined;
  const conflictFiles = stringList(result?.conflictFiles);
  const rawStages = Array.isArray(board?.stages)
    ? board.stages
    : Array.isArray(args?.stages)
      ? args.stages
      : [];
  const stages: ToolKanbanStage[] = rawStages
    .map((entry) => {
      const stage = record(entry);
      if (!stage) return undefined;
      const rawModules = Array.isArray(stage.modules) ? stage.modules : [];
      const modules: ToolKanbanModule[] = rawModules
        .map((mod) => {
          const m = record(mod);
          if (!m) return undefined;
          const modBackend = nonEmptyField(m, "cli", "backend") || undefined;
          const assignee = nonEmptyField(m, "assignee", "agentName", "agent") || undefined;
          const modSummary = nonEmptyField(m, "summary", "progress", "description") || undefined;
          return {
            id: nonEmptyField(m, "id"),
            title: nonEmptyField(m, "title", "name") || nonEmptyField(m, "id"),
            status: nonEmptyField(m, "status") || "pending",
            ...(modBackend ? { backend: modBackend } : {}),
            ...(assignee ? { assignee } : {}),
            ...(modSummary ? { summary: modSummary } : {}),
          };
        })
        .filter((m): m is ToolKanbanModule => Boolean(m));
      return {
        id: nonEmptyField(stage, "id"),
        title: nonEmptyField(stage, "title", "name") || nonEmptyField(stage, "id"),
        status: nonEmptyField(stage, "status") || "pending",
        modules,
      };
    })
    .filter((s): s is ToolKanbanStage => Boolean(s));
  if (!stages.length && !title && !summary && !status && stageCount === undefined) return undefined;
  return {
    action,
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
    ...(summary ? { summary } : {}),
    ...(backend ? { backend } : {}),
    ...(stageCount !== undefined ? { stageCount } : {}),
    ...(moduleCount !== undefined ? { moduleCount } : {}),
    ...(diff ? { diff } : {}),
    ...(conflictFiles.length ? { conflictFiles } : {}),
    stages,
  };
}

function kindFor(name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[], plan: ReturnType<typeof planSteps>, search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined, images: ToolImage[], imagePath?: string, toolMeta?: ParsedToolMeta): ToolKind {
  const lowered = name.toLowerCase().replace(/^functions\./, "");
  const action = field(input, "action").toLowerCase();
  if (toolMeta?.kind === "compaction" || lowered === "context_compaction" || lowered === "contextcompaction") return "compaction";
  if (isOintClockName(name)) return "clock";
  if (isOintSleepName(name)) return "sleep";
  if (isOintCheckpointName(name)) return "checkpoint";
  if (isOintKanbanName(name)) return "kanban";
  if (isSwarmWakeName(name)) return "agent";
  if (images.length || imagePath || /^(?:image|imageview|imagegeneration|view_image|read_image)$/.test(lowered)) return "image";
  if (shell) return "terminal";
  if (/^(?:delete|delete_file|remove|remove_file|unlink|trash)$/.test(lowered)) return "delete";
  if (/^(?:write|write_file|writefile|create_file|createfile)$/.test(lowered)) return "write";
  if (diffs.length || /^(?:edit|edit_file|multiedit|multi_edit|apply_patch|patch|file_change|replace)$/.test(lowered)) return "edit";
  if (plan || isOintTodoName(name) || /^(?:todowrite|todoread|update_plan|updateplan|plan)$/i.test(lowered)) return "plan";
  if (isOintCodeIndexName(name)) return "search";
  if (search.files.length) return "search";
  if (search.web || search.results.length || search.page) return "web";
  if (fetch || isFetchToolName(name)) return "fetch";
  if (/^(?:read|read_file|readfile|read_text_file|view_file|open_file)$/.test(lowered)) return "read";
  if (/^(?:glob|grep|search|find|codebase_search|search_files|file_search|ripgrep)$/.test(lowered)) return "search";
  const managed = managedTool(name);
  if (managed === "delegate" && action === "capabilities") return "capabilities";
  if (managed === "board_post" || managed === "board_read") return "message";
  if (managed === "swarm") {
    const swarmAct = action || (toolMeta?.kind === "agent" ? nonEmptyField(toolMeta.fields, "swarmAction").toLowerCase() : "");
    if (!swarmAct || swarmAct === "spawn" || swarmAct === "respawn") return "agent";
    return "swarm";
  }
  if (managed === "delegate" || toolMeta?.kind === "agent" || lowered === "think" && !!field(input, "agent")) return "agent";
  if (/delegate|sub.?agent|spawn.?agent|send.?message|send.?input|follow.?up.?task|wait.?agent|collabagent|\bagent\b|^(?:task|wait)$/i.test(lowered) || field(outputRecord(output), "childSessionId", "child_session_id", "taskId") || ["collabAgentToolCall", "subAgentActivity"].includes(field(input, "type")) || ["collabAgentToolCall", "subAgentActivity"].includes(field(outputRecord(output), "type"))) return "agent";
  if (/(?:team|swarm).*send|board_post|board_read|message|send.*agent|receive.*agent/i.test(name) || /^(?:send|broadcast|message|receive|reply)$/.test(action)) return "message";
  if (lowered.startsWith("mcp__") || lowered.includes("mcp")) return "mcp";
  if (/file|read|view/i.test(name) && field(input, "path", "file_path", "filePath")) return "read";
  return "tool";
}

function titleFor(kind: ToolKind, name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[], search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined, agentTask: string, rawPath: string, status: ToolStatus, agentMeta?: Record<string, unknown>, structured?: { capabilities?: ToolCapabilities; delegateList?: ToolDelegateList; swarm?: ToolSwarmPresentation; kanban?: ToolKanbanPresentation }): string {
  const item = record(input);
  const file = field(item, "file_path", "filePath", "target_file", "notebook_path", "path", "file");
  const simple = (value: string) => (value.split(/\r?\n/, 1)[0] ?? "").trim().slice(0, 240);
  if (kind === "compaction") return status === "completed" ? t("timeline.compaction.completed") : status === "error" ? t("timeline.compaction.failed") : status === "stopped" ? t("timeline.compaction.stopped") : t("timeline.compaction.running");
  if (kind === "capabilities") {
    const backends = structured?.capabilities?.backends ?? [];
    if (backends.length) {
      const ready = backends.filter((b) => b.enabled && b.available);
      return ready.length ? ready.map((b) => b.label).join(" · ") : `${ready.length}/${backends.length}`;
    }
    return "";
  }
  if (kind === "swarm") {
    const sw = structured?.swarm;
    const act = sw?.action || field(item, "action") || "status";
    if (act === "status") {
      const parts = [
        sw?.members.length ? `${sw.members.length} ${t("timeline.detail.swarmMembers")}` : "",
        sw?.tasks.length ? `${sw.tasks.length} ${t("timeline.detail.swarmTasks")}` : "",
        sw?.unreadCount ? t("timeline.detail.swarmUnread", { count: sw.unreadCount }) : "",
      ].filter(Boolean);
      return parts.join(" · ") || sw?.goal || sw?.status || "status";
    }
    if (act === "task_create" || act === "task_update" || act === "task_get") {
      return simple(sw?.tasks[0]?.title || field(item, "title", "taskId", "id")) || act;
    }
    if (act === "task_list") {
      return sw?.tasks.length ? `${sw.tasks.length} ${t("timeline.detail.swarmTasks")}` : t("timeline.detail.swarmNoTasks");
    }
    if (act === "pause" && sw?.minutes) return `${act} · ${sw.minutes}m`;
    return simple(sw?.text || field(item, "reason", "name")) || act;
  }
  if (kind === "kanban") {
    const kb = structured?.kanban;
    const rawAct = (kb?.action || field(item, "action") || "get_board").toLowerCase();
    const kanbanActions: Record<string, TranslationKey> = {
      create_board: "timeline.kanbanAction.create_board",
      get_board: "timeline.kanbanAction.get_board",
      set_plan: "timeline.kanbanAction.set_plan",
      add_stage: "timeline.kanbanAction.add_stage",
      add_module: "timeline.kanbanAction.add_module",
      update_module: "timeline.kanbanAction.update_module",
      remove_module: "timeline.kanbanAction.remove_module",
      send_module: "timeline.kanbanAction.send_module",
      read_module: "timeline.kanbanAction.read_module",
      set_handoff: "timeline.kanbanAction.set_handoff",
      pause_board: "timeline.kanbanAction.pause_board",
      resume_board: "timeline.kanbanAction.resume_board",
      report_progress: "timeline.kanbanAction.report_progress",
    };
    const actKey = kanbanActions[rawAct];
    const actLabel = actKey ? t(actKey) : rawAct;
    const target = simple(kb?.title || field(item, "title", "stage", "module", "moduleId"));
    return target ? `${actLabel} · ${target}` : actLabel;
  }
  if (kind === "clock") return field(structuredOutput(output), "currentTimeUtc", "now_utc") || "";
  if (kind === "sleep") {
    const seconds = numberField(item, "seconds");
    const reason = simple(field(item, "reason"));
    if (reason && seconds !== undefined) return `${reason} (${seconds}s)`;
    if (reason) return reason;
    return seconds !== undefined ? `${seconds}s` : "";
  }
  if (kind === "checkpoint") {
    const out = structuredOutput(output);
    const goal = simple(field(item, "goal") || field(record(out?.checkpoint), "goal"));
    const action = field(item, "action") || field(out, "action");
    return goal || action || "";
  }
  if (kind === "terminal") return simple(displayShellCommand(shell?.command ?? ""));
  if (kind === "edit" || kind === "write" || kind === "delete" || kind === "read") return file || diffs[0]?.path || name;
  if (kind === "web" || kind === "search") {
    if (isOintCodeIndexName(name)) {
      const action = field(item, "action") || "status";
      const target = simple(field(item, "query", "pattern", "name", "symbol", "path"));
      if (target) return `${action} · ${target}`;
      const batchCount =
        (Array.isArray(item?.symbolIds) ? item.symbolIds.length : 0)
        + (Array.isArray(item?.names) ? item.names.length : 0)
        + (Array.isArray(item?.ranges) ? item.ranges.length : 0);
      if (action === "batch_symbols" && batchCount > 0) return `${action} · ${batchCount}`;
      const symId = numberField(item, "symbolId");
      if (symId !== undefined) return `${action} · #${symId}`;
      return action;
    }
    return search.queries[0] || search.page || search.files[0]?.path || field(item, "pattern", "glob", "regex") || name;
  }
  if (kind === "fetch") return safeUrl(field(item, "url", "uri")) || fetch?.url || name;
  if (kind === "image") return field(item, "path", "file_path", "filePath") || rawPath.split(/[\\/]/).at(-1) || "";
  if (kind === "agent") {
    if (structured?.delegateList) {
      const { tasks, agents } = structured.delegateList;
      const parts = [
        agents.length ? `${agents.length} ${t("timeline.detail.delegateAgents")}` : "",
        tasks.length ? `${tasks.length} ${t("timeline.detail.delegateTasks")}` : "",
      ].filter(Boolean);
      return parts.join(" · ") || t("timeline.tool.delegateList");
    }
    return simple(agentTask) || field(item, "description", "name") || field(agentMeta, "agentName", "swarmAction") || name;
  }
  if (kind === "plan") return "";
  if (kind === "message") {
    const managed = managedTool(name);
    if (managed === "board_post") {
      const channel = field(item, "channel") || field(agentMeta, "channel") || "general";
      const snippet = simple(field(item, "text", "message") || field(agentMeta, "messagePreview"));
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

function statusFor(message: Message, output: unknown, shell?: ToolPresentation["shell"]): { status: ToolStatus; label: string } {
  const native = field(record(output)?.native_task, "status");
  const explicit = (message.toolStatus || native || field(output, "status") || message.turnStatus).toLowerCase();
  if (["denied", "output-denied", "rejected"].includes(explicit) || /(?:approval|permission).{0,24}(?:denied|rejected)|(?:denied|rejected).{0,24}(?:approval|permission)/i.test(text(output))) return { status: "error", label: t("timeline.status.rejected") };
  if (message.role === "error" || ["error", "failed", "errored", "failure"].includes(explicit) || record(output)?.isError === true || record(output)?.is_error === true || !!field(output, "error") || (shell?.exitCode !== undefined && shell.exitCode !== 0)) return { status: "error", label: t("timeline.status.toolFailed") };
  if (["cancelled", "canceled", "interrupted", "stopped", "killed"].includes(explicit)) return { status: "stopped", label: t("timeline.status.toolStopped") };
  if (["running", "in_progress", "inprogress", "pending", "queued", "dispatching", "starting"].includes(explicit)) return { status: explicit === "running" || explicit === "in_progress" || explicit === "inprogress" ? "running" : "pending", label: explicit === "running" || explicit === "in_progress" || explicit === "inprogress" ? t("timeline.status.toolRunning") : t("timeline.status.toolWaiting") };
  if (["completed", "complete", "success", "succeeded", "done"].includes(explicit)) return { status: "completed", label: t("timeline.status.completed") };
  if (shell?.exitCode === 0) return { status: "completed", label: t("timeline.status.completed") };
  return { status: "pending", label: t("timeline.status.unknown") };
}

type ToolSnapshot = Pick<Message, "toolName" | "toolInput" | "text" | "textTruncated" | "role" | "toolStatus" | "turnStatus" | "toolCallId" | "toolCompletedAt" | "toolMeta"> & { presentation: ToolPresentation; locale: string };
const presentations = new WeakMap<Message, ToolSnapshot>();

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

function createToolPresentation(message: Message): ToolPresentation {
  const toolMeta = parseToolMeta(message.toolMeta);
  const agentMeta = toolMeta?.kind === "agent" ? toolMeta.fields : undefined;
  const compaction = toolMeta?.kind === "compaction" ? toolMeta.meta : undefined;
  const input = parse(message.toolInput);
  const output = parse(message.text);
  const shell = shellDetails(message.toolName, input, output);
  const diffs = editDiffs(message.toolName, input, output);
  const planResult = planSteps(message.toolName, input, output);
  const search = searchResults(message.toolName, input, output);
  const fetch = fetchDetails(message.toolName, input, output);
  const images = imageResults(output);
  const item = record(input);
  const resultFields = record(output);
  const rawPath = field(item, "file_path", "filePath", "path", "file", "image_path", "imagePath") || field(resultFields, "imagePath", "image_path", "path", "file_path");
  const imagePath = imageExtensions.test(rawPath) && (/image|screenshot|read|view|photo|picture|capture|render|generate/i.test(message.toolName) || /^(?:view_image|read_image|imageview|imagegeneration)$/i.test(message.toolName.replace(/^functions\./, "")))
    ? rawPath
    : undefined;
  const kind = kindFor(message.toolName, input, output, shell, diffs, planResult, search, fetch, images, imagePath, toolMeta);
  const status = statusFor(message, output, shell);
  const managed = managedTool(message.toolName);
  const agentValue = managed ? managedOutput(output) : record(resultFields?.tool_use_result) ?? resultFields;
  const member = record(agentValue?.member) ?? (Array.isArray(agentValue?.members) ? record(agentValue.members[0]) : undefined);
  const agentActivity = field(agentValue, "type") === "subAgentActivity" ? agentValue : field(item, "type") === "subAgentActivity" ? item : undefined;
  const activityKind = field(agentActivity, "kind");
  const agentOperation = (nonEmptyField(item, "tool", "action") || nonEmptyField(agentValue, "tool", "action") || nonEmptyField(agentMeta, "swarmAction") || message.toolName).replace(/^functions\./i, "").replace(/[_-]/g, "").toLowerCase();
  const receiverIds = [agentValue?.receiverThreadIds, item?.receiverThreadIds].find((value) => Array.isArray(value) && value.some((id: unknown) => typeof id === "string" && !!id));
  const agentStates = record(agentValue?.agentsStates) ?? record(item?.agentsStates);
  const childSessionId = nonEmptyField(agentMeta, "childSessionId")
    || nonEmptyField(agentValue, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "agentId", "agent_id")
    || nonEmptyField(member, "id")
    || nonEmptyField(record(agentValue?.metadata), "sessionID", "sessionId")
    || nonEmptyField(item, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "thread_id", "agent_id")
    || nonEmptyField(record(record(output)?.native_task), "session_id", "sessionId", "thread_id")
    || (Array.isArray(receiverIds) ? receiverIds.find((id): id is string => typeof id === "string" && !!id) ?? "" : "")
    || Object.keys(agentStates ?? {})[0] || "";
  const agentState = record(agentStates?.[childSessionId]);
  const metaAction = nonEmptyField(agentMeta, "action");
  const agentAction: ToolAgentPresentation["action"] = metaAction === "dispatch" ? "dispatch"
    : metaAction === "sent" ? "sent"
      : metaAction === "received" ? "received"
        : metaAction === "status" && managed === "delegate" ? "received"
          : metaAction === "status" || metaAction === "control" || metaAction === "other" ? "other"
            : activityKind === "started" ? "dispatch" : activityKind === "interacted" ? "sent" : activityKind === "completed" ? "received" : activityKind ? "other"
              : /(?:spawnagent|delegate)$|^(?:agent|task)$/.test(agentOperation) || managed === "swarm" && ["spawn", "respawn"].includes(agentOperation) || agentOperation === "think" && !!field(item, "agent") ? "dispatch"
                : /(?:sendmessage|sendinput|followuptask|send)$/.test(agentOperation) ? "sent"
                  : /(?:subagentresult|waitagent|wait)$/.test(agentOperation) || managed === "delegate" && ["read", "status"].includes(agentOperation) ? "received" : "other";
  const swarmNames = Array.isArray(item?.names)
    ? item.names.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()).join(", ")
    : Array.isArray(agentMeta?.memberNames)
      ? agentMeta.memberNames.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()).join(", ")
      : "";
  const deliveryMode = parseDeliveryMode(agentMeta?.deliveryMode) ?? parseDeliveryMode(agentValue?.deliveryMode);
  const degradedFrom = parseDeliveryMode(agentMeta?.degradedFrom) ?? parseDeliveryMode(agentValue?.degradedFrom);
  const isAsync = typeof agentMeta?.isAsync === "boolean" ? agentMeta.isAsync : undefined;
  const swarmAction = nonEmptyField(agentMeta, "swarmAction") || (managed === "swarm" ? nonEmptyField(item, "action") : "") || undefined;
  const channel = nonEmptyField(agentMeta, "channel") || nonEmptyField(item, "channel") || undefined;
  const mentions = Array.isArray(agentMeta?.mentions) ? agentMeta.mentions.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()) : undefined;
  const postCount = numberField(agentMeta, "postCount");
  const latestSeq = numberField(agentMeta, "latestSeq");
  const agentSource = nonEmptyField(agentMeta, "source") || undefined;
  const agentBackend = nonEmptyField(agentMeta, "backend")
    || nonEmptyField(item, "backend", "cli")
    || nonEmptyField(agentValue, "backend", "cli")
    || nonEmptyField(member, "backend")
    || undefined;
  const agentMode = nonEmptyField(item, "mode") || undefined;
  const agentNote = nonEmptyField(agentValue, "note") || undefined;
  const isWake = isSwarmWakeName(message.toolName);
  const resolvedAgentAction: ToolAgentPresentation["action"] = isWake ? "received" : agentAction;
  const agent: ToolAgentPresentation | undefined = kind === "agent" ? {
    action: resolvedAgentAction,
    name: nonEmptyField(item, "agentName", "agent_name", "agentPath", "agent_path", "name", "recipient") || swarmNames || nonEmptyField(agentMeta, "agentName") || nonEmptyField(agentValue, "agentName", "agent_name", "agentPath", "agent_path", "name") || nonEmptyField(member, "name") || nonEmptyField(item, "agent", "subagent_type"),
    ...(agentBackend ? { backend: agentBackend } : {}),
    ...(agentMode ? { mode: agentMode } : {}),
    ...(agentNote ? { note: agentNote } : {}),
    content: resolvedAgentAction === "dispatch" || resolvedAgentAction === "sent"
      ? nonEmptyField(item, "brief", "message", "prompt", "content", "task") || nonEmptyField(agentMeta, "messagePreview", "taskPreview") || nonEmptyField(agentActivity, "message", "prompt", "content", "task") || nonEmptyField(agentValue, "message", "prompt", "content", "task")
      : nonEmptyField(agentActivity, "message", "content", "summary") || nonEmptyField(agentValue, "message", "content", "summary") || field(agentState, "message") || nonEmptyField(agentMeta, "resultPreview", "messagePreview") || nonEmptyField(item, "message", "content"),
    task: nonEmptyField(item, "brief", "task", "prompt") || (resolvedAgentAction === "dispatch" || resolvedAgentAction === "sent" ? nonEmptyField(item, "message", "content") : "") || field(item, "description") || (resolvedAgentAction === "dispatch" ? nonEmptyField(agentMeta, "taskPreview") || nonEmptyField(agentValue, "task", "prompt", "message", "content", "description") : ""),
    taskId: nonEmptyField(agentMeta, "taskId") || field(agentValue, "taskId", "task_id") || field(item, "taskId", "task_id"),
    requestId: nonEmptyField(agentMeta, "requestId") || field(item, "requestId", "request_id"),
    childSessionId,
    status: nonEmptyField(agentValue, "status", "kind") || activityKind,
    result: nonEmptyField(agentValue, "result", "message", "content") || field(agentState, "message") || nonEmptyField(agentMeta, "resultPreview") || (resolvedAgentAction === "dispatch" && !managed && typeof output === "string" && !/^\s*[\[{]/.test(output) ? output.trim() : ""),
    ...(agentSource ? { source: agentSource } : {}),
    ...(deliveryMode ? { deliveryMode } : {}),
    ...(degradedFrom ? { degradedFrom } : {}),
    ...(isAsync !== undefined ? { isAsync } : {}),
    ...(channel ? { channel } : {}),
    ...(mentions?.length ? { mentions } : {}),
    ...(postCount !== undefined ? { postCount } : {}),
    ...(latestSeq !== undefined ? { latestSeq } : {}),
    ...(swarmAction ? { swarmAction } : {}),
  } : undefined;
  const capabilities = kind === "capabilities" ? capabilitiesDetails(output) : undefined;
  const delegateList = managed === "delegate" && agentOperation === "list" ? delegateListDetails(output) : undefined;
  const swarm = managed === "swarm" ? swarmDetails(input, output, agentMeta) : undefined;
  const board = managed === "board_post"
    ? boardDetails("post", input, output, agentMeta)
    : managed === "board_read"
      ? boardDetails("read", input, output, agentMeta)
      : isWake
        ? boardDetails("wake", input, output, agentMeta)
        : undefined;
  const kanban = kind === "kanban" ? kanbanDetails(input, output) : undefined;
  const isMetadataJson = ["subAgentActivity", "collabAgentToolCall"].includes(field(agentValue, "type"))
    || ["subAgentActivity", "collabAgentToolCall"].includes(field(item, "type"));
  const nativeAgentOutput = !!managed && kind === "agent"
    || isMetadataJson && (typeof output !== "string" || /^\s*[\[{]/.test(output))
    || kind === "agent" && message.textTruncated && /^\s*[\[{]/.test(message.text);
  const boardReadText = managed === "board_read" && Array.isArray(agentValue?.posts)
    ? agentValue.posts
      .map((entry) => {
        const post = record(entry);
        if (!post) return "";
        const seq = numberField(post, "seq");
        const author = field(post, "authorName", "author");
        const body = field(post, "text", "message");
        return [seq !== undefined ? `#${seq}` : "", author ? `[${author}]` : "", body].filter(Boolean).join(" ");
      })
      .filter(Boolean)
      .join("\n")
    : "";
  const rawFallbackOutput = !isMetadataJson && !message.textTruncated ? outputBody(output) : "";
  const outputText = nativeAgentOutput
    ? agent?.action === "dispatch"
      ? agent.task
      : agent?.action === "received"
        ? agent.result || agent.content
        : agent?.action === "sent"
          ? agent.content || agent.task
          : agent?.result || agent?.content || agent?.task || (managed ? rawFallbackOutput : "")
    : managed === "board_post"
      ? nonEmptyField(item, "text", "message") || nonEmptyField(agentMeta, "messagePreview") || outputBody(output)
      : managed === "board_read" && boardReadText
        ? boardReadText
        : kind === "swarm" && swarm?.text
          ? swarm.text
          : outputBody(output);
  const isCodeIndex = isOintCodeIndexName(message.toolName);
  const codeIndex: ToolCodeIndexPresentation | undefined = isCodeIndex
    ? {
      action: field(item, "action") || "status",
      ...(field(item, "query", "pattern", "name", "symbol", "path") ? { target: field(item, "query", "pattern", "name", "symbol", "path") } : {}),
      output: outputText,
    }
    : undefined;
  const clock = kind === "clock" ? clockDetails(output) : undefined;
  const sleep = kind === "sleep" ? sleepDetails(input, output, status.status) : undefined;
  const checkpoint = kind === "checkpoint" ? checkpointDetails(input, output) : undefined;
  const readMeta = kind === "read" ? readMetaDetails(input) : undefined;
  const title = titleFor(kind, message.toolName, input, output, shell, diffs, search, fetch, agent?.task ?? "", rawPath, status.status, agentMeta, { capabilities, delegateList, swarm, kanban });
  const additions = diffs.reduce((sum, value) => sum + value.additions, 0);
  const deletions = diffs.reduce((sum, value) => sum + value.deletions, 0);
  const planExplanation = planResult?.explanation ?? "";
  const completed = planResult?.steps.filter((step) => step.status === "completed").length ?? 0;
  const counts = additions + deletions ? "+" + additions + " / −" + deletions : planResult ? completed + "/" + planResult.steps.length : shell?.exitCode !== undefined ? t("timeline.exitCodeSubtitle", { code: shell.exitCode }) : "";
  const loweredName = message.toolName.toLowerCase().replace(/^functions\./, "");
  const isGlobSearch = kind === "search" && /^(?:glob|find|file_search|search_files)$/.test(loweredName);
  const swarmIcon: IconName | undefined = kind === "swarm"
    ? swarm?.action === "status" ? "radar"
      : swarm?.action === "pause" ? "pause"
        : swarm?.action === "resume" ? "play"
          : swarm?.action === "shutdown" ? "userMinus"
            : swarm?.action === "close" ? "power"
              : swarm?.action?.startsWith("task") ? "listChecks"
                : "usersRound"
    : undefined;
  const resolvedIcon: IconName = isCodeIndex ? "inspectorIndex"
    : isGlobSearch ? "folderSearch"
      : isWake ? "bell"
        : managed === "board_post" ? "megaphone"
          : managed === "board_read" ? "inbox"
            : delegateList ? "listChecks"
              : swarmIcon ?? (kind === "agent" && agent?.action === "sent" ? "send" : kind === "agent" && agent?.action === "received" ? "mail" : icons[kind]);
  const baseLabel = isCodeIndex ? t("timeline.tool.codeIndex") : t(labels[kind]);
  const resolvedLabel = isCodeIndex ? t("timeline.tool.codeIndex")
    : isWake ? t("timeline.tool.swarmWake")
      : managed === "board_post" ? t("timeline.tool.boardPost")
        : managed === "board_read" ? t("timeline.tool.boardRead")
          : delegateList ? t("timeline.tool.delegateList")
            : kind === "swarm" && swarm?.action === "status" ? t("timeline.tool.swarmStatus")
              : kind === "swarm" && swarm?.action?.startsWith("task") ? t("timeline.tool.swarmTasks")
                : t(labels[kind]);
  return { kind, icon: resolvedIcon, title, label: baseLabel, displayLabel: resolvedLabel, status: status.status, statusLabel: status.label, ...(counts ? { subtitle: counts } : {}), ...(diffs.length ? { additions, deletions } : {}), input, output, outputText, shell, diffs, ...(planResult ? { plan: planResult.steps } : {}), planExplanation, queries: search.queries, ...(search.page ? { page: search.page } : {}), results: search.results, files: search.files, warnings: search.warnings, note: search.note, ...(search.deferred || fetch?.deferred ? { deferred: true } : {}), ...(fetch ? { fetch } : {}), ...(clock ? { clock } : {}), ...(sleep ? { sleep } : {}), ...(checkpoint ? { checkpoint } : {}), ...(readMeta ? { readMeta } : {}), ...(compaction ? { compaction } : {}), ...(capabilities ? { capabilities } : {}), ...(delegateList ? { delegateList } : {}), ...(swarm ? { swarm } : {}), ...(board ? { board } : {}), ...(kanban ? { kanban } : {}), ...(codeIndex ? { codeIndex } : {}), images, ...(imagePath ? { imagePath } : {}), ...(agent ? { agent } : {}) };
}

export function relativeProjectPath(projectRoot: string, target: string): string | null {
  if (!projectRoot || !target || /[\u0000-\u001f\u007f]/.test(projectRoot + target)) return null;
  const normalize = (path: string) => {
    const slashes = path.replace(/\\/g, "/");
    const trimmed = slashes.replace(/\/+$/, "");
    return trimmed || (slashes.startsWith("/") ? "/" : slashes);
  };
  const root = normalize(projectRoot);
  const value = normalize(target);
  const absolute = (path: string) => path.startsWith("/") || /^[a-z]:\//i.test(path) || path.startsWith("//");
  if (/^[a-z]:[^/]/i.test(value)) return null;
  const parts = value.split("/");
  if (parts.some((part) => part === "..")) return null;
  if (!absolute(value)) return parts.filter((part) => part && part !== ".").join("/") || null;
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//");
  const prefix = root.endsWith("/") ? root : root + "/";
  const prefixComparable = windows ? prefix.toLowerCase() : prefix;
  const valueComparable = windows ? value.toLowerCase() : value;
  return valueComparable.startsWith(prefixComparable) ? value.slice(prefix.length) || null : null;
}
