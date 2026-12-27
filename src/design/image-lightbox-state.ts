import { signal } from "nsh";
import type { ImageUrlLease } from "./image-urls";

export type ImageSize = { width: number; height: number };

export interface PreviewImage {
  id: number;
  src: string;
  label: string;
  filePath?: string;
  size?: ImageSize;
  lease?: ImageUrlLease;
  onOpenExternal?(): void;
}

const current = signal<PreviewImage | null>(null);
let nextImageId = 0;

// The preview owns its snapshot and lease, independently of virtualized rows.
export function openImageLightbox(image: Omit<PreviewImage, "id">) {
  const next = { ...image, id: ++nextImageId, size: image.size && { ...image.size }, lease: image.lease?.retain() };
  const previous = current();
  current.set(next);
  previous?.lease?.release();
}

export function closeImageLightbox() {
  const previous = current();
  current.set(null);
  previous?.lease?.release();
}

export function previewImage() {
  return current();
}

export function imageLightboxOpen() {
  return current() !== null;
}
