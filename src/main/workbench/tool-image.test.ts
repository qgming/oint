import {
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchSnapshot } from "@/shared/workbench";
import { toolImagePreview } from "./tool-image";

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    const target = path.resolve(directory);
    if (
      path.dirname(target) !== path.resolve(os.tmpdir()) ||
      !path.basename(target).startsWith("oint-tool-image-")
    )
      throw new Error("Unexpected cleanup target");
    await rm(target, { recursive: true, force: true });
  }
});

async function fixture(target = "picture.png", name = "imageView") {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-tool-image-"));
  directories.push(directory);
  const project = path.join(directory, "project");
  const dataDir = path.join(directory, "state");
  await mkdir(project);
  await mkdir(path.join(dataDir, "attachments"), { recursive: true });
  const bytes = await readFile(path.resolve("public/oint-logo.png"));
  await writeFile(path.join(project, "picture.png"), bytes);
  const snapshot = {
    projects: [{ id: "project", path: project }],
    sessions: [
      {
        id: "session",
        projectId: "project",
        messages: [{ tools: [{ id: "tool", name, input: JSON.stringify({ path: target }) }] }],
      },
    ],
  } as unknown as WorkbenchSnapshot;
  return { directory, project, dataDir, bytes, snapshot };
}

describe("recorded tool image preview", () => {
  it("previews only the recorded image tool's project or imported image", async () => {
    const test = await fixture();
    expect(await toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).toBe(
      `data:image/png;base64,${test.bytes.toString("base64")}`,
    );
    const imported = path.join(test.dataDir, "attachments", "generated.png");
    await writeFile(imported, test.bytes);
    test.snapshot.sessions[0]!.messages[0]!.tools![0]!.name = "imageGeneration";
    test.snapshot.sessions[0]!.messages[0]!.tools![0]!.input = JSON.stringify({ path: imported });
    expect(await toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).toContain(
      "data:image/png;base64,",
    );
    await expect(
      toolImagePreview(test.snapshot, test.dataDir, "other-session", "tool"),
    ).rejects.toThrow("record not found");
    await expect(
      toolImagePreview(test.snapshot, test.dataDir, "session", "other-tool"),
    ).rejects.toThrow("record not found");
    test.snapshot.sessions[0]!.messages[0]!.tools![0]!.name = "Write";
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "record not found",
    );
  });

  it.each([
    ["Read", "file_path"],
    ["read", "path"],
    ["read_file", "path"],
    ["view_image", "path"],
    ["functions.view_image", "path"],
  ])("previews recorded %s image input without accepting text reads", async (name, field) => {
    const test = await fixture("picture.png", name);
    const tool = test.snapshot.sessions[0]!.messages[0]!.tools![0]!;
    tool.input = JSON.stringify({ [field]: "picture.png" });
    expect(await toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).toBe(
      `data:image/png;base64,${test.bytes.toString("base64")}`,
    );
    tool.name = "Read";
    tool.input = '{"file_path":"notes.txt"}';
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "record not found",
    );
  });

  it("resolves child images inside its worktree and rejects the parent checkout", async () => {
    const test = await fixture();
    const worktree = path.join(test.directory, "worktree");
    await mkdir(worktree);
    const childBytes = Buffer.concat([test.bytes, Buffer.from("child-image")]);
    await writeFile(path.join(worktree, "picture.png"), childBytes);
    test.snapshot.sessions[0]!.cwd = worktree;
    expect(await toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).toBe(
      `data:image/png;base64,${childBytes.toString("base64")}`,
    );
    test.snapshot.sessions[0]!.messages[0]!.tools![0]!.input = JSON.stringify({
      path: path.join(test.project, "picture.png"),
    });
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "outside this project",
    );
  });

  it("rejects paths outside the session project, including directory link escapes", async () => {
    const test = await fixture("../outside.png");
    await writeFile(path.join(test.directory, "outside.png"), test.bytes);
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "outside this project",
    );
    const external = path.join(test.directory, "external");
    await mkdir(external);
    await writeFile(path.join(external, "picture.png"), test.bytes);
    await symlink(
      external,
      path.join(test.project, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    test.snapshot.sessions[0]!.messages[0]!.tools![0]!.input = JSON.stringify({
      path: "linked/picture.png",
    });
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "outside this project",
    );
  });

  it("rejects invalid image content and oversized files before previewing", async () => {
    const test = await fixture();
    await writeFile(path.join(test.project, "picture.png"), "this is not a PNG image");
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "Invalid image content",
    );
    const file = await open(path.join(test.project, "picture.png"), "w");
    try {
      await file.truncate(20 * 1024 * 1024 + 1);
    } finally {
      await file.close();
    }
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "20 MB",
    );
  });

  it("bounds reads when a CLI grows an image after the initial size check", async () => {
    const test = await fixture();
    const probe = await open(path.join(test.project, "picture.png"), "r");
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const read = prototype.read;
    const reads: number[] = [];
    let grown = false;
    vi.spyOn(prototype, "read").mockImplementation(async function (
      this: FileHandle,
      ...args: unknown[]
    ) {
      const buffer = args[0] as Buffer;
      reads.push(buffer.length);
      if (!grown) {
        grown = true;
        const writer = await open(path.join(test.project, "picture.png"), "r+");
        try {
          await writer.truncate(40 * 1024 * 1024);
        } finally {
          await writer.close();
        }
      }
      return Reflect.apply(read, this, args);
    });
    await expect(toolImagePreview(test.snapshot, test.dataDir, "session", "tool")).rejects.toThrow(
      "20 MB",
    );
    expect(reads.reduce((total, length) => total + length, 0)).toBe(20 * 1024 * 1024 + 1);
    expect(Math.max(...reads)).toBeLessThanOrEqual(64 * 1024);
  });
});
