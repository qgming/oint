import { batch, cleanup, effect, signal } from "nsh";
import { fillLatestGap, latestWindow, olderWindow, refreshCachedActivity, type MessageWindow } from "../conversation/message-window";
import { messages, watch } from "../workbench";
import { t } from "../i18n";

export function createAgentTimeline(session: () => string) {
  const page = signal<MessageWindow | null>(null);
  const loading = signal(false);
  const loadError = signal("");
  const error = () => loadError() || page()?.error || "";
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
            throw new Error(t("conversation.collaboration.sessionChanged"));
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
      batch(() => {
        page.set(older && current ? olderWindow(current, next) : latestWindow(next, current));
        loadError.set("");
      });
      loadOlderNext = draining && next.nextBefore != null;
      if (draining && !loadOlderNext) draining = false;
    } catch (reason) {
      if (!disposed && token === request) {
        loadError.set(reason instanceof Error ? reason.message : String(reason));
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
  const unsubscribe = watch(schedule, { sessionId: () => selected });
  cleanup(() => { disposed = true; request++; unsubscribe(); if (timer) clearTimeout(timer); if (activityTimer) clearTimeout(activityTimer); });
  effect(() => {
    const id = session();
    if (id === selected) return;
    selected = id;
    const token = ++request;
    draining = true;
    loadOlderNext = false;
    activityRefreshedAt = 0;
    if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
    queueMicrotask(() => {
      if (disposed || token !== request) return;
      batch(() => {
        page.set(null);
        loading.set(false);
        loadError.set("");
      });
      if (pending) dirty = true; else void load();
    });
  });
  return { page, loading, error, loadError, refresh: () => load(), loadOlder: () => load(true) };
}
