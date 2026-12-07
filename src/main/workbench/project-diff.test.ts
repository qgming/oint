import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkbenchSnapshot } from "@/shared/workbench";
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitCreateBranch,
  gitStage,
  gitUnstage,
  projectDiff,
  projectDiffPatch,
} from "./project-diff";

const execute = promisify(execFile);
const directories: string[] = [];
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-diff-test-"));
  directories.push(directory);
  const project = path.join(directory, "project");
  await mkdir(project);
  return {
    directory,
    project,
    snapshot: {
      projects: [{ id: "project", path: project }],
      sessions: [],
    } as unknown as WorkbenchSnapshot,
  };
}
async function git(root: string, ...args: string[]) {
  return (await execute("git", ["-C", root, ...args], { windowsHide: true })).stdout;
}
async function repository(root: string) {
  await git(root, "init", "-q");
  await git(root, "config", "user.email", "test@example.com");
  await git(root, "config", "user.name", "Test");
}
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-diff-test-")
    )
      throw new Error("Invalid test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

// Each case shells out to Git several times; the full suite runs files concurrently.
describe("project diff", { timeout: 20_000 }, () => {
  it("reports non-Git folders as unsupported", async () => {
    const { snapshot } = await fixture();
    await expect(projectDiff(snapshot, "project")).resolves.toEqual({
      git: false,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
      gitState: {
        branch: null,
        head: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: 0,
        changed: 0,
      },
    });
  });

  it("counts modified, deleted, renamed and untracked files with their patches", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "keep.txt"), "one\ntwo\nthree\n");
    await writeFile(path.join(project, "gone.txt"), "old\n");
    await writeFile(path.join(project, "move.txt"), "moved\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");

    await writeFile(path.join(project, "keep.txt"), "one\ntwo changed\nthree\nfour\n");
    await rm(path.join(project, "gone.txt"));
    await git(project, "mv", "move.txt", "renamed.txt");
    await writeFile(path.join(project, "new.txt"), "fresh\nfile\n");

    const diff = await projectDiff(snapshot, "project");
    expect(diff.git).toBe(true);
    expect(diff.truncated).toBe(false);
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "gone.txt", status: "deleted", added: 0, removed: 1 }),
      expect.objectContaining({ path: "keep.txt", status: "modified", added: 2, removed: 1 }),
      expect.objectContaining({
        path: "new.txt",
        status: "untracked",
        added: 2,
        removed: 0,
      }),
      expect.objectContaining({ path: "renamed.txt", status: "renamed" }),
    ]);
    expect(diff.added).toBe(4);
    expect(diff.removed).toBe(2);

    expect(
      await projectDiffPatch(snapshot, "project", "keep.txt", undefined, "modified"),
    ).toContain("+four");
    expect(await projectDiffPatch(snapshot, "project", "new.txt", undefined, "untracked")).toBe(
      "+fresh\n+file",
    );
  });

  it("handles a repository without commits", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "first.txt"), "one\ntwo\n");
    await git(project, "add", "first.txt");

    const diff = await projectDiff(snapshot, "project");
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "first.txt", status: "added", added: 2, removed: 0 }),
    ]);
    expect(diff.gitState).toMatchObject({ staged: 1, changed: 0 });
    expect(await projectDiffPatch(snapshot, "project", "first.txt", undefined, "added")).toContain(
      "+one",
    );

    const unstaged = await gitUnstage(snapshot, "project", ["first.txt"]);
    expect(unstaged.files).toEqual([
      expect.objectContaining({ path: "first.txt", status: "untracked", added: 2 }),
    ]);
    expect(unstaged.gitState).toMatchObject({ staged: 0, changed: 1 });
  });

  it("reports the branch, upstream divergence and staged side statistics", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "file.txt"), "one\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");
    await git(project, "branch", "upstream");
    await git(project, "checkout", "-q", "-b", "feature");
    await git(project, "branch", "--set-upstream-to=upstream");
    await writeFile(path.join(project, "file.txt"), "one\ntwo\n");
    await git(project, "commit", "-qam", "ahead");
    await writeFile(path.join(project, "file.txt"), "one\ntwo\nthree\n");
    await git(project, "add", "file.txt");
    await writeFile(path.join(project, "file.txt"), "one\ntwo\nthree\nfour\n");

    const diff = await projectDiff(snapshot, "project");
    expect(diff.gitState).toMatchObject({
      branch: "feature",
      upstream: "upstream",
      ahead: 1,
      behind: 0,
      staged: 1,
      changed: 1,
    });
    expect(diff.files).toEqual([
      expect.objectContaining({
        path: "file.txt",
        index: "M",
        worktree: "M",
        stagedAdded: 1,
        stagedRemoved: 0,
        worktreeAdded: 1,
        worktreeRemoved: 0,
      }),
    ]);
    expect(
      await projectDiffPatch(snapshot, "project", "file.txt", undefined, "modified", true),
    ).toContain("+three");
    const unstaged = await projectDiffPatch(
      snapshot,
      "project",
      "file.txt",
      undefined,
      "modified",
      false,
    );
    expect(unstaged).toContain("+four");
    expect(unstaged).not.toContain("+three");

    await git(project, "checkout", "-q", "--detach", "HEAD");
    const detached = await projectDiff(snapshot, "project");
    expect(detached.gitState?.branch).toBeNull();
    expect(detached.gitState?.head).toMatch(/^[0-9a-f]{7,}$/);
  });

  it("stages, unstages and commits workspace changes", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "file.txt"), "one\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");
    await writeFile(path.join(project, "file.txt"), "one\ntwo\n");

    const staged = await gitStage(snapshot, "project", ["file.txt"]);
    expect(staged.files).toEqual([
      expect.objectContaining({ path: "file.txt", index: "M", worktree: " " }),
    ]);
    expect(staged.gitState).toMatchObject({ staged: 1, changed: 0 });

    const unstaged = await gitUnstage(snapshot, "project", ["file.txt"]);
    expect(unstaged.files).toEqual([
      expect.objectContaining({ path: "file.txt", index: " ", worktree: "M" }),
    ]);
    expect(unstaged.gitState).toMatchObject({ staged: 0, changed: 1 });

    await gitStage(snapshot, "project", ["file.txt"]);
    const committed = await gitCommit(snapshot, "project", "update file");
    expect(committed.files).toEqual([]);
    expect(committed.gitState).toMatchObject({ staged: 0, changed: 0 });
  });

  it("stages, unstages and previews bracketed filenames without matching other files", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "file[1].txt"), "literal before\n");
    await writeFile(path.join(project, "file1.txt"), "neighbour before\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");
    await writeFile(path.join(project, "file[1].txt"), "literal after\n");
    await writeFile(path.join(project, "file1.txt"), "neighbour after\n");

    const combined = await projectDiffPatch(snapshot, "project", "file[1].txt");
    expect(combined).toContain("+literal after");
    expect(combined).not.toContain("neighbour");
    const worktree = await projectDiffPatch(
      snapshot,
      "project",
      "file[1].txt",
      undefined,
      "modified",
      false,
    );
    expect(worktree).toContain("+literal after");
    expect(worktree).not.toContain("neighbour");

    await gitStage(snapshot, "project", ["file[1].txt"]);
    expect((await git(project, "diff", "--cached", "--name-only")).trim()).toBe("file[1].txt");
    await gitStage(snapshot, "project", ["file1.txt"]);
    const staged = await projectDiffPatch(
      snapshot,
      "project",
      "file[1].txt",
      undefined,
      "modified",
      true,
    );
    expect(staged).toContain("+literal after");
    expect(staged).not.toContain("neighbour");
    await gitUnstage(snapshot, "project", ["file[1].txt"]);
    expect((await git(project, "diff", "--cached", "--name-only")).trim()).toBe("file1.txt");
  });

  it("unstages only the literal bracketed filename before the initial commit", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "file[1].txt"), "literal\n");
    await writeFile(path.join(project, "file1.txt"), "neighbour\n");
    await gitStage(snapshot, "project", ["file[1].txt", "file1.txt"]);
    const patch = await projectDiffPatch(snapshot, "project", "file[1].txt");
    expect(patch).toContain("+literal");
    expect(patch).not.toContain("neighbour");
    await gitUnstage(snapshot, "project", ["file[1].txt"]);
    expect((await git(project, "diff", "--cached", "--name-only")).trim()).toBe("file1.txt");
  });

  it("lists, creates and switches branches", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await writeFile(path.join(project, "file.txt"), "one\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");
    const base = (await git(project, "branch", "--show-current")).trim();
    await git(project, "tag", "v1.0.0");
    await git(project, "update-ref", "refs/remotes/origin/main", "HEAD");

    const branches = await gitBranches(snapshot, "project");
    expect(branches.local).toContainEqual(expect.objectContaining({ name: base, current: true }));
    expect(branches.tags).toContainEqual(expect.objectContaining({ name: "v1.0.0" }));
    expect(branches.remote).toContainEqual(expect.objectContaining({ name: "origin/main" }));

    const created = await gitCreateBranch(snapshot, "project", "feature");
    expect(created.gitState?.branch).toBe("feature");
    const listed = await gitBranches(snapshot, "project");
    expect(listed.local).toContainEqual(
      expect.objectContaining({ name: "feature", current: true }),
    );

    const switched = await gitCheckout(snapshot, "project", base, "local");
    expect(switched.gitState?.branch).toBe(base);

    const fromRemote = await gitCheckout(snapshot, "project", "origin/main", "remote");
    expect(fromRemote.gitState?.branch).toBe("main");

    const detached = await gitCheckout(snapshot, "project", "v1.0.0", "tag");
    expect(detached.gitState?.branch).toBeNull();
    expect(detached.gitState?.head).toBeTruthy();
  });

  it("limits a nested project to its own folder and keeps project-relative paths", async () => {
    const { snapshot, project } = await fixture();
    await repository(project);
    await mkdir(path.join(project, "sub"));
    await writeFile(path.join(project, "outside.txt"), "outside\n");
    await writeFile(path.join(project, "sub", "inside.txt"), "inside\n");
    await git(project, "add", ".");
    await git(project, "commit", "-qm", "init");
    await writeFile(path.join(project, "outside.txt"), "outside changed\n");
    await writeFile(path.join(project, "sub", "inside.txt"), "inside changed\n");

    const nested = {
      ...snapshot,
      projects: [{ id: "project", path: path.join(project, "sub") }],
    } as WorkbenchSnapshot;
    const diff = await projectDiff(nested, "project");
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "inside.txt", status: "modified", added: 1, removed: 1 }),
    ]);
    expect(
      await projectDiffPatch(nested, "project", "inside.txt", undefined, "modified"),
    ).toContain("+inside changed");
  });
});
