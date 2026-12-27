import { signal } from "nsh";
import type { PreviewImage } from "../design/image-lightbox-state";

export interface DrawingAttachmentTarget {
  sessionId: string;
  label: string;
  add(file: File): Promise<boolean>;
}

export interface DrawingSession {
  id: number;
  add(file: File): Promise<boolean>;
  image?: Omit<PreviewImage, "id">;
  targetLabel?: string;
}

const current = signal<DrawingSession | null>(null);
const target = signal<DrawingAttachmentTarget | null>(null);
let nextSessionId = 0;

export function registerDrawingAttachmentTarget(value: DrawingAttachmentTarget) {
  target.set(value);
  return () => { if (target() === value) target.set(null); };
}

export function drawingAttachmentTarget() {
  return target();
}

export function openDrawingBoard(addAttachment: (file: File) => Promise<boolean>, image?: Omit<PreviewImage, "id">, targetLabel?: string) {
  const next: DrawingSession = {
    id: ++nextSessionId,
    add: addAttachment,
    image: image && { ...image, size: image.size && { ...image.size }, lease: image.lease?.retain() },
    targetLabel,
  };
  const previous = current();
  current.set(next);
  previous?.image?.lease?.release();
}

export function closeDrawingBoard() {
  const previous = current();
  current.set(null);
  previous?.image?.lease?.release();
}

export async function addDrawingBoardAttachment(file: File, session = current()): Promise<boolean> {
  if (!session || !await session.add(file)) return false;
  if (current() === session) closeDrawingBoard();
  return true;
}

export function drawingBoardSession() {
  return current();
}

export function drawingBoardOpen() {
  return current() !== null;
}
