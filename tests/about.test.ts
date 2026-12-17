import { expect, open, test, type OpenOptions } from "nsh/test";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";

async function openAbout(modules: NonNullable<OpenOptions["modules"]> = {}) {
  const workbench = fakeWorkbench();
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
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.press("id:settings-tab-about");
  await app.waitFor("id:settings-app-version");
  return app;
}

async function openLogSettings(modules: NonNullable<OpenOptions["modules"]> = {}) {
  const workbench = fakeWorkbench();
  const app = await open("./fixtures/about.tsx", {
    width: 1180, height: 780, platform: "windows", modules: { ...workbench.modules, ...modules },
  });
  await app.waitFor("id:settings-app-version");
  return app;
}

test("about page displays application version and checks GitHub releases without leaving the page", async () => {
  const opened: string[] = [];
  const checked: unknown[] = [];
  const url = "https://github.com/qgming/oint/releases/download/v0.2.1/oint.zip";
  const app = await openAbout({
    nsh: { openUrl: (target: string) => { opened.push(target); return { opened: true }; } },
    "nsh/updater": {
      checkForUpdate: (options: unknown) => { checked.push(options); return { version: "0.2.1", notes: "GitHub 发布日志", url, canInstall: false, shell: false }; },
    },
  });
  expect(app.texts().some((text) => text.includes("0.2.0 (4)"))).toBe(true);
  await app.press("id:settings-check-updates");
  await app.waitFor("text:发现新版本 0.2.1");
  expect(app.texts().some((text) => text.includes("GitHub 发布日志"))).toBe(true);
  expect(checked).toEqual([{ locale: "zh-CN" }]);
  await app.press("id:settings-install-update");
  expect(opened).toEqual([url]);
  await app.press("id:settings-open-releases");
  expect(opened).toEqual([url, "https://github.com/qgming/oint/releases/latest"]);
  expect(app.shows("id:settings-dialog")).toBe(true);
  expect(app.shows("id:settings-page-about")).toBe(true);
});

test("about page reports when the packaged application is up to date", async () => {
  const app = await openAbout({ "nsh/updater": { checkForUpdate: null } });
  await app.press("id:settings-check-updates");
  await app.waitFor("id:settings-update-status");
  expect(app.texts()).toContain("检查完成，当前已是最新版本。");
});

test("development builds do not falsely report that the application is up to date", async () => {
  const app = await openAbout({
    nsh: { appInfo: { name: "Oint", version: "0.2.0", development: true } },
    "nsh/updater": { checkForUpdate: null },
  });
  await app.press("id:settings-check-updates");
  await app.waitFor("id:settings-update-status");
  expect(app.texts().some((text) => text.includes("NSH 不执行自动更新检查"))).toBe(true);
  expect(app.texts()).not.toContain("检查完成，当前已是最新版本。");
});

test("failed update checks remain visible and can be retried", async () => {
  let checks = 0;
  const app = await openAbout({
    "nsh/updater": { checkForUpdate: () => { if (++checks === 1) throw new Error("更新服务器不可达"); return null; } },
  });
  await app.press("id:settings-check-updates");
  await app.waitFor("id:settings-update-error");
  expect(app.texts().some((text) => text.includes("更新服务器不可达"))).toBe(true);
  expect(app.accessibility("id:settings-check-updates")?.disabled).toBe(false);
  await app.press("id:settings-check-updates");
  await app.waitFor("id:settings-update-status");
  expect(checks).toBe(2);
  expect(app.shows("id:settings-update-error")).toBe(false);
});

for (const failure of ["download", "install"]) {
  test("automatic updates recover from a failed " + failure, async () => {
    let downloads = 0;
    let installs = 0;
    const app = await openAbout({
      "nsh/updater": {
        checkForUpdate: { version: "0.2.1", canInstall: true, shell: false, url: "https://github.com/qgming/oint/releases/download/v0.2.1/oint.zip" },
        downloadUpdate: () => { downloads += 1; if (failure === "download") throw new Error("下载更新失败"); },
        installAndRestart: () => { installs += 1; throw new Error("安装更新失败"); },
      },
    });
    await app.press("id:settings-check-updates");
    await app.waitFor("id:settings-install-update");
    await app.press("id:settings-install-update");
    await app.waitFor("id:settings-update-error");
    expect(downloads).toBe(1);
    expect(installs).toBe(failure === "download" ? 0 : 1);
    expect(app.accessibility("id:settings-check-updates")?.disabled).toBe(false);
    await app.press("id:settings-check-updates");
    await app.waitFor("id:settings-install-update");
  });
}

