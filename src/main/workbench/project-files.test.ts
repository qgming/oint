import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkbenchSnapshot } from "@/shared/workbench";
import { listProjectFiles, readProjectFile } from "./project-files";

const directories: string[] = [];
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-files-test-"));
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
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-files-test-")
    )
      throw new Error("Invalid test cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("project file browsing", () => {
  it("lists one directory at a time, keeps folders first and reads actual UTF-8/UTF-16 contents", async () => {
    const { snapshot, project } = await fixture();
    await mkdir(path.join(project, "src"));
    await writeFile(path.join(project, "README.md"), "# 你好\n");
    await writeFile(path.join(project, "src", "note.txt"), Buffer.from("\ufeff你好", "utf16le"));
    expect(await listProjectFiles(snapshot, "project")).toEqual({
      entries: [
        { name: "src", path: "src", kind: "directory" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      truncated: false,
    });
    expect((await listProjectFiles(snapshot, "project", "src")).entries[0]?.path).toBe(
      "src/note.txt",
    );
    expect(await readProjectFile(snapshot, "project", "README.md")).toMatchObject({
      kind: "text",
      content: "# 你好\n",
    });
    expect(await readProjectFile(snapshot, "project", "src/note.txt")).toMatchObject({
      kind: "text",
      content: "你好",
    });
  });
  it("rejects traversal, absolute paths, alternate streams, unknown projects and junction escapes", async () => {
    const { snapshot, project, directory } = await fixture();
    const outside = path.join(directory, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "private.txt"), "outside");
    await symlink(outside, path.join(project, "escape"), "junction");
    for (const relative of [
      "../outside/private.txt",
      "..\\outside\\private.txt",
      outside,
      "C:\\private",
      "\\\\server\\share",
      "file.txt:secret",
      "escape/private.txt",
    ]) {
      await expect(readProjectFile(snapshot, "project", relative)).rejects.toThrow();
    }
    await expect(listProjectFiles(snapshot, "project", "escape")).rejects.toThrow("outside");
    await expect(listProjectFiles(snapshot, "missing")).rejects.toThrow("not found");
    await expect(readProjectFile(snapshot, "project", "")).rejects.toThrow();
  });
  it("bounds previews, classifies binary files and returns images as data rather than executable URLs", async () => {
    const { snapshot, project } = await fixture();
    await writeFile(path.join(project, "binary.bin"), Buffer.from([0, 1, 2, 255]));
    await writeFile(path.join(project, "large.txt"), Buffer.alloc(512 * 1024 + 1, "a"));
    await writeFile(path.join(project, "image.png"), Buffer.from([137, 80, 78, 71]));
    await writeFile(path.join(project, "page.html"), "<script>alert(1)</script>");
    expect((await readProjectFile(snapshot, "project", "binary.bin")).kind).toBe("binary");
    expect((await readProjectFile(snapshot, "project", "large.txt")).kind).toBe("too-large");
    expect(await readProjectFile(snapshot, "project", "image.png")).toMatchObject({
      kind: "image",
      content: "data:image/png;base64,iVBORw==",
    });
    expect(await readProjectFile(snapshot, "project", "page.html")).toMatchObject({
      kind: "text",
      content: "<script>alert(1)</script>",
    });
  });
});
