import type { Message, SessionPage } from "../workbench";
import { reconcileCollaborationState } from "../collaboration/types";
import { sameRecord } from "../records";
import { t } from "../i18n";

export type MessageWindow = SessionPage & { atLatest: boolean; seenDirtyRevisions?: Record<number, number> };

const ordered = new WeakSet<readonly Message[]>();
function orderedMessages(messages: Message[]): Message[] {
  if (ordered.has(messages)) return messages;
  const result = messages.every((message, position) => position === 0 || message.sequence > messages[position - 1].sequence) ? messages
    : [...new Map(messages.map((message) => [message.sequence, message])).values()].sort((first, second) => first.sequence - second.sequence);
  // Array and sequence-bearing records must both be immutable before caching order.
  if (Object.isFrozen(result) && result.every((item) => Object.isFrozen(item) && (!item.attachments || (Object.isFrozen(item.attachments) && item.attachments.every(Object.isFrozen))))) ordered.add(result);
  return result;
}

type Activity = { turns: Map<string, Set<number>>; tools: Map<string, Set<number>>; bySequence: Map<number, Message> };
const activities = new WeakMap<readonly Message[], Activity>();
const runningTools = new Set(["running", "queued", "pending", "dispatching", "input-available"]);

function indexMessage(index: Activity, item: Message, previous?: Message) {
  if (previous) index.bySequence.delete(previous.sequence);
  index.bySequence.set(item.sequence, item);
  if (previous?.turnId) {
    const turn = index.turns.get(previous.turnId);
    if (turn?.delete(previous.sequence) && !turn.size) index.turns.delete(previous.turnId);
    const tools = index.tools.get(previous.turnId);
    if (tools?.delete(previous.sequence) && !tools.size) index.tools.delete(previous.turnId);
  }
  if (!item.turnId) return;
  if (item.turnStatus === "running" || item.turnStatus === "awaitingApproval") {
    let turn = index.turns.get(item.turnId);
    if (!turn) index.turns.set(item.turnId, turn = new Set());
    turn.add(item.sequence);
  }
  if (item.role === "tool" && runningTools.has(item.toolStatus)) {
    let tools = index.tools.get(item.turnId);
    if (!tools) index.tools.set(item.turnId, tools = new Set());
    tools.add(item.sequence);
  }
}

function activityIndex(items: readonly Message[]): Activity {
  let index = activities.get(items);
  if (!index) {
    index = { turns: new Map(), tools: new Map(), bySequence: new Map() };
    for (const item of items) { index.bySequence.set(item.sequence, item); indexMessage(index, item); }
    activities.set(items, index);
  }
  return index;
}

function inheritIndex(previous: readonly Message[], items: readonly Message[]) {
  const index = activities.get(previous);
  if (index) { activities.delete(previous); activities.set(items, index); }
  return index;
}

const hasOwn = Object.prototype.hasOwnProperty;

// Compares own enumerable fields other than attachments without allocating
// normalized copies (attachments are compared separately by the caller).
function sameMessageFields(previous: Message, incoming: Message): boolean {
  let fields = 0;
  for (const field in previous) {
    if (field === "attachments" || !hasOwn.call(previous, field)) continue;
    fields += 1;
    if (!hasOwn.call(incoming, field) || !Object.is(previous[field as keyof Message], incoming[field as keyof Message])) return false;
  }
  let incomingFields = 0;
  for (const field in incoming) if (field !== "attachments" && hasOwn.call(incoming, field)) incomingFields += 1;
  return fields === incomingFields;
}

type MessageSpan = readonly [number, number, number];
interface MergeMark { token: object; previous?: object; change?: MessageSpan }
const mergeMarks = new WeakMap<readonly Message[], MergeMark>();
const orderedSnapshots = new WeakSet<readonly Message[]>();
function markMerged(next: Message[], previous?: object, change?: MessageSpan): Message[] {
  Object.freeze(next);
  orderedSnapshots.add(next);
  mergeMarks.set(next, previous ? { token: {}, previous, change } : { token: {} });
  return next;
}

function stableSnapshot(messages: Message[]): Message[] {
  if (orderedSnapshots.has(messages)) return messages;
  const sorted = orderedMessages(messages);
  const immutable = sorted === messages && Object.isFrozen(messages)
    && messages.every((item) => Object.isFrozen(item) && (!item.attachments
      || Object.isFrozen(item.attachments) && item.attachments.every(Object.isFrozen)));
  if (immutable) return markMerged(messages);
  const snapshot: Message[] = sorted.map((item) => {
    const copy: Message = { ...item };
    if (item.attachments) copy.attachments = Object.freeze(item.attachments.map((attachment) => Object.freeze({ ...attachment }) as typeof attachment)) as unknown as Message["attachments"];
    return Object.freeze(copy) as Message;
  });
  return markMerged(snapshot);
}
export function messageChangeSpan(previous: readonly Message[], incoming: readonly Message[]): MessageSpan | undefined {
  const from = mergeMarks.get(previous), to = mergeMarks.get(incoming);
  return from && to?.previous === from.token ? to.change : undefined;
}

