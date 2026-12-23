import { batch, cleanup, effect, signal } from "nsh";
import { nativeTranscriptPage, watch, type Message } from "../../workbench";
import { nativeTranscriptMessageId, nativeSelection, type NativeAgent } from "./types";
import { fillLatestGap, mergeMessages } from "../../conversation/message-window";
import { reuseRows } from "../../records";
import { activeDelegation } from "../types";
import { t } from "../../i18n";

export function createNativeTimeline(agent: () => NativeAgent) {
  const messages = signal<Message[]>([]);
  const nextBefore = signal<number | null>(null);
  const loading = signal(false);
  const error = signal("");
  let selected = "";
  let observed = "";
  let generation = 0;
  let disposed = false;
  let pending = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let activityRefreshedAt = 0;

  async function load(older = false) {
    if (pending) { dirty = true; return; }
    const current = agent();
    const identity = nativeSelection(current);
    const token = generation;
    const before = older ? nextBefore() : null;
    if (older && before == null) return;
    pending = true;
    loading.set(true);
    try {
      const existing = messages();
      const latest = await nativeTranscriptPage(current.owner, current.backend, current.id, before ?? undefined);
      let page = older ? latest : await fillLatestGap(latest, { items: existing }, async (cursor) => {
        if (disposed || token !== generation || identity !== selected) return { ...latest, items: [], nextBefore: null };
        return nativeTranscriptPage(current.owner, current.backend, current.id, cursor);
      });
      if (disposed || token !== generation || identity !== selected) return;
      if (!older && existing.length > 0) {
        const includeRunning = Date.now() - activityRefreshedAt >= 500;
        const active = activeDelegation(current.status);
        const known = new Map(page.items.map((message) => [message.sequence, message]));
        const pendingTool = (message: Message) => message.role === "tool" && ["running", "queued", "pending", "dispatching", "input-available"].includes(message.toolStatus);
        const targets = existing.filter((message) => !known.has(message.sequence) && (
          (!active && ["running", "awaitingApproval"].includes(message.turnStatus)) ||
          ((includeRunning || !active) && pendingTool(message))
        )).map((message) => message.sequence).sort((first, second) => second - first);
        let first = Math.min(page.items[0]?.sequence ?? Number.POSITIVE_INFINITY, existing[0]?.sequence ?? Number.POSITIVE_INFINITY);
        for (const target of targets) {
          if (known.has(target)) continue;
          const refreshed = await nativeTranscriptPage(current.owner, current.backend, current.id, target + 1);
          if (disposed || token !== generation || identity !== selected) return;
          if (!refreshed.items.some((message) => message.sequence === target) || refreshed.items.some((message) => message.sequence > target)) throw new Error(t("conversation.collaboration.nativePageCache"));
          for (const message of refreshed.items) known.set(message.sequence, message);
          const oldest = refreshed.items[0]?.sequence;
          if (oldest != null && oldest < first) { first = oldest; page = { ...page, nextBefore: refreshed.nextBefore }; }
        }
        page = { ...page, items: [...known.values()].sort((first, second) => first.sequence - second.sequence) };
        if (includeRunning) {
          activityRefreshedAt = Date.now();
          if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
        } else if (active && !activityTimer && existing.some((message) => !known.has(message.sequence) && pendingTool(message))) {
          activityTimer = setTimeout(() => { activityTimer = undefined; void load(); }, Math.max(0, 500 - (Date.now() - activityRefreshedAt)));
        }
      }
      const incoming = page.items.map((message): Message => ({
        id: nativeTranscriptMessageId(current, message.id), sequence: message.sequence, role: message.role,
        createdAt: message.createdAt, turnId: identity, turnStartedAt: null, turnFinishedAt: null,
        backend: current.backend, turnStatus: current.status, toolName: message.toolName,
        toolStatus: message.toolStatus, toolInput: message.toolInput, toolInputBytes: message.toolInputBytes,
        contentVersion: message.contentVersion, text: message.text, textBytes: message.textBytes,
        textTruncated: message.textTruncated,
      }));
      let turn = identity;
      const previous = messages();
      const merged = mergeMessages(previous, incoming).map((message) => {
        if (message.role === "user") turn = `${identity}:instruction:${message.sequence}`;
        return message.turnId === turn ? message : { ...message, turnId: turn };
      });
      messages.set(reuseRows(previous, merged, (message) => message.id));
      if (older || existing.length === 0 || page.items[0] != null && existing[0] != null && page.items[0].sequence < existing[0].sequence) nextBefore.set(page.nextBefore ?? null);
      error.set("");
    } catch (reason) {
      if (!disposed && token === generation) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending = false;
      if (!disposed && token === generation) loading.set(false);
      if (dirty && !disposed) { dirty = false; schedule(); }
    }
  }

  function schedule() {
    if (timer || disposed) return;
    timer = setTimeout(() => { timer = undefined; void load(); }, 150);
  }
  const unsubscribe = watch(schedule, { sessionId: () => agent().owner }, false);
  cleanup(() => { disposed = true; generation++; if (typeof unsubscribe === "function") unsubscribe(); if (timer) clearTimeout(timer); if (activityTimer) clearTimeout(activityTimer); });
  effect(() => {
    const current = agent();
    const identity = nativeSelection(current);
    const stamp = `${current.updatedAt}:${current.status}`;
    if (identity === selected) {
      if (stamp !== observed) { observed = stamp; schedule(); }
      return;
    }
    selected = identity;
    observed = stamp;
    const token = ++generation;
    activityRefreshedAt = 0;
    if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
    queueMicrotask(() => {
      if (disposed || token !== generation) return;
      batch(() => {
        messages.set([]);
        nextBefore.set(null);
        error.set("");
      });
      if (pending) dirty = true; else void load();
    });
  });
  return { messages, nextBefore, loading, error, loadOlder: () => load(true), refresh: () => load() };
}
