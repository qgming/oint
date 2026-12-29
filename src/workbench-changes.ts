import { Workbench, type ChangeStamp } from "oint-workbench";

export type ChangeScope = "workspace" | "catalog" | "index" | "all" | { sessionId: string | (() => string) };
type ChangeListener = { scope: ChangeScope; immediate: boolean };
interface WorkbenchChangeBridge {
  changeStamp(): ChangeStamp | Promise<ChangeStamp>;
  watch(listener: (stamp: ChangeStamp) => void): (() => void) | Promise<() => void> | void;
}

export function hasWorkbenchChange(next: ChangeStamp, previous: ChangeStamp | undefined, scope: ChangeScope = "workspace") {
  if (!previous || next.runtimeId !== previous.runtimeId) return true;
  if (typeof scope !== "string") {
    if (!hasWorkbenchChange(next, previous, "workspace")) return false;
    const sessionId = typeof scope.sessionId === "function" ? scope.sessionId() : scope.sessionId;
    if (!sessionId) return false;
    if (next.globalSequence == null || previous.globalSequence == null || !next.sessionSequences || !previous.sessionSequences) return true;
    if (next.globalSequence !== previous.globalSequence) return true;
    const version = (stamp: ChangeStamp) => stamp.sessionSequences.find((entry) => entry.sessionId === sessionId)?.sequence ?? 0;
    return version(next) !== version(previous);
  }
  const version = (stamp: ChangeStamp) => scope === "workspace" ? stamp.workspaceSequence ?? stamp.sequence
    : scope === "catalog" ? stamp.catalogSequence ?? stamp.sequence
    : scope === "index" ? stamp.indexSequence ?? stamp.sequence : stamp.sequence;
  return version(next) !== version(previous);
}

export function createWorkbenchWatcher(bridge: WorkbenchChangeBridge) {
  const listeners = new Map<(stamp: ChangeStamp) => void, ChangeListener>();
  let lastStamp: ChangeStamp | undefined;
  let unsubscribe: (() => void) | undefined;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;

  const stopPolling = () => {
    if (fallbackTimer) clearTimeout(fallbackTimer);
    fallbackTimer = undefined;
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  const receive = (next: ChangeStamp) => {
    const previous = lastStamp;
    lastStamp = next;
    for (const [listener, options] of listeners) {
      if (previous ? hasWorkbenchChange(next, previous, options.scope) : options.immediate) listener(next);
    }
  };
  const start = () => {
    const token = ++generation;
    let nativeWorked = false;
    let polling = false;
    const attach = () => {
      if (token !== generation || listeners.size === 0) return;
      try {
        const stop = bridge.watch((next) => {
          if (token !== generation) return;
          nativeWorked = true;
          stopPolling();
          receive(next);
        });
        if (typeof stop === "function") unsubscribe = stop;
        else void Promise.resolve(stop).then((nextStop) => {
          if (typeof nextStop !== "function") return;
          if (token === generation) unsubscribe = nextStop;
          else nextStop();
        }).catch(() => {});
      } catch {}
      if (!nativeWorked) {
        // Give native watch a brief window to deliver its async initial stamp
        // before spawning a fallback polling timer.
        fallbackTimer = setTimeout(() => {
          fallbackTimer = undefined;
          if (nativeWorked || token !== generation || listeners.size === 0) return;
          timer = setInterval(() => { void poll(); }, 60);
          void poll();
        }, 35);
      }
    };
    const poll = async () => {
      if (polling || nativeWorked || token !== generation) return;
      polling = true;
      try {
        const next = await bridge.changeStamp();
        if (next && !nativeWorked && token === generation) receive(next);
      } catch {} finally { polling = false; }
    };
    void Promise.resolve().then(() => bridge.changeStamp()).then((stamp) => {
      if (token !== generation) return;
      lastStamp = stamp;
      for (const [listener, options] of listeners) if (options.immediate) listener(stamp);
      attach();
    }).catch(() => { if (token === generation) attach(); });
  };

  return (listener: (stamp: ChangeStamp) => void, scope: ChangeScope = "workspace", immediate = true) => {
    if (listeners.size === 0) start();
    listeners.set(listener, { scope, immediate });
    if (lastStamp && immediate) listener(lastStamp);
    return () => {
      listeners.delete(listener);
      if (listeners.size !== 0) return;
      generation++;
      stopPolling();
      unsubscribe?.();
      unsubscribe = undefined;
      lastStamp = undefined;
    };
  };
}

export const watchWorkbench = createWorkbenchWatcher(Workbench);
