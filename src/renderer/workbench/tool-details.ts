import { recordedImagePath } from "@/shared/tool-images";

export { recordedImagePath };

/** Bounded presentation parsing only: no filesystem reads, URL fetching, or inferred tool results. */
export const MAX_DIFF_TEXT = 160_000;
const MAX_DIFF_LINES = 1_200;
const MAX_PARSE_TEXT = 30 * 1024 * 1024;
const MAX_IMAGE_BASE64 = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 4;

type RecordValue = Record<string, unknown>;
export type ToolDiffLine = { kind: "context" | "added" | "removed"; text: string; number?: string };
export type ToolDiff = {
  filename: string;
  lines: ToolDiffLine[];
  additions: number;
  deletions: number;
};
export type ToolImage = { src: string; name: string };
export type ToolPlan = {
  explanation: string;
  steps: { text: string; status: "pending" | "in_progress" | "completed" }[];
};
export type ToolSearch = {
  action: "search" | "openPage" | "findInPage";
  queries: string[];
  page: string;
  pattern: string;
  sources: { url: string; title: string; domain: string; snippet: string }[];
};
export type ToolNativeTask = {
  id: string;
  description: string;
  summary: string;
  status: "completed" | "failed" | "stopped" | "";
  lastTool: string;
  taskType?: string;
  subagentType?: string;
};

function record(value: unknown): RecordValue | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

