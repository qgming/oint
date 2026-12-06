import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkbenchSnapshot } from "@/shared/workbench";
import { projectDiff, projectDiffPatch } from "./project-diff";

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

describe("project diff", () => {
  it("reports non-Git folders as unsupported", async () => {
    const { snapshot } = await fixture();
    await expect(projectDiff(snapshot, "project")).resolves.toEqual({
      git: false,
      files: [],
      added: 0,
      removed: 0,
      truncated: false,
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
    expect(await projectDiffPatch(snapshot, "project", "first.txt", undefined, "added")).toContain(
      "+one",
    );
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
