import { readFile, stat } from "node:fs/promises";
import { nativeImage } from "electron";
import { isProjectIcon, PROJECT_ICON_SIZE } from "./project-appearance";

const SOURCE_MAX_BYTES = 10 * 1024 * 1024;

export async function importProjectIcon(target: string): Promise<string> {
  const metadata = await stat(target);
  if (!metadata.isFile() || metadata.size === 0 || metadata.size > SOURCE_MAX_BYTES)
    throw new Error("请选择不超过 10 MB 的图片。 / Choose an image no larger than 10 MB.");
  const source = await readFile(target);
  if (source.length > SOURCE_MAX_BYTES)
    throw new Error("请选择不超过 10 MB 的图片。 / Choose an image no larger than 10 MB.");
  const image = nativeImage.createFromBuffer(source);
  if (image.isEmpty())
    throw new Error("无法读取图片，请选择 PNG 或 JPEG 图片。 / Choose a valid PNG or JPEG image.");
  const { width, height } = image.getSize();
  const ratio = Math.min(1, PROJECT_ICON_SIZE / Math.max(width, height));
  const thumbnail = image.resize({
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    quality: "best",
  });
  const icon = `data:image/png;base64,${thumbnail.toPNG().toString("base64")}`;
  if (!isProjectIcon(icon))
    throw new Error(
      "无法处理这张图片，请选择其他图片。 / Could not prepare this image. Choose another.",
    );
  return icon;
}
