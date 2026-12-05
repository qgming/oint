import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchSnapshot, WorkspaceOpenerId } from "@/shared/workbench";
import { findExecutable } from "./discovery";
import { installedWorkspaceOpeners, openWorkspace, workspaceDirectory } from "./workspace-openers";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("./discovery", () => ({ findExecutable: vi.fn() }));
const directories: string[] = [];

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-openers-test-"));
  directories.push(directory);
  const project = path.join(directory, "project");
  const child = path.join(directory, "child & echo %VARIABLE% 中文");
  await mkdir(project);
  await mkdir(child);
  const snapshot = {
    projects: [{ id: "project", path: project }],
    sessions: [
      { id: "parent", projectId: "project" },
      { id: "child", projectId: "project", parentSessionId: "parent", cwd: child },
    ],
  } as unknown as WorkbenchSnapshot;
  return { directory, project, child, snapshot };
}

beforeEach(() => {
  vi.mocked(findExecutable).mockResolvedValue(null);
  spawn.mockReset();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-openers-test-")
    )
      throw new Error("Invalid opener test cleanup path");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("workspace opening", () => {
  it.skipIf(process.platform !== "win32")(
    "resolves VS Code and Winc bin launchers to their native installed executables",
    async () => {
      const { directory } = await fixture();
      for (const [name, executable] of [
        ["VS Code", "Code.exe"],
        ["Winc", "winc.exe"],
      ]) {
        const root = path.join(directory, name!);
        await mkdir(path.join(root, "bin"), { recursive: true });
        await writeFile(path.join(root, executable!), "fixture");
      }
      vi.mocked(findExecutable).mockImplementation(async (name) =>
        path.join(directory, name === "code" ? "VS Code" : "Winc", "bin", `${name}.cmd`),
      );
      expect(await installedWorkspaceOpeners()).toEqual([
        { id: "explorer", label: "File Explorer" },
        { id: "vscode", label: "VS Code", executable: path.join(directory, "VS Code", "Code.exe") },
        { id: "winc", label: "Winc", executable: path.join(directory, "Winc", "winc.exe") },
      ]);
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it.skipIf(process.platform !== "win32")(
    "detects standard user installs without PATH and omits an uninstalled editor",
    async () => {
      const { directory } = await fixture();
      vi.stubEnv("LOCALAPPDATA", directory);
      vi.stubEnv("ProgramFiles", directory);
      vi.stubEnv("ProgramFiles(x86)", directory);
      const root = path.join(directory, "Programs", "Winc");
      await mkdir(root, { recursive: true });
      await writeFile(path.join(root, "winc.exe"), "fixture");
      expect(await installedWorkspaceOpeners()).toEqual([
        { id: "explorer", label: "File Explorer" },
        { id: "winc", label: "Winc", executable: path.join(root, "winc.exe") },
      ]);
    },
  );

  it("opens a child workspace instead of the project root and reports explorer errors", async () => {
    const { project, child, snapshot } = await fixture();
    expect(await workspaceDirectory(snapshot, "parent")).toBe(project);
    const openPath = vi.fn(async () => "");
    await openWorkspace(snapshot, "child", "explorer", openPath);
    expect(openPath).toHaveBeenCalledExactlyOnceWith(child);
    expect(spawn).not.toHaveBeenCalled();
    openPath.mockResolvedValueOnce("The directory was removed");
    await expect(openWorkspace(snapshot, "child", "explorer", openPath)).rejects.toThrow(
      "The directory was removed",
    );
    await expect(workspaceDirectory(snapshot, "missing")).rejects.toThrow("workspace not found");
    await expect(
      openWorkspace(snapshot, "parent", "custom-command" as WorkspaceOpenerId, openPath),
    ).rejects.toThrow("Unsupported application");
  });

  it.each(["vscode", "winc"] as const)(
    "opens %s with literal workspace arguments without a shell and removes Electron's node override",
    async (id) => {
      const { directory, child, snapshot } = await fixture();
      const executable = path.join(directory, `${id}.exe`);
      vi.mocked(findExecutable).mockResolvedValue(executable);
      vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
      const process = Object.assign(new EventEmitter(), { unref: vi.fn() });
      spawn.mockImplementationOnce(() => {
        queueMicrotask(() => process.emit("spawn"));
        return process;
      });
      await openWorkspace(snapshot, "child", id, vi.fn());
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        executable,
        [id === "winc" ? "--launcher" : "--reuse-window", child],
        expect.objectContaining({
          cwd: child,
          windowsHide: true,
          detached: true,
          stdio: "ignore",
          shell: false,
        }),
      );
      expect(spawn.mock.calls[0]![2].env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
      expect(process.unref).toHaveBeenCalledOnce();
    },
  );

  it("reports a launch failure instead of marking a missing editor as opened", async () => {
    const { directory, snapshot } = await fixture();
    vi.mocked(findExecutable).mockResolvedValue(path.join(directory, "missing.exe"));
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => child.emit("error", new Error("ENOENT")));
      return child;
    });
    await expect(openWorkspace(snapshot, "parent", "winc", vi.fn())).rejects.toThrow("ENOENT");
    expect(child.unref).not.toHaveBeenCalled();
  });
});