test("about page keeps logs available through refresh and copy controls", async () => {
  const copied: string[] = [];
  const app = await openLogSettings({
    nsh: { "Clipboard.writeText": (text: string) => { copied.push(text); return "written"; } },
  });
  await app.press("id:settings-toggle-log");
  await app.waitFor("id:settings-log-content");
  expect(app.texts()).toContain("C:/fixture/logs/app.log");
  expect(app.texts().some((text) => text.includes("应用日志 1"))).toBe(true);
  await app.press("id:settings-refresh-log");
  await app.waitUntil(() => app.texts().some((text) => text.includes("应用日志 2")));
  await app.press("id:settings-copy-log");
  await app.waitFor("text:已复制");
  expect(copied).toEqual(["2026-12-17 INFO fixture: 应用日志 2"]);
  await app.press("id:settings-tab-general");
  await app.press("id:settings-tab-about");
  expect(app.shows("id:settings-log-content")).toBe(true);
  expect(app.texts().some((text) => text.includes("应用日志 2"))).toBe(true);
  expect(app.texts()).toContain("日志较长，以下仅显示末尾 512 KiB。");
  await app.press("id:settings-toggle-log");
  expect(app.shows("id:settings-log-content")).toBe(false);
  expect(app.shows("id:settings-dialog")).toBe(true);
});

test("missing runtime logs show an actionable error without closing settings", async () => {
  const app = await openAbout({ process: { default: { logFile: null } } });
  await app.press("id:settings-toggle-log");
  await app.waitFor("id:settings-log-error");
  expect(app.texts().some((text) => text.includes("当前运行环境没有日志文件"))).toBe(true);
  expect(app.accessibility("id:settings-toggle-log")?.disabled).toBe(false);
  expect(app.shows("id:settings-dialog")).toBe(true);
});

test("browser and clipboard failures are not reported as successful actions", async () => {
  let browserCalls = 0;
  let clipboardCalls = 0;
  const app = await openLogSettings({
    nsh: { openUrl: () => ({ opened: ++browserCalls > 1 }), "Clipboard.writeText": () => ++clipboardCalls > 1 ? "written" : "failed" },
  });
  await app.press("id:settings-open-releases");
  await app.waitFor("id:settings-update-error");
  await app.press("id:settings-open-releases");
  expect(app.shows("id:settings-update-error")).toBe(false);
  await app.press("id:settings-toggle-log");
  await app.waitFor("id:settings-log-content");
  await app.press("id:settings-copy-log");
  await app.waitFor("id:settings-log-error");
  expect(app.texts().some((text) => text.includes("复制日志失败"))).toBe(true);
  expect(app.texts()).not.toContain("已复制");
  await app.press("id:settings-copy-log");
  await app.waitFor("text:已复制");
  expect(app.shows("id:settings-log-error")).toBe(false);
});

test("native log read errors preserve settings and allow another attempt", async () => {
  const paths: string[] = [];
  const app = await openAbout({
    process: { default: { logFile: "C:/fixture/logs/app.log" } },
    "fs/promises": { readFile: (path: string) => { paths.push(path); throw new Error("无法读取应用日志"); } },
  });
  await app.press("id:settings-toggle-log");
  await app.waitFor("id:settings-log-error");
  expect(app.texts().some((text) => text.includes("无法读取应用日志"))).toBe(true);
  await app.press("id:settings-toggle-log");
  expect(paths).toEqual(["C:/fixture/logs/app.log", "C:/fixture/logs/app.log"]);
  expect(app.shows("id:settings-dialog")).toBe(true);
});

test("opening and closing settings preserves the current conversation", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-settings");
  await app.press("id:settings-tab-about");
  await app.waitFor("id:settings-app-version");
  await app.press("id:settings-close");
  expect(app.shows("id:settings-dialog")).toBe(false);
  expect(app.shows("id:message-input")).toBe(true);
});
