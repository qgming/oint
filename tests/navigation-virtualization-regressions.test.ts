import { expect, open, test, type LayoutTreeNode } from "nsh/test";

function ids(nodes: LayoutTreeNode[], prefix: string): string[] {
  return nodes.flatMap((node) => [...(node.testID?.startsWith(prefix) ? [node.testID] : []), ...ids(node.children ?? [], prefix)]);
}

test("600 sessions and projects keep only the viewport mounted and localize single-session work", async () => {
  const app = await open("./fixtures/navigation-large.tsx", { platform: "windows", width: 340, height: 600 });
  await app.waitFor("id:navigation-project-session-session-0");
  const mounted = ids(app.layoutTree(), "navigation-project-session-").filter((id) => id.endsWith("-row")).length;
  const projects = ids(app.layoutTree(), "navigation-new-session-project-").length;
  expect(mounted > 0 && mounted < 70).toBe(true);
  expect(projects > 0 && projects < 70).toBe(true);
  const before = app.workCounts();
  await app.press("id:navigation-large-update-visible");
  await app.waitFor("text:Updated 0");
  const after = app.workCounts();
  expect(after.textMeasures - before.textMeasures < 8).toBe(true);
  expect(after.layouts - before.layouts < 150).toBe(true);
  expect(after.mountItems - before.mountItems < 100).toBe(true);
  expect(after.ops - before.ops < 350).toBe(true);
  expect(after.commits - before.commits < 12).toBe(true);
  const hiddenBefore = app.workCounts();
  await app.press("id:navigation-large-update-hidden");
  const hiddenAfter = app.workCounts();
  expect(hiddenAfter.textMeasures - hiddenBefore.textMeasures).toBe(0);
  expect(hiddenAfter.layouts - hiddenBefore.layouts < 50).toBe(true);
  expect(hiddenAfter.mountItems - hiddenBefore.mountItems < 40).toBe(true);
  expect(hiddenAfter.ops - hiddenBefore.ops < 350).toBe(true);
  expect(hiddenAfter.commits - hiddenBefore.commits < 6).toBe(true);
  const delta = (a: typeof before, b: typeof before) => Object.fromEntries(Object.keys(a).map((key) => [key, b[key as keyof typeof b] - a[key as keyof typeof a]]));
  console.log("[NSH_NAV_WORK] " + JSON.stringify({ mounted, projects, update: delta(before, after), hidden: delta(hiddenBefore, hiddenAfter) }));
});

test("600 search results reveal the keyboard highlight, wrap, submit, and recycle without state leaks", async () => {
  const app = await open("./fixtures/navigation-large.tsx", { platform: "windows", width: 860, height: 600 });
  await app.press("id:navigation-search-toggle");
  await app.type("id:session-search-input", "Session");
  await app.waitFor("id:session-search-item-session-0");
  expect(ids(app.layoutTree(), "session-search-item-").length < 60).toBe(true);
  await app.keyboard.press("up");
  await app.waitFor("id:session-search-item-session-599");
  expect(app.accessibility("id:session-search-item-session-599")?.selected).toBe(true);
  await app.keyboard.press("down");
  await app.waitFor("id:session-search-item-session-0");
  for (let index = 0; index < 18; index += 1) await app.keyboard.press("down");
  await app.waitFor("id:session-search-item-session-18");
  expect(app.accessibility("id:session-search-item-session-18")?.selected).toBe(true);
  await app.clear("id:session-search-input");
  await app.type("id:session-search-input", "Session 3");
  expect(app.accessibility("id:session-search-item-session-3")?.selected).toBe(true);
  await app.keyboard.press("down");
  expect(app.accessibility("id:session-search-item-session-30")?.selected).toBe(true);
  await app.compose("id:session-search-input", "composing");
  await app.keyboard.press("down");
  expect(app.accessibility("id:session-search-item-session-30")?.selected).toBe(true);
  await app.submit("id:session-search-input");
  expect(app.shows("id:session-search-surface")).toBe(true);
  expect(app.texts("id:navigation-large-action")[0]).toBe("");
  await app.compose("id:session-search-input", "");
  await app.clear("id:session-search-input");
  await app.type("id:session-search-input", "Session 30");
  await app.submit("id:session-search-input");
  expect(app.texts()).toContain("selected:session-30");
  expect(app.shows("id:session-search-surface")).toBe(false);
  await app.press("id:navigation-search-toggle");
  expect(app.value("id:session-search-input")).toBe("");
  await app.type("id:session-search-input", "Session");
  expect(app.accessibility("id:session-search-item-session-0")?.selected).toBe(true);
});

test("large navigation keeps expansion, history, and menus bound to stable IDs after scrolling", async () => {
  const app = await open("./fixtures/navigation-large.tsx", { platform: "windows", width: 340, height: 600 });
  await app.press("id:navigation-large-one-project");
  await app.rightClick("id:navigation-project-session-session-0");
  await app.press("id:navigation-project-session-session-0-rename");
  expect(app.texts()).toContain("rename:session-0");
  await app.scroll("id:navigation-scroll", 1_200);
  expect(ids(app.layoutTree(), "navigation-project-session-").filter((id) => id.endsWith("-row")).length < 70).toBe(true);
  await app.scroll("id:navigation-scroll", -1_600);
  await app.waitFor("id:navigation-project-session-session-0");
  await app.press("id:navigation-project-session-session-0");
  expect(app.accessibility("id:navigation-project-session-session-0")?.current).toBe("page");
  await app.press("id:navigation-project-project-0");
  await app.waitFor("id:navigation-history-today-toggle");
  expect(app.accessibility("id:navigation-project-project-0")?.expanded).toBe(false);
  expect(app.shows("id:navigation-history-session-session-0")).toBe(true);
  await app.rightClick("id:navigation-history-session-session-0");
  expect(app.shows("id:navigation-project-session-session-0-rename")).toBe(false);
  await app.press("id:navigation-history-session-session-0-rename");
  expect(app.texts()).toContain("rename:session-0");
  await app.press("id:navigation-history-today-toggle");
  expect(app.shows("id:navigation-history-session-session-0")).toBe(false);
});
