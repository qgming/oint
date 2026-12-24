import { expect, test } from "nsh/test";
import { createPreferenceStore, UI_PREFERENCE_MIGRATION_KEY, UI_PREFERENCE_PREFIX } from "../src/preferences";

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
    ["sidebarWidth", "260"],
    ["sidebarWidth", "broken"],
    ["builtinTool.oint_search", "false"],
  ]);
  const preferences = await value.store.read();
  expect(preferences).toContainEqual(
    { key: "builtinTool.oint_search", value: "false" },
  );
  expect(preferences).toContainEqual({ key: "appearance", value: "dark" });
  expect(preferences).toContainEqual({ key: "sidebarWidth", value: "260" });
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "appearance")).toBe("dark");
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

test("invalid UI values reject and failed migrations can retry", async () => {
  const value = fixture();
  await expect(value.store.write("sidebarWidth", "12")).rejects.toThrow("面板宽度超出范围");
  await expect(value.store.write("appearance", "unknown")).rejects.toThrow("外观设置无效");
  value.failStorage(true);
  await expect(value.store.read()).rejects.toThrow("storage unavailable");
  value.failStorage(false);
  await value.store.write("sidebarWidth", "260");
  expect(value.storage.get(UI_PREFERENCE_MIGRATION_KEY)).toBe("1");
  expect(value.storage.get(UI_PREFERENCE_PREFIX + "sidebarWidth")).toBe("260");
});
