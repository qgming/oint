import { expect, open, test } from "nsh/test";

test("native panel resize updates content immediately and commits only on release", async () => {
  const app = await open("fixtures/panels.tsx", { platform: "windows", width: 1400, height: 800 });
  expect(app.count("role:adjustable")).toBe(2);
  expect(app.layout("id:sidebar-content")!.width).toBe(239);
  await app.dragAndHold("id:workbench-resize-sidebar", { x: 40, y: 0 });
  expect(app.layout("id:sidebar-content")!.width).toBe(279);
  expect(app.texts()).toContain("Commits 0 0");
  await app.drop();
  expect(app.texts()).toContain("Widths 280 360");
  expect(app.texts()).toContain("Commits 1 0");
  await app.drag("id:workbench-resize-inspector", { x: -40, y: 0 });
  expect(app.texts()).toContain("Widths 280 400");
  expect(app.texts()).toContain("Commits 1 1");
});

test("panel reset callbacks and saved widths survive collapse and reopen", async () => {
  const app = await open("fixtures/panels.tsx", { platform: "windows", width: 1400, height: 800 });
  await app.drag("id:workbench-resize-sidebar", { x: 40, y: 0 });
  await app.press("id:workbench-resize-sidebar");
  await app.press("id:workbench-resize-sidebar");
  expect(app.texts()).toContain("Resets 1 0");
  expect(app.texts()).toContain("Widths 240 360");
  await app.drag("id:workbench-resize-inspector", { x: -60, y: 0 });
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(app.count("role:adjustable")).toBe(1);
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(app.count("role:adjustable")).toBe(2);
  expect(app.texts()).toContain("Widths 240 420");
  await app.press("id:workbench-resize-inspector");
  await app.press("id:workbench-resize-inspector");
  expect(app.texts()).toContain("Resets 1 1");
  expect(app.texts()).toContain("Widths 240 360");
});

test("native handles honor dynamic limits and stay available with either panel hidden", async () => {
  const app = await open("fixtures/panels.tsx", { platform: "windows", width: 1400, height: 800 });
  await app.press("id:limit-panels");
  await app.drag("id:workbench-resize-sidebar", { x: 200, y: 0 });
  expect(app.texts()).toContain("Widths 260 360");
  await app.press("id:toggle-sidebar");
  await app.wait(220);
  expect(app.count("role:adjustable")).toBe(1);
  await app.drag("id:workbench-resize-inspector", { x: -200, y: 0 });
  expect(app.texts()).toContain("Widths 260 380");
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(app.count("role:adjustable")).toBe(0);
  await app.press("id:toggle-sidebar");
  await app.wait(220);
  expect(app.count("role:adjustable")).toBe(1);
  await app.drag("id:workbench-resize-sidebar", { x: -200, y: 0 });
  expect(app.texts()).toContain("Widths 180 380");
});

test("native resize handles remain keyboard accessible without extra focus stops", async () => {
  const app = await open("fixtures/panels.tsx", { platform: "windows", width: 1400, height: 800 });
  for (let index = 0; index < 4; index += 1) await app.keyboard.press("tab");
  await app.keyboard.press("right");
  expect(app.texts()).toContain("Widths 250 360");
  expect(app.texts()).toContain("Commits 1 0");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  expect(app.texts()).toContain("Widths 250 350");
  expect(app.texts()).toContain("Commits 1 1");
});
