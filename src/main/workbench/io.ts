import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Attachment } from "@/shared/workbench";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

export async function importAttachmentData(
  dataDir: string,
  originalName: string,
  data: Uint8Array,
): Promise<Attachment> {
  if (!(data instanceof Uint8Array) || data.length > 20 * 1024 * 1024)
    throw new Error("附件超过 20 MB 或格式无效。 / Invalid attachment or larger than 20 MB.");
  const name = path.basename(originalName).slice(0, 200) || "image.png";
  const id = randomUUID();
  const extension = path
    .extname(name)
    .toLowerCase()
    .replace(/[^.a-z0-9]/g, "");
  const directory = path.join(dataDir, "attachments");
  await mkdir(directory, { recursive: true });
  const destination = path.join(directory, `${id}${extension}`);
  await writeFile(destination, data, { flag: "wx" });
  return {
    id,
    name,
    path: destination,
    mimeType: MIME[extension] ?? "application/octet-stream",
    size: data.length,
  };
}

export async function attachmentPreview(
  dataDir: string,
  target: string,
  thumbnail = false,
): Promise<string> {
  const root = await realpath(path.join(dataDir, "attachments"));
  const canonical = await realpath(target);
  const relative = path.relative(root, canonical);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("请先导入附件。");
  const mimeType = MIME[path.extname(canonical).toLowerCase()];
  if (!mimeType?.startsWith("image/")) throw new Error("此附件不能预览。");
  const metadata = await stat(canonical);
  if (!metadata.isFile()) throw new Error("请选择文件作为附件。");
  if (metadata.size > 20 * 1024 * 1024) throw new Error("图片超过 20 MB。");
  if (thumbnail) {
    const { nativeImage } = await import("electron");
    let image = await nativeImage.createThumbnailFromPath(canonical, { width: 480, height: 320 });
    if (image.isEmpty()) throw new Error("此附件不能预览。");
    // Windows scales by width only; bound portrait thumbnails as well.
    const { width, height } = image.getSize();
    const scale = Math.min(1, 480 / width, 320 / height);
    if (scale < 1)
      image = image.resize({
        width: Math.max(1, Math.floor(width * scale)),
        height: Math.max(1, Math.floor(height * scale)),
        quality: "good",
      });
    return image.toDataURL();
  }
  return `data:${mimeType};base64,${(await readFile(canonical)).toString("base64")}`;
}

export async function importAttachments(dataDir: string, paths: string[]): Promise<Attachment[]> {
  if (paths.length > 12) throw new Error("一次最多添加 12 个附件。");
  const directory = path.join(dataDir, "attachments");
  await mkdir(directory, { recursive: true });
  return Promise.all(
    paths.map(async (source) => {
      if (!path.isAbsolute(source)) throw new Error("附件必须使用本地绝对路径。");
      const canonical = await realpath(source);
      const metadata = await stat(canonical);
      if (!metadata.isFile()) throw new Error("请选择文件作为附件。");
      if (metadata.size > 20 * 1024 * 1024)
        throw new Error(`附件超过 20 MB：${path.basename(source)}`);
      const id = randomUUID();
      const name = path.basename(canonical);
      const destination = path.join(directory, `${id}${path.extname(name)}`);
      await copyFile(canonical, destination);
      return {
        id,
        name,
        path: destination,
        mimeType: MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream",
        size: metadata.size,
      };
    }),
  );
}
