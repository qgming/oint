import { mkdir, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentPreview, importAttachmentData, importAttachments } from "./io";

const { createThumbnailFromPath } = vi.hoisted(() => ({ createThumbnailFromPath: vi.fn() }));
vi.mock("electron", () => ({ nativeImage: { createThumbnailFromPath } }));

const directories: string[] = [];

async function fixture(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-io-test-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.resetAllMocks();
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

describe("attachment imports", () => {
  it("loads bounded thumbnails asynchronously and retains full previews for image viewing", async () => {
    const directory = await fixture();
    const image = await importAttachmentData(directory, "portrait.png", new Uint8Array([1, 2]));
    const toDataURL = vi.fn(() => "data:image/png;base64,thumbnail");
    const resize = vi.fn(() => ({ toDataURL }));
    createThumbnailFromPath.mockResolvedValue({
      isEmpty: () => false,
      getSize: () => ({ width: 480, height: 960 }),
      resize,
      toDataURL,
    });
    expect(await attachmentPreview(directory, image.path, true)).toBe(
      "data:image/png;base64,thumbnail",
    );
    expect(createThumbnailFromPath).toHaveBeenCalledWith(await realpath(image.path), {
      width: 480,
      height: 320,
    });
    expect(resize).toHaveBeenCalledWith({ width: 160, height: 320, quality: "good" });
    expect(await attachmentPreview(directory, image.path)).toBe("data:image/png;base64,AQI=");
    expect(createThumbnailFromPath).toHaveBeenCalledTimes(1);
  });

  it("rejects failed thumbnails and outside files before image decoding", async () => {
    const directory = await fixture();
    const image = await importAttachmentData(directory, "invalid.png", new Uint8Array([1]));
    createThumbnailFromPath.mockResolvedValue({ isEmpty: () => true });
    await expect(attachmentPreview(directory, image.path, true)).rejects.toThrow("不能预览");
    const external = path.join(directory, "outside.png");
    await writeFile(external, "outside");
    await expect(attachmentPreview(directory, external, true)).rejects.toThrow("先导入");
    expect(createThumbnailFromPath).toHaveBeenCalledTimes(1);
  });

  it("imports pasted bytes with a safe filename and previews only imported raster images", async () => {
    const directory = await fixture();
    const dataDirectory = path.join(directory, "state");
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const image = await importAttachmentData(dataDirectory, "../../paste.PNG", bytes);
    expect(image.name).toBe("paste.PNG");
    expect(path.dirname(image.path)).toBe(path.join(dataDirectory, "attachments"));
    expect(await attachmentPreview(dataDirectory, image.path)).toBe(
      `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    );
    const external = path.join(directory, "outside.png");
    await writeFile(external, bytes);
    await expect(attachmentPreview(dataDirectory, external)).rejects.toThrow("先导入");
    const file = await importAttachmentData(dataDirectory, "file.svg", bytes);
    await expect(attachmentPreview(dataDirectory, file.path)).rejects.toThrow("不能预览");
    await expect(
      importAttachmentData(dataDirectory, "large.png", new Uint8Array(20 * 1024 * 1024 + 1)),
    ).rejects.toThrow("20 MB");
  });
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