export function parseToolValue(value: unknown): unknown {
  if (typeof value !== "string" || value.length > MAX_PARSE_TEXT) return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

export function toolText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function stringField(value: unknown, ...keys: string[]): string {
  const fields = record(value);
  for (const key of keys) if (typeof fields?.[key] === "string") return fields[key] as string;
  return "";
}

function diff(filename: string, lines: ToolDiffLine[]): ToolDiff | null {
  const additions = lines.filter((line) => line.kind === "added").length;
  const deletions = lines.filter((line) => line.kind === "removed").length;
  return additions + deletions > 0 ? { filename, lines, additions, deletions } : null;
}

function textLines(value: string): string[] {
  if (!value) return [];
  return value.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

/** Show the supplied replacement, with matching outer context; never read or reconstruct a file. */
function replacement(value: RecordValue, filename: string): ToolDiff | null {
  const oldText = value.old_string ?? value.oldText;
  const newText = value.new_string ?? value.newText;
  if (typeof oldText !== "string" || typeof newText !== "string" || oldText === newText)
    return null;
  if (oldText.length + newText.length > MAX_DIFF_TEXT) return null;
  const before = textLines(oldText);
  const after = textLines(newText);
  if (before.length + after.length > MAX_DIFF_LINES) return null;
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  const lines: ToolDiffLine[] = [];
  for (const text of before.slice(Math.max(0, prefix - 4), prefix))
    lines.push({ kind: "context", text });
  for (const text of before.slice(prefix, before.length - suffix))
    lines.push({ kind: "removed", text });
  for (const text of after.slice(prefix, after.length - suffix))
    lines.push({ kind: "added", text });
  for (const text of after.slice(after.length - suffix, after.length - suffix + 4))
    lines.push({ kind: "context", text });
  // A trailing newline-only edit still has two genuine different values; keep both full versions.
  if (!lines.some((line) => line.kind !== "context")) {
    return diff(filename, [
      { kind: "removed", text: oldText },
      { kind: "added", text: newText },
    ]);
  }
  return diff(filename, lines);
}

/** OpenAI apply_patch grammar and unified hunk bodies. Ordinary +/- prose is not a patch. */
export function parseToolPatch(value: string, filename = ""): ToolDiff[] {
  if (value.length > MAX_DIFF_TEXT) return [];
  const raw = value.replace(/\r\n/g, "\n").split("\n");
  if (raw.length > MAX_DIFF_LINES) return [];
  const apply = raw[0] === "*** Begin Patch" && raw.at(-1)?.trim() === "*** End Patch";
  if (!apply && !raw.some((line) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line))) return [];
  const files: ToolDiff[] = [];
  let name = filename;
  let lines: ToolDiffLine[] = [];
  let inHunk = false;
  let addFile = false;
  function flush() {
    const entry = diff(name, lines);
    if (entry && files.length < 12) files.push(entry);
    lines = [];
  }
  for (const line of raw) {
    const applyFile = line.match(/^\*\*\* (Update|Add|Delete) File: (.+)$/);
    if (apply && applyFile) {
      flush();
      name = applyFile[2] ?? "";
      addFile = applyFile[1] === "Add";
      inHunk = addFile;
    } else if (!apply && line.startsWith("--- ")) {
      flush();
      name = line.slice(4).split("\t")[0]?.replace(/^a\//, "") ?? "";
      inHunk = false;
    } else if (!apply && line.startsWith("+++ ")) {
      if (line.slice(4) !== "/dev/null")
        name = line.slice(4).split("\t")[0]?.replace(/^b\//, "") ?? name;
      inHunk = false;
    } else if (line.startsWith("@@")) {
      inHunk = true;
      lines.push({ kind: "context", text: line });
    } else if (inHunk && (line.startsWith("+") || line.startsWith("-") || line.startsWith(" "))) {
      lines.push({
        kind: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "context",
        text: line.slice(1),
      });
    } else if (line === "\\ No newline at end of file") {
      lines.push({ kind: "context", text: line });
    } else if (line.startsWith("*** Move to: ")) {
      name = line.slice(13);
    } else if (line !== "" && !line.startsWith("*** ")) {
      inHunk = false;
    }
  }
  flush();
  return files;
}

/** Pi formatDisplayDiff: sign + padded positive line number + space + contents, or a skip marker. */
function piDiff(value: string, filename: string): ToolDiff | null {
  if (value.length > MAX_DIFF_TEXT) return null;
  const raw = textLines(value);
  if (!raw.length || raw.length > MAX_DIFF_LINES) return null;
  const lines: ToolDiffLine[] = [];
  for (const line of raw) {
    if (/^ +\.\.\.$/.test(line)) {
      lines.push({ kind: "context", text: "…" });
      continue;
    }
    const match = line.match(/^([+\- ])( *[1-9]\d*) (.*)$/);
    if (!match) return null;
    lines.push({
      kind: match[1] === "+" ? "added" : match[1] === "-" ? "removed" : "context",
      number: match[2]?.trim(),
      text: match[3] ?? "",
    });
  }
  return diff(filename, lines);
}

export function toolDiffs(toolName: string, args: unknown, result: unknown): ToolDiff[] {
  const native = toolName.toLowerCase();
  const edit = [
    "edit",
    "multiedit",
    "write",
    "apply_patch",
    "functions.apply_patch",
    "file_change",
    "edit_file",
  ].includes(native);
  if (!edit) return [];
  const filename = stringField(args, "file_path", "path", "file");
  const resultRecord = record(result);
  const details = record(resultRecord?.details);
  const nativeDiff = stringField(details, "diff");
  if (nativeDiff) {
    const parsed = parseToolPatch(nativeDiff, filename);
    if (parsed.length) return parsed;
    if (native === "edit") {
      const parsedPi = piDiff(nativeDiff, filename);
      if (parsedPi) return [parsedPi];
    }
  }
  const entries = Array.isArray(args)
    ? args
    : Array.isArray(record(args)?.changes)
      ? (record(args)?.changes as unknown[])
      : [args];
  const found: ToolDiff[] = [];
  for (const entry of entries.slice(0, 12)) {
    const item = record(entry);
    const path = stringField(entry, "file_path", "path", "file") || filename;
    const patch = typeof entry === "string" ? entry : stringField(entry, "patch", "diff", "input");
    if (patch) found.push(...parseToolPatch(patch, path));
    if (item) {
      const edits = Array.isArray(item.edits) ? item.edits : [item];
      for (const change of edits.slice(0, 12)) {
        const fields = record(change);
        const parsed = fields && replacement(fields, path);
        if (parsed) found.push(parsed);
      }
    }
    if (found.length >= 12) break;
  }
  if (found.length) return found.slice(0, 12);
  const resultPatch = stringField(result, "patch", "diff");
  return resultPatch ? parseToolPatch(resultPatch, filename) : [];
}

function validRaster(mime: string, data: string): boolean {
  if (
    !data ||
    data.length > MAX_IMAGE_BASE64 ||
    data.length % 4 === 1 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    return false;
  let signature: string;
  try {
    signature = atob(data.slice(0, 64));
  } catch {
    return false;
  }
  const bytes = [...signature].map((char) => char.charCodeAt(0));
  switch (mime) {
    case "image/png":
      return bytes.slice(0, 8).join() === "137,80,78,71,13,10,26,10";
    case "image/jpeg":
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/gif":
      return signature.startsWith("GIF87a") || signature.startsWith("GIF89a");
    case "image/webp":
      return signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP";
    case "image/avif":
      return signature.slice(4, 8) === "ftyp" && /avif|avis/.test(signature.slice(8, 40));
    case "image/bmp":
      return signature.startsWith("BM");
    default:
      return false;
  }
}

export function inlineRaster(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const comma = value.indexOf(",");
  if (comma < 0 || comma > 80) return null;
  const match = value.slice(0, comma).match(/^data:(image\/[a-z0-9.+-]+);base64$/i);
  const mime = match?.[1]?.toLowerCase();
  return mime && validRaster(mime, value.slice(comma + 1)) ? value : null;
}

export function toolImages(result: unknown): ToolImage[] {
  const images: ToolImage[] = [];
  const seen = new Set<unknown>();
  function visit(value: unknown, depth: number) {
    if (depth > 4 || seen.size > 80 || images.length >= 8) return;
    const direct = inlineRaster(value);
    if (direct) {
      images.push({ src: direct, name: "" });
      return;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 32)) visit(item, depth + 1);
      return;
    }
    const item = record(value);
    if (!item) return;
    const source = record(item.source);
    const mime =
      stringField(source, "media_type", "mimeType") ||
      stringField(item, "mimeType", "mime_type", "media_type");
    const data = stringField(source, "data") || stringField(item, "data");
    const src =
      inlineRaster(item.image) ||
      inlineRaster(item.url) ||
      (mime && validRaster(mime.toLowerCase(), data)
        ? `data:${mime.toLowerCase()};base64,${data}`
        : null);
    if (src) images.push({ src, name: stringField(item, "filename", "name", "alt") });
    for (const key of ["content", "images", "result", "tool_use_result"])
      if (item[key] !== undefined) visit(item[key], depth + 1);
  }
  visit(result, 0);
  return images;
}

export function toolShell(toolName: string, args: unknown, result: unknown) {
  if (
    ![
      "bash",
      "shell",
      "exec_command",
      "functions.exec_command",
      "terminal",
      "run_command",
    ].includes(toolName.toLowerCase())
  )
    return null;
  const command =
    typeof args === "string" ? args : stringField(args, "command", "cmd", "CommandLine");
  if (!command) return null;
  const fields = record(result);
  const stdout = stringField(fields, "stdout");
  const stderr = stringField(fields, "stderr");
  return {
    command,
    cwd: stringField(args, "cwd", "workdir", "Cwd"),
    output:
      typeof fields?.aggregatedOutput === "string"
        ? fields.aggregatedOutput
        : stdout || stderr
          ? [stdout, stderr].filter(Boolean).join("\n")
          : toolResultBody(result),
    exitCode:
      typeof fields?.exitCode === "number"
        ? fields.exitCode
        : typeof fields?.exit_code === "number"
          ? fields.exit_code
          : undefined,
  };
}

export function toolSubagent(toolName: string, args: unknown, result: unknown) {
  const fields = record(args);
  if (!fields) return null;
  const nativeCodex = fields.type === "collabAgentToolCall";
  const claude = ["Agent", "Task"].includes(toolName);
  const prompt = stringField(fields, "prompt", "description");
  if ((!claude && !nativeCodex) || (!prompt && !nativeCodex)) return null;
  // A backgrounded main session is the current agent, not a child agent.
  if (claude && stringField(fields, "subagent_type") === "main-session") return null;
  const resultFields = record(result);
  const agents = record(resultFields?.agentsStates);
  return {
    prompt,
    description: stringField(fields, "description"),
    type: stringField(fields, "subagent_type"),
    model: stringField(fields, "model"),
    agents: agents
      ? Object.entries(agents)
          .slice(0, 32)
          .map(([id, value]) => ({
            id,
            status: stringField(value, "status"),
            message: stringField(value, "message"),
          }))
      : [],
  };
}

/** Claude SDK task_* metadata is joined by the adapter, never inferred from result prose. */
export function toolNativeTask(result: unknown): ToolNativeTask | null {
  const task = record(record(result)?.native_task);
  const id = stringField(task, "task_id");
  if (!id) return null;
  const status = stringField(task, "status");
  const taskType = stringField(task, "task_type");
  const subagentType = stringField(task, "subagent_type");
  return {
    id: id.slice(0, 512),
    description: stringField(task, "description").slice(0, 16_000),
    summary: stringField(task, "summary").slice(0, 20_000),
    status: ["completed", "failed", "stopped"].includes(status)
      ? (status as ToolNativeTask["status"])
      : "",
    lastTool: stringField(task, "last_tool_name").slice(0, 512),
    ...(taskType ? { taskType } : {}),
    ...(subagentType ? { subagentType } : {}),
  };
}

/** Explicit native lifecycle metadata only; ordinary errors and prose are not stop signals. */
export function toolNativeStopped(result: unknown): "stopped" | "interrupted" | undefined {
  const output = record(parseToolValue(result));
  if (record(output?.native_task)?.status === "stopped") return "stopped";
  if (output?.type === "collabAgentToolCall" && output.status === "interrupted")
    return "interrupted";
  return undefined;
}

export function toolResultBody(value: unknown): string {
  const content = record(value)?.content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => record(part)?.type === "text")
      .map((part) => stringField(part, "text"))
      .join("\n");
  }
  return toolText(value);
}

