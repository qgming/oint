import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  type AgentCommandCatalog,
  type AgentCommandCatalogUpdate,
  type BackendId,
  backendCommandCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";

interface CatalogState {
  catalog?: AgentCommandCatalog;
  loading: boolean;
  error: string;
}

const disabledCatalog: CatalogState = { loading: false, error: "" };
const catalogs = new WeakMap<WorkbenchApi, Map<string, ReturnType<typeof createCatalog>>>();

function createCatalog(
  api: WorkbenchApi,
  backend: BackendId,
  contextId: string | undefined,
  identity: string,
) {
  let state: CatalogState = { loading: true, error: "" };
  let requested = false;
  let generation = 0;
  let lastLive = "";
  let pending: Promise<void> | undefined;
  let forced: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retired = false;
  const listeners = new Set<() => void>();
  function publish(next: CatalogState) {
    if (retired) return;
    state = next;
    for (const listener of listeners) listener();
  }
  function replace(catalog: AgentCommandCatalog, observed = true) {
    if (retired) return;
    if (
      catalog.metadata &&
      state.catalog?.metadata &&
      catalog.metadata.updatedAt < state.catalog.metadata.updatedAt
    )
      return;
    // A live native notification is newer than any discovery already in flight.
    generation++;
    requested = observed;
    publish({
      catalog,
      loading: Boolean(catalog.metadata?.refreshing || forced),
      error: catalog.metadata?.error ?? "",
    });
  }
  function load(refresh = false, revalidate = false): Promise<void> {
    if (retired) return Promise.resolve();
    if (forced) return forced;
    if (pending && !refresh) return pending;
    if (requested && !refresh && !revalidate) return Promise.resolve();
    requested = true;
    const current = ++generation;
    const previous = pending;
    publish({ ...state, loading: true, error: "" });
    let request!: Promise<void>;
    const invoke = () =>
      retired ? Promise.resolve(undefined) : api.backendCommands(backend, contextId, refresh);
    const response = refresh && previous ? previous.then(invoke, invoke) : invoke();
    request = response.then(
      (catalog) => {
        if (pending === request) pending = undefined;
        if (forced === request) forced = undefined;
        if (retired || !catalog) return;
        if (generation === current) replace(catalog);
        else publish({ ...state, loading: Boolean(state.catalog?.metadata?.refreshing || forced) });
      },
      (reason) => {
        if (pending === request) pending = undefined;
        if (forced === request) forced = undefined;
        if (retired) return;
        publish({
          ...state,
          loading: Boolean(state.catalog?.metadata?.refreshing || forced),
          error:
            generation === current
              ? reason instanceof Error
                ? reason.message
                : String(reason)
              : state.error,
        });
      },
    );
    if (refresh) forced = request;
    else pending = request;
    return request;
  }
  function schedule() {
    if (retired || timer || !listeners.size) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (retired || !listeners.size) return;
        void load(false, true);
        schedule();
      },
      24 * 60 * 60 * 1000,
    );
  }
  return {
    backend,
    contextId,
    identity,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      if (retired) return () => {};
      listeners.add(listener);
      schedule();
      return () => {
        listeners.delete(listener);
        if (!listeners.size && timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
    },
    replace,
    replaceLive(serialized: string) {
      if (retired) return;
      // Remounting with the same snapshot must not overwrite a newer refresh.
      if (lastLive === serialized) return;
      const catalog = JSON.parse(serialized) as AgentCommandCatalog;
      lastLive = serialized;
      // Seed immediately, while still letting the workspace attach source watches once.
      replace(catalog, requested);
    },
    load,
    retire() {
      retired = true;
      generation++;
      if (timer) clearTimeout(timer);
      timer = undefined;
      listeners.clear();
    },
  };
}

function getCatalog(
  api: WorkbenchApi,
  backend: BackendId,
  contextId: string | undefined,
  identity: string,
) {
  let cache = catalogs.get(api);
  if (!cache) {
    cache = new Map();
    catalogs.set(api, cache);
  }
  const key = JSON.stringify([backend, contextId, identity]);
  let catalog = cache.get(key);
  if (!catalog) {
    catalog = createCatalog(api, backend, contextId, identity);
    cache.set(key, catalog);
  }
  return catalog;
}

function currentCatalog(
  catalog: ReturnType<typeof createCatalog>,
  snapshot: Pick<WorkbenchSnapshot, "backends" | "sessions" | "projects">,
) {
  const info = snapshot.backends.find((item) => item.id === catalog.backend);
  const session = snapshot.sessions.find((item) => item.id === catalog.contextId);
  const project = snapshot.projects.find(
    (item) => item.id === (session?.projectId ?? catalog.contextId),
  );
  return (
    info !== undefined &&
    Boolean(info.path) &&
    (catalog.contextId === undefined || project !== undefined) &&
    catalog.identity === backendCommandCatalogIdentity(info, session?.cwd ?? project?.path)
  );
}

/** Removed contexts and disabled/reconfigured CLIs need a fresh preload when restored. */
export function syncBackendCommands(api: WorkbenchApi, snapshot: WorkbenchSnapshot) {
  const cache = catalogs.get(api);
  if (!cache) return;
  for (const [key, catalog] of cache) {
    if (
      snapshot.settings.backends[catalog.backend].enabled === false ||
      !currentCatalog(catalog, snapshot)
    ) {
      catalog.retire();
      cache.delete(key);
    }
  }
}

/** A filesystem refresh updates every mounted or preloaded catalog for that directory. */
export function updateBackendCommands(api: WorkbenchApi, update: AgentCommandCatalogUpdate) {
  for (const catalog of catalogs.get(api)?.values() ?? []) {
    if (catalog.backend === update.backend && catalog.identity === update.identity)
      catalog.replace(update.catalog);
  }
}

export function preloadBackendCommands(
  api: WorkbenchApi,
  backend: BackendId,
  contextId: string | undefined,
  identity: string,
) {
  return getCatalog(api, backend, contextId, identity).load();
}

/** Refresh existing project/session caches after the user re-detects a CLI. */
export function refreshBackendCommands(
  api: WorkbenchApi,
  backend: BackendId,
  snapshot: Pick<WorkbenchSnapshot, "backends" | "sessions" | "projects">,
) {
  const info = snapshot.backends.find((item) => item.id === backend);
  if (!info?.available || !info.path) return Promise.resolve([]);
  return Promise.all(
    [...(catalogs.get(api)?.values() ?? [])]
      .filter((catalog) => {
        return catalog.backend === backend && currentCatalog(catalog, snapshot);
      })
      .map((catalog) => catalog.load(true)),
  );
}

export function useBackendCommands(
  api: WorkbenchApi,
  backend: BackendId,
  contextId: string | undefined,
  identity: string,
  enabled: boolean,
  liveCommands: string,
) {
  const catalog = useMemo(
    () => (enabled ? getCatalog(api, backend, contextId, identity) : undefined),
    [api, backend, contextId, identity, enabled],
  );
  const state = useSyncExternalStore(
    catalog?.subscribe ?? (() => () => {}),
    catalog?.getSnapshot ?? (() => disabledCatalog),
  );
  useEffect(() => {
    if (liveCommands) catalog?.replaceLive(liveCommands);
    else void catalog?.load();
  }, [catalog, liveCommands]);
  return { ...state, refresh: () => void catalog?.load(true) };
}
