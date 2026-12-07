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
  const listeners = new Set<() => void>();
  function publish(next: CatalogState) {
    state = next;
    for (const listener of listeners) listener();
  }
  function replace(catalog: AgentCommandCatalog, observed = true) {
    // A live native notification is newer than any discovery already in flight.
    generation++;
    requested = observed;
    pending = undefined;
    publish({ catalog, loading: false, error: "" });
  }
  return {
    backend,
    contextId,
    identity,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    replace,
    replaceLive(serialized: string) {
      // Remounting with the same snapshot must not overwrite a newer refresh.
      if (lastLive === serialized) return;
      const catalog = JSON.parse(serialized) as AgentCommandCatalog;
      lastLive = serialized;
      // Seed immediately, while still letting the workspace attach source watches once.
      replace(catalog, requested);
    },
    load(refresh = false): Promise<void> {
      if (requested && !refresh) return pending ?? Promise.resolve();
      requested = true;
      const current = ++generation;
      publish({ ...state, loading: true, error: "" });
      pending = api.backendCommands(backend, contextId, refresh).then(
        (catalog) => {
          if (generation !== current) return;
          pending = undefined;
          publish({ catalog, loading: false, error: "" });
        },
        (reason) => {
          if (generation !== current) return;
          pending = undefined;
          publish({
            ...state,
            loading: false,
            error: reason instanceof Error ? reason.message : String(reason),
          });
        },
      );
      return pending;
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
    info?.available === true &&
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
    )
      cache.delete(key);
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
