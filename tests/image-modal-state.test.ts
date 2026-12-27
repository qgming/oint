import { afterEach, expect, test } from "nsh/test";
import { addDrawingBoardAttachment, closeDrawingBoard, drawingAttachmentTarget, drawingBoardSession, openDrawingBoard, registerDrawingAttachmentTarget } from "../src/conversation/drawing-board-state";
import { closeImageLightbox, openImageLightbox, previewImage } from "../src/design/image-lightbox-state";
import { createImageUrlCache } from "../src/design/image-urls";

afterEach(() => { closeImageLightbox(); closeDrawingBoard(); });

test("preview snapshots keep their image alive when the source unmounts and transfer ownership to the editor", async () => {
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 16, maxEntries: 4, sizeOf: (value) => value.size,
    createUrl: (value) => `blob:image-${value.size}`, revokeUrl: (url) => revoked.push(url),
  });
  const source = await cache.acquire("original", async () => ({ size: 4 }), false);
  const size = { width: 320, height: 200 };
  const image = { src: source.source, label: "original.png", size, lease: source };
  openImageLightbox(image);
  const first = previewImage()!;
  image.src = "blob:different";
  image.label = "different.png";
  size.width = 999;
  source.release();
  expect(previewImage()).toMatchObject({ src: "blob:image-4", label: "original.png", size: { width: 320, height: 200 } });
  expect(revoked).toEqual([]);

  openDrawingBoard(async () => true, first, "Original session");
  closeImageLightbox();
  expect(revoked).toEqual([]);
  expect(drawingBoardSession()?.image?.src).toBe("blob:image-4");
  closeDrawingBoard();
  expect(revoked).toEqual(["blob:image-4"]);
  closeDrawingBoard();
  closeImageLightbox();
  expect(revoked).toHaveLength(1);
});

test("changing previews releases the previous lease and resets the content identity", async () => {
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 16, maxEntries: 4, sizeOf: (value) => value.size,
    createUrl: (value) => `blob:image-${value.size}`, revokeUrl: (url) => revoked.push(url),
  });
  const first = await cache.acquire("first", async () => ({ size: 4 }), false);
  const second = await cache.acquire("second", async () => ({ size: 8 }), false);
  openImageLightbox({ src: first.source, label: "first", lease: first });
  const identity = previewImage()!.id;
  first.release();
  openImageLightbox({ src: second.source, label: "second", lease: second });
  second.release();
  expect(previewImage()!.id).not.toBe(identity);
  expect(revoked).toEqual(["blob:image-4"]);
  closeImageLightbox();
  expect(revoked).toEqual(["blob:image-4", "blob:image-8"]);
});

test("drawing destination is captured before another composer registers and survives its source cleanup", async () => {
  const received: string[] = [];
  const first = { sessionId: "first", label: "First session", add: async (file: File) => { received.push(`first:${file.name}`); return true; } };
  const unregisterFirst = registerDrawingAttachmentTarget(first);
  const captured = drawingAttachmentTarget()!;
  openDrawingBoard(captured.add, undefined, captured.label);
  const second = { sessionId: "second", label: "Second session", add: async (file: File) => { received.push(`second:${file.name}`); return true; } };
  const unregisterSecond = registerDrawingAttachmentTarget(second);
  unregisterFirst();
  expect(drawingAttachmentTarget()).toBe(second);
  expect(drawingBoardSession()?.targetLabel).toBe("First session");
  await addDrawingBoardAttachment(new File(["png"], "drawing.png", { type: "image/png" }));
  expect(received).toEqual(["first:drawing.png"]);
  expect(drawingBoardSession()).toBeNull();
  unregisterSecond();
  expect(drawingAttachmentTarget()).toBeNull();
});

test("an in-flight drawing import never closes a newer board or changes its destination", async () => {
  let finish!: (ok: boolean) => void;
  const received: string[] = [];
  openDrawingBoard(async (file) => { received.push(`first:${file.name}`); return new Promise<boolean>((resolve) => { finish = resolve; }); });
  const session = drawingBoardSession()!;
  const importing = addDrawingBoardAttachment(new File(["png"], "first.png"), session);
  openDrawingBoard(async (file) => { received.push(`second:${file.name}`); return true; });
  const next = drawingBoardSession();
  finish(true);
  expect(await importing).toBe(true);
  expect(received).toEqual(["first:first.png"]);
  expect(drawingBoardSession()).toBe(next);
});

test("an unsuccessful drawing import leaves the board available for retry", async () => {
  openDrawingBoard(async () => false);
  const session = drawingBoardSession();
  expect(await addDrawingBoardAttachment(new File(["png"], "drawing.png"))).toBe(false);
  expect(drawingBoardSession()).toBe(session);
});