function reuseMessage(previous: Message, incoming: Message): Message {
  if (sameRecord(previous, incoming)) return previous;
  const savedAttachments = previous.attachments ?? [];
  const nextAttachments = incoming.attachments ?? [];
  if (savedAttachments.length !== nextAttachments.length || !nextAttachments.every((attachment, position) => sameRecord(savedAttachments[position]!, attachment))) return incoming;
  return sameMessageFields(previous, incoming) ? previous : { ...incoming, attachments: previous.attachments };
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  if (!incoming.length) return current;
  const previous = mergeMarks.has(current) || ordered.has(current) ? current : orderedMessages(current);
  const latest = orderedMessages(incoming);
  let low = 0, high = previous.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (previous[middle]!.sequence < latest[0]!.sequence) low = middle + 1; else high = middle;
  }
  let items: Message[] | undefined, previousIndex = low, latestIndex = 0, changeStart = -1, suffixPrev = 0;
  let index: Activity | undefined;
  while (previousIndex < previous.length && latestIndex < latest.length) {
    const saved = previous[previousIndex]!, next = latest[latestIndex]!;
    if (saved.sequence < next.sequence) { items?.push(saved); previousIndex += 1; continue; }
    if (saved.sequence > next.sequence) {
      if (!items) { items = previous.slice(0, previousIndex); index = inheritIndex(previous, items); }
      if (changeStart < 0) changeStart = previousIndex;
      items.push(next);
      if (index) indexMessage(index, next);
      latestIndex += 1; suffixPrev = previousIndex;
      continue;
    }
    const message = reuseMessage(saved, next);
    if (message !== saved) {
      if (!items) { items = previous.slice(0, previousIndex); index = inheritIndex(previous, items); }
      if (index) indexMessage(index, message, saved);
      if (changeStart < 0) changeStart = previousIndex;
      suffixPrev = previousIndex + 1;
    } else if (!items) suffixPrev = previousIndex + 1;
    items?.push(message);
    previousIndex += 1;
    latestIndex += 1;
  }
  if (latestIndex < latest.length) {
    if (!items) { items = previous.slice(0, previousIndex); index = inheritIndex(previous, items); }
    if (changeStart < 0) changeStart = previousIndex;
    while (latestIndex < latest.length) {
      const item = latest[latestIndex++]!;
      items.push(item);
      if (index) indexMessage(index, item);
    }
    suffixPrev = previousIndex;
  }
  if (!items) return previous;
  while (previousIndex < previous.length) items.push(previous[previousIndex++]!);
  const token = mergeMarks.get(previous)?.token;
  const change = token ? [changeStart, suffixPrev - changeStart, items.length - (previous.length - suffixPrev) - changeStart] as const : undefined;
  return markMerged(items, token, change);
}

export async function fillLatestGap<Page extends { items: { sequence: number }[]; nextBefore?: number | null }>(
  latest: Page,
  current: { items: { sequence: number }[] } | null | undefined,
  readOlder: (before: number) => Promise<Page>,
): Promise<Page> {
  const boundary = current?.items.at(-1)?.sequence;
  let first = latest.items[0]?.sequence;
  if (boundary == null || first == null || first <= boundary + 1 || latest.nextBefore == null) return latest;
  const items = new Map(latest.items.map((item) => [item.sequence, item]));
  let nextBefore: number | null | undefined = latest.nextBefore;
  while (first > boundary + 1 && nextBefore != null) {
    const before = nextBefore;
    const older = await readOlder(before);
    if ((older.nextBefore != null && older.nextBefore >= before) || older.items.some((item) => item.sequence >= before) || (older.items.length === 0 && older.nextBefore != null)) {
      throw new Error(t("conversation.pagination.noProgress"));
    }
    for (const item of older.items) {
      if (!items.has(item.sequence)) items.set(item.sequence, item);
    }
    first = Math.min(first, older.items[0]?.sequence ?? first);
    nextBefore = older.nextBefore;
  }
  return { ...latest, items: [...items.values()].sort((left, right) => left.sequence - right.sequence), nextBefore } as Page;
}

