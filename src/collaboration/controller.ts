import { batch, cleanup, effect, signal } from "nsh";
import { collaborationAction, collaborationState, watch, type Session } from "../workbench";
import { reconcileCollaborationState, type CollaborationInput, type CollaborationResult, type CollaborationState, type CollaborationTool } from "./types";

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
  const isCurrent = (token: number, id?: string) => !disposed && token === generation && (id === undefined || selected === id);
  const isCurrentSession = (token: number, id: string) => isCurrent(token, id) && session()?.id === id;
  const errorMessage = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

  async function refresh() {
    const id = selected;
    if (!id || disposed) return;
    if (pending) { dirty = true; return; }
    const token = generation;
    pending = true;
    loading.set(true);
    try {
      const next = await collaborationState(id);
      if (isCurrent(token, id)) batch(() => { state.set(reconcileCollaborationState(state(), next)); error.set(""); });
    } catch (reason) {
      if (isCurrent(token, id)) error.set(errorMessage(reason));
    } finally {
      pending = false;
      if (isCurrent(token)) loading.set(false);
      if (dirty && !disposed) { dirty = false; schedule(); }
    }
  }

  function schedule() {
    if (timer || disposed || !selected) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, 250);
  }

  const unsubscribe = watch(schedule, { sessionId: () => selected });
  cleanup(() => { disposed = true; unsubscribe(); if (timer) clearTimeout(timer); });
  effect(() => {
    const id = session()?.id ?? "";
    if (selected === id) return;
    selected = id;
    const token = ++generation;
    queueMicrotask(() => {
      if (disposed || token !== generation) return;
      batch(() => {
        state.set(null);
        error.set("");
        notice.set("");
        loading.set(false);
        busy.set(false);
      });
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
      if (!isCurrentSession(token, id)) return null;
      if (typeof result.text === "string") notice.set(result.text);
      await refresh();
      return result;
    } catch (reason) {
      if (isCurrentSession(token, id)) error.set(errorMessage(reason));
      return null;
    } finally {
      if (isCurrent(token, id)) busy.set(false);
    }
  }

  return { state, loading, busy, error, notice, refresh, run };
}

export type CollaborationView = ReturnType<typeof createCollaborationView>;