export function isImageTool(toolName: string, args: unknown, result: unknown): boolean {
  return Boolean(recordedImagePath(toolName, args) || toolImages(parseToolValue(result)).length);
}

/** Native plan statuses can be out of order; never infer completion from an active index. */
export function toolPlan(toolName: string, args: unknown, result: unknown): ToolPlan | null {
  const codex = ["update_plan", "functions.update_plan", "updatePlan"].includes(toolName);
  const claude = toolName === "TodoWrite";
  if (!codex && !claude) return null;
  const output = record(record(result)?.tool_use_result) ?? record(result);
  const rows = claude
    ? (output?.newTodos ?? record(args)?.todos)
    : (output?.plan ?? record(args)?.plan);
  if (!Array.isArray(rows) || rows.length > 128) return null;
  const steps: ToolPlan["steps"] = [];
  for (const row of rows) {
    const text = stringField(row, claude ? "content" : "step");
    const status = stringField(row, "status");
    if (
      !text.trim() ||
      text.length > 16_000 ||
      !["pending", "in_progress", "inProgress", "completed"].includes(status) ||
      (claude && status === "inProgress")
    )
      return null;
    steps.push({
      text,
      status:
        status === "inProgress" ? "in_progress" : (status as ToolPlan["steps"][number]["status"]),
    });
  }
  const explanation = stringField(output, "explanation") || stringField(args, "explanation");
  return { steps, explanation: explanation.slice(0, 20_000) };
}

