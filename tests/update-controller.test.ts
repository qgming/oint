import { afterEach, beforeEach, expect, test } from "nsh/test";
import { applyLanguage } from "../src/i18n";
import { createUpdateController, type UpdateDependencies } from "../src/settings/update-controller";

beforeEach(() => applyLanguage("zh-CN"));
afterEach(() => applyLanguage(null));

const availableUpdate = { version: "0.2.1", url: "https://example.test/oint.zip", canInstall: true, shell: false };

function controllerFixture(overrides: Partial<UpdateDependencies> = {}, hasActiveWork = () => false, beforeRestart?: () => Promise<void>) {
  const calls = { checks: 0, downloads: 0, stages: 0, restarts: 0, opened: [] as string[] };
  const controller = createUpdateController({
    hasActiveWork, beforeRestart, dependencies: {
      check: async () => { calls.checks += 1; return availableUpdate; },
      download: async (onProgress) => { calls.downloads += 1; onProgress?.({ received: 10, total: 10 }); },
      stage: async () => { calls.stages += 1; },
      restart: async () => { calls.restarts += 1; },
      open: async (url) => { calls.opened.push(url); return { opened: true }; },
      ...overrides,
    },
  });
  return { controller, calls };
}

test("update checks start only when requested and startup is idempotent", async () => {
  const { controller, calls } = controllerFixture();
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  expect(calls.checks).toBe(0);
  controller.start();
  controller.start();
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  expect(calls.checks).toBe(1);
  expect(controller.status()).toBe("available");
  await controller.check();
  expect(calls.checks).toBe(2);
  controller.dispose();
});

test("update checks request release notes in the app language", async () => {
  const locales: string[] = [];
  const { controller } = controllerFixture({
    check: async (options) => { locales.push(options?.locale ?? ""); return availableUpdate; },
  });
  await controller.check();
  applyLanguage("en");
  await controller.check();
  expect(locales).toEqual(["zh-CN", "en"]);
  controller.dispose();
});

test("download stages on quit without restarting active work", async () => {
  let active = true;
  const { controller, calls } = controllerFixture({}, () => active);
  await controller.check();
  await controller.download();
  expect(controller.status()).toBe("readyOnQuit");
  expect(controller.progress()).toEqual({ received: 10, total: 10 });
  expect(calls.stages).toBe(1);
  expect(calls.restarts).toBe(0);
  expect(controller.canRestart()).toBe(false);
  await controller.restart();
  expect(calls.restarts).toBe(0);
  expect(controller.error()).toContain("运行中的任务");
  active = false;
  expect(controller.canRestart()).toBe(true);
  await controller.restart();
  expect(calls.restarts).toBe(1);
  controller.dispose();
});

test("restart rechecks active work after flushing and recovers when flushing fails", async () => {
  let active = false;
  const { controller, calls } = controllerFixture({}, () => active, async () => { active = true; });
  await controller.check();
  await controller.download();
  await controller.restart();
  expect(controller.status()).toBe("readyOnQuit");
  expect(calls.restarts).toBe(0);
  controller.dispose();
  const failed = controllerFixture({}, () => false, async () => { throw new Error("保存失败"); });
  await failed.controller.check();
  await failed.controller.download();
  await failed.controller.restart();
  expect(failed.controller.status()).toBe("readyOnQuit");
  expect(failed.controller.error()).toBe("保存失败");
  expect(failed.calls.restarts).toBe(0);
  failed.controller.dispose();
});

test("cancel aborts a pending download and ignores late progress and completion", async () => {
  let finish: (() => void) | undefined;
  let report: ((value: { received: number; total: number }) => void) | undefined;
  let signal: AbortSignal | undefined;
  const { controller, calls } = controllerFixture({ download: (onProgress, options) => {
    signal = options?.signal ?? undefined;
    report = onProgress ?? undefined;
    return new Promise<void>((resolve) => { finish = resolve; });
  } });
  await controller.check();
  const pending = controller.download();
  expect(controller.status()).toBe("downloading");
  controller.cancel();
  expect(signal?.aborted).toBe(true);
  report?.({ received: 10, total: 10 });
  finish?.();
  await pending;
  expect(controller.status()).toBe("available");
  expect(controller.progress()).toBe(null);
  expect(calls.stages).toBe(0);
  controller.dispose();
});