export async function refreshCachedActivity(
  latest: SessionPage,
  current: MessageWindow | null | undefined,
  readOlder: (before: number) => Promise<SessionPage>,
  includeRunning = true,
  onPendingTool?: (pending: boolean) => void,
): Promise<SessionPage> {
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) return latest;
  const known = new Set(latest.items.map((item) => item.sequence));
  const dirtyRevisions = new Map((latest.dirtySequences ?? []).map((entry) => [entry.sequence, entry.revision]));
  const seenDirty = current.seenDirtyRevisions ?? {};
  const index = activityIndex(current.items);
  const { turns, tools } = index;
  const targets = new Set<number>();
  let pendingTool = false;
  for (const [turnId, sequences] of turns) {
    if (turnId === latest.activeTurnId) continue;
    for (const sequence of sequences) if (!known.has(sequence)) targets.add(sequence);
  }
  for (const sequence of tools.get(latest.activeTurnId ?? "") ?? []) {
    if (known.has(sequence)) continue;
    pendingTool = true;
    if (includeRunning) targets.add(sequence);
  }
  for (const [sequence, revision] of dirtyRevisions) {
    if (!known.has(sequence) && revision > (seenDirty[sequence] ?? 0) && index.bySequence.has(sequence)) targets.add(sequence);
  }
  onPendingTool?.(pendingTool);
  if (!targets.size) return latest;
  const items = new Map(latest.items.map((item) => [item.sequence, item]));
  let first = Math.min(latest.items[0]?.sequence ?? Number.POSITIVE_INFINITY, current.items[0]?.sequence ?? Number.POSITIVE_INFINITY);
  let nextBefore = latest.nextBefore;
  let previousBefore = Number.POSITIVE_INFINITY;
  for (const target of [...targets].sort((first, second) => second - first)) {
    if (items.has(target)) continue;
    const before = target + 1;
    if (before >= previousBefore) throw new Error(t("conversation.pagination.noProgress"));
    const older = await readOlder(before);
    if (older.runtimeId !== latest.runtimeId || older.sessionId !== latest.sessionId) throw new Error(t("workspace.error.historyChanged"));
    if ((older.nextBefore != null && older.nextBefore >= before) || older.items.some((item) => item.sequence >= before) || !older.items.some((item) => item.sequence === target)) {
      throw new Error(t("conversation.pagination.cacheMiss"));
    }
    for (const item of older.items) items.set(item.sequence, item);
    const oldest = older.items[0]?.sequence;
    if (oldest != null && oldest < first) { first = oldest; nextBefore = older.nextBefore; }
    previousBefore = before;
  }
  return { ...latest, items: [...items.values()].sort((left, right) => left.sequence - right.sequence), nextBefore };
}

function mergeSeenDirtyRevisions(
  latest: SessionPage,
  current?: MessageWindow | null,
): Record<number, number> | undefined {
  const dirty = latest.dirtySequences;
  if (!dirty || dirty.length === 0) return undefined;
  const fresh = !current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId;
  const incoming = fresh ? null : new Set(latest.items.map((item) => item.sequence));
  const previous = fresh ? {} : (current.seenDirtyRevisions ?? {});
  const next: Record<number, number> = {};
  let hasAny = false;
  for (const entry of dirty) {
    if (fresh || incoming!.has(entry.sequence)) {
      next[entry.sequence] = Math.max(previous[entry.sequence] ?? 0, entry.revision);
      hasAny = true;
    } else if (previous[entry.sequence] != null) {
      next[entry.sequence] = previous[entry.sequence]!;
      hasAny = true;
    }
  }
  if (!hasAny) return undefined;
  return sameRecord(previous, next) ? previous : next;
}

export function latestWindow(latest: SessionPage, current?: MessageWindow | null): MessageWindow {
  const seenDirtyRevisions = mergeSeenDirtyRevisions(latest, current);
  const incoming = stableSnapshot(latest.items);
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) {
    activityIndex(incoming);
    return { ...latest, items: incoming, atLatest: true, ...(seenDirtyRevisions ? { seenDirtyRevisions } : {}) };
  }
  const extendsHistory = incoming[0] != null && (current.items[0] == null || incoming[0].sequence < current.items[0].sequence);
  const next: MessageWindow = {
    ...latest,
    items: mergeMessages(current.items, incoming),
    nextBefore: extendsHistory ? latest.nextBefore : current.nextBefore,
    atLatest: current.atLatest,
    ...(seenDirtyRevisions ? { seenDirtyRevisions } : {}),
  };
  if (latest.collaborationState !== undefined || current.collaborationState !== undefined) {
    const collaboration = reconcileCollaborationState(current.collaborationState, latest.collaborationState);
    next.collaborationState = current.collaborationState && collaboration && sameRecord(current.collaborationState, collaboration)
      ? current.collaborationState : collaboration;
  }
  if (!latest.approvals.length && !current.approvals.length) next.approvals = current.approvals;
  if (latest.dirtySequences && current.dirtySequences?.length === latest.dirtySequences.length
    && latest.dirtySequences.every((entry, i) => sameRecord(current.dirtySequences![i]!, entry))) next.dirtySequences = current.dirtySequences;
  return sameRecord(current, next) ? current : next;
}

export function olderWindow(current: MessageWindow, older: SessionPage): MessageWindow {
  if (current.runtimeId !== older.runtimeId || current.sessionId !== older.sessionId) return current;
  if (older.items.length === 0) return current.nextBefore === older.nextBefore ? current : { ...current, nextBefore: older.nextBefore };
  const first = current.items[0]?.sequence ?? Number.POSITIVE_INFINITY;
  const prefix = orderedMessages(older.items).filter((item) => item.sequence < first);
  if (!prefix.length) return current.nextBefore === older.nextBefore ? current : { ...current, nextBefore: older.nextBefore };
  const items = prefix.concat(current.items);
  const index = inheritIndex(current.items, items);
  if (index) for (const item of prefix) indexMessage(index, item);
  return {
    ...current,
    collaborationState: reconcileCollaborationState(current.collaborationState, older.collaborationState),
    items,
    nextBefore: older.nextBefore,
    atLatest: false,
  };
}
