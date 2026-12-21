import { expect, open, test } from "nsh/test";
import { fakeWorkbench } from "./workbench";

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
