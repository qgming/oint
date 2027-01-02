import { expect, test } from "nsh/test";
import { createPreferenceStore, normalizeMotionPreference, parseMotionPreference, resolvesReducedMotion, UI_PREFERENCE_MIGRATION_KEY, UI_PREFERENCE_PREFIX } from "../src/preferences";

function fixture(legacy: [string, string][] = []) {
  const storage = new Map<string, string>();
  const writes: [string, string][] = [];
  const runtimeWrites: [string, string][] = [];
  let failStorage = false;
  const store = createPreferenceStore({
    getItem: async (key) => storage.get(key) ?? null,
    setItem: async (key, value) => {
      if (failStorage) throw new Error("storage unavailable");
      storage.set(key, value);
      writes.push([key, value]);
    },
  }, {
    read: async () => legacy.map(([key, value]) => ({ key, value })),
    write: async (key, value) => { runtimeWrites.push([key, value]); return true; },
  });
  return { store, storage, writes, runtimeWrites, failStorage: (value: boolean) => { failStorage = value; } };
}

test("migrates validated legacy UI preferences but leaves runtime settings in Rust", async () => {
  const value = fixture([
    ["appearance", "dark"],
    ["reduceMotion", "true"],
    ["sidebarWidth", "260"],
    ["sidebarWidth", "broken"],
    ["builtinTool.oint_search", "false"],
  ]);
  const preferences = await value.store.read();
  expect(preferences).toContainEqual(
    { key: "builtinTool.oint_search", value: "false" },
  );
  expect(preferences).toContainEqual({ key: "appearance", value: "dark" });
  expect(preferences).toContainEqual({ key: "reduceMotion", value: "on" });
  expect(preferences).toContainEqual({ key: "sidebarWidth", value: "260" });
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "appearance")).toBe("dark");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "reduceMotion")).toBe("on");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "sidebarWidth")).toBe("260");
  expect(value.storage.has(UI_PREFERENCE_PREFIX + "builtinTool.oint_search")).toBe(false);
  expect(value.storage.get(UI_PREFERENCE_MIGRATION_KEY)).toBe("1");
  expect(await value.store.write("builtinTool.oint_search", "false")).toBe(true);
  expect(value.runtimeWrites).toEqual([["builtinTool.oint_search", "false"]]);
});

test("Storage values win over legacy rows and UI writes never call Rust", async () => {
  const value = fixture([["appearance", "light"]]);
  value.storage.set(UI_PREFERENCE_PREFIX + "appearance", "dark");
  expect((await value.store.read()).find(({ key }) => key === "appearance")?.value).toBe("dark");
  await value.store.write("appearance", "system");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "appearance")).toBe("system");
  expect(value.runtimeWrites).toEqual([]);
});

test("a single UI read uses only the requested Storage key after migration", async () => {
  const reads: string[] = [];
  const key = "oint:model-catalogs:v1";
  const store = createPreferenceStore({
    getItem: async (name) => {
      reads.push(name);
      return name === UI_PREFERENCE_MIGRATION_KEY ? "1" : name === UI_PREFERENCE_PREFIX + key ? "[]" : "broken";
    },
    setItem: async () => { throw new Error("unexpected write"); },
  }, {
    read: async () => { throw new Error("unexpected runtime read"); },
    write: async () => false,
  });
  expect(await store.readUi(key)).toBe("[]");
  expect(await store.readUi("sidebarWidth")).toBeUndefined();
  expect(reads).toEqual([UI_PREFERENCE_MIGRATION_KEY, UI_PREFERENCE_PREFIX + key, UI_PREFERENCE_PREFIX + "sidebarWidth"]);
});

