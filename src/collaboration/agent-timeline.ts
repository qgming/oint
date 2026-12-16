import { cleanup, effect, signal, untracked } from "nsh";
import { latestWindow, olderWindow, type MessageWindow } from "../conversation/message-window";
import { messages, watch } from "../workbench";

export function createAgentTimeline(session: () => string) {
  const page = signal<MessageWindow | null>(null);
  const loading = signal(false);
  const error = signal("");
  let selected = "";
  let request = 0;
  let pending = false;
  let dirty = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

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
      const next = await messages(id, before ?? undefined);
      if (disposed || token !== request || id !== selected) return;
      const current = page();
      page.set(older && current ? olderWindow(current, next) : latestWindow(next, current));
      error.set(next.error ?? "");
    } catch (reason) {
      if (!disposed && token === request) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending = false;
      if (!disposed && token === request) loading.set(false);
      if (dirty && !disposed) { dirty = false; schedule(); }
    }
  }
  function schedule() {
    if (timer || disposed || !selected) return;
    timer = setTimeout(() => { timer = undefined; void load(); }, 200);
  }
  const unsubscribe = watch(schedule);
  cleanup(() => { disposed = true; request++; if (typeof unsubscribe === "function") unsubscribe(); if (timer) clearTimeout(timer); });
  effect(() => {
    const id = session();
    untracked(() => {
      if (id === selected) return;
      selected = id;
      request++;
      page.set(null);
      loading.set(false);
      error.set("");
      if (pending) dirty = true; else void load();
    });
  });
  return { page, loading, error, refresh: () => load(), loadOlder: () => load(true) };
}
