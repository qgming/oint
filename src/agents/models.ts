import { computed, resource, signal } from "nsh";
import { backendModels, setPreference, uiPreference, type Backend, type ModelCatalog } from "../workbench";
import { sameRecord } from "../records";
import { utf8Bytes } from "../utf8";

interface BackendModelSource {
  projectId: string;
  backend: string;
  model: string;
  identity: string;
}

const STORAGE_KEY = "oint:model-catalogs:v1";
const CACHE_LIMIT = 32;
const CACHE_BYTES_LIMIT = 15 * 1024;
type CachedCatalog = Omit<BackendModelSource, "model"> & { catalog: ModelCatalog; createdAt: number };
const cache = new Map<string, CachedCatalog>();
const requests = new Map<string, { promise: Promise<ModelCatalog>; refresh: boolean }>();
let cacheLoad: Promise<void> | undefined;

export function backendCatalogIdentity(backend: Backend) {
  return JSON.stringify([backend.executablePath, backend.configuredPath, backend.defaultModel, backend.launchMode, backend.magpieExecutable]);
}

function sourceKey(source: BackendModelSource) {
  return JSON.stringify([source.projectId, source.backend, source.model, source.identity]);
}

function loadCache() {
  return cacheLoad ??= uiPreference(STORAGE_KEY).then((saved) => {
    if (!saved) return;
    const entries: unknown = JSON.parse(saved);
    if (!Array.isArray(entries)) return;
    // Stored newest first; Map eviction removes the oldest insertion.
    for (const item of entries.slice(0, CACHE_LIMIT).reverse()) {
      if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1]) continue;
      const value = item[1] as CachedCatalog;
      if (typeof value.projectId === "string" && typeof value.backend === "string" && Number.isFinite(value.createdAt)
        && Array.isArray(value.catalog?.models)) cache.set(item[0], value);
    }
  }).catch(() => {});
}

// Keep the newest prefix that fits. Encode each entry once rather than
// serializing the whole cache again every time an older entry is dropped.
function persistableEntries() {
  const entries: string[] = [];
  let bytes = 2; // []
  for (const [key, entry] of [...cache].sort((a, b) => b[1].createdAt - a[1].createdAt)) {
    let catalog = entry.catalog;
    let encoded = JSON.stringify([key, entry]);
    while (!entries.length && bytes + utf8Bytes(encoded) > CACHE_BYTES_LIMIT && catalog.models.length) {
      catalog = { ...catalog, models: catalog.models.slice(0, Math.floor(catalog.models.length / 2)) };
      encoded = JSON.stringify([key, { ...entry, catalog }]);
    }
    bytes += utf8Bytes(encoded) + (entries.length ? 1 : 0);
    if (bytes > CACHE_BYTES_LIMIT) break;
    entries.push(encoded);
  }
  return `[${entries.join(",")}]`;
}

function cachedFor(source: BackendModelSource): ModelCatalog | undefined {
  const direct = cache.get(sourceKey(source));
  if (direct) return direct.catalog;
  let matching: CachedCatalog | undefined;
  for (const entry of cache.values()) {
    if (entry.projectId === source.projectId && entry.backend === source.backend && entry.identity === source.identity
      && (!matching || entry.createdAt > matching.createdAt)) matching = entry;
  }
  return matching?.catalog;
}

function read(source: BackendModelSource, refresh: boolean): Promise<ModelCatalog> {
  const key = sourceKey(source);
  const pending = requests.get(key);
  if (pending && (!refresh || pending.refresh)) return pending.promise;
  const { projectId, backend, model, identity } = source;
  const request = backendModels(projectId, backend, model, refresh).then((catalog) => {
    // A forced refresh can overtake an earlier probe for the same backend.
    if (requests.get(key)?.promise !== request) return catalog;
    cache.delete(key);
    cache.set(key, { catalog, createdAt: Date.now(), projectId, backend, identity });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    void setPreference(STORAGE_KEY, persistableEntries()).catch(() => {});
    return catalog;
  }).finally(() => {
    if (requests.get(key)?.promise === request) requests.delete(key);
  });
  requests.set(key, { promise: request, refresh });
  return request;
}

export function useBackendModels(source: () => BackendModelSource | undefined) {
  const current = computed<BackendModelSource | undefined>((previous) => {
    const next = source();
    return previous && next && sameRecord(previous, next) ? previous : next;
  });
  const restored = signal(false);
  const result = resource(current, async (entry, info) => {
    await loadCache();
    if (info.signal.aborted) return;
    restored.set(true);
    return { entry, catalog: await read(entry, info.refetching) };
  });
  const catalog = computed(() => {
    const entry = current();
    if (!entry) return undefined;
    const latest = result();
    if (latest?.entry === entry) return latest.catalog;
    restored(); // Recheck storage while the first live probe is still pending.
    return cachedFor(entry);
  });
  const error = () => {
    const reason = current() && !result.loading() ? result.error() : undefined;
    return reason instanceof Error ? reason.message : String(reason ?? "");
  };
  return { catalog, pending: result.loading, error, refresh: result.refetch };
}

export function clearBackendModelCacheForTests() {
  cache.clear();
  requests.clear();
  cacheLoad = undefined;
  void setPreference(STORAGE_KEY, "[]").catch(() => {});
}
