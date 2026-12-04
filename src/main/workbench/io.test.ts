import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { findExecutable } from "./discovery";
import { importAttachments, projectChanges } from "./io";

const execute = promisify(execFile);
const directories: string[] = [];

async function fixture(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-io-test-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-io-test-")
    ) {
      throw new Error("Unexpected test cleanup target");
    }
    await rm(resolved, { recursive: true, force: true });
  }
});

async function repository(): Promise<{
  directory: string;
  git: (...args: string[]) => Promise<void>;
}> {
  const directory = await fixture();
  const executable = await findExecutable("git");
  if (!executable) throw new Error("Git is required for the workbench I/O regression tests");
  const git = async (...args: string[]) => {
    await execute(executable, ["-c", "core.autocrlf=false", "-c", "core.hooksPath=", ...args], {
      cwd: directory,
      windowsHide: true,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  };
  await git("init", "--quiet");
  await git("config", "user.name", "Oint test");
  await git("config", "user.email", "oint-test@example.invalid");
  await git("config", "commit.gpgSign", "false");
  return { directory, git };
}

describe("attachment imports", () => {
  it("copies attachments to app storage and retains independent names, MIME types and bytes", async () => {
    const directory = await fixture();
    const sourceDirectory = path.join(directory, "source files");
    const dataDirectory = path.join(directory, "app state");
    await mkdir(sourceDirectory);
    const text = path.join(sourceDirectory, "notes.txt");
    const image = path.join(sourceDirectory, "screen.PNG");
    const textBytes = Buffer.from("你好\nattachment proof\n", "utf8");
    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]);
    await writeFile(text, textBytes);
    await writeFile(image, imageBytes);
    const imported = await importAttachments(dataDirectory, [text, image]);
    expect(
      imported.map((item) => ({ name: item.name, mimeType: item.mimeType, size: item.size })),
    ).toEqual([
      { name: "notes.txt", mimeType: "text/plain", size: textBytes.length },
      { name: "screen.PNG", mimeType: "image/png", size: imageBytes.length },
    ]);
    expect(new Set(imported.map((item) => item.id)).size).toBe(2);
    for (const item of imported)
      expect(path.dirname(item.path)).toBe(path.join(dataDirectory, "attachments"));
    expect(await readFile(imported[0]!.path)).toEqual(textBytes);
    expect(await readFile(imported[1]!.path)).toEqual(imageBytes);
    await writeFile(text, "source changed", "utf8");
    expect(await readFile(imported[0]!.path)).toEqual(textBytes);
  });

  it("rejects directories and relative paths without creating attachment copies", async () => {
    const directory = await fixture();
    const dataDirectory = path.join(directory, "state");
    const sourceDirectory = path.join(directory, "source");
    await mkdir(sourceDirectory);
    await expect(importAttachments(dataDirectory, [sourceDirectory])).rejects.toThrow("请选择文件");
    await expect(importAttachments(dataDirectory, ["relative.txt"])).rejects.toThrow("绝对路径");
    expect(await readdir(path.join(dataDirectory, "attachments"))).toEqual([]);
  });

  it("rejects files over 20 MiB before copying their contents", async () => {
    const directory = await fixture();
    const oversized = path.join(directory, "large.bin");
    const file = await open(oversized, "w");
    try {
      await file.truncate(20 * 1024 * 1024 + 1);
    } finally {
      await file.close();
    }
    const dataDirectory = path.join(directory, "state");
    await expect(importAttachments(dataDirectory, [oversized])).rejects.toThrow("超过 20 MB");
    expect(await readdir(path.join(dataDirectory, "attachments"))).toEqual([]);
  });
});

describe("Git change summaries", () => {
  it("retains unstaged leading status spaces and names containing spaces, unicode and renamed paths", async () => {
    const { directory, git } = await repository();
    await writeFile(path.join(directory, " leading.txt"), "before\n", "utf8");
    await writeFile(path.join(directory, "old name.txt"), "unchanged rename content\n", "utf8");
    await git("add", "--", ".");
    await git("commit", "--quiet", "-m", "fixture");
    await writeFile(path.join(directory, " leading.txt"), "after\n", "utf8");
    await git("mv", "--", "old name.txt", "新 name.txt");
    await writeFile(path.join(directory, "untracked file.txt"), "new\n", "utf8");
    const summary = await projectChanges(directory);
    expect(summary.source).toBe("git");
    expect(summary.files).toEqual(
      expect.arrayContaining([
        { path: " leading.txt", status: "M" },
        { path: "新 name.txt", status: "R" },
        { path: "untracked file.txt", status: "??" },
      ]),
    );
    expect(summary.files).toHaveLength(3);
    expect(summary.files.some((file) => file.path === "old name.txt")).toBe(false);
    expect(summary.diff).toContain("-before");
    expect(summary.diff).toContain("+after");
    expect(summary.diff).toContain("rename from old name.txt");
  });

  it("keeps the file list and a truncation notice when a real diff exceeds the output limit", async () => {
    const { directory, git } = await repository();
    const target = path.join(directory, "large-diff.txt");
    const before = Array.from(
      { length: 9000 },
      (_, index) => `before-${index.toString().padStart(5, "0")}-${"a".repeat(70)}\n`,
    ).join("");
    const after = before
      .replaceAll("before-", "after--")
      .replaceAll("a".repeat(70), "b".repeat(70));
    await writeFile(target, before, "utf8");
    await git("add", "--", ".");
    await git("commit", "--quiet", "-m", "fixture");
    await writeFile(target, after, "utf8");
    const summary = await projectChanges(directory);
    expect(summary.source).toBe("git");
    expect(summary.files).toEqual([{ path: "large-diff.txt", status: "M" }]);
    expect(summary.diff).toContain("已截断");
    expect(summary.diff).toContain("diff --git");
    expect(Buffer.byteLength(summary.diff, "utf8")).toBeLessThan(600 * 1024);
  }, 20_000);

  it("reports an unavailable summary for a directory outside a Git repository", async () => {
    const directory = await fixture();
    const summary = await projectChanges(directory);
    expect(summary.source).toBe("unavailable");
    expect(summary.files).toEqual([]);
    expect(summary.diff).toBe("");
    expect(summary.description).toBeTruthy();
  });
});
