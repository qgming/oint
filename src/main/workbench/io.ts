import { randomUUID } from "node:crypto";
import { copyFile, mkdir, realpath, stat } from "node:fs/promises";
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
