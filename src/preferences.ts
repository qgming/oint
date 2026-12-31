import type { StorageModule } from "nsh";
import type { PreferenceView } from "oint-workbench";
import { utf8Bytes } from "./utf8";

export const UI_PREFERENCE_KEYS = [
  "selectedSession", "selectedProject", "sidebarWidth", "inspectorWidth", "sidebarOpen", "inspectorOpen",
  "boardProjectId", "boardInspectorWidth",
  "appearance", "lightStyle", "darkStyle", "language", "expandedProjects", "workspaceTabs", "activeTabId",
  "modelCatalogCache", "oint:model-catalogs:v1",
] as const;
export const UI_PREFERENCE_PREFIX = "oint:ui-preference:v1:";
export const UI_PREFERENCE_MIGRATION_KEY = "oint:ui-preferences-migrated:v1";
const uiKeys = new Set<string>(UI_PREFERENCE_KEYS);

export function isUiPreference(key: string): boolean {
  return uiKeys.has(key);
}

export function validateUiPreference(key: string, value: string): void {
  if (!isUiPreference(key)) throw new Error("不支持的界面偏好设置");
  const bytes = utf8Bytes(value);
  if (bytes > 16 * 1024) throw new Error("界面偏好设置超出长度限制");
  switch (key) {
    case "selectedSession":
    case "selectedProject":
    case "boardProjectId":
    case "activeTabId":
      if (bytes > 256) throw new Error("界面偏好设置超出长度限制");
      break;
    case "sidebarWidth":
    case "boardInspectorWidth":
    case "inspectorWidth": {
      if (!/^\+?\d+$/.test(value)) throw new Error("面板宽度无效");
      const width = Number(value);
      if (width < 160 || width > 1200) throw new Error("面板宽度超出范围");
      if (bytes > 10) throw new Error("界面偏好设置超出长度限制");
      break;
    }
    case "sidebarOpen":
    case "inspectorOpen":
      if (value !== "true" && value !== "false") throw new Error("面板状态无效");
      break;
    case "appearance":
      if (!["system", "light", "dark"].includes(value)) throw new Error("外观设置无效");
      break;
    case "lightStyle":
    case "darkStyle":
      if (!["classic", "blue", "green", "sand"].includes(value)) throw new Error("配色样式无效");
      break;
    case "language":
      if (!["system", "zh-CN", "en"].includes(value)) throw new Error("语言设置无效");
      break;
    case "expandedProjects": {
      let projects: unknown;
      try { projects = JSON.parse(value); } catch { throw new Error("展开项目列表无效"); }
      if (!Array.isArray(projects) || projects.some((project) => typeof project !== "string")) throw new Error("展开项目列表无效");
      if (projects.length > 512 || projects.some((project: string) => !project || utf8Bytes(project) > 256)) throw new Error("展开项目列表超出范围");
      break;
    }
    case "workspaceTabs": {
      let tabs: unknown;
      try { tabs = JSON.parse(value); } catch { throw new Error("工作区标签列表无效"); }
      if (!Array.isArray(tabs)) throw new Error("工作区标签列表必须是数组");
      if (tabs.length > 64) throw new Error("工作区标签数量超出上限");
      break;
    }
  }
}

type RuntimePreferences = {
  read: () => Promise<PreferenceView[]>;
  write: (key: string, value: string) => Promise<boolean>;
};

export function createPreferenceStore(storage: Pick<StorageModule, "getItem" | "setItem">, runtime: RuntimePreferences) {
  let request: Promise<PreferenceView[]> | undefined;
  let runtimeRequest: Promise<PreferenceView[]> | undefined;
  let migration: Promise<void> | undefined;

  const readRuntime = (fresh = false) => fresh
    ? runtime.read()
    : runtimeRequest ??= runtime.read().finally(() => { runtimeRequest = undefined; });
  const migrate = (saved?: PreferenceView[]): Promise<void> => {
    if (migration) return migration;
    migration = (async () => {
      if (await storage.getItem(UI_PREFERENCE_MIGRATION_KEY) === "1") return;
      const legacy = saved ?? await readRuntime();
      for (const { key, value } of legacy) {
        if (!isUiPreference(key)) continue;
        try { validateUiPreference(key, value); } catch { continue; }
        const storageKey = UI_PREFERENCE_PREFIX + key;
        if (await storage.getItem(storageKey) === null) await storage.setItem(storageKey, value);
      }
      await storage.setItem(UI_PREFERENCE_MIGRATION_KEY, "1");
    })().catch((error) => { migration = undefined; throw error; });
    return migration;
  };
  const stored = async (key: typeof UI_PREFERENCE_KEYS[number]): Promise<PreferenceView | undefined> => {
    const value = await storage.getItem(UI_PREFERENCE_PREFIX + key);
    if (value === null) return undefined;
    try { validateUiPreference(key, value); } catch { return undefined; }
    return { key, value };
  };
  const readAll = async (fresh = false): Promise<PreferenceView[]> => {
    const saved = await readRuntime(fresh);
    await migrate(saved);
    const uiPreferences = await Promise.all(UI_PREFERENCE_KEYS.map(stored));
    return [...saved.filter(({ key }) => !isUiPreference(key)), ...uiPreferences.filter((entry): entry is PreferenceView => entry !== undefined)];
  };
  return {
    // Change notifications must read after the write they announce, even if an
    // earlier snapshot is still waiting for UI storage. Ordinary reads coalesce.
    read: (fresh = false): Promise<PreferenceView[]> => fresh
      ? readAll(true)
      : request ??= readAll().finally(() => { request = undefined; }),
    readUi: async (key: typeof UI_PREFERENCE_KEYS[number]) => {
      if (request) return (await request).find((entry) => entry.key === key)?.value;
      await migrate();
      return (await stored(key))?.value;
    },
    write: async (key: string, value: string): Promise<boolean> => {
      if (!isUiPreference(key)) return runtime.write(key, value);
      validateUiPreference(key, value);
      await migrate();
      await storage.setItem(UI_PREFERENCE_PREFIX + key, value);
      return true;
    },
  };
}
