import { expect, open, test } from "nsh/test";
import { fakeWorkbench } from "./workbench";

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
