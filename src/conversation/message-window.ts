import type { Message, SessionPage } from "../workbench";
import { reconcileCollaborationState } from "../collaboration/types";
import { sameRecord } from "../records";
import { t } from "../i18n";

export type MessageWindow = SessionPage & { atLatest: boolean; seenDirtyRevisions?: Record<number, number> };

// Windows are immutable snapshots. Validate external arrays once; a merge or
// prepend produces an already ordered snapshot, even when the tail changes.
const ordered = new WeakSet<Message[]>();
function orderedMessages(messages: Message[]): Message[] {
  if (ordered.has(messages)) return messages;
  const items = messages.every((message, position) => position === 0 || message.sequence > messages[position - 1].sequence) ? messages
    : [...new Map(messages.map((message) => [message.sequence, message])).values()].sort((first, second) => first.sequence - second.sequence);
  ordered.add(items);
  return items;
}

function lowerBound(items: Message[], sequence: number, low = 0): number {
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle]!.sequence < sequence) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Group unfinished turns separately from running tools. During streaming we
// can skip the entire active turn (which may itself span thousands of rows).
type Activity = { turns: Map<string, Set<number>>; tools: Map<string, Set<number>> };
const activities = new WeakMap<Message[], Activity>();
const runningTools = new Set(["running", "queued", "pending", "dispatching", "input-available"]);

function indexMessage(index: Activity, item: Message, previous?: Message) {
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

function activityIndex(items: Message[]): Activity {
  let index = activities.get(items);
  if (!index) {
    index = { turns: new Map(), tools: new Map() };
    for (const item of items) indexMessage(index, item);
    activities.set(items, index);
  }
  return index;
}

// Move (never share) the mutable auxiliary index. A branch from an older
// snapshot will rebuild its own index on demand.
function inheritIndex(previous: Message[], items: Message[]) {
  ordered.add(items);
  const index = activities.get(previous);
  if (index) {
    activities.delete(previous);
    activities.set(items, index);
  }
  return index;
}

function reuseMessage(previous: Message, incoming: Message): Message {
  if (previous.attachments === incoming.attachments) return sameRecord(previous, incoming) ? previous : incoming;
  const savedAttachments = previous.attachments ?? [];
  const nextAttachments = incoming.attachments ?? [];
  if (savedAttachments.length !== nextAttachments.length || !nextAttachments.every((attachment, position) => sameRecord(savedAttachments[position]!, attachment))) return incoming;
  const normalized = { ...incoming, attachments: previous.attachments };
  const saved = "attachments" in previous ? previous : { ...previous, attachments: undefined };
  return sameRecord(saved, normalized) ? previous : normalized;
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return current;
  const previous = orderedMessages(current);
  const latest = orderedMessages(incoming);
  let position = lowerBound(previous, latest[0]!.sequence);
  let items: Message[] | undefined;
  let index: Activity | undefined;
  let inserted = false;
  for (const next of latest) {
    // Dirty/tool refreshes can be far from the tail. Jump across unchanged
    // ranges; only a real insertion in the middle needs to shift rows.
    if (previous[position]?.sequence < next.sequence) {
      const end = lowerBound(previous, next.sequence, position + 1);
      if (inserted) while (position < end) items!.push(previous[position++]!);
      position = end;
    }
    const saved = previous[position]?.sequence === next.sequence ? previous[position] : undefined;
    const message = saved ? reuseMessage(saved, next) : next;
    if (message !== saved) {
      if (!items) {
        items = previous.slice();
        index = inheritIndex(previous, items);
      }
      if (index) indexMessage(index, message, saved);
      if (!saved && !inserted) {
        items.length = position;
        inserted = true;
      }
      if (!inserted) items[position] = message;
    }
    if (inserted) items!.push(message);
    if (saved) position++;
  }
  if (inserted) while (position < previous.length) items!.push(previous[position++]!);
  return items ?? previous;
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
  onPendingTool?: () => void,
): Promise<SessionPage> {
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) return latest;
  const history = orderedMessages(current.items);
  const { turns, tools } = activityIndex(history);
  if (!tools.has(latest.activeTurnId ?? "") && !latest.dirtySequences?.length && (!turns.size || (turns.size === 1 && turns.has(latest.activeTurnId ?? "")))) return latest;
  const targets = new Set<number>();
  const items = new Map(latest.items.map((item) => [item.sequence, item]));
  for (const [turnId, sequences] of turns) {
    if (turnId === latest.activeTurnId) continue;
    for (const sequence of sequences) if (!items.has(sequence)) targets.add(sequence);
  }
  let pendingTool = false;
  for (const sequence of tools.get(latest.activeTurnId ?? "") ?? []) {
    if (items.has(sequence)) continue;
    pendingTool = true;
    if (includeRunning) targets.add(sequence);
  }
  for (const { sequence, revision } of latest.dirtySequences ?? []) {
    if (revision <= (current.seenDirtyRevisions?.[sequence] ?? 0) || items.has(sequence)) continue;
    if (history[lowerBound(history, sequence)]?.sequence === sequence) targets.add(sequence);
  }
  if (pendingTool) onPendingTool?.();
  if (!targets.size) return latest;
  let first = Math.min(latest.items[0]?.sequence ?? Number.POSITIVE_INFINITY, current.items[0]?.sequence ?? Number.POSITIVE_INFINITY);
  let nextBefore = latest.nextBefore;
  let previousBefore = Number.POSITIVE_INFINITY;
  for (const target of [...targets].sort((left, right) => right - left)) {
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
  const incoming = orderedMessages(latest.items);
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
    next.collaborationState = reconcileCollaborationState(current.collaborationState, latest.collaborationState);
  }
  if (!latest.approvals.length && !current.approvals.length) next.approvals = current.approvals;
  if (latest.dirtySequences && current.dirtySequences?.length === latest.dirtySequences.length
    && latest.dirtySequences.every((entry, i) => sameRecord(current.dirtySequences![i]!, entry))) next.dirtySequences = current.dirtySequences;
  return sameRecord(current, next) ? current : next;
}

export function olderWindow(current: MessageWindow, older: SessionPage): MessageWindow {
  if (current.runtimeId !== older.runtimeId || current.sessionId !== older.sessionId) return current;
  const previous = orderedMessages(current.items);
  const first = previous[0]?.sequence ?? Number.POSITIVE_INFINITY;
  const prefix = orderedMessages(older.items).filter((item) => item.sequence < first);
  if (!prefix.length) return current.nextBefore === older.nextBefore ? current : { ...current, nextBefore: older.nextBefore };
  const items = prefix.concat(previous);
  const index = inheritIndex(previous, items);
  if (index) for (const item of prefix) indexMessage(index, item);
  return {
    ...current,
    collaborationState: reconcileCollaborationState(current.collaborationState, older.collaborationState),
    items,
    nextBefore: older.nextBefore,
    atLatest: false,
  };
}
