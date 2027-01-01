import { expect, open, test } from "nsh/test";
import { fakeWorkbench } from "./workbench";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

type FakeModules = ReturnType<typeof fakeWorkbench>["modules"];

function guardNativeClient(modules: FakeModules, nativeReady: () => boolean) {
  const bridge = modules["oint-workbench"];
  const originalPreferences = bridge["Workbench.preferences"];
  const originalCatalog = bridge["Workbench.agentCatalog"];
  bridge["Workbench.preferences"] = async () => {
    if (!nativeReady()) throw new Error("工作台尚未初始化");
    return originalPreferences();
  };
  bridge["Workbench.agentCatalog"] = async () => {
    if (!nativeReady()) throw new Error("工作台尚未初始化");
    return originalCatalog();
  };
}

test("general settings waits for pending initialize instead of reading an uninitialized client", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  const gate = deferred();
  let nativeReady = false;
  let initializeCalls = 0;
  const originalInitialize = bridge["Workbench.initialize"];
  bridge["Workbench.initialize"] = async (_home?: string | null) => {
    initializeCalls += 1;
    await gate.promise;
    nativeReady = true;
    return originalInitialize();
  };
  guardNativeClient(fake.modules, () => nativeReady);

  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: fake.modules });
  // While native initialize is still pending, the main workbench stays on its empty state.
  await app.waitFor("id:empty-state");
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.wait(60);

  // General settings must neither read preferences early nor surface the native guard error.
  expect(fake.model.preferenceRequests).toBe(0);
  expect(app.shows("text:工作台尚未初始化")).toBe(false);
  expect(app.shows("text:重新读取")).toBe(false);

  gate.resolve();
  await app.waitUntil(() => fake.model.preferenceRequests > 0);
  await app.waitUntil(() => app.accessibility("id:settings-language")?.disabled === false);
  expect(app.shows("text:工作台尚未初始化")).toBe(false);
  expect(app.shows("text:重新读取")).toBe(false);
  expect(initializeCalls).toBe(1);
});

test("reopening settings after a native runtime reset re-initializes instead of failing reload", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  let nativeReady = false;
  let initializeCalls = 0;
  const originalInitialize = bridge["Workbench.initialize"];
  bridge["Workbench.initialize"] = async (_home?: string | null) => {
    initializeCalls += 1;
    const overview = await originalInitialize();
    nativeReady = true;
    return overview;
  };
  guardNativeClient(fake.modules, () => nativeReady);

  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: fake.modules });
  await app.waitFor("id:empty-state");
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.waitUntil(() => app.accessibility("id:settings-language")?.disabled === false);

  // Simulate native host/runtime replacement: slot.client is gone while this JS module lives on.
  nativeReady = false;
  await app.window("settings").pressClose();
  await app.waitUntil(() => app.window("settings").state() === null);
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");

  await app.waitUntil(() => app.accessibility("id:settings-language")?.disabled === false);
  expect(nativeReady).toBe(true);
  expect(initializeCalls).toBe(2);
  expect(app.shows("text:工作台尚未初始化")).toBe(false);
  expect(app.shows("text:重新读取")).toBe(false);
});

test("failed initialize is not cached and the settings reload button retries initialization", async () => {
  const fake = fakeWorkbench();
  const bridge = fake.modules["oint-workbench"];
  let nativeReady = false;
  let failInitialize = true;
  let initializeCalls = 0;
  const originalInitialize = bridge["Workbench.initialize"];
  bridge["Workbench.initialize"] = async (_home?: string | null) => {
    initializeCalls += 1;
    if (failInitialize) throw new Error("初始化暂时失败");
    const overview = await originalInitialize();
    nativeReady = true;
    return overview;
  };
  guardNativeClient(fake.modules, () => nativeReady);

  const app = await open("../App.tsx", { width: 1180, height: 780, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: fake.modules });
  await app.press("id:navigation-settings");
  await app.waitFor("id:settings-dialog");
  await app.waitFor("text:重新读取");

  failInitialize = false;
  await app.press("text:重新读取");
  await app.waitUntil(() => app.accessibility("id:settings-language")?.disabled === false);
  expect(nativeReady).toBe(true);
  expect(initializeCalls).toBeGreaterThanOrEqual(3);
  expect(app.shows("text:工作台尚未初始化")).toBe(false);
  expect(app.shows("text:重新读取")).toBe(false);
});