/** Only explicit native http(s) references become links; do not extract URLs from prose. */
function referenceUrl(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 16_384 ||
    Array.from(value).some((character) => character.charCodeAt(0) <= 32)
  )
    return "";
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}

export type ToolSubjectKind =
  | "terminal"
  | "read"
  | "write"
  | "edit"
  | "search"
  | "web"
  | "fetch"
  | "plan"
  | "agent"
  | "image"
  | "notebook"
  | "mcp"
  | "tool";

/** Backend-neutral row identity: icon kind, content-derived title and small metadata. */
export interface ToolSubject {
  kind: ToolSubjectKind;
  title: string;
  detail?: string;
  additions?: number;
  deletions?: number;
  exitCode?: number;
  image?: "view" | "generate";
}

const TERMINAL_NAMES = new Set([
  "bash",
  "shell",
  "exec_command",
  "terminal",
  "run_command",
  "local_shell",
  "execute_command",
]);
const READ_NAMES = new Set([
  "read",
  "read_file",
  "readfile",
  "read_text_file",
  "view_file",
  "open_file",
]);
const WRITE_NAMES = new Set(["write", "write_file", "writefile", "create_file", "createfile"]);
const EDIT_NAMES = new Set([
  "edit",
  "multiedit",
  "multi_edit",
  "edit_file",
  "apply_patch",
  "file_change",
  "replace",
]);
const SEARCH_NAMES = new Set([
  "grep",
  "glob",
  "search",
  "find",
  "codebase_search",
  "search_files",
  "file_search",
  "ripgrep",
]);
const WEB_NAMES = new Set(["websearch", "web_search", "search_web"]);
const FETCH_NAMES = new Set(["webfetch", "web_fetch", "fetch", "read_url", "browse", "open_url"]);
const PLAN_NAMES = new Set(["todowrite", "update_plan", "updateplan", "plan"]);
const AGENT_NAMES = new Set([
  "agent",
  "task",
  "spawnagent",
  "collabagenttoolcall",
  "delegate",
  "subagent",
]);
const NOTEBOOK_NAMES = new Set(["notebookedit", "notebook_edit", "notebookread", "notebook_read"]);
const IMAGE_NAMES = new Set(["imageview", "imagegeneration", "view_image", "read_image", "image"]);

