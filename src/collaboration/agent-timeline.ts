import { cleanup, effect, signal, untracked } from "nsh";
import { fillLatestGap, latestWindow, olderWindow, refreshCachedActivity, type MessageWindow } from "../conversation/message-window";
import { changeStamp, messages, watch } from "../workbench";

export function createAgentTimeline(session: () => string) {
  const page = signal<MessageWindow | null>(null);
  const loading = signal(false);
  const error = signal("");
  let selected = "";
  let request = 0;
  let pending = false;
  let dirty = false;
  let draining = false;
  let loadOlderNext = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let activityRefreshedAt = 0;
  let stampTimer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let lastStamp = changeStamp();

  async function load(older = false) {
    const id = selected;
    if (!id || disposed) return;
    if (pending) { dirty = true; return; }
    const before = older ? page()?.nextBefore : null;
    if (older && before == null) return;
    const token = request;
    pending = true;
    loading.set(true);
    try {
      let next = await messages(id, before ?? undefined);
      if (disposed || token !== request || id !== selected) return;
      const current = page();
      if (!older && current?.runtimeId === next.runtimeId && current.sessionId === next.sessionId) {
        const readOlder = async (cursor: number) => {
          const result = await messages(id, cursor);
          if (disposed || token !== request || id !== selected || result.runtimeId !== next.runtimeId || result.sessionId !== id) {
            throw new Error("会话状态已变化，请重新读取消息。");
          }
          return result;
        };
        next = await fillLatestGap(next, current, readOlder);
        if (disposed || token !== request || id !== selected) return;
        const includeRunning = Date.now() - activityRefreshedAt >= 500;
        next = await refreshCachedActivity(next, current, readOlder, includeRunning);
        if (disposed || token !== request || id !== selected) return;
        if (includeRunning) {
          activityRefreshedAt = Date.now();
          if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
        } else if (next.activeTurnId && !activityTimer) {
          const known = new Set(next.items.map((item) => item.sequence));
          if (current.items.some((item) => !known.has(item.sequence) && item.turnId === next.activeTurnId && item.role === "tool" && ["running", "queued", "pending", "dispatching", "input-available"].includes(item.toolStatus))) {
            activityTimer = setTimeout(() => { activityTimer = undefined; void load(); }, Math.max(0, 500 - (Date.now() - activityRefreshedAt)));
          }
        }
      }
      page.set(older && current ? olderWindow(current, next) : latestWindow(next, current));
      error.set(next.error ?? "");
      loadOlderNext = draining && next.nextBefore != null;
      if (draining && !loadOlderNext) draining = false;
    } catch (reason) {
      if (!disposed && token === request) {
        error.set(reason instanceof Error ? reason.message : String(reason));
        draining = false;
        loadOlderNext = false;
      }
    } finally {
      pending = false;
      if (!disposed && token === request) loading.set(false);
      if (loadOlderNext && !disposed && token === request) {
        loadOlderNext = false;
        void load(true);
      } else if (dirty && !disposed) { dirty = false; schedule(); }
    }
  }
  function schedule() {
    if (timer || disposed || !selected) return;
    timer = setTimeout(() => { timer = undefined; void load(); }, 200);
  }
  const unsubscribe = watch((stamp) => { lastStamp = stamp; schedule(); });
  stampTimer = setInterval(() => {
    if (disposed || polling) return;
    polling = true;
    void Promise.resolve().then(() => changeStamp()).then((next) => {
      if (disposed || !next) return;
      if (next.runtimeId !== lastStamp.runtimeId || next.sequence !== lastStamp.sequence) {
        lastStamp = next;
        schedule();
      }
    }).catch(() => {}).finally(() => { polling = false; });
  }, 120);
  cleanup(() => { disposed = true; request++; if (typeof unsubscribe === "function") unsubscribe(); if (timer) clearTimeout(timer); if (activityTimer) clearTimeout(activityTimer); if (stampTimer) clearInterval(stampTimer); });
  effect(() => {
    const id = session();
    untracked(() => {
      if (id === selected) return;
      selected = id;
      request++;
      draining = true;
      loadOlderNext = false;
      activityRefreshedAt = 0;
      if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
      page.set(null);
      loading.set(false);
      error.set("");
      if (pending) dirty = true; else void load();
    });
  });
  return { page, loading, error, refresh: () => load(), loadOlder: () => load(true) };
}
