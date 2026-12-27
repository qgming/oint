import { Picker } from "nsh";
import { readFile, stat } from "fs/promises";
import { basename } from "path";
import { fileURLToPath } from "url";
import { importAttachment, readAttachment, type Attachment } from "../workbench";
import { t } from "../i18n";
import type { PasteEvent } from "nsh";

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
    if (item.status === "tooLarge" || item.size > MAX_ATTACHMENT_BYTES) throw new Error(t("conversation.attachment.tooLarge", { name: item.name }));
    if (!item.file || item.status !== "read" || !Number.isSafeInteger(item.size) || item.size <= 0) throw new Error(t("conversation.attachment.empty", { name: item.name }));
  }
  return importAttachments(existing, picked.map((item) => item.file!));
}

export async function pickImageAttachments(existing: Attachment[]): Promise<Attachment[]> {
  const picked = await Picker.pickImages({ multiple: true });
  return importAttachments(existing, picked.map((item) => item.file));
}

export async function importAttachments(existing: Attachment[], files: File[]): Promise<Attachment[]> {
  return addAttachmentFiles(existing, files.map((file) => ({ file, name: file.name, mediaType: file.type, size: file.size })));
}

export async function pasteAttachments(existing: Attachment[], paste: PasteEvent, pasteMaxSize = MAX_ATTACHMENT_BYTES): Promise<Attachment[]> {
  const attachmentLimit = Math.min(MAX_ATTACHMENT_BYTES, pasteMaxSize);
  const files: { file?: File; name: string; mediaType: string; size: number; path?: string }[] = paste.files.map((file) => ({ file, name: file.name, mediaType: file.type, size: file.size }));
  if (paste.tooLarge.length) {
    const file = paste.tooLarge[0]!;
    throw new Error(t("conversation.attachment.tooLarge", { name: file.name }));
  }
  for (const file of files) {
    if (file.size > attachmentLimit) throw new Error(t("conversation.attachment.tooLarge", { name: file.name }));
  }
  for (const uri of paste.uris) {
    let path: string;
    try { path = fileURLToPath(uri); }
    catch { throw new Error(t("conversation.attachment.invalidPath")); }
    const name = basename(path);
    if (!name) continue;
    const metadata = await stat(path);
    if (!metadata.isFile()) continue;
    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0) throw new Error(t("conversation.attachment.empty", { name }));
    if (metadata.size > attachmentLimit) throw new Error(t("conversation.attachment.tooLarge", { name }));
    files.push({ name, mediaType: attachmentMediaType(name), size: metadata.size, path });
  }
  return addAttachmentFiles(existing, files);
}

async function addAttachmentFiles(existing: Attachment[], items: { file?: File; name: string; mediaType: string; size: number; path?: string }[]): Promise<Attachment[]> {
  if (!items.length) return existing;
  for (const item of items) {
    if (item.size > MAX_ATTACHMENT_BYTES) throw new Error(t("conversation.attachment.tooLarge", { name: item.name }));
    if (!Number.isSafeInteger(item.size) || item.size <= 0) throw new Error(t("conversation.attachment.empty", { name: item.name }));
    if (!item.file && !item.path) throw new Error(t("conversation.attachment.unreadable", { name: item.name }));
  }
  const totalBytes = existing.reduce((total, attachment) => total + attachment.size, 0) + items.reduce((total, item) => total + item.size, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(t("conversation.attachment.total"));
  const prepared: { name: string; mediaType: string; bytes: Uint8Array }[] = [];
  for (const item of items) {
    const bytes = item.file ? await item.file.arrayBuffer() : await readFile(item.path!);
    if (bytes.byteLength !== item.size) throw new Error(t("conversation.attachment.incomplete", { name: item.name }));
    prepared.push({ name: item.name, mediaType: attachmentMediaType(item.name, item.mediaType), bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
  }
  const merged = new Map(existing.map((attachment) => [attachment.hash, attachment]));
  for (const item of prepared) {
    const attachment = await importAttachment(item.name, item.mediaType, item.bytes);
    if (!merged.has(attachment.hash)) merged.set(attachment.hash, attachment);
    if (attachmentKind(attachment) === "image") {
      const encoded = Buffer.from(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength).toString("base64");
      cachePreview(attachment.hash, Promise.resolve(`data:${attachment.mediaType};base64,${encoded}`));
    }
  }
  return [...merged.values()];
}
