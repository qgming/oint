import type { IconName } from "../../design/icons";
import { locale, t, type TranslationKey } from "../../i18n";
import type { Message } from "../../workbench";

export type ToolKind = "terminal" | "read" | "write" | "edit" | "delete" | "search" | "web" | "fetch" | "agent" | "image" | "plan" | "message" | "mcp" | "compaction" | "clock" | "sleep" | "checkpoint" | "tool";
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
export type ToolStatus = "running" | "pending" | "error" | "stopped" | "completed";
export interface ToolPresentation {
  kind: ToolKind; icon: IconName; title: string; label: string; displayLabel: string; status: ToolStatus; statusLabel: string; subtitle?: string; additions?: number; deletions?: number; input: unknown; output: unknown;
  outputText: string; shell?: { command: string; cwd: string; output: string; exitCode?: number };
  diffs: ToolDiff[]; plan?: ToolPlan; planExplanation: string; queries: string[]; page?: string; results: ToolSearchResult[]; files: ToolSearchFile[];
  warnings: string[]; note: string; deferred?: boolean; fetch?: ToolFetch;
  clock?: ToolClock; sleep?: ToolSleep; checkpoint?: ToolCheckpoint; readMeta?: ToolReadMeta;
  images: ToolImage[]; imagePath?: string; agent?: { action: "dispatch" | "received" | "sent" | "other"; name: string; content: string; task: string; taskId: string; requestId: string; childSessionId: string; status: string; result: string };
}