test("disposed controllers ignore pending checks and cancel scheduled startup", async () => {
  let finish: ((value: typeof availableUpdate) => void) | undefined;
  const { controller } = controllerFixture({ check: () => new Promise((resolve) => { finish = resolve; }) });
  const pending = controller.check();
  controller.dispose();
  finish?.(availableUpdate);
  await pending;
  expect(controller.update()).toBe(null);
  const scheduled = controllerFixture();
  scheduled.controller.start();
  scheduled.controller.dispose();
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  expect(scheduled.calls.checks).toBe(0);
});

test("check and download failures remain retryable without restarting", async () => {
  let fail = true;
  const { controller, calls } = controllerFixture({
    check: async () => { if (fail) throw new Error("检查失败"); return availableUpdate; },
    download: async () => { throw new Error("下载失败"); },
  });
  await controller.check();
  expect(controller.status()).toBe("error");
  expect(controller.error()).toBe("检查失败");
  fail = false;
  await controller.check();
  expect(controller.error()).toBe("");
  await controller.download();
  expect(controller.status()).toBe("error");
  expect(controller.error()).toBe("下载失败");
  expect(calls.restarts).toBe(0);
  expect(calls.stages).toBe(0);
  controller.dispose();
});

test("network timeout checks explain GitHub CDN and proxy requirements", async () => {
  const { controller } = controllerFixture({
    check: async () => { throw new Error("request timed out"); },
  });
  await controller.check();
  expect(controller.status()).toBe("error");
  expect(controller.error()).toContain("GitHub Release");
  expect(controller.error()).toContain("VPN");
  expect(controller.error()).toContain("HTTPS_PROXY/ALL_PROXY");
  expect(controller.error()).toContain("request timed out");
  controller.dispose();
});

test("updates without native install support open a browser without downloading", async () => {
  const { controller, calls } = controllerFixture({ check: async () => ({ ...availableUpdate, canInstall: false }) });
  await controller.check();
  await controller.download();
  expect(calls.opened).toEqual([availableUpdate.url]);
  expect(calls.downloads).toBe(0);
  expect(calls.stages).toBe(0);
  controller.dispose();
});

test("restart resets to available and prompts redownload on ERR_NSH_UPDATE_NOT_DOWNLOADED", async () => {
  let failRestart = true;
  const { controller, calls } = controllerFixture({
    restart: async () => {
      calls.restarts += 1;
      if (failRestart) throw Object.assign(new Error("update not downloaded"), { code: "ERR_NSH_UPDATE_NOT_DOWNLOADED" });
    },
  });
  await controller.check();
  await controller.download();
  expect(controller.status()).toBe("readyOnQuit");
  await controller.restart();
  expect(controller.status()).toBe("available");
  expect(controller.progress()).toBe(null);
  expect(controller.error()).toContain("重新下载");
  failRestart = false;
  await controller.download();
  expect(controller.status()).toBe("readyOnQuit");
  expect(controller.error()).toBe("");
  await controller.restart();
  expect(calls.restarts).toBe(2);
  controller.dispose();
});

test("installOnQuit resets to available when nested cause reports ERR_NSH_UPDATE_NOT_DOWNLOADED", async () => {
  const { controller } = controllerFixture({
    stage: async () => {
      throw Object.assign(new Error("stage failed"), { cause: { code: "ERR_NSH_UPDATE_NOT_DOWNLOADED" } });
    },
  });
  await controller.check();
  await controller.download();
  expect(controller.status()).toBe("available");
  expect(controller.progress()).toBe(null);
  expect(controller.error()).toContain("重新下载");
  controller.dispose();
});
