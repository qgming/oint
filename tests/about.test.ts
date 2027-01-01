import { expect, open, test, type OpenOptions } from "nsh/test";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

const availableUpdate = {
  version: "0.2.1",
  notes: "## 更新说明\n\n- GitHub 发布日志",
  url: "https://github.com/qgming/oint/releases/download/v0.2.1/oint.zip",
  canInstall: true,
  shell: false,
};

async function openApplication(modules: NonNullable<OpenOptions["modules"]> = {}, savedPreferences: Record<string, string> = {}) {
  const workbench = fakeWorkbench();
  for (const [key, value] of Object.entries(savedPreferences)) workbench.model.preferences.set(key, value);
  const app = await open("../App.tsx", {
    width: 1180,
    height: 780,
    platform: "windows",
    modules: {
      ...workbench.modules,
      ...modules,
      nsh: {
        appInfo: { id: "com.qgming.oint", name: "Oint", version: "0.2.0", build: 4, development: false },
        ...modules.nsh,
      },
    },
  });
  await app.waitFor("id:empty-state");
  return app;
}

async function openAbout(modules: NonNullable<OpenOptions["modules"]> = {}, savedPreferences: Record<string, string> = {}) {
  const app = await openApplication(modules, savedPreferences);
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.press("id:settings-tab-about");
  await app.waitFor("id:settings-app-version");
  return app;
}

async function openStandaloneAbout(modules: NonNullable<OpenOptions["modules"]> = {}) {
  const workbench = fakeWorkbench();
  const app = await open("./fixtures/about.tsx", {
    width: 1180, height: 780, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: {
      ...workbench.modules, ...modules,
      nsh: { appInfo: { name: "Oint", version: "0.2.0", development: false }, ...modules.nsh },
    },
  });
  await app.waitFor("id:settings-app-version");
  return app;
}

async function checkWindowControls(app: Awaited<ReturnType<typeof open>>, windowId: string, prefix: string) {
  const win = app.window(windowId);
  const maximize = `id:${prefix}-maximize`;
  await app.waitUntil(() => win.state()?.mode === "normal");
  for (const control of ["minimize", "maximize", "close"]) {
    expect(app.shows(`id:${prefix}-${control}`)).toBe(true);
    const bounds = app.layout(`id:${prefix}-${control}`)!;
    expect(bounds.width).toBe(46);
    expect(bounds.height).toBe(38);
  }
  // NSH's main-window Windows caption uses these Segoe glyphs, at 10 pt.
  expect(app.texts(`id:${prefix}-minimize`)).toEqual(["\uE921"]);
  expect(app.texts(maximize)).toEqual(["\uE922"]);
  expect(app.texts(`id:${prefix}-close`)).toEqual(["\uE8BB"]);
  expect(app.spanStyle(`${maximize} >> text:\uE922`)).toMatchObject({
    fontFamily: "'Segoe Fluent Icons', 'Segoe MDL2 Assets'", fontSize: 10, fontWeight: 400,
  });

}

async function expectVisibleContent(app: Awaited<ReturnType<typeof open>>, selector: string) {
  await app.waitFor(selector);
  const bounds = app.layout(selector)!;
  expect(bounds.width).toBeGreaterThan(100);
  expect(bounds.height).toBeGreaterThan(100);
}

test("about page checks for updates on startup and opens markdown release notes", async () => {
  const checked: unknown[] = [];
  const app = await openAbout({
    "nsh/updater": { checkForUpdate: (options: unknown) => { checked.push(options); return availableUpdate; } },
  });
  await app.waitFor("id:settings-update-version");
  expect(app.texts().some((text) => text.includes("发现新版本！0.2.1"))).toBe(true);
  expect(checked).toEqual([{ locale: "zh-CN" }]);
  await app.press("id:settings-update-version");
  await app.waitFor("id:settings-update-notes-modal");
  expect(app.texts().some((text) => text.includes("GitHub 发布日志"))).toBe(true);
  expect(app.shows("id:settings-update-notes-modal")).toBe(true);
});

test("about page checks stable updates without a beta setting", async () => {
  const checked: unknown[] = [];
  const app = await openAbout({
    "nsh/updater": { checkForUpdate: (options: unknown) => { checked.push(options); return null; } },
  });
  await app.waitUntil(() => checked.length === 1);
  expect(app.shows("id:settings-beta-update-toggle")).toBe(false);
  expect(checked).toEqual([{ locale: "zh-CN" }]);
});