const icons: Record<ToolKind, IconName> = {
  terminal: "terminal", read: "fileText", write: "write", edit: "edit", delete: "trash",
  search: "search", web: "webSearch", fetch: "webFetch", agent: "inspectorAgents",
  image: "images", plan: "plan", message: "messageSquare", mcp: "plug", compaction: "brain",
  clock: "clock", sleep: "clock3", checkpoint: "notebook", tool: "wrench",
};
const labels: Record<ToolKind, TranslationKey> = {
  terminal: "timeline.tool.terminal", read: "timeline.tool.read", write: "timeline.tool.write", edit: "timeline.tool.edit", delete: "timeline.tool.delete",
  search: "timeline.tool.search", web: "timeline.tool.web", fetch: "timeline.tool.fetch", agent: "timeline.tool.agent", image: "timeline.tool.image",
  plan: "timeline.tool.plan", message: "timeline.tool.message", mcp: "timeline.tool.mcp", compaction: "timeline.tool.compaction",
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

function kindFor(name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[], plan: ReturnType<typeof planSteps>, search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined, images: ToolImage[], imagePath?: string): ToolKind {
  const lowered = name.toLowerCase().replace(/^functions\./, "");
  const action = field(input, "action").toLowerCase();
  if (lowered === "context_compaction" || lowered === "contextcompaction") return "compaction";
  if (isOintClockName(name)) return "clock";
  if (isOintSleepName(name)) return "sleep";
  if (isOintCheckpointName(name)) return "checkpoint";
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
  if (managedTool(name) === "swarm" && ["spawn", "respawn"].includes(action) || lowered === "think" && !!field(input, "agent")) return "agent";
  if (managedTool(name) === "board_post" || managedTool(name) === "board_read") return "message";
  if (/delegate|sub.?agent|spawn.?agent|send.?message|send.?input|follow.?up.?task|wait.?agent|collabagent|\bagent\b|^(?:task|wait)$/i.test(lowered) || field(outputRecord(output), "childSessionId", "child_session_id", "taskId") || ["collabAgentToolCall", "subAgentActivity"].includes(field(input, "type")) || ["collabAgentToolCall", "subAgentActivity"].includes(field(outputRecord(output), "type"))) return "agent";
  if (/(?:team|swarm).*send|board_post|board_read|message|send.*agent|receive.*agent/i.test(name) || /^(?:send|broadcast|message|receive|reply)$/.test(action)) return "message";
  if (lowered.startsWith("mcp__") || lowered.includes("mcp")) return "mcp";
  if (/file|read|view/i.test(name) && field(input, "path", "file_path", "filePath")) return "read";
  return "tool";
}

function titleFor(kind: ToolKind, name: string, input: unknown, output: unknown, shell: ToolPresentation["shell"], diffs: ToolDiff[], search: ReturnType<typeof searchResults>, fetch: ToolFetch | undefined, agentTask: string, rawPath: string, status: ToolStatus): string {
  const item = record(input);
  const file = field(item, "file_path", "filePath", "target_file", "notebook_path", "path", "file");
  const simple = (value: string) => (value.split(/\r?\n/, 1)[0] ?? "").trim().slice(0, 240);
  if (kind === "compaction") return status === "completed" ? t("timeline.compaction.completed") : status === "error" ? t("timeline.compaction.failed") : status === "stopped" ? t("timeline.compaction.stopped") : t("timeline.compaction.running");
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
  if (kind === "agent") return simple(agentTask) || field(item, "description", "name") || name;
  if (kind === "plan") return "";
  if (kind === "message") {
    const managed = managedTool(name);
    if (managed === "board_post") {
      const channel = field(item, "channel") || "general";
      const snippet = simple(field(item, "text", "message"));
      return snippet ? `#${channel} · ${snippet}` : `#${channel}`;
    }
    if (managed === "board_read") {
      const channel = field(item, "channel");
      const since = numberField(item, "sinceSeq", "since_seq");
      return [channel ? `#${channel}` : "#all", since ? `since #${since}` : ""].filter(Boolean).join(" · ");
    }
    return field(item, "to", "recipient", "agent", "target") || name;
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

type ToolSnapshot = Pick<Message, "toolName" | "toolInput" | "text" | "textTruncated" | "role" | "toolStatus" | "turnStatus"> & { presentation: ToolPresentation; locale: string };
const presentations = new WeakMap<Message, ToolSnapshot>();

export function presentTool(message: Message): ToolPresentation {
  const { toolName, toolInput, text, textTruncated, role, toolStatus, turnStatus } = message;
  const language = locale();
  const previous = presentations.get(message);
  if (previous && previous.locale === language && previous.toolName === toolName && previous.toolInput === toolInput && previous.text === text
    && previous.textTruncated === textTruncated && previous.role === role && previous.toolStatus === toolStatus && previous.turnStatus === turnStatus) return previous.presentation;
  const presentation = createToolPresentation(message);
  presentations.set(message, { toolName, toolInput, text, textTruncated, role, toolStatus, turnStatus, presentation, locale: language });
  return presentation;
}

function createToolPresentation(message: Message): ToolPresentation {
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
  const kind = kindFor(message.toolName, input, output, shell, diffs, planResult, search, fetch, images, imagePath);
  const status = statusFor(message, output, shell);
  const managed = managedTool(message.toolName);
  const agentValue = managed ? managedOutput(output) : record(resultFields?.tool_use_result) ?? resultFields;
  const member = record(agentValue?.member) ?? (Array.isArray(agentValue?.members) ? record(agentValue.members[0]) : undefined);
  const agentActivity = field(agentValue, "type") === "subAgentActivity" ? agentValue : field(item, "type") === "subAgentActivity" ? item : undefined;
  const activityKind = field(agentActivity, "kind");
  const agentOperation = (nonEmptyField(item, "tool", "action") || nonEmptyField(agentValue, "tool", "action") || message.toolName).replace(/^functions\./i, "").replace(/[_-]/g, "").toLowerCase();
  const receiverIds = [agentValue?.receiverThreadIds, item?.receiverThreadIds].find((value) => Array.isArray(value) && value.some((id: unknown) => typeof id === "string" && !!id));
  const agentStates = record(agentValue?.agentsStates) ?? record(item?.agentsStates);
  const childSessionId = nonEmptyField(agentValue, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "agentId", "agent_id") || nonEmptyField(member, "id") || nonEmptyField(record(agentValue?.metadata), "sessionID", "sessionId") || nonEmptyField(item, "childSessionId", "child_session_id", "sessionId", "agentThreadId", "thread_id", "agent_id") || nonEmptyField(record(record(output)?.native_task), "session_id", "sessionId", "thread_id") || (Array.isArray(receiverIds) ? receiverIds.find((id): id is string => typeof id === "string" && !!id) ?? "" : "") || Object.keys(agentStates ?? {})[0] || "";
  const agentState = record(agentStates?.[childSessionId]);
  const agentAction = activityKind === "started" ? "dispatch" as const : activityKind === "interacted" ? "sent" as const : activityKind === "completed" ? "received" as const : activityKind ? "other" as const
    : /(?:spawnagent|delegate)$|^(?:agent|task)$/.test(agentOperation) || managed === "swarm" && ["spawn", "respawn"].includes(agentOperation) || agentOperation === "think" && !!field(item, "agent") ? "dispatch" as const
      : /(?:sendmessage|sendinput|followuptask|send)$/.test(agentOperation) ? "sent" as const
        : /(?:subagentresult|waitagent|wait)$/.test(agentOperation) || managed === "delegate" && ["read", "status"].includes(agentOperation) ? "received" as const : "other" as const;
  const swarmNames = Array.isArray(item?.names) ? item.names.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()).join(", ") : "";
  const agent = kind === "agent" ? {
    action: agentAction,
    name: nonEmptyField(item, "agentName", "agent_name", "agentPath", "agent_path", "name", "recipient") || swarmNames || nonEmptyField(agentValue, "agentName", "agent_name", "agentPath", "agent_path", "name") || nonEmptyField(member, "name") || nonEmptyField(item, "agent", "subagent_type"),
    content: agentAction === "dispatch" || agentAction === "sent"
      ? nonEmptyField(item, "brief", "message", "prompt", "content", "task") || nonEmptyField(agentActivity, "message", "prompt", "content", "task") || nonEmptyField(agentValue, "message", "prompt", "content", "task")
      : nonEmptyField(agentActivity, "message", "content", "summary") || nonEmptyField(agentValue, "message", "content", "summary") || field(agentState, "message") || nonEmptyField(item, "message", "content"),
    task: nonEmptyField(item, "brief", "task", "prompt") || (agentAction === "dispatch" || agentAction === "sent" ? nonEmptyField(item, "message", "content") : "") || field(item, "description") || (agentAction === "dispatch" ? nonEmptyField(agentValue, "task", "prompt", "message", "content", "description") : ""),
    taskId: field(agentValue, "taskId", "task_id") || field(item, "taskId", "task_id"),
    requestId: field(item, "requestId", "request_id"),
    childSessionId,
    status: nonEmptyField(agentValue, "status", "kind") || activityKind,
    result: nonEmptyField(agentValue, "result", "message", "content") || field(agentState, "message"),
  } : undefined;
  const nativeAgentOutput = !!managed && kind === "agent"
    || ["subAgentActivity", "collabAgentToolCall"].includes(field(agentValue, "type"))
    || ["subAgentActivity", "collabAgentToolCall"].includes(field(item, "type")) && (typeof output !== "string" || /^\s*[\[{]/.test(output))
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
  const outputText = nativeAgentOutput
    ? agent?.action === "dispatch" ? agent.task : agent?.action === "received" ? agent.result || agent.content : agent?.content || agent?.result || ""
    : managed === "board_post"
      ? nonEmptyField(item, "text", "message") || outputBody(output)
      : managed === "board_read" && boardReadText
        ? boardReadText
        : outputBody(output);
  const clock = kind === "clock" ? clockDetails(output) : undefined;
  const sleep = kind === "sleep" ? sleepDetails(input, output, status.status) : undefined;
  const checkpoint = kind === "checkpoint" ? checkpointDetails(input, output) : undefined;
  const readMeta = kind === "read" ? readMetaDetails(input) : undefined;
  const title = titleFor(kind, message.toolName, input, output, shell, diffs, search, fetch, agent?.task ?? "", rawPath, status.status);
  const additions = diffs.reduce((sum, value) => sum + value.additions, 0);
  const deletions = diffs.reduce((sum, value) => sum + value.deletions, 0);
  const planExplanation = planResult?.explanation ?? "";
  const completed = planResult?.steps.filter((step) => step.status === "completed").length ?? 0;
  const counts = additions + deletions ? "+" + additions + " / −" + deletions : planResult ? completed + "/" + planResult.steps.length : shell?.exitCode !== undefined ? t("timeline.exitCodeSubtitle", { code: shell.exitCode }) : "";
  const isCodeIndex = isOintCodeIndexName(message.toolName);
  const resolvedIcon: IconName = isCodeIndex ? "inspectorIndex" : icons[kind];
  const resolvedLabel = isCodeIndex ? t("timeline.tool.codeIndex") : t(labels[kind]);
  return { kind, icon: resolvedIcon, title, label: resolvedLabel, displayLabel: resolvedLabel, status: status.status, statusLabel: status.label, ...(counts ? { subtitle: counts } : {}), ...(diffs.length ? { additions, deletions } : {}), input, output, outputText, shell, diffs, ...(planResult ? { plan: planResult.steps } : {}), planExplanation, queries: search.queries, ...(search.page ? { page: search.page } : {}), results: search.results, files: search.files, warnings: search.warnings, note: search.note, ...(search.deferred || fetch?.deferred ? { deferred: true } : {}), ...(fetch ? { fetch } : {}), ...(clock ? { clock } : {}), ...(sleep ? { sleep } : {}), ...(checkpoint ? { checkpoint } : {}), ...(readMeta ? { readMeta } : {}), images, ...(imagePath ? { imagePath } : {}), ...(agent ? { agent } : {}) };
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
