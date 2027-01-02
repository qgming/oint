import type { StorageModule } from "nsh";
import type { PreferenceView } from "oint-workbench";
import { utf8Bytes } from "./utf8";

export const MOTION_PREFERENCE = "reduceMotion";
export type MotionPreference = "system" | "on" | "off";

export function normalizeMotionPreference(value: string): string {
  return value === "true" ? "on" : value === "false" ? "off" : value;
}

export function parseMotionPreference(value: string | null | undefined): MotionPreference {
  const normalized = value == null ? "off" : normalizeMotionPreference(value);
  return normalized === "system" || normalized === "on" || normalized === "off" ? normalized : "off";
}

export function resolvesReducedMotion(preference: MotionPreference, systemReduced: boolean): boolean {
  return preference === "on" || preference === "system" && systemReduced;
}

export const UI_PREFERENCE_KEYS = [
  "selectedSession", "selectedProject", "sidebarWidth", "inspectorWidth", "sidebarOpen", "inspectorOpen",
  "boardProjectId", "boardInspectorWidth",
  "appearance", "lightStyle", "darkStyle", "language", MOTION_PREFERENCE, "expandedProjects", "navigationSections", "workspaceTabs", "activeTabId",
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
    case MOTION_PREFERENCE:
      if (value !== "system" && value !== "on" && value !== "off" && value !== "true" && value !== "false") throw new Error("动效设置无效");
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
    case "navigationSections": {
      let sections: unknown;
      try { sections = JSON.parse(value); } catch { throw new Error("侧边栏分组状态无效"); }
      if (!sections || typeof sections !== "object" || Array.isArray(sections)) throw new Error("侧边栏分组状态无效");
      const state = sections as { projectsOpen?: unknown; collapsedHistoryGroupIds?: unknown };
      if (typeof state.projectsOpen !== "boolean" || !Array.isArray(state.collapsedHistoryGroupIds)
        || state.collapsedHistoryGroupIds.some((id) => typeof id !== "string" || !id || utf8Bytes(id) > 64)) {
        throw new Error("侧边栏分组状态无效");
      }
      if (state.collapsedHistoryGroupIds.length > 512) throw new Error("侧边栏分组状态超出范围");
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
  const coalesce = <T>(run: (fresh: boolean) => Promise<T>) => {
    let current: Promise<T> | undefined;
    return (fresh = false): Promise<T> =>
      fresh ? run(true) : current ??= run(false).finally(() => { current = undefined; });
  };
  const readRuntime = coalesce(() => runtime.read());
  let migration: Promise<void> | undefined;
  const migrate = (saved?: PreferenceView[]): Promise<void> => {
    if (migration) return migration;
    migration = (async () => {
      if (await storage.getItem(UI_PREFERENCE_MIGRATION_KEY) !== "1") {
        for (const { key, value } of saved ?? (await readRuntime())) {
          if (!isUiPreference(key)) continue;
          const migratedValue = key === MOTION_PREFERENCE ? normalizeMotionPreference(value) : value;
          try { validateUiPreference(key, migratedValue); } catch { continue; }
          const storageKey = UI_PREFERENCE_PREFIX + key;
          if (await storage.getItem(storageKey) === null) await storage.setItem(storageKey, migratedValue);
        }
        await storage.setItem(UI_PREFERENCE_MIGRATION_KEY, "1");
      }
    })().catch((error) => { migration = undefined; throw error; });
    return migration;
  };
  const readAll = async (fresh: boolean): Promise<PreferenceView[]> => {
    const saved = await readRuntime(fresh);
    await migrate(saved);
    const entries = await Promise.all(UI_PREFERENCE_KEYS.map(async (key): Promise<PreferenceView | undefined> => {
      const value = await storage.getItem(UI_PREFERENCE_PREFIX + key);
      if (value === null) return undefined;
      const normalized = key === MOTION_PREFERENCE ? normalizeMotionPreference(value) : value;
      try { validateUiPreference(key, normalized); return { key, value: normalized }; } catch { return undefined; }
    }));
    return [...saved.filter(({ key }) => !isUiPreference(key)), ...entries.filter((entry): entry is PreferenceView => entry !== undefined)];
  };
  const readUi = async (key: string): Promise<string | undefined> => {
    if (!isUiPreference(key)) return undefined;
    await migrate();
    const value = await storage.getItem(UI_PREFERENCE_PREFIX + key);
    if (value === null) return undefined;
    const normalized = key === MOTION_PREFERENCE ? normalizeMotionPreference(value) : value;
    try { validateUiPreference(key, normalized); return normalized; } catch { return undefined; }
  };
  return {
    // Change notifications must read after the write they announce, even if an
    // earlier snapshot is still waiting for UI storage. Ordinary reads coalesce.
    read: coalesce(readAll),
    readUi,
    write: async (key: string, value: string): Promise<boolean> => {
      if (!isUiPreference(key)) return runtime.write(key, value);
      const normalized = key === MOTION_PREFERENCE ? normalizeMotionPreference(value) : value;
      validateUiPreference(key, normalized);
      await migrate();
      await storage.setItem(UI_PREFERENCE_PREFIX + key, normalized);
      return true;
    },
  };
}
