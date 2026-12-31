import { Workbench, type GitOverview } from "oint-workbench";

type Stop = () => void | Promise<void>;
type Listener = (overview: GitOverview | null, error: string) => void;
type Watcher = { stop?: Stop; ready: boolean };
interface GitBridge {
  gitOverview(projectId: string): Promise<GitOverview>;
  watchGit?(projectId: string, listener: (value: string) => void): Stop | Promise<Stop> | void;
}

async function dispose(stop: Stop) {
  try { await stop(); } catch { /* The native host may already be gone. */ }
}

function projectSource(bridge: GitBridge, id: string) {
  const listeners = new Set<Listener>();
  let watcher: Watcher | undefined;
  let revision = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 15_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { dirty: boolean; superseded: boolean } | undefined;

  function retryLater() {
    if (!listeners.size || retry != null) return;
    retry = setTimeout(() => {
      retry = undefined;
      if (watcher?.ready) void refresh();
      else {
        disconnect();
        void watch();
      }
    }, delay);
    delay = Math.min(120_000, delay * 2);
  }

  function invalidate() {
    if (!listeners.size || timer != null) return;
    if (pending) pending.dirty = true;
    else timer = setTimeout(() => { void refresh(); }, 150);
  }

  function disconnect() {
    const stop = watcher?.stop;
    watcher = undefined;
    if (stop) void dispose(stop);
  }

  async function watch() {
    const current: Watcher = { ready: false };
    watcher = current;
    // Native sends the project ID once registered. Don't scan twice on startup,
    // or block the first read indefinitely on a slow or incomplete bridge.
    if (timer != null) clearTimeout(timer);
    timer = setTimeout(() => { void refresh(); }, 250);
    const failed = () => {
      if (watcher !== current) return;
      disconnect();
      retryLater();
      if (timer != null) void refresh();
    };
    try {
      const result = bridge.watchGit?.(id, (value) => {
        if (watcher !== current) return;
        if (!value) return failed();
        if (value !== id) return;
        if (!current.ready && timer != null) void refresh();
        else invalidate();
        current.ready = true;
      });
      const stop = typeof result === "function" ? result : result && await result;
      if (typeof stop !== "function") failed();
      else if (watcher === current) current.stop = stop;
      else void dispose(stop);
    } catch { failed(); }
  }

  function publish(overview: GitOverview | null, error = "") {
    if (pending) pending.superseded = true;
    if (!overview || !watcher?.ready) retryLater();
    else {
      if (retry != null) clearTimeout(retry);
      retry = undefined;
      delay = 15_000;
    }
    for (const listener of listeners) listener(overview, error);
  }

  async function refresh(afterWrite = false) {
    if (!listeners.size) return;
    if (timer != null) clearTimeout(timer);
    timer = undefined;
    if (pending) {
      if (afterWrite || pending.superseded) pending.dirty = true;
      return;
    }
    const token = ++revision;
    pending = { dirty: false, superseded: false };
    let overview: GitOverview | null = null;
    let error = "";
    try { overview = await bridge.gitOverview(id); }
    catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
    const { dirty } = pending;
    pending = undefined;
    // A write replaces an older read, but cannot consume a concurrent filesystem change.
    if (dirty) invalidate();
    else if (token === revision) publish(overview, error);
  }

  function subscribe(listener: Listener) {
    listeners.add(listener);
    if (listeners.size === 1) void watch();
    else if (timer == null) void refresh();
  }

  function close() {
    if (timer != null) clearTimeout(timer);
    if (retry != null) clearTimeout(retry);
    disconnect();
  }

  function beginWrite() {
    const token = ++revision;
    return (overview: GitOverview) => {
      // Overlapping reads/writes can complete in either order. Reconcile rather
      // than overwrite a newer snapshot with the result of an older operation.
      if (token === revision) publish(overview);
      else invalidate();
    };
  }

  return { listeners, subscribe, refresh, beginWrite, close };
}

export function createGitSource(bridge: GitBridge) {
  const projects = new Map<string, ReturnType<typeof projectSource>>();
  return {
    subscribe(id: string, listener: Listener) {
      const source = projects.get(id) ?? projectSource(bridge, id);
      projects.set(id, source);
      const receive: Listener = (overview, error) => listener(overview, error);
      source.subscribe(receive);
      return () => {
        if (!source.listeners.delete(receive) || source.listeners.size) return;
        projects.delete(id);
        source.close();
      };
    },
    refresh(id: string, afterWrite = false) {
      void projects.get(id)?.refresh(afterWrite);
    },
    async write(id: string, action: () => Promise<GitOverview>) {
      const source = projects.get(id);
      const complete = source?.beginWrite();
      try {
        const overview = await action();
        const active = projects.get(id);
        if (active === source) complete?.(overview);
        else void active?.refresh(true);
      } catch (reason) {
        if (projects.get(id) === source) void source?.refresh(true);
        throw reason;
      }
    },
  };
}

export const gitSource = createGitSource(Workbench);
