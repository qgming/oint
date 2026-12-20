import { expect, test } from "nsh/test";
import { openApp } from "./workbench";

test("native workbench resize and double click defaults persist through the workspace controller", async () => {
  const { app, model } = await openApp();
  await app.wait(220);
  const sidebar = app.layout("id:workbench-resize-sidebar")!.x;
  await app.drag("id:workbench-resize-sidebar", { x: 30, y: 0 });
  await app.waitUntil(() => model.preferences.has("sidebarWidth"));
  const resized = model.preferences.get("sidebarWidth")!;
  expect(Number(resized) > sidebar).toBe(true);
  await app.press("id:navigation-collapse");
  await app.wait(220);
  await app.press("id:toggle-sidebar");
  await app.wait(220);
  expect(model.preferences.get("sidebarWidth")).toBe(resized);
  await app.press("id:workbench-resize-sidebar");
  await app.press("id:workbench-resize-sidebar");
  await app.waitUntil(() => model.preferences.get("sidebarWidth") !== resized);
  const reset = Number(model.preferences.get("sidebarWidth"));
  expect(Math.abs(reset - sidebar - 4) <= 1).toBe(true);
});
