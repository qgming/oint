import { array, object, string } from "./process";

const RASTER_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
]);
const MAX_IMAGE_BASE64_LENGTH = Math.ceil((20 * 1024 * 1024) / 3) * 4;

function imageBlock(value: unknown): unknown | undefined {
  const block = object(value);
  if (block.type !== "image") return undefined;
  const source = object(block.source);
  const claude = source.type === "base64";
  const data = string(claude ? source.data : block.data);
  const mimeType = string(claude ? source.media_type : block.mimeType);
  if (
    !RASTER_TYPES.has(mimeType) ||
    !data ||
    data.length > MAX_IMAGE_BASE64_LENGTH ||
    data.length % 4 !== 0 ||
    !/^[a-zA-Z0-9+/]*={0,2}$/.test(data)
  )
    return undefined;
  return claude
    ? { type: "image", source: { type: "base64", media_type: mimeType, data } }
    : { type: "image", mimeType, data };
}

/**
 * ToolActivity keeps a string output for native streaming and persistence. Keep
 * text-only results unchanged, but retain actual inline images and Pi edit diffs
 * in a small JSON envelope that the conversation renderer can understand.
 * Other native result metadata is deliberately not copied into that envelope.
 */
export function toolOutput(content: unknown, fallback: string, details?: unknown): string {
  const blocks = array(content).flatMap((value) => {
    const block = object(value);
    if (block.type === "text" && typeof block.text === "string")
      return [{ type: "text", text: block.text }];
    const image = imageBlock(value);
    return image === undefined ? [] : [image];
  });
  const diff = string(object(details).diff);
  if (!diff && !blocks.some((value) => object(value).type === "image")) return fallback;
  return JSON.stringify({ content: blocks, ...(diff ? { details: { diff } } : {}) });
}