test("invalid UI values reject and failed migrations can retry", async () => {
  const value = fixture();
  await expect(value.store.write("sidebarWidth", "12")).rejects.toThrow("面板宽度超出范围");
  await expect(value.store.write("appearance", "unknown")).rejects.toThrow("外观设置无效");
  await expect(value.store.write("reduceMotion", "true-ish")).rejects.toThrow("动效设置无效");
  await expect(value.store.write("reduceMotion", "systematic")).rejects.toThrow("动效设置无效");
  await value.store.write("reduceMotion", "system");
  await value.store.write("reduceMotion", "on");
  await value.store.write("reduceMotion", "off");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "reduceMotion")).toBe("off");
  await expect(value.store.write("navigationSections", JSON.stringify({ projectsOpen: false, collapsedHistoryGroupIds: [1] }))).rejects.toThrow("侧边栏分组状态无效");
  const failedMigration = fixture();
  failedMigration.failStorage(true);
  await expect(failedMigration.store.read()).rejects.toThrow("storage unavailable");
  failedMigration.failStorage(false);
  await failedMigration.store.read();
  await value.store.write("navigationSections", JSON.stringify({ projectsOpen: false, collapsedHistoryGroupIds: ["week"] }));
  await value.store.write("sidebarWidth", "260");
  expect(value.storage.get(UI_PREFERENCE_MIGRATION_KEY)).toBe("1");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "sidebarWidth")).toBe("260");
});

test("legacy motion booleans migrate while the new mode defaults to off", async () => {
  const disabled = fixture();
  expect(parseMotionPreference(await disabled.store.readUi("reduceMotion"))).toBe("off");
  expect(parseMotionPreference(undefined)).toBe("off");
  expect(parseMotionPreference("true")).toBe("on");
  expect(parseMotionPreference("false")).toBe("off");
  expect(normalizeMotionPreference("true")).toBe("on");
  expect(resolvesReducedMotion("off", true)).toBe(false);
  expect(resolvesReducedMotion("on", false)).toBe(true);
  expect(resolvesReducedMotion("system", true)).toBe(true);
  expect(resolvesReducedMotion("system", false)).toBe(false);
  const enabled = fixture([["reduceMotion", "true"]]);
  expect((await enabled.store.read()).find(({ key }) => key === "reduceMotion")?.value).toBe("on");
  expect(enabled.storage.get(UI_PREFERENCE_PREFIX + "reduceMotion")).toBe("on");
});

test("fresh reads observe writes while an earlier snapshot waits for UI storage", async () => {
  const key = "builtinTool.oint_search";
  const storage = new Map<string, string>([[UI_PREFERENCE_MIGRATION_KEY, "1"]]);
  const runtimeValues = new Map([[key, "true"]]);
  let runtimeReads = 0;
  let blockStorage = true;
  let enteredStorage = () => {};
  let releaseStorage = () => {};
  const storageEntered = new Promise<void>((resolve) => { enteredStorage = resolve; });
  const storageGate = new Promise<void>((resolve) => { releaseStorage = resolve; });
  const store = createPreferenceStore({
    getItem: async (name) => {
      if (name === UI_PREFERENCE_PREFIX + "appearance" && blockStorage) {
        blockStorage = false;
        enteredStorage();
        await storageGate;
      }
      return storage.get(name) ?? null;
    },
    setItem: async (name, value) => { storage.set(name, value); },
  }, {
    read: async () => {
      runtimeReads++;
      return [...runtimeValues].map(([name, value]) => ({ key: name, value }));
    },
    write: async (name, value) => { runtimeValues.set(name, value); return true; },
  });

  const earlier = store.read();
  await storageEntered;
  try {
    expect(store.read()).toBe(earlier);
    expect(await store.write(key, "false")).toBe(true);
    const latest = await store.read(true);
    expect(latest.find((entry) => entry.key === key)?.value).toBe("false");
    expect(runtimeReads).toBe(2);
  } finally {
    releaseStorage();
  }
  expect((await earlier).find((entry) => entry.key === key)?.value).toBe("true");
  expect((await store.read()).find((entry) => entry.key === key)?.value).toBe("false");
});
