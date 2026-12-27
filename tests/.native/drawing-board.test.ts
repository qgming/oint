import { expect, open, test, type App } from "nsh/test";
import { decodeTestPng } from "../fixtures/png";

// Kept in a hidden directory so ordinary headless discovery excludes these tests.
// Run explicitly with `nsh test tests/.native/drawing-board.test.ts --target windows --headless`.
// A missing native renderer or failed PNG export must fail, never silently skip.
const output = new URL("../../.nsh/test/image-native-", import.meta.url).pathname.replace(/^\/([A-Za-z]:\/)/, "$1");

async function exportedPng(app: App, name: string) {
  await app.press("id:drawing-add-attachment");
  await app.waitUntil(() => !!app.texts("id:drawing-result").join("") || app.shows("id:drawing-error"), { timeout: 15000 });
  expect(app.texts("id:drawing-error").join("")).toBe("");
  const result = app.texts("id:drawing-result").join("");
  expect(result.startsWith("image/png:")).toBe(true);
  expect(result.endsWith(":137,80,78,71,13,10,26,10")).toBe(true);
  expect(app.shows("id:drawing-board")).toBe(false);
  const source = app.value("id:drawing-png-data")!;
  expect(source.startsWith("data:image/png;base64,")).toBe(true);
  const bytes = Buffer.from(source.split(",")[1]!, "base64");
  await app.press("id:open-export-preview");
  await app.waitFor("id:image-lightbox");
  await app.screenshot(`${output}${name}.png`);
  return decodeTestPng(bytes);
}

async function editOriginal(app: App) {
  await app.press("id:open-image-preview");
  await app.waitUntil(() => app.enabled("id:image-lightbox-edit"));
  await app.press("id:image-lightbox-edit");
  await app.waitFor("id:drawing-board-canvas");
  await app.waitUntil(() => app.enabled("id:drawing-add-attachment"));
  expect(app.shows("id:image-lightbox")).toBe(false);
}

test("native drawing exports an opaque PNG with brush, highlighter and eraser marks", async () => {
  const app = await open("../drawing-board-host.tsx", { width: 980, height: 720 });
  await app.press("id:open-drawing-board");
  await app.waitFor("id:drawing-board-canvas");
  const canvas = app.layout("id:drawing-board-canvas")!;
  await app.drag("id:drawing-board-canvas", { x: 90, y: 0 });
  await app.press("id:drawing-tool-eraser");
  await app.drag("id:drawing-board-canvas", { x: 40, y: 0 });
  await app.press("id:drawing-tool-highlighter");
  await app.press("id:drawing-color-1677d2");
  await app.drag("id:drawing-board-canvas", { x: -80, y: -50 });
  const png = await exportedPng(app, "blank-tools");
  expect(Math.abs(png.width / png.height - canvas.width / canvas.height)).toBeLessThan(0.01);
  expect(png.pixel(5, 5)).toEqual([255, 255, 255, 255]);
  const at = (dx: number, dy: number) => png.pixel(Math.floor((canvas.width / 2 + dx) * png.width / canvas.width), Math.floor((canvas.height / 2 + dy) * png.height / canvas.height));
  expect(at(65, 0)).toEqual([38, 50, 68, 255]);
  expect(at(20, 0)).toEqual([255, 255, 255, 255]);
  expect(at(-60, -37)[2]).toBeGreaterThan(220);
  expect(at(-60, -37)[0]).toBeLessThan(220);
});

