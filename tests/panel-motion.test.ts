import { expect, open, test } from "nsh/test";

const viewport = { platform: "windows", width: 1400, height: 800, clock: {} } as const;

test("reversing either drawer keeps its content and cancels the pending exit", async () => {
  const app = await open("fixtures/panels.tsx", viewport);
  const clock = app.clock!;
  const mainWidth = () => app.layout("id:main-content")!.width;
  const initial = mainWidth();
  clock.pause();

  await app.press("id:toggle-sidebar");
  expect(mainWidth()).toBeGreaterThan(initial + 230);
  await clock.runFor(40);
  await app.press("id:toggle-inspector");
  expect(mainWidth()).toBeGreaterThan(initial + 590);
  await clock.runFor(40);
  await app.press("id:toggle-sidebar");
  await clock.runFor(40);
  await app.press("id:toggle-inspector");
  await clock.runFor(250);

  expect(mainWidth()).toBe(initial);
  expect(app.count("role:splitter")).toBe(2);
  expect(app.shows("id:sidebar-content")).toBe(true);
  expect(app.shows("id:inspector-content")).toBe(true);
  expect(app.texts()).toContain("Commits 0 0");

  await app.press("id:toggle-inspector");
  await clock.runFor(40);
  await app.press("id:toggle-inspector");
  await clock.runFor(40);
  await app.press("id:toggle-inspector");
  await clock.runFor(250);
  expect(app.count("role:splitter")).toBe(1);
  expect(app.shows("id:workbench-resize-sidebar")).toBe(true);
  expect(app.shows("id:workbench-resize-inspector")).toBe(false);
  expect(app.shows("id:inspector-content")).toBe(false);
});

test("reduced motion removes both splitters without advancing the clock", async () => {
  const app = await open("fixtures/panels.tsx", { ...viewport, reducedMotion: true });
  app.clock!.pause();
  await app.press("id:toggle-sidebar");
  expect(app.count("role:splitter")).toBe(1);
  // With the left panel hidden, the remaining handle belongs to the right panel.
  expect(app.shows("id:workbench-resize-inspector")).toBe(true);
  expect(app.shows("id:workbench-resize-sidebar")).toBe(false);
  await app.drag("id:workbench-resize-inspector", { x: -40, y: 0 });
  expect(app.texts()).toContain("Widths 240 400");
  await app.press("id:toggle-inspector");
  expect(app.count("role:splitter")).toBe(0);
  await app.press("id:toggle-sidebar");
  await app.press("id:toggle-inspector");
  expect(app.count("role:splitter")).toBe(2);
  expect(app.texts()).toContain("Widths 240 400");
});

test("native handle double clicks restore defaults and keyboard steps remain resizes", async () => {
  const app = await open("fixtures/panels.tsx", viewport);
  await app.drag("id:workbench-resize-sidebar", { x: 40, y: 0 });
  expect(app.texts()).toContain("Widths 280 360");
  await app.press("id:workbench-resize-sidebar");
  await app.press("id:workbench-resize-sidebar");
  expect(app.texts()).toContain("Widths 240 360");
  expect(app.texts()).toContain("Resets 1 0");

  await app.drag("id:workbench-resize-inspector", { x: -60, y: 0 });
  expect(app.texts()).toContain("Widths 240 420");
  await app.press("id:workbench-resize-inspector");
  await app.press("id:workbench-resize-inspector");
  expect(app.texts()).toContain("Widths 240 360");
  expect(app.texts()).toContain("Commits 1 1");
  expect(app.texts()).toContain("Resets 1 1");
});
