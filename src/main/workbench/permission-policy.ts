import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { isPermissionMode } from "@/shared/permissions";
import { array, type JsonObject, object, string } from "./adapters/process";

export interface PermissionOperation {
  name?: string;
  kind?: string;
  input?: unknown;
  paths?: string[];
}

/** Codex-compatible MCP metadata distinguishes approvals from real data forms. */
export function isPermissionElicitation(request: JsonObject): boolean {
  const meta = object(request._meta);
  const schema = object(request.requestedSchema);
  return (
    (!request.mode || ["form", "openai/form", "openaiForm"].includes(string(request.mode))) &&
    meta.codex_requires_user_input !== true &&
    schema.type === "object" &&
    Object.keys(object(schema.properties)).length === 0 &&
    (meta.codex_request_type === "approval_request" || meta.codex_approval_kind === "mcp_tool_call")
  );
}

const reads = new Set([
  "read",
  "read_file",
  "readfile",
  "glob",
  "grep",
  "find",
  "ls",
  "list",
  "list_directory",
]);
const edits = new Set([
  "write",
  "write_file",
  "writefile",
  "edit",
  "edit_file",
  "multiedit",
  "notebookedit",
  "apply_patch",
  "patch",
  "file_change",
]);
const bookkeeping = new Set(["todowrite", "todoread", "update_plan", "tool_search"]);

