import type { ProjectAppearance } from "@/shared/workbench";

export const PROJECT_ICON_MAX_BYTES = 128 * 1024;
export const PROJECT_ICON_SIZE = 128;
const PNG_PREFIX = "data:image/png;base64,";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Stored icons are bounded PNG thumbnails, so snapshots never include source files or URLs. */
export function isProjectIcon(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value.startsWith(PNG_PREFIX) ||
    value.length > PNG_PREFIX.length + Math.ceil(PROJECT_ICON_MAX_BYTES / 3) * 4
  )
    return false;
  const encoded = value.slice(PNG_PREFIX.length);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
    return false;
  const image = Buffer.from(encoded, "base64");
  if (
    image.length < 45 ||
    image.length > PROJECT_ICON_MAX_BYTES ||
    image.toString("base64") !== encoded ||
    !image.subarray(0, 8).equals(PNG_SIGNATURE) ||
    image.readUInt32BE(8) !== 13 ||
    image.toString("ascii", 12, 16) !== "IHDR" ||
    image.toString("ascii", image.length - 8, image.length - 4) !== "IEND"
  )
    return false;
  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  return width > 0 && width <= PROJECT_ICON_SIZE && height > 0 && height <= PROJECT_ICON_SIZE;
}

export function projectAppearance(value: unknown): ProjectAppearance {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("项目设置无效。 / Invalid project settings.");
  const { name, icon } = value as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim())
    throw new Error("项目名称不能为空。 / Project name is required.");
  const trimmed = name.trim();
  if (trimmed.length > 160)
    throw new Error("项目名称最多 160 个字符。 / Project names can contain up to 160 characters.");
  if (icon !== undefined && !isProjectIcon(icon))
    throw new Error(
      "项目图标无效，请重新选择图片。 / Invalid project icon. Choose the image again.",
    );
  return { name: trimmed, ...(icon === undefined ? {} : { icon }) };
}
