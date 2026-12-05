import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Git owns creation. Paths are generated internally; existing worktrees are never removed. */
export async function createAgentWorktree(cwd: string, dataDir: string, id: string) {
  const git = async (...args: string[]) =>
    (
      await execute("git", ["-C", cwd, ...args], { windowsHide: true, timeout: 60_000 })
    ).stdout.trim();
  const baseCommit = await git("rev-parse", "--verify", "HEAD");
  const branch = `oint/agent-${id}`;
  const root = path.resolve(dataDir, "worktrees");
  const target = path.resolve(root, id);
  if (path.dirname(target) !== root) throw new Error("无效的 worktree 标识。");
  await mkdir(root, { recursive: true });
  await git("worktree", "add", "-b", branch, target, baseCommit);
  return { cwd: target, workspace: { mode: "worktree" as const, branch, baseCommit } };
}
