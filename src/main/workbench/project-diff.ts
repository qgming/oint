import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type {
  ProjectDiff,
  ProjectDiffFile,
  ProjectDiffStatus,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { projectRoot, readProjectFile, validateProjectRelative } from "./project-files";

const execute = promisify(execFile);
const maxFiles = 500;
const maxPatchChars = 200_000;

async function git(root: string, args: string[]) {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: "utf8",
    });
    return { ok: true as const, stdout };
  } catch {
    return { ok: false as const };
  }
}

function normalize(prefix: string, value: string) {
  const candidate = value.replaceAll("\\", "/");
  if (!prefix) return candidate;
  if (candidate === prefix) return "";
  return candidate.startsWith(`${prefix}/`) ? candidate.slice(prefix.length + 1) : undefined;
}

function statusOf(code: string): ProjectDiffStatus {
  if (code === "??") return "untracked";
  if (code === "AA" || code === "DD" || code.includes("U")) return "conflicted";
  if (code.includes("R") || code.includes("C")) return "renamed";
  if (code.includes("D")) return "deleted";
  if (code.includes("A")) return "added";
  return "modified";
}

function parseStatus(output: string) {
  const entries: { path: string; oldPath?: string; status: ProjectDiffStatus }[] = [];
  const tokens = output.split("\0");
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token || token.length < 4) continue;
    const code = token.slice(0, 2);
    const file = token.slice(3);
    const renamed = code.includes("R") || code.includes("C");
    entries.push({
      path: file,
      oldPath: renamed ? tokens[++index] : undefined,
      status: statusOf(code),
    });
  }
  return entries;
}

type Numstat = { added: number; removed: number; binary: boolean };

/** Split file text into lines without counting the newline that ends the file. */
function contentLines(content: string) {
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function parseNumstat(output: string) {
  const stats = new Map<string, Numstat>();
  const tokens = output.split("\0");
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    const first = token.indexOf("\t");
    const second = token.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const added = token.slice(0, first);
    const removed = token.slice(first + 1, second);
    let file = token.slice(second + 1);
    // A rename is encoded as "added\tremoved\t\0old\0new\0".
    if (!file) {
      index += 2;
      file = tokens[index] ?? "";
    }
    if (!file) continue;
    stats.set(file, {
      added: added === "-" ? 0 : Number(added) || 0,
      removed: removed === "-" ? 0 : Number(removed) || 0,
      binary: added === "-",
    });
  }
  return stats;
}

function mergeNumstat(target: Map<string, Numstat>, source: Map<string, Numstat>) {
  for (const [file, value] of source) {
    const current = target.get(file);
    target.set(
      file,
      current
        ? {
            added: current.added + value.added,
            removed: current.removed + value.removed,
            binary: current.binary || value.binary,
          }
        : value,
    );
  }
}

async function trackedNumstat(root: string) {
  const hasHead = await git(root, ["rev-parse", "--verify", "HEAD"]);
  if (hasHead.ok) {
    const result = await git(root, [
      "diff",
      "--numstat",
      "-z",
      "--relative",
      "--no-ext-diff",
      "HEAD",
    ]);
    return result.ok ? parseNumstat(result.stdout) : new Map<string, Numstat>();
  }
  // Unborn branch: staged and unstaged changes have no HEAD to compare against.
  const stats = new Map<string, Numstat>();
  for (const args of [
    ["diff", "--numstat", "-z", "--relative", "--no-ext-diff", "--cached"],
    ["diff", "--numstat", "-z", "--relative", "--no-ext-diff"],
  ]) {
    const result = await git(root, args);
    if (result.ok) mergeNumstat(stats, parseNumstat(result.stdout));
  }
  return stats;
}

export async function projectDiff(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { git: false, files: [], added: 0, removed: 0, truncated: false };
  const status = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (!status.ok) return { git: false, files: [], added: 0, removed: 0, truncated: false };
  const relativeRoot = path.relative(top.stdout.trim(), root).replaceAll("\\", "/");
  const stats = await trackedNumstat(root);
  const files: ProjectDiffFile[] = [];
  let truncated = false;
  // Reading untracked files to count their lines has real I/O cost; bound it.
  let untrackedBudget = 64;
  for (const entry of parseStatus(status.stdout)) {
    const file = normalize(relativeRoot, entry.path);
    if (file === undefined || !file) continue;
    const oldPath =
      entry.oldPath === undefined ? undefined : normalize(relativeRoot, entry.oldPath);
    let stat = stats.get(file);
    if (entry.status === "untracked") {
      if (untrackedBudget <= 0) {
        truncated = true;
        stat = { added: 0, removed: 0, binary: false };
      } else {
        untrackedBudget -= 1;
        const preview = await readProjectFile(snapshot, projectId, file);
        if (preview.kind === "text" && preview.content !== undefined) {
          stat = { added: contentLines(preview.content).length, removed: 0, binary: false };
        } else if (preview.kind === "too-large") {
          truncated = true;
          stat = { added: 0, removed: 0, binary: false };
        } else {
          stat = {
            added: 0,
            removed: 0,
            binary: preview.kind === "binary" || preview.kind === "image",
          };
        }
      }
    }
    files.push({
      path: file,
      ...(oldPath ? { oldPath } : {}),
      status: entry.status,
      added: stat?.added ?? 0,
      removed: stat?.removed ?? 0,
      binary: stat?.binary ?? false,
    });
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
  }
  files.sort(
    (a, b) =>
      Number(a.path.startsWith(".git")) - Number(b.path.startsWith(".git")) ||
      a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }),
  );
  return {
    git: true,
    files,
    added: files.reduce((total, file) => total + file.added, 0),
    removed: files.reduce((total, file) => total + file.removed, 0),
    truncated,
  };
}

export async function projectDiffPatch(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  relative: string,
  oldPath?: string,
  status?: ProjectDiffStatus,
) {
  validateProjectRelative(relative);
  if (oldPath) validateProjectRelative(oldPath);
  if (status === "untracked") {
    const preview = await readProjectFile(snapshot, projectId, relative);
    if (preview.kind !== "text" || preview.content === undefined) return "";
    return contentLines(preview.content)
      .map((line) => `+${line}`)
      .join("\n")
      .slice(0, maxPatchChars);
  }
  const root = await projectRoot(snapshot, projectId);
  const paths = ["--", relative, ...(oldPath ? [oldPath] : [])];
  const hasHead = await git(root, ["rev-parse", "--verify", "HEAD"]);
  if (hasHead.ok) {
    const result = await git(root, [
      "diff",
      "HEAD",
      "--no-color",
      "--no-ext-diff",
      "--relative",
      ...paths,
    ]);
    if (result.ok) return result.stdout.slice(0, maxPatchChars);
  } else {
    // An unborn branch has no HEAD; show the staged and unstaged parts separately.
    const parts: string[] = [];
    for (const extra of [["--cached"], []]) {
      const result = await git(root, [
        "diff",
        ...extra,
        "--no-color",
        "--no-ext-diff",
        "--relative",
        ...paths,
      ]);
      if (result.ok && result.stdout) parts.push(result.stdout);
    }
    if (parts.length) return parts.join("\n").slice(0, maxPatchChars);
  }
  throw new Error("无法读取差异。 / Could not read this diff.");
}