/** Resolve existing ancestors too: a new file below a symlink must not escape the workspace. */
function physicalPath(value: string): string | undefined {
  let candidate = value;
  const missing: string[] = [];
  while (true) {
    try {
      return path.resolve(realpathSync.native(candidate), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    // A broken symlink is not an ordinary missing path.
    try {
      lstatSync(candidate);
      return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return undefined;
    missing.unshift(path.basename(candidate));
    candidate = parent;
  }
}

function ordinaryPath(value: string, cwd: string): boolean {
  if (!value || /[\0\r\n]/.test(value) || value.startsWith("~")) return false;
  // Windows and tool runtimes can normalize '..' before resolving a junction.
  if (value.split(/[\\/]/).includes("..")) return false;
  if (!path.isAbsolute(value) && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return false;
  if (
    process.platform === "win32" &&
    value.split(/[\\/]/).some((part) => part !== "." && part !== ".." && /[. ]$/.test(part))
  )
    return false;
  if (path.sep === "/" && value.includes("\\")) return false;
  // Preserve symlink/.. ordering for realpath rather than normalizing it first.
  const resolved = physicalPath(path.isAbsolute(value) ? value : `${cwd}${path.sep}${value}`);
  const root = physicalPath(cwd);
  if (!resolved || !root) return false;
  const relative = path.relative(root, resolved);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`))
    return false;
  if (relative.includes(":")) return false;
  return !/(^|[\\/])(\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.claude|\.codex|\.pi|\.opencode|\.gemini|\.antigravity|opencode\.jsonc?|\.env(?:\.[^\\/]*)?|credentials(?:\.[^\\/]*)?|id_rsa|id_ed25519)([\\/]|$)/i.test(
    relative,
  );
}

function operationPaths(operation: PermissionOperation, input: JsonObject): string[] {
  return [
    ...(operation.paths ?? []),
    ...[
      "path",
      "file_path",
      "filePath",
      "target_file",
      "TargetFile",
      "AbsolutePath",
      "TargetDirectory",
      "SearchPath",
      "notebook_path",
    ].flatMap((key) => (input[key] !== undefined ? [string(input[key])] : [])),
    ...array(input.edits).flatMap((edit) => operationPaths({}, object(edit))),
    ...[
      ...string(input.patch ?? input.patchText).matchAll(
        /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm,
      ),
    ].map((match) => match[1] ?? ""),
  ];
}

/** Deliberately narrow grammar. Compound shells, interpreters and unknown commands require review. */
export function routineCommand(command: string, cwd: string): boolean {
  // Native shell wrappers may contain one literal routine command, never shell programs.
  const shell = command
    .trim()
    .match(/^(?:"([^"]+)"|([^\s"']+))\s+(?:-NoProfile\s+)?-(lc|c|Command)\s+(["'])([^\r\n]*)\4$/i);
  if (shell) {
    const executable = shell[1] ?? shell[2] ?? "";
    const basename = executable.split(/[\\/]/).at(-1) ?? "";
    const inner = shell[5] ?? "";
    if (
      /^[\w .:/\\-]+$/.test(executable) &&
      /^(bash|sh|zsh|pwsh|powershell)(\.exe)?$/i.test(basename) &&
      !/["']/.test(inner)
    )
      return routineCommand(inner, cwd);
    return false;
  }
  if (!command.trim() || /[\r\n;&|<>`$(){}[\]*?!\\]/.test(command)) return false;
  const words = command.trim().split(/\s+/);
  if (words.some((word) => /["']/.test(word))) return false;
  const executable = words[0]?.toLowerCase();
  if (["npm", "pnpm", "yarn", "bun"].includes(executable ?? "")) {
    const task = words[1] === "run" ? words[2] : words[1];
    // No extra arguments that could enable script execution or change the project directory.
    return (
      ["test", "build", "lint", "typecheck", "check"].includes(task ?? "") &&
      words.length === (words[1] === "run" ? 3 : 2)
    );
  }
  if (executable === "git") {
    return (
      ["status", "diff", "log", "show"].includes(words[1] ?? "") &&
      words
        .slice(2)
        .every((word) =>
          [
            "--short",
            "--stat",
            "--name-only",
            "--oneline",
            "--cached",
            "--staged",
            "--no-ext-diff",
            "--no-textconv",
          ].includes(word),
        )
    );
  }
  if (["pwd", "whoami"].includes(executable ?? "")) return words.length === 1;
  if (["ls", "cat", "head", "tail", "wc"].includes(executable ?? ""))
    return words
      .slice(1)
      .every((word) => (word.startsWith("-") ? /^-[alhn]+$/.test(word) : ordinaryPath(word, cwd)));
  if (executable === "rg" && words[1] === "--files")
    return words.slice(2).every((word) => !word.startsWith("-") && ordinaryPath(word, cwd));
  return false;
}

/** Shared fallback for callbacks that native modes do not settle themselves. */
export function permissionDecision(
  mode: string,
  operation: PermissionOperation,
  cwd: string,
): "allow" | "ask" {
  if (!isPermissionMode(mode)) return "ask";
  if (mode === "full-access") return "allow";
  const input = object(operation.input);
  const name = (operation.name ?? "").toLowerCase();
  if (
    ["delete", "move"].includes(operation.kind ?? "") ||
    /^\*\*\* (Delete File|Move to):/m.test(string(input.patch ?? input.patchText))
  )
    return "ask";
  const paths = operationPaths(operation, input);
  if (
    paths.length > 256 ||
    [input.cwd, input.workdir].some(
      (value) => value !== undefined && !ordinaryPath(string(value), cwd),
    )
  )
    return "ask";
  if (paths.some((value) => !ordinaryPath(value, cwd))) return "ask";
  const command = string(input.command) || string(input.CommandLine) || string(input.command_line);
  // A command always takes precedence over an ACP kind or a friendly tool name.
  if (command) return mode === "auto-edit" && routineCommand(command, cwd) ? "allow" : "ask";
  if (bookkeeping.has(name)) return "allow";
  if (reads.has(name) || ["read", "search"].includes(operation.kind ?? "")) return "allow";
  if (mode === "auto-edit" && (edits.has(name) || operation.kind === "edit") && paths.length > 0)
    return "allow";
  return "ask";
}

export function acpPermissionOperation(tool: JsonObject): PermissionOperation {
  return {
    name: string(tool.name),
    kind: array(tool.content).some(
      (item) =>
        object(item).type === "diff" &&
        object(item).newText === "" &&
        Boolean(object(item).oldText),
    )
      ? "delete"
      : string(tool.kind),
    // Titles are presentation strings, never trusted tool identities.
    input: tool.rawInput,
    paths: [
      ...array(tool.locations).map((location) => string(object(location).path)),
      ...(tool.locations != null && !Array.isArray(tool.locations) ? [""] : []),
      ...array(tool.content)
        .filter((item) => object(item).type === "diff")
        .map((item) => string(object(item).path)),
    ],
  };
}

/** ACP option IDs are opaque. Only the protocol's kind grants permission. */
export function acpAutomaticChoice(
  mode: string,
  tool: JsonObject,
  options: JsonObject[],
  cwd: string,
): string | undefined {
  if (permissionDecision(mode, acpPermissionOperation(tool), cwd) !== "allow") return undefined;
  const option =
    options.find((item) => item.kind === "allow_once") ??
    options.find((item) => item.kind === "allow_always");
  // No affirmative option means cancel, never select the first (possibly rejecting) option.
  return option ? string(option.optionId) : "";
}
