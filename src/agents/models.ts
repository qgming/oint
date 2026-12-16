import { cleanup, effect, signal, untracked } from "nsh";
import { backendModels, preferences, setPreference, type ModelCatalog } from "../workbench";

export interface BackendModelSource {
  projectId: string;
  backend: string;
  model: string;
  identity?: string;
}

const EMPTY: ModelCatalog = { models: [], defaultModel: "", defaultReasoningEffort: "" };
const CACHE_MS = 60_000;
const STORAGE_KEY = "oint:model-catalogs:v1";
const CACHE_LIMIT = 32;
const CACHE_BYTES_LIMIT = 15 * 1024;
type CachedCatalog = { catalog: ModelCatalog; createdAt: number; projectId: string; backend: string; identity?: string };
const cache = new Map<string, CachedCatalog>();
const requests = new Map<string, Promise<ModelCatalog>>();
let cacheLoad: Promise<void> | undefined;

function sourceKey(source: BackendModelSource) {
  return JSON.stringify([source.projectId, source.backend, source.model, source.identity]);
}

function loadCache() {
  if (cacheLoad) return cacheLoad;
  cacheLoad = preferences().then((saved) => {
    const entry = saved.find(({ key }) => key === STORAGE_KEY);
    if (!entry) return;
    const entries: unknown = JSON.parse(entry.value);
    if (!Array.isArray(entries)) return;
    for (const item of entries) {
      if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1] || typeof item[1] !== "object") continue;
      const value = item[1] as CachedCatalog;
      if (typeof value.projectId === "string" && typeof value.backend === "string" && Number.isFinite(value.createdAt) && value.catalog && Array.isArray(value.catalog.models)) cache.set(item[0], value);
    }
  }).catch(() => {});
  return cacheLoad;
}

function persistableEntries() {
  const entries = [...cache.entries()]
    .sort((left, right) => right[1].createdAt - left[1].createdAt)
    .slice(0, CACHE_LIMIT);
  while (entries.length > 0) {
    const value = JSON.stringify(entries);
    if (new TextEncoder().encode(value).length <= CACHE_BYTES_LIMIT) return value;
    if (entries.length > 1) {
      entries.pop();
      continue;
    }
    const [, entry] = entries[0];
    if (entry.catalog.models.length === 0) break;
    entries[0] = [entries[0][0], {
      ...entry,
      catalog: { ...entry.catalog, models: entry.catalog.models.slice(0, Math.floor(entry.catalog.models.length / 2)) },
    }];
  }
  return "[]";
}

async function persistCache() {
  const saved = await setPreference(STORAGE_KEY, persistableEntries());
  if (!saved) return;
}

function cachedFor(source: BackendModelSource) {
  const matching = [...cache.entries()]
    .filter(([, entry]) => entry.projectId === source.projectId && entry.backend === source.backend && entry.identity === source.identity)
    .sort((left, right) => right[1].createdAt - left[1].createdAt)[0];
  return cache.get(sourceKey(source)) ?? matching?.[1];
}

function read(source: BackendModelSource, refresh: boolean): Promise<ModelCatalog> {
  const key = sourceKey(source);
  const saved = cache.get(key);
  if (!refresh && saved && Date.now() - saved.createdAt < CACHE_MS) return Promise.resolve(saved.catalog);
  const pending = requests.get(key);
  if (pending) return pending;
  const request = backendModels(source.projectId, source.backend, source.model).then((catalog) => {
    cache.set(key, { catalog, createdAt: Date.now(), projectId: source.projectId, backend: source.backend, identity: source.identity });
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    void persistCache().catch(() => {});
    return catalog;
  }).finally(() => { requests.delete(key); });
  requests.set(key, request);
  return request;
}

export function useBackendModels(source: () => BackendModelSource | undefined) {
  const catalog = signal<ModelCatalog>(EMPTY);
  const pending = signal(false);
  const error = signal("");
  const loaded = signal(false);
  const loadedSource = signal<BackendModelSource | undefined>(undefined);
  let generation = 0;
  let key = "";
  cleanup(() => { generation++; });

  const refresh = async (requestSource?: BackendModelSource, force = true) => {
    const current = requestSource ?? source();
    if (!current) return;
    const request = ++generation;
    const requestKey = sourceKey(current);
    key = requestKey;
    pending.set(!loaded());
    error.set("");
    try {
      await loadCache();
      if (request !== generation || key !== requestKey) return;
      if (!loaded()) {
        const saved = cachedFor(current);
        if (saved) {
          catalog.set(saved.catalog);
          loadedSource.set(current);
          loaded.set(true);
          pending.set(false);
        }
      }
      const next = await read(current, force);
      if (request === generation && key === requestKey) {
        catalog.set(next);
        loadedSource.set(current);
        loaded.set(true);
      }
    } catch (reason) {
      if (request === generation && key === requestKey) {
        if (!loaded()) {
          catalog.set(EMPTY);
          loadedSource.set(undefined);
        }
        error.set(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (request === generation && key === requestKey) pending.set(false);
    }
  };

  effect(() => {
    const current = source();
    const nextKey = current ? sourceKey(current) : "";
    untracked(() => {
      if (key === nextKey) return;
      generation++;
      key = nextKey;
      pending.set(false);
      error.set("");
      if (current) {
        const saved = cachedFor(current);
        catalog.set(saved?.catalog ?? EMPTY);
        loaded.set(!!saved);
        loadedSource.set(saved ? current : undefined);
        void refresh(current, false);
      } else {
        catalog.set(EMPTY);
        loaded.set(false);
        loadedSource.set(undefined);
      }
    });
  });

  return { catalog, pending, error, loaded, loadedSource, refresh };
}

export function clearBackendModelCacheForTests() {
  cache.clear();
  cacheLoad = undefined;
  void setPreference(STORAGE_KEY, "[]").catch(() => {});
}