test("about page shows current version and retries a manual update check", async () => {
  let checks = 0;
  const app = await openAbout({
    "nsh/updater": { checkForUpdate: () => { checks += 1; return null; } },
  });
  await app.waitUntil(() => checks === 1);
  await app.waitFor("text:检查更新");
  expect(app.texts().some((text) => text.includes("0.2.0 (4)"))).toBe(true);
  await app.press("id:settings-update-action");
  await app.waitUntil(() => checks === 2);
  await app.waitFor("text:当前已是最新版本。");
});

test("development builds do not falsely report that the application is up to date", async () => {
  const app = await openAbout({
    nsh: { appInfo: { name: "Oint", version: "0.2.0", development: true } },
    "nsh/updater": { checkForUpdate: null },
  });
  await app.waitFor("id:settings-update-status");
  expect(app.texts().some((text) => text.includes("不执行自动更新检查"))).toBe(true);
  expect(app.texts()).not.toContain("检查完成，当前已是最新版本。");
});

test("failed background update checks remain visible and can be retried", async () => {
  let checks = 0;
  const app = await openAbout({
    "nsh/updater": { checkForUpdate: () => { if (++checks === 1) throw new Error("更新服务器不可达"); return null; } },
  });
  await app.waitFor("id:settings-update-error");
  expect(app.texts().some((text) => text.includes("更新服务器不可达"))).toBe(true);
  expect(app.accessibility("id:settings-update-action")?.disabled).toBe(false);
  await app.press("id:settings-update-action");
  await app.waitUntil(() => checks === 2);
  expect(app.shows("id:settings-update-error")).toBe(false);
});

test("automatic update download failures remain retryable", async () => {
  let downloads = 0;
  const app = await openAbout({
    "nsh/updater": {
      checkForUpdate: availableUpdate,
      downloadUpdate: () => { downloads += 1; throw new Error("下载更新失败"); },
    },
  });
  await app.waitFor("id:settings-update-version");
  await app.press("id:settings-update-action");
  await app.waitFor("id:settings-update-error");
  expect(downloads).toBe(1);
  expect(app.accessibility("id:settings-update-action")?.disabled).toBe(false);
});

test("updates that cannot be installed open their download URL", async () => {
  const opened: string[] = [];
  const app = await openAbout({
    nsh: { openUrl: (target: string) => { opened.push(target); return { opened: true }; } },
    "nsh/updater": { checkForUpdate: { ...availableUpdate, canInstall: false } },
  });
  await app.waitFor("id:settings-update-version");
  await app.press("id:settings-update-action");
  expect(opened).toEqual([availableUpdate.url]);
});

test("about information links open the author and source repository", async () => {
  const opened: string[] = [];
  const app = await openStandaloneAbout({
    nsh: { openUrl: (target: string) => { opened.push(target); return { opened: true }; } },
    "nsh/updater": { checkForUpdate: null },
  });
  await app.press("id:settings-author-link");
  await app.press("id:settings-repository-link");
  expect(opened).toEqual(["https://github.com/qgming", "https://github.com/qgming/oint"]);
});

test("opening and closing settings preserves the current conversation", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-about");
  await app.waitFor("id:settings-app-version");
  await app.window("settings").pressClose();
  await app.waitUntil(() => app.window("settings").state() === null);
  expect(app.shows("id:message-input")).toBe(true);
});

test("settings opens in its own window with shared caption glyphs and independent close behavior", async () => {
  const app = await openApplication();
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");

  expect(app.windowIds()).toContain("main");
  expect(app.windowIds()).toContain("settings");
  expect(app.window("settings").state()?.contentBounds.size).toEqual({ width: 1040, height: 720 });
  await expectVisibleContent(app, "id:settings-content");
  await checkWindowControls(app, "settings", "settings-window");
  expect(app.window("main").state()?.mode).toBe("normal");
  await app.window("settings").pressClose();
  await app.waitUntil(() => app.window("settings").state() === null);
  expect(app.shows("id:message-input")).toBe(true);
});