test("native image annotations preserve the source pixels under erased marks and after resize", async () => {
  const app = await open("../drawing-board-host.tsx", { width: 980, height: 720 });
  await editOriginal(app);
  const canvas = app.layout("id:drawing-board-canvas")!;
  // Use a stroke wider than two output pixels: a four-point screen stroke
  // downsampled onto a small original has antialiasing, not a solid-color core.
  await app.press("id:drawing-width-7");
  await app.drag("id:drawing-board-canvas", { x: 90, y: 0 });
  await app.press("id:drawing-width-4");
  await app.press("id:drawing-tool-eraser");
  await app.drag("id:drawing-board-canvas", { x: 40, y: 0 });
  await app.press("id:drawing-tool-highlighter");
  await app.press("id:drawing-color-1677d2");
  await app.drag("id:drawing-board-canvas", { x: -80, y: -50 });
  await app.setViewport(860, 600);
  const resized = app.layout("id:drawing-board-canvas")!;
  expect(Math.abs(resized.width / resized.height - 1.6)).toBeLessThan(0.02);
  await app.screenshot(`${output}annotated-editor.png`);
  const png = await exportedPng(app, "annotated-tools");
  expect({ width: png.width, height: png.height }).toEqual({ width: 320, height: 200 });
  expect(png.pixel(5, 5)).toEqual([183, 216, 237, 255]);
  const at = (dx: number, dy: number) => png.pixel(Math.floor((canvas.width / 2 + dx) * png.width / canvas.width), Math.floor((canvas.height / 2 + dy) * png.height / canvas.height));
  expect(at(65, 0)).toEqual([38, 50, 68, 255]);
  expect(at(20, 0)).toEqual([183, 216, 237, 255]);
  const highlight = at(-60, -37);
  expect(highlight[0]).toBeLessThan(183);
  expect(highlight[0]).toBeGreaterThan(120);
  expect(highlight[2]).toBeGreaterThan(210);
  expect(highlight[3]).toBe(255);
});

test("native clear and undo export the unchanged original image", async () => {
  const app = await open("../drawing-board-host.tsx", { width: 980, height: 720 });
  await editOriginal(app);
  await app.drag("id:drawing-board-canvas", { x: 90, y: 35 });
  await app.press("id:drawing-undo");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  await app.drag("id:drawing-board-canvas", { x: 60, y: 10 });
  await app.press("id:drawing-clear");
  expect(app.enabled("id:drawing-undo")).toBe(false);
  const png = await exportedPng(app, "cleared-original");
  expect({ width: png.width, height: png.height }).toEqual({ width: 320, height: 200 });
  expect(png.data.every((value, index) => value === [183, 216, 237, 255][index % 4])).toBe(true);
});

// NSH test installs MemoryClipboard even on a native target. It clears text
// on image writes but cannot read images. A real system round trip must use
// `nsh run tests/drawing-board-host.tsx` and `nsh test --attach` instead.
test("native image copy completes and replaces the isolated clipboard text", async () => {
  const app = await open("../drawing-board-host.tsx", { width: 980, height: 720, clipboard: "previous clipboard text" });
  await app.press("id:open-image-preview");
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => app.enabled("id:image-lightbox-copy-image"));
  expect(app.texts("id:image-lightbox-error").join("")).toBe("");
  await app.screenshot(`${output}image-preview.png`);
  expect(app.clipboard()).toBe(null);
  await app.press("id:image-lightbox-close");
});

test("native blob preview keeps its own lease through copying and editing", async () => {
  const app = await open("../drawing-board-host.tsx", { width: 980, height: 720 });
  await app.press("id:open-blob-image-preview");
  await app.waitFor("id:image-lightbox");
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => app.enabled("id:image-lightbox-copy-image"));
  expect(app.texts("id:image-lightbox-error").join("")).toBe("");
  await app.press("id:image-lightbox-edit");
  await app.waitFor("id:drawing-board-canvas");
  await app.waitUntil(() => app.enabled("id:drawing-add-attachment"));
  await app.press("id:drawing-width-7");
  await app.drag("id:drawing-board-canvas", { x: 90, y: 0 });
  const png = await exportedPng(app, "blob-annotated");
  expect({ width: png.width, height: png.height }).toEqual({ width: 320, height: 200 });
  expect(png.pixel(5, 5)).toEqual([183, 216, 237, 255]);
  expect(png.data.some((value, index) => index % 4 === 0 && value === 38)).toBe(true);
});
