import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

test("workbench rendering errors can be reset from the boundary", async () => {
  const app = await open("fixtures/error-boundary.tsx", { platform: "windows", width: 640, height: 420 });
  await app.press("id:error-boundary-trigger");
  await app.waitFor("id:app-error-boundary");
  expect(app.texts().some((text) => text.includes("test rendering error"))).toBe(true);
  await app.press("id:error-boundary-recover");
  await app.press("id:app-error-boundary-reset");
  await app.waitFor("id:error-boundary-child");
  expect(app.shows("id:app-error-boundary")).toBe(false);
});

test("native text hints show on hover, do not intercept actions, and ignore empty text", async () => {
  const app = await open("fixtures/hint.tsx", { platform: "windows", width: 420, height: 260 });
  await app.hover("id:hint-trigger");
  await app.waitFor("text:原生操作提示");
  await app.press("id:hint-trigger");
  await app.waitFor("text:按下次数：1");
  expect(app.shows("text:原生操作提示")).toBe(false);

  await app.hover("id:empty-hint-trigger");
  await app.wait(600);
  expect(app.texts()).toEqual(["带提示的操作", "无提示的操作", "按下次数：1"]);
});

test("command card folds to the direct command and reveals the complete shell invocation", async () => {
  const workbench = fakeWorkbench();
  const app = await open("./fixtures/command-card.tsx", { width: 1_000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: workbench.modules });
  await app.waitFor("id:trace-step-command-card");
  expect(app.accessibility("id:trace-step-command-card")?.label).toBe("git status --short");
  expect(app.texts().some((text) => text.includes("pwsh.exe"))).toBe(false);
  await app.press("id:trace-step-command-card");
  await app.waitFor("id:tool-command-command-card");
  await app.waitUntil(() => app.texts().some((text) => text.includes("pwsh.exe")));
  expect(app.texts()).toContain("完整命令");
  expect(app.texts()).toContain("输出");
  expect(app.texts()).toContain("C:/fixture/project");
  expect(app.texts().some((text) => text.includes("README.md"))).toBe(true);
  await app.press("id:trace-step-command-card");
  expect(app.accessibility("id:trace-step-command-card")?.expanded).toBe(false);
});

test("completed context compaction folds into the turn process and exposes its summary", async () => {
  const workbench = fakeWorkbench();
  const app = await open("./fixtures/compaction-card.tsx", { width: 1_000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: workbench.modules });
  await app.waitFor("id:trace-step-compaction-card");
  expect(app.accessibility("id:trace-step-compaction-card")?.label).toBe("上下文压缩中");
  expect(app.texts()).not.toContain("3 次工具调用");
  await app.press("id:complete-compaction");
  await app.waitFor("id:process-compaction-turn");
  expect(app.accessibility("id:process-compaction-turn")?.expanded).toBe(false);
  expect(app.shows("id:trace-step-compaction-card")).toBe(false);
  await app.press("id:process-compaction-turn");
  await app.waitUntil(() => app.accessibility("id:trace-step-compaction-card")?.label === "压缩已完成");
  await app.press("id:trace-step-compaction-card");
  await app.waitUntil(() => app.texts().some((text) => text.includes("保留用户目标和当前实现约束。")));
  expect(app.accessibility("id:trace-step-compaction-card")?.expanded).toBe(true);
  await app.press("id:trace-step-compaction-card");
  expect(app.accessibility("id:trace-step-compaction-card")?.expanded).toBe(false);
});