test("skill and built-in tool details open separate closable windows", async () => {
  const app = await openApplication();
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-skills");
  await app.waitFor("id:skill-card-builtin-grilling");
  await app.press("id:skill-card-builtin-grilling");
  await app.waitFor("id:skill-details-page");
  expect(app.viewStyle("id:skill-details-page-surface")?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
  expect(app.windowIds()).toContain("skill-details");
  expect(app.window("skill-details").state()?.contentBounds.size).toEqual({ width: 1080, height: 740 });
  await expectVisibleContent(app, "id:skill-workspace");
  await expectVisibleContent(app, "id:skill-file-list");
  await expectVisibleContent(app, "id:skill-document");
  expect(app.texts("id:skill-document").join("")).toContain("Ask focused questions before proposing a solution.");
  await checkWindowControls(app, "skill-details", "window-page");
  expect(app.window("settings").state()?.mode).toBe("normal");
  expect(app.window("main").state()?.mode).toBe("normal");
  await app.window("skill-details").pressClose();
  await app.waitUntil(() => app.window("skill-details").state() === null);
  expect(app.window("settings").state()).not.toBe(null);

  await app.press("id:settings-tab-tools");
  await app.waitFor("id:builtin-tool-oint_delegate");
  await app.press("id:builtin-tool-oint_delegate");
  await app.waitFor("id:builtin-tool-details-page");
  expect(app.viewStyle("id:builtin-tool-details-page-surface")?.cornerRadii?.every((radius) => radius > 0)).toBe(true);
  expect(app.windowIds()).toContain("builtin-tool-details");
  expect(app.window("builtin-tool-details").state()?.contentBounds.size).toEqual({ width: 960, height: 720 });
  await expectVisibleContent(app, "id:builtin-tool-details-page");
  await expectVisibleContent(app, "id:builtin-tool-definition");
  await checkWindowControls(app, "builtin-tool-details", "window-page");
  expect(app.window("settings").state()?.mode).toBe("normal");
  await app.window("builtin-tool-details").pressClose();
  await app.waitUntil(() => app.window("builtin-tool-details").state() === null);
  expect(app.window("settings").state()).not.toBe(null);
  expect(app.shows("id:settings-tab-tools")).toBe(true);
});

test("application startup checks once before settings and reopening settings does not recheck", async () => {
  let checks = 0;
  const app = await openApplication({
    "nsh/updater": { checkForUpdate: () => { checks += 1; return availableUpdate; } },
  });
  await app.waitFor("id:navigation-update-hint");
  expect(checks).toBe(1);
  expect(app.shows("id:settings-dialog")).toBe(false);
  expect(app.accessibility("id:navigation-update-hint")?.label).toBe("新版本 0.2.1");
  const settings = app.layout("id:navigation-settings")!;
  const update = app.layout("id:navigation-update-hint")!;
  expect(update.x).toBeGreaterThan(settings.x + settings.width - 1);
  for (let opening = 0; opening < 2; opening += 1) {
    await app.press("id:navigation-settings");
    await app.press("id:settings-tab-about");
    await app.waitFor("id:settings-update-version");
    await app.press("id:settings-tab-general");
    await app.press("id:settings-tab-about");
    expect(checks).toBe(1);
    await app.window("settings").pressClose();
  }
});

test("standalone settings leaves update checks manual", async () => {
  let checks = 0;
  const app = await openStandaloneAbout({
    "nsh/updater": { checkForUpdate: () => { checks += 1; return availableUpdate; } },
  });
  expect(checks).toBe(0);
  await app.press("id:settings-update-action");
  await app.waitFor("id:settings-update-version");
  expect(checks).toBe(1);
});

test("sidebar download shares progress with settings and keeps the downloading icon on the left", async () => {
  let downloads = 0;
  let stages = 0;
  let restarts = 0;
  let finish: (() => void) | undefined;
  const app = await openApplication({
    "nsh/updater": {
      checkForUpdate: availableUpdate,
      downloadUpdate: () => { downloads += 1; return new Promise<void>((resolve) => { finish = resolve; }); },
      installOnQuit: () => { stages += 1; },
      installAndRestart: () => { restarts += 1; },
    },
  });
  await app.waitFor("id:navigation-update-hint");
  const download = app.press("id:navigation-update-hint");
  await app.waitUntil(() => downloads === 1);
  expect(app.accessibility("id:navigation-update-hint")?.label).toBe("下载中");
  expect(app.enabled("id:navigation-update-hint")).toBe(false);
  const settings = app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  const about = app.press("id:settings-tab-about");
  await app.waitFor("text:下载中…");
  expect(app.enabled("id:settings-update-action")).toBe(false);
  const icon = app.layout("id:settings-update-action-icon")!;
  const label = app.layout("id:settings-update-action-label")!;
  expect(icon.x + icon.width <= label.x).toBe(true);
  finish?.();
  await Promise.all([download, settings, about]);
  await app.waitFor("text:重启安装");
  expect(stages).toBe(1);
  expect(restarts).toBe(0);
});

test("sidebar download retries a failed download without repeating the update check", async () => {
  let checks = 0;
  let downloads = 0;
  const app = await openApplication({
    "nsh/updater": {
      checkForUpdate: () => { checks += 1; return availableUpdate; },
      downloadUpdate: () => { downloads += 1; throw new Error("Retryable download failure."); },
    },
  });
  await app.waitFor("id:navigation-update-hint");
  await app.press("id:navigation-update-hint");
  expect(app.accessibility("id:navigation-update-hint")?.label).toBe("重试更新");
  await app.press("id:navigation-update-hint");
  expect(downloads).toBe(2);
  expect(checks).toBe(1);
});
