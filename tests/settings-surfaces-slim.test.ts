import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("settings tabs mount lazily on first activation and keep visited tab state across switches", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  let skillsReads = 0;
  let credentialReads = 0;
  const originalSkills = bridge["Workbench.skills"];
  const originalCredential = bridge["Workbench.searchCredentialConfigured"];
  bridge["Workbench.skills"] = async () => { skillsReads += 1; return originalSkills(); };
  bridge["Workbench.searchCredentialConfigured"] = async (provider: string) => {
    credentialReads += 1;
    return originalCredential(provider);
  };

  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", modules: fake.modules });
  await app.waitFor("id:empty-state");
  const skillsBefore = skillsReads;
  const credentialsBefore = credentialReads;

  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.waitUntil(() => app.accessibility("id:settings-language")?.disabled === false);
  // Default general page neither mounts nor reads skills or tool credentials.
  expect(skillsReads).toBe(skillsBefore);
  expect(credentialReads).toBe(credentialsBefore);

  await app.press("id:settings-tab-skills");
  await app.waitFor("id:skill-card-builtin-grilling");
  await app.waitUntil(() => skillsReads > skillsBefore);
  expect(credentialReads).toBe(credentialsBefore);

  await app.press("id:skill-toggle-builtin-grilling");
  await app.waitFor("text:已停用 grilling");

  await app.press("id:settings-tab-tools");
  await app.waitUntil(() => app.accessibility("id:toggle-builtin-tool-oint_skills")?.disabled === false);
  expect(credentialReads).toBeGreaterThan(credentialsBefore);

  await app.press("id:settings-tab-general");
  await app.press("id:settings-tab-skills");
  await app.waitFor("text:已停用 grilling");
  expect(app.texts("id:skills-status").join("")).toContain("已停用 grilling");
  expect(app.accessibility("id:skill-toggle-builtin-grilling")?.checked).toBe("false");

  await app.press("id:settings-tab-archive");
  await app.waitFor("id:settings-archive-search");
  await app.press("id:settings-tab-skills");
  expect(app.texts("id:skills-status").join("")).toContain("已停用 grilling");
});

test("motion preference defaults off and persists each of its three choices", async () => {
  const key = "oint:ui-preference:v1:reduceMotion";
  const { app, model } = await openApp();
  await app.waitFor("id:empty-state");
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.waitUntil(() => app.accessibility("id:settings-reduce-motion")?.disabled === false);
  expect(app.texts("id:settings-reduce-motion")).toContain("关闭");
  expect(model.storage.get(key)).toBeUndefined();

  await app.press("id:settings-reduce-motion");
  await app.keyboard.press("home");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts("id:settings-reduce-motion").includes("跟随系统"));
  expect(model.storage.get(key)).toBe("system");
  await app.press("id:settings-reduce-motion");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts("id:settings-reduce-motion").includes("开启"));
  expect(model.storage.get(key)).toBe("on");
  await app.press("id:settings-reduce-motion");
  await app.keyboard.press("home");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts("id:settings-reduce-motion").includes("关闭"));
  expect(model.storage.get(key)).toBe("off");
  await app.press("id:settings-window-close");
  await app.press("id:navigation-settings");
  await app.waitUntil(() => app.accessibility("id:settings-reduce-motion")?.disabled === false);
  expect(app.texts("id:settings-reduce-motion")).toContain("关闭");
});

test("expanded folder ignores superseded directory reads after collapse and re-expansion", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const originalList = bridge["Workbench.listDirectory"];
  const first = deferred<{ path: string; entries: { name: string; path: string; directory: boolean; link: boolean; bytes: number }[]; truncated: boolean }>();
  const second = deferred<{ path: string; entries: { name: string; path: string; directory: boolean; link: boolean; bytes: number }[]; truncated: boolean }>();
  let srcReads = 0;
  bridge["Workbench.listDirectory"] = async (projectId: string, path: string) => {
    if (path !== "src") return originalList(projectId, path);
    srcReads += 1;
    if (srcReads === 1) return first.promise;
    if (srcReads === 2) return second.promise;
    return originalList(projectId, path);
  };

  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", modules: fake.modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.press("id:inspector-choose-files");
  await app.waitFor("id:inspector-file-src");

  const firstOpen = app.press("id:inspector-file-src");
  await app.waitUntil(() => srcReads === 1);
  await app.press("id:inspector-file-src"); // collapse
  const secondOpen = app.press("id:inspector-file-src"); // re-expand before first read finishes
  await app.waitUntil(() => srcReads === 2);

  second.resolve({ path: "src", entries: [{ name: "fresh.rs", path: "src/fresh.rs", directory: false, link: false, bytes: 4 }], truncated: false });
  await app.waitFor("text:fresh.rs");
  first.resolve({ path: "src", entries: [{ name: "stale.rs", path: "src/stale.rs", directory: false, link: false, bytes: 4 }], truncated: false });
  await Promise.all([firstOpen, secondOpen]);
  await app.wait(80);

  expect(app.shows("text:stale.rs")).toBe(false);
  expect(app.shows("text:fresh.rs")).toBe(true);
});
