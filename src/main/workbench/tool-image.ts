import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { WorkbenchSnapshot } from "@/shared/workbench";

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return Boolean(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

function matchesImage(bytes: Buffer, mimeType: string): boolean {
  if (mimeType === "image/png")
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mimeType === "image/gif") return /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6));
  if (mimeType === "image/webp")
    return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (mimeType === "image/bmp") return bytes.toString("ascii", 0, 2) === "BM";
  return (
    mimeType === "image/avif" &&
    bytes.toString("ascii", 4, 8) === "ftyp" &&
    /avif|avis/.test(bytes.toString("ascii", 8, 32))
  );
}

/** Resolve a recorded native image call, never a renderer-supplied file path. */
export async function toolImagePreview(
  snapshot: WorkbenchSnapshot,
  dataDir: string,
  sessionId: string,
  toolId: string,
): Promise<string> {
  const session = snapshot.sessions.find((item) => item.id === sessionId);
  const project = snapshot.projects.find((item) => item.id === session?.projectId);
  const tool = session?.messages
    .flatMap((message) => message.tools ?? [])
    .find((item) => item.id === toolId);
  if (!project || !tool || !["imageView", "imageGeneration"].includes(tool.name))
    throw new Error("图片工具记录不存在。 / Image tool record not found.");
  let target: unknown;
  try {
    target = (JSON.parse(tool.input) as { path?: unknown } | null)?.path;
  } catch {
    throw new Error("图片工具没有返回有效路径。 / Image tool returned no valid path.");
  }
  if (typeof target !== "string" || !target || target.length > 32_768)
    throw new Error("图片工具没有返回有效路径。 / Image tool returned no valid path.");
  const cwd = session?.cwd ?? project.path;
  const [root, canonical, imported] = await Promise.all([
    realpath(cwd),
    realpath(path.resolve(cwd, target)),
    realpath(path.join(dataDir, "attachments")).catch(() => ""),
  ]);
  if (!within(root, canonical) && !(imported && within(imported, canonical)))
    throw new Error(
      "图片不在当前项目或已导入附件中。 / Image is outside this project and imported attachments.",
    );
  const mimeType = IMAGE_TYPES[path.extname(canonical).toLowerCase()];
  if (!mimeType) throw new Error("此图片格式不能预览。 / Image format cannot be previewed.");
  const file = await open(canonical, "r");
  try {
    const [metadata, openedPath, pathMetadata] = await Promise.all([
      file.stat(),
      realpath(canonical),
      stat(canonical),
    ]);
    if (
      (!within(root, openedPath) && !(imported && within(imported, openedPath))) ||
      metadata.dev !== pathMetadata.dev ||
      metadata.ino !== pathMetadata.ino
    )
      throw new Error("图片路径已改变。 / Image path changed while opening.");
    if (!metadata.isFile() || metadata.size > MAX_IMAGE_BYTES)
      throw new Error("图片格式无效或超过 20 MB。 / Invalid image or larger than 20 MB.");
    // The native CLI can still be writing this file. Never let a growth race
    // turn a preview into an unbounded read after the initial size check.
    const chunks: Buffer[] = [];
    let length = 0;
    while (length <= MAX_IMAGE_BYTES) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_IMAGE_BYTES + 1 - length));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, length);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      length += bytesRead;
    }
    if (length > MAX_IMAGE_BYTES)
      throw new Error("图片格式无效或超过 20 MB。 / Invalid image or larger than 20 MB.");
    const bytes = Buffer.concat(chunks, length);
    if (!matchesImage(bytes, mimeType)) throw new Error("图片内容无效。 / Invalid image content.");
    return `data:${mimeType};base64,${bytes.toString("base64")}`;
  } finally {
    await file.close();
  }
}