function normalizedToolName(toolName: string): string {
  return toolName.toLowerCase().replace(/^functions\./, "");
}

function subjectText(value: string): string {
  const line = value.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
}

function subjectPath(args: unknown): string {
  const direct = stringField(
    args,
    "file_path",
    "path",
    "filePath",
    "target_file",
    "notebook_path",
    "file",
  );
  if (direct) return direct.length <= 4_096 ? direct : "";
  if (typeof args === "string") {
    const text = args.trim();
    if (
      text &&
      text.length <= 4_096 &&
      !text.includes("\n") &&
      !text.startsWith("{") &&
      !text.startsWith("[")
    )
      return text;
  }
  return "";
}

function basename(value: string): string {
  return value.split(/[\\/]/).at(-1) || value;
}

function mcpSubject(toolName: string): { title: string; detail?: string } {
  const parts = toolName.split("__").filter(Boolean);
  const title = (parts.slice(2).join("__") || parts.at(-1) || toolName).replace(/[-_]/g, " ");
  const server = parts.length > 2 ? parts[1] : "";
  return server ? { title, detail: server } : { title };
}

/**
 * Classify a tool call from its native structure first, then from backend-neutral names.
 * Titles prefer real command/path/query content over internal tool names.
 */
export function toolSubject(toolName: string, argsText: string, result: unknown): ToolSubject {
  const args = parseToolValue(argsText);
  const output = parseToolValue(result);
  const native = normalizedToolName(toolName);
  const path = subjectPath(args);
  const imagePath = recordedImagePath(toolName, args);
  const images = toolImages(output);
  if (imagePath || images.length || IMAGE_NAMES.has(native)) {
    return {
      kind: "image",
      title: "",
      ...(imagePath
        ? { detail: basename(imagePath) }
        : images[0]?.name
          ? { detail: images[0].name }
          : {}),
      image: native === "imagegeneration" ? "generate" : "view",
    };
  }
  const shell = toolShell(toolName, args, output);
  if (shell) {
    return {
      kind: "terminal",
      title: subjectText(shell.command),
      ...(shell.exitCode !== undefined ? { exitCode: shell.exitCode } : {}),
    };
  }
  const plan = toolPlan(toolName, args, output);
  if (plan) {
    const completed = plan.steps.filter((step) => step.status === "completed").length;
    return { kind: "plan", title: "", detail: `${completed}/${plan.steps.length}` };
  }
  const search = toolSearch(toolName, args, output);
  if (search) return { kind: "web", title: search.queries[0] || search.page || search.pattern };
  const task = toolNativeTask(output);
  const subagent = toolSubagent(toolName, args, output);
  if (task || subagent)
    return {
      kind: "agent",
      title: task?.description || subagent?.description || subagent?.prompt || "",
    };
  const diffs = toolDiffs(toolName, args, output);
  if (diffs.length) {
    const additions = diffs.reduce((sum, item) => sum + item.additions, 0);
    const deletions = diffs.reduce((sum, item) => sum + item.deletions, 0);
    return {
      kind: "edit",
      title: diffs[0]?.filename || path || toolName,
      additions,
      deletions,
    };
  }
  if (TERMINAL_NAMES.has(native))
    return {
      kind: "terminal",
      title:
        subjectText(stringField(args, "command", "cmd", "CommandLine")) ||
        (typeof args === "string" ? subjectText(args) : "") ||
        toolName,
    };
  if (WRITE_NAMES.has(native)) return { kind: "write", title: path || toolName };
  if (EDIT_NAMES.has(native)) return { kind: "edit", title: path || toolName };
  if (READ_NAMES.has(native)) return { kind: "read", title: path || toolName };
  if (SEARCH_NAMES.has(native))
    return {
      kind: "search",
      title:
        stringField(args, "pattern", "query", "glob", "regex") ||
        (typeof args === "string" ? subjectText(args) : "") ||
        toolName,
    };
  if (WEB_NAMES.has(native))
    return {
      kind: "web",
      title:
        stringField(args, "query") ||
        (typeof args === "string" ? subjectText(args) : "") ||
        toolName,
    };
  if (FETCH_NAMES.has(native))
    return { kind: "fetch", title: stringField(args, "url", "uri") || toolName };
  if (PLAN_NAMES.has(native)) return { kind: "plan", title: "" };
  if (AGENT_NAMES.has(native))
    return { kind: "agent", title: stringField(args, "description", "prompt") };
  if (NOTEBOOK_NAMES.has(native)) return { kind: "notebook", title: path || toolName };
  if (toolName.startsWith("mcp__")) return { kind: "mcp", ...mcpSubject(toolName) };
  return { kind: "tool", title: toolName };
}

