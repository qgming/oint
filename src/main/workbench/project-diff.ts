import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type {
  GitBranch,
  GitBranches,
  GitRefKind,
  ProjectDiff,
  ProjectDiffFile,
  ProjectDiffStatus,
  ProjectGitState,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { projectRoot, readProjectFile, validateProjectRelative } from "./project-files";

const execute = promisify(execFile);
const maxFiles = 500;
const maxPatchChars = 200_000;

const emptyGitState: ProjectGitState = {
  branch: null,
  head: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  staged: 0,
  changed: 0,
};

async function git(root: string, args: string[], timeout = 30_000) {
  try {
    // All file arguments come from directory/status entries, never pathspec patterns.
    const { stdout } = await execute("git", ["--literal-pathspecs", "-C", root, ...args], {
      windowsHide: true,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      encoding: "utf8",
    });
    return { ok: true as const, stdout };
  } catch (error) {
    const stderr =
      typeof error === "object" && error !== null && "stderr" in error
        ? String((error as { stderr?: unknown }).stderr ?? "").trim()
        : "";
    return { ok: false as const, stdout: "", stderr };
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

/** Parse `git status --porcelain=v1 -z -b`: one branch header, then file entries. */
function parseStatus(output: string) {
  const entries: {
    path: string;
    oldPath?: string;
    status: ProjectDiffStatus;
    index: string;
    worktree: string;
  }[] = [];
  let header: string | null = null;
  const tokens = output.split("\0");
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith("## ")) {
      header = token;
      continue;
    }
    if (token.length < 4) continue;
    const code = token.slice(0, 2);
    const file = token.slice(3);
    const renamed = code.includes("R") || code.includes("C");
    entries.push({
      path: file,
      oldPath: renamed ? tokens[++index] : undefined,
      status: statusOf(code),
      index: code.slice(0, 1),
      worktree: code.slice(1, 2),
    });
  }
  return { entries, header };
}

/** Read branch, upstream and divergence from the porcelain branch header. */
function parseHead(header: string | null) {
  const value = header?.replace(/^## /, "") ?? "";
  const unborn = /^No commits yet on (.+)$/.exec(value);
  if (unborn)
    return {
      branch: (unborn[1] ?? "").trim(),
      upstream: null,
      ahead: 0,
      behind: 0,
      detached: false,
    };
  if (!value || value === "HEAD (no branch)")
    return { branch: null, upstream: null, ahead: 0, behind: 0, detached: true };
  const marker = value.indexOf("...");
  const local = (marker < 0 ? value : value.slice(0, marker)).trim();
  const tracking = marker < 0 ? "" : value.slice(marker + 3);
  const upstream = tracking.replace(/\s*\[.*\]$/, "").trim() || null;
  const ahead = Number(/ahead (\d+)/.exec(tracking)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(tracking)?.[1] ?? 0);
  return {
    branch: local || null,
    upstream,
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
    detached: false,
  };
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

async function diffNumstat(root: string, extra: string[]) {
  const result = await git(root, [
    "diff",
    "--numstat",
    "-z",
    "--relative",
    "--no-ext-diff",
    ...extra,
  ]);
  return result.ok ? parseNumstat(result.stdout) : new Map<string, Numstat>();
}

export async function projectDiff(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if (!top.ok)
    return {
      git: false,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: emptyGitState,
    };
  const status = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "-b",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (!status.ok)
    return {
      git: false,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: emptyGitState,
    };
  const { entries, header } = parseStatus(status.stdout);
  const head = parseHead(header);
  const detachedHead = head.detached
    ? await git(root, ["rev-parse", "--short", "HEAD"])
    : undefined;
  const relativeRoot = path.relative(top.stdout.trim(), root).replaceAll("\\", "/");
  const [stats, stagedStats, worktreeStats] = await Promise.all([
    trackedNumstat(root),
    diffNumstat(root, ["--cached"]),
    diffNumstat(root, []),
  ]);
  const files: ProjectDiffFile[] = [];
  let truncated = false;
  let stagedCount = 0;
  let changedCount = 0;
  // Reading untracked files to count their lines has real I/O cost; bound it.
  let untrackedBudget = 64;
  for (const entry of entries) {
    const file = normalize(relativeRoot, entry.path);
    if (file === undefined || !file) continue;
    const oldPath =
      entry.oldPath === undefined ? undefined : normalize(relativeRoot, entry.oldPath);
    const stagedSide = entry.index !== " " && entry.index !== "?";
    const worktreeSide = entry.worktree !== " ";
    let stat = stats.get(file);
    let worktreeStat: Numstat | undefined;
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
      worktreeStat = stat;
    } else {
      worktreeStat = worktreeSide ? worktreeStats.get(file) : undefined;
    }
    const stagedStat = stagedSide ? stagedStats.get(file) : undefined;
    files.push({
      path: file,
      ...(oldPath ? { oldPath } : {}),
      status: entry.status,
      added: stat?.added ?? 0,
      removed: stat?.removed ?? 0,
      binary: stat?.binary ?? false,
      index: entry.index,
      worktree: entry.worktree,
      stagedAdded: stagedStat?.added ?? 0,
      stagedRemoved: stagedStat?.removed ?? 0,
      worktreeAdded: worktreeStat?.added ?? 0,
      worktreeRemoved: worktreeStat?.removed ?? 0,
    });
    if (stagedSide) stagedCount += 1;
    if (worktreeSide) changedCount += 1;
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
    gitState: {
      branch: head.detached ? null : head.branch,
      head: head.detached && detachedHead?.ok ? detachedHead.stdout.trim() || null : null,
      upstream: head.detached ? null : head.upstream,
      ahead: head.detached ? 0 : head.ahead,
      behind: head.detached ? 0 : head.behind,
      staged: stagedCount,
      changed: changedCount,
    },
  };
}

export async function projectDiffPatch(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  relative: string,
  oldPath?: string,
  status?: ProjectDiffStatus,
  staged?: boolean,
) {
  validateProjectRelative(relative);
  if (oldPath) validateProjectRelative(oldPath);
  // An unstaged untracked file has no index entry to diff against.
  if (status === "untracked" && !staged) {
    const preview = await readProjectFile(snapshot, projectId, relative);
    if (preview.kind !== "text" || preview.content === undefined) return "";
    return contentLines(preview.content)
      .map((line) => `+${line}`)
      .join("\n")
      .slice(0, maxPatchChars);
  }
  const root = await projectRoot(snapshot, projectId);
  const paths = ["--", relative, ...(oldPath ? [oldPath] : [])];
  // The Git surface asks for one side explicitly: index (staged) or worktree.
  // Undefined keeps the combined HEAD view used by the change surface.
  if (staged !== undefined) {
    const result = await git(root, [
      "diff",
      ...(staged ? ["--cached"] : []),
      "--no-color",
      "--no-ext-diff",
      "--relative",
      ...paths,
    ]);
    if (result.ok) return result.stdout.slice(0, maxPatchChars);
    throw new Error("无法读取差异。 / Could not read this diff.");
  }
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

function validatedPaths(paths: string[]) {
  if (paths.length === 0 || paths.length > 1_000)
    throw new Error("无效的路径列表。 / Invalid path list.");
  for (const item of paths) validateProjectRelative(item);
  return [...new Set(paths)];
}

export async function gitStage(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  paths: string[],
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const result = await git(root, ["add", "-A", "--", ...validatedPaths(paths)]);
  if (!result.ok) throw new Error(result.stderr || "无法暂存更改。 / Could not stage changes.");
  return projectDiff(snapshot, projectId);
}

export async function gitUnstage(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  paths: string[],
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const validated = validatedPaths(paths);
  const hasHead = await git(root, ["rev-parse", "--verify", "HEAD"]);
  // Unborn branches cannot restore from HEAD; drop the index entries instead.
  const args = hasHead.ok ? ["restore", "--staged", "--"] : ["rm", "--cached", "-r", "--"];
  const result = await git(root, [...args, ...validated]);
  if (!result.ok) throw new Error(result.stderr || "无法取消暂存。 / Could not unstage changes.");
  return projectDiff(snapshot, projectId);
}

export async function gitCommit(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  message: string,
  amend = false,
): Promise<ProjectDiff> {
  const trimmed = message.trim();
  if (!trimmed) throw new Error("请输入提交信息。 / Enter a commit message.");
  if (trimmed.length > 10_000) throw new Error("提交信息过长。 / Commit message is too long.");
  const root = await projectRoot(snapshot, projectId);
  const result = await git(root, ["commit", ...(amend ? ["--amend"] : []), "-m", trimmed]);
  if (!result.ok) throw new Error(result.stderr || "无法提交。 / Could not commit.");
  return projectDiff(snapshot, projectId);
}

export async function gitBranches(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<GitBranches> {
  const root = await projectRoot(snapshot, projectId);
  const result = await git(root, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(refname:short)%00%(upstream:short)%00%(committerdate:unix)%00%(HEAD)%00%(symref)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  if (!result.ok) return { local: [], remote: [], tags: [] };
  const local: GitBranch[] = [];
  const remote: GitBranch[] = [];
  const tags: GitBranch[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const [refname, short, upstream, date, head, symref] = line.split("\0");
    if (!refname || !short) continue;
    if (refname.startsWith("refs/remotes/") && symref) continue;
    const updatedAt = Number(date) * 1000 || undefined;
    const entry: GitBranch = {
      name: short,
      ...(updatedAt ? { updatedAt } : {}),
      ...(upstream ? { upstream } : {}),
    };
    if (refname.startsWith("refs/heads/")) {
      local.push({ ...entry, ...(head === "*" ? { current: true } : {}) });
    } else if (refname.startsWith("refs/remotes/")) {
      remote.push(entry);
    } else if (refname.startsWith("refs/tags/")) {
      tags.push(entry);
    }
  }
  local.sort(
    (a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
  return { local, remote, tags };
}

function validatedRef(name: string) {
  if (!name || name.startsWith("-") || /[\0\n\r]/.test(name))
    throw new Error("无效的分支名称。 / Invalid branch name.");
  return name;
}

export async function gitCheckout(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  name: string,
  kind: GitRefKind,
): Promise<ProjectDiff> {
  validatedRef(name);
  const root = await projectRoot(snapshot, projectId);
  let args: string[];
  let track: string | null = null;
  if (kind === "remote") {
    const separator = name.indexOf("/");
    if (separator <= 0) throw new Error("无效的远程分支。 / Invalid remote branch.");
    const localName = name.slice(separator + 1);
    const exists = await git(root, ["rev-parse", "--verify", `refs/heads/${localName}`]);
    if (exists.ok) args = ["switch", localName];
    else {
      args = ["switch", "--create", localName, name];
      track = name;
    }
  } else if (kind === "tag") {
    args = ["switch", "--detach", name];
  } else {
    args = ["switch", name];
  }
  const result = await git(root, args);
  if (!result.ok) throw new Error(result.stderr || "无法切换分支。 / Could not switch branches.");
  // Best effort: a bare remote ref without remote config cannot carry tracking.
  if (track) await git(root, ["branch", `--set-upstream-to=${track}`]);
  return projectDiff(snapshot, projectId);
}

export async function gitCreateBranch(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  name: string,
): Promise<ProjectDiff> {
  validatedRef(name);
  const root = await projectRoot(snapshot, projectId);
  const valid = await git(root, ["check-ref-format", "--branch", name]);
  if (!valid.ok) throw new Error("分支名称无效。 / Invalid branch name.");
  const result = await git(root, ["switch", "--create", name]);
  if (!result.ok) throw new Error(result.stderr || "无法新建分支。 / Could not create a branch.");
  return projectDiff(snapshot, projectId);
}

const networkTimeout = 120_000;

export async function gitPull(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const result = await git(root, ["pull", "--no-edit"], networkTimeout);
  if (!result.ok) throw new Error(result.stderr || "无法拉取。 / Could not pull.");
  return projectDiff(snapshot, projectId);
}

export async function gitPush(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const upstream = await git(root, ["rev-parse", "--abbrev-ref", "@{upstream}"]);
  let args = ["push"];
  if (!upstream.ok) {
    // First push of a local branch: publish it to origin and track it.
    const branch = await git(root, ["branch", "--show-current"]);
    const remotes = await git(root, ["remote"]);
    const name = branch.ok ? branch.stdout.trim() : "";
    if (name && remotes.ok && remotes.stdout.split("\n").includes("origin"))
      args = ["push", "--set-upstream", "origin", name];
  }
  const result = await git(root, args, networkTimeout);
  if (!result.ok) throw new Error(result.stderr || "无法推送。 / Could not push.");
  return projectDiff(snapshot, projectId);
}

export async function gitFetch(
  snapshot: WorkbenchSnapshot,
  projectId: string,
): Promise<ProjectDiff> {
  const root = await projectRoot(snapshot, projectId);
  const result = await git(root, ["fetch", "--all", "--prune"], networkTimeout);
  if (!result.ok) throw new Error(result.stderr || "无法获取。 / Could not fetch.");
  return projectDiff(snapshot, projectId);
}