test("completed compaction shows metadata and non-blank empty state, and auto-loads truncated summaries on expand", async () => {
  const workbench = fakeWorkbench();
  const fullSummary = "## 大型压缩摘要\n前半段预览…\n\n完整尾部约束：保留所有不变量。";
  const fullBytes = new TextEncoder().encode(fullSummary);
  const modules = {
    ...workbench.modules,
    "oint-workbench": {
      ...workbench.modules["oint-workbench"],
      "Workbench.messageText": (id: string, offset: number) => {
        if (id !== "compaction-card") return "";
        return new TextDecoder().decode(fullBytes.slice(offset, offset + 64 * 1024));
      },
    },
  };
  const app = await open("./fixtures/compaction-card.tsx", { width: 1_000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules });
  await app.waitFor("id:trace-step-compaction-card");

  // Empty summary still renders CompactionCard with trigger/token badges and clear empty-state copy
  await app.press("id:complete-compaction-empty");
  await app.waitFor("id:process-compaction-turn");
  await app.press("id:process-compaction-turn");
  await app.waitFor("id:trace-step-compaction-card");
  await app.press("id:trace-step-compaction-card");
  await app.waitFor("id:tool-compaction-compaction-card");
  await app.waitUntil(() => app.texts().some((text) => text.includes("当前后端未返回文字摘要")));
  expect(app.texts()).toContain("自动");
  expect(app.texts()).toContain("128k → 32k");

  // Truncated >16KiB summary inside FinalProcess (streaming=false) auto-loads complete body when expanded
  await app.press("id:complete-compaction-truncated");
  await app.waitUntil(() => app.texts().some((text) => text.includes("完整尾部约束：保留所有不变量。")));
});

test("native workbench resize and double click defaults persist through the workspace controller", async () => {
  const { app, model } = await openApp();
  await app.wait(220);
  const sidebar = app.layout("id:workbench-resize-sidebar")!.x;
  await app.drag("id:workbench-resize-sidebar", { x: 30, y: 0 });
  await app.waitUntil(() => model.uiPreferences.has("sidebarWidth"));
  const resized = model.uiPreferences.get("sidebarWidth")!;
  expect(Number(resized) > sidebar).toBe(true);
  await app.press("id:navigation-collapse");
  await app.wait(220);
  await app.press("id:toggle-sidebar");
  await app.wait(220);
  expect(model.uiPreferences.get("sidebarWidth")).toBe(resized);
  await app.press("id:workbench-resize-sidebar");
  await app.press("id:workbench-resize-sidebar");
  await app.waitUntil(() => model.uiPreferences.get("sidebarWidth") !== resized);
  const reset = Number(model.uiPreferences.get("sidebarWidth"));
  expect(Math.abs(reset - sidebar - 4) <= 1).toBe(true);
});

for (const width of [860, 1180, 1600]) {
  test(`Windows title bar keeps sidebar controls inside the visible header at ${width} points`, async () => {
    const workbench = fakeWorkbench();
    const app = await open("../App.tsx", { platform: "windows", width, height: 780, modules: workbench.modules });
    await app.waitFor("id:empty-state");
    await createProjectAndSession(app);
    const checkInspector = (viewportWidth = width) => {
      const toggle = app.layout("id:toggle-inspector");
      expect(toggle !== null && toggle.width > 0 && !toggle.hidden && !toggle.clipped).toBe(true);
      expect(toggle !== null && toggle.x >= 0 && toggle.x + toggle.width <= viewportWidth).toBe(true);
    };
    checkInspector();
    await app.press("id:toggle-inspector");
    checkInspector();
    await app.press("id:toggle-inspector");
    checkInspector();
    if (!app.shows("id:inspector-header")) await app.press("id:toggle-inspector");
    for (const surface of ["files", "git", "index", "agents", "team"]) {
      await app.press("id:inspector-add-surface");
      await app.press(`id:inspector-add-${surface}`);
      checkInspector();
    }
    await app.setViewport(width + 100, 780);
    checkInspector(width + 100);
  });
}

test("native panel resize updates content immediately and commits only on release", async () => {
  const app = await open("fixtures/panels.tsx", { platform: "windows", width: 1400, height: 800 });
  expect(app.count("role:splitter")).toBe(2);
  expect(Math.abs(app.layout("id:sidebar-content")!.width - 240)).toBeLessThanOrEqual(1);
  await app.dragAndHold("id:workbench-resize-sidebar", { x: 40, y: 0 });
  expect(Math.abs(app.layout("id:sidebar-content")!.width - 280)).toBeLessThanOrEqual(1);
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
  expect(app.count("role:splitter")).toBe(1);
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(app.count("role:splitter")).toBe(2);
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
  expect(app.count("role:splitter")).toBe(1);
  await app.drag("id:workbench-resize-inspector", { x: -200, y: 0 });
  expect(app.texts()).toContain("Widths 260 380");
  await app.press("id:toggle-inspector");
  await app.wait(220);
  expect(app.count("role:splitter")).toBe(0);
  await app.press("id:toggle-sidebar");
  await app.wait(220);
  expect(app.count("role:splitter")).toBe(1);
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