/** Claude SDK WebSearchOutput and Codex WebSearchThreadItem / WebSearchAction. */
export function toolSearch(toolName: string, args: unknown, result: unknown): ToolSearch | null {
  if (!["WebSearch", "webSearch"].includes(toolName)) return null;
  const output = record(record(result)?.tool_use_result) ?? record(result);
  const input = record(args);
  const native = output?.type === "webSearch" ? output : input;
  const action = record(native?.action);
  const kind = action?.type;
  const pageAction = kind === "openPage" || kind === "findInPage";
  const search: ToolSearch = {
    action: pageAction ? kind : "search",
    queries: [],
    page: pageAction ? referenceUrl(action?.url) : "",
    pattern: kind === "findInPage" ? stringField(action, "pattern").slice(0, 8_192) : "",
    sources: [],
  };
  const queries = [
    stringField(output, "query") || stringField(input, "query"),
    kind === "search" ? stringField(action, "query") : "",
    ...(kind === "search" && Array.isArray(action?.queries) ? action.queries.slice(0, 20) : []),
  ];
  for (const query of queries) {
    if (
      typeof query === "string" &&
      query.trim() &&
      query.length <= 8_192 &&
      !search.queries.includes(query)
    )
      search.queries.push(query);
  }
  const results = output?.results ?? input?.results;
  const seen = new Set<string>();
  function add(value: unknown) {
    if (search.sources.length >= 48) return;
    const url = referenceUrl(record(value)?.url);
    if (!url || seen.has(url)) return;
    seen.add(url);
    const domain = new URL(url).hostname;
    search.sources.push({
      url,
      title: stringField(value, "title").slice(0, 4_096) || domain,
      domain,
      snippet: stringField(value, "snippet").slice(0, 8_192),
    });
  }
  if (Array.isArray(results)) {
    for (const item of results.slice(0, 64)) {
      add(item);
      // Claude SDK results nest exact hits in a tool_use_id/content group.
      const group = record(item);
      if (typeof group?.tool_use_id === "string" && Array.isArray(group.content))
        for (const hit of group.content.slice(0, 64)) add(hit);
    }
  }
  return search.queries.length || search.page || search.sources.length ? search : null;
}
