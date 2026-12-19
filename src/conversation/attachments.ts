import { Picker } from "nsh";
import { importAttachment, readAttachment, type Attachment } from "../workbench";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", avif: "image/avif", heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml",
  txt: "text/plain", txr: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values",
  json: "application/json", jsonl: "application/x-ndjson", xml: "application/xml", yaml: "text/yaml", yml: "text/yaml", toml: "text/plain", log: "text/plain",
  js: "text/javascript", jsx: "text/javascript", ts: "text/plain", tsx: "text/plain", py: "text/x-python", rs: "text/plain",
  c: "text/x-c", h: "text/x-c", cpp: "text/x-c++", hpp: "text/x-c++", cs: "text/plain", java: "text/x-java-source",
  go: "text/plain", rb: "text/plain", php: "text/plain", swift: "text/plain", kt: "text/plain", sh: "text/plain", ps1: "text/plain",
  html: "text/html", htm: "text/html", css: "text/css", scss: "text/plain", sql: "text/plain",
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  rtf: "application/rtf", odt: "application/vnd.oasis.opendocument.text",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", avi: "video/x-msvideo", mkv: "video/x-matroska",
};
const CODE_EXTENSIONS = new Set(["js", "jsx", "ts", "tsx", "py", "rs", "c", "h", "cpp", "hpp", "cs", "java", "go", "rb", "php", "swift", "kt", "sh", "ps1", "html", "htm", "css", "scss", "sql", "json", "jsonl", "xml", "yaml", "yml", "toml"]);
const DOCUMENT_EXTENSIONS = new Set(["txt", "txr", "md", "markdown", "csv", "tsv", "log", "pdf", "doc", "docx", "rtf", "odt", "xls", "xlsx", "ppt", "pptx"]);
const previews = new Map<string, Promise<string>>();

export function attachmentExtension(name: string): string {
  const basename = name.split(/[\/]/).at(-1) ?? name;
  const separator = basename.lastIndexOf(".");
  return separator > 0 ? basename.slice(separator + 1).toLowerCase() : "";
}

export function attachmentMediaType(name: string, providedType = ""): string {
  const inferred = MEDIA_TYPES[attachmentExtension(name)];
  if (inferred) return inferred;
  const normalized = providedType.trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(normalized) ? normalized : "application/octet-stream";
}

export function attachmentKind(attachment: Attachment): "image" | "code" | "document" | "file" {
  if (attachment.mediaType.startsWith("image/")) return "image";
  const extension = attachmentExtension(attachment.name);
  if (CODE_EXTENSIONS.has(extension)) return "code";
  if (attachment.mediaType.startsWith("text/") || DOCUMENT_EXTENSIONS.has(extension)) return "document";
  return "file";
}

function cachePreview(hash: string, preview: Promise<string>): Promise<string> {
  previews.delete(hash);
  previews.set(hash, preview);
  if (previews.size > 16) previews.delete(previews.keys().next().value!);
  return preview;
}

export function attachmentPreview(attachment: Attachment): Promise<string> {
  const saved = previews.get(attachment.hash);
  if (saved) return cachePreview(attachment.hash, saved);
  const request = readAttachment(attachment).catch((error) => {
    if (previews.get(attachment.hash) === request) previews.delete(attachment.hash);
    throw error;
  });
  return cachePreview(attachment.hash, request);
}

export async function pickAttachments(existing: Attachment[]): Promise<Attachment[]> {
  const picked = await Picker.pickFiles({ multiple: true, maxSize: MAX_ATTACHMENT_BYTES });
  if (!picked.length) return existing;
  for (const item of picked) {
    if (item.status === "tooLarge" || item.size > MAX_ATTACHMENT_BYTES) throw new Error(`${item.name} 超过 10 MiB，请选择更小的文件`);
    if (!item.file || item.status !== "read" || !Number.isSafeInteger(item.size) || item.size <= 0) throw new Error(`${item.name} 为空或无法读取`);
  }
  const totalBytes = existing.reduce((total, attachment) => total + attachment.size, 0) + picked.reduce((total, item) => total + item.size, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error("每条消息的附件总大小不能超过 10 MiB");
  const prepared: { name: string; mediaType: string; bytes: ArrayBuffer }[] = [];
  for (const item of picked) {
    const bytes = await item.file!.arrayBuffer();
    if (bytes.byteLength !== item.size) throw new Error(`${item.name} 未能完整读取，请重新选择`);
    prepared.push({ name: item.name, mediaType: attachmentMediaType(item.name, item.type), bytes });
  }
  const merged = new Map(existing.map((attachment) => [attachment.hash, attachment]));
  for (const item of prepared) {
    const encoded = Buffer.from(item.bytes).toString("base64");
    const attachment = await importAttachment(item.name, item.mediaType, encoded);
    if (!merged.has(attachment.hash)) merged.set(attachment.hash, attachment);
    if (attachmentKind(attachment) === "image") cachePreview(attachment.hash, Promise.resolve(`data:${attachment.mediaType};base64,${encoded}`));
  }
  return [...merged.values()];
}
