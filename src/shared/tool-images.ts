const IMAGE_TOOLS = new Set([
  "imageView",
  "imageGeneration",
  "view_image",
  "functions.view_image",
  "read_image",
  "functions.read_image",
]);
const FILE_READERS = new Set(["Read", "read", "read_file", "readFile", "functions.read_file"]);

/** Recorded local paths only; the host resolves these against the owning session. */
export function recordedImagePath(toolName: string, input: unknown): string {
  if (!IMAGE_TOOLS.has(toolName) && !FILE_READERS.has(toolName)) return "";
  let args = input;
  if (typeof args === "string") {
    if (args.length > 128 * 1024) return "";
    try {
      args = JSON.parse(args);
    } catch {
      return "";
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const fields = args as Record<string, unknown>;
  const target = fields.file_path ?? fields.path ?? fields.filePath;
  if (
    typeof target !== "string" ||
    !target.trim() ||
    target.length > 32_768 ||
    Array.from(target).some((character) => character.charCodeAt(0) < 32) ||
    /^(?:[a-z][a-z\d+.-]*:\/\/|data:|blob:|file:)/i.test(target)
  )
    return "";
  return IMAGE_TOOLS.has(toolName) || /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(target)
    ? target
    : "";
}
