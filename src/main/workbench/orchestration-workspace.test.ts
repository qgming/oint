import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import type { WorkbenchSnapshot } from "@/shared/workbench";
import { createAgentWorktree } from "./orchestration-workspace";
import { listProjectFiles, readProjectFile } from "./project-files";

it("creates an isolated worktree from HEAD and browses the child's actual root", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-worktree-test-"));
  const target = path.resolve(directory);
  if (
    path.dirname(target) !== path.resolve(os.tmpdir()) ||
    !path.basename(target).startsWith("oint-worktree-test-")
  )
    throw new Error("Unexpected cleanup target");
  const project = path.join(directory, "project");
  const git = async (...args: string[]) =>
    promisify(execFile)("git", ["-C", project, ...args], { windowsHide: true });
  try {
    await mkdir(project);
    await git("init");
    await writeFile(path.join(project, "proof.txt"), "committed");
    await git("add", "proof.txt");
    await git(
      "-c",
      "user.name=Oint Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "fixture",
    );
    await writeFile(path.join(project, "proof.txt"), "parent dirty change");
    const child = await createAgentWorktree(project, path.join(directory, "state"), "child-id");
    expect(await readFile(path.join(child.cwd, "proof.txt"), "utf8")).toBe("committed");
    await writeFile(path.join(child.cwd, "proof.txt"), "child change");
    expect(await readFile(path.join(project, "proof.txt"), "utf8")).toBe("parent dirty change");
    const snapshot = {
      projects: [{ id: "project", path: project }],
      sessions: [{ id: "child", projectId: "project", cwd: child.cwd }],
    } as unknown as WorkbenchSnapshot;
    expect((await readProjectFile(snapshot, "child", "proof.txt")).content).toBe("child change");
    expect((await readProjectFile(snapshot, "project", "proof.txt")).content).toBe(
      "parent dirty change",
    );
    expect(
      (await listProjectFiles(snapshot, "child")).entries.some(
        (entry) => entry.name === "proof.txt",
      ),
    ).toBe(true);
    expect(child.workspace.baseCommit).toMatch(/^[a-f0-9]{40}$/);
    await expect(createAgentWorktree(project, directory, "../escape")).rejects.toThrow("无效");
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});
