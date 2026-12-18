import { cleanup, effect, signal, untracked } from "nsh";
import { changeStamp, collaborationAction, collaborationState, watch, type Session } from "../workbench";
import type { CollaborationInput, CollaborationResult, CollaborationState, CollaborationTool } from "./types";

export function createCollaborationView(session: () => Session | null | undefined) {
  const state = signal<CollaborationState | null>(null);
  const loading = signal(false);
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  let selected = "";
  let generation = 0;
  let disposed = false;
  let pending = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stampTimer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let lastStamp = changeStamp();

  async function refresh() {
    const id = selected;
    if (!id || disposed) return;
    if (pending) { dirty = true; return; }
    const token = generation;
    pending = true;
    loading.set(true);
    try {
      const next = await collaborationState(id);
      if (!disposed && token === generation && selected === id) { state.set(next); error.set(""); }
    } catch (reason) {
      if (!disposed && token === generation && selected === id) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending = false;
      if (!disposed && token === generation) loading.set(false);
      if (dirty && !disposed) { dirty = false; schedule(); }
    }
  }

  function schedule() {
    if (timer || disposed || !selected) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, 250);
  }

  const unsubscribe = watch((stamp) => {
    lastStamp = stamp;
    schedule();
  });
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
  }, 60);
  cleanup(() => { disposed = true; generation++; if (typeof unsubscribe === "function") unsubscribe(); if (timer) clearTimeout(timer); if (stampTimer) clearInterval(stampTimer); });
  effect(() => {
    const id = session()?.id ?? "";
    untracked(() => {
      if (selected === id) return;
      selected = id;
      generation++;
      state.set(null);
      error.set("");
      notice.set("");
      loading.set(false);
      if (pending) dirty = true;
      else void refresh();
    });
  });

  async function run(tool: CollaborationTool, input: CollaborationInput): Promise<CollaborationResult | null> {
    const current = session();
    if (!current || current.archived || busy() || disposed) return null;
    const id = current.id;
    const token = generation;
    busy.set(true);
    error.set("");
    notice.set("");
    const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const result = await collaborationAction(id, tool, { ...input, requestId });
      if (disposed || token !== generation) return null;
      if (typeof result.text === "string") notice.set(result.text);
      await refresh();
      return result;
    } catch (reason) {
      if (!disposed && token === generation) error.set(reason instanceof Error ? reason.message : String(reason));
      return null;
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  return { state, loading, busy, error, notice, refresh, run };
}

export type CollaborationView = ReturnType<typeof createCollaborationView>;
