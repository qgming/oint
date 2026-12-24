import type { Message, SessionPage } from "../workbench";
import { reconcileCollaborationState } from "../collaboration/types";
import { sameRecord } from "../records";
import { t } from "../i18n";

export type MessageWindow = SessionPage & { atLatest: boolean; seenDirtyRevisions?: Record<number, number> };

function orderedMessages(messages: Message[]): Message[] {
  return messages.every((message, position) => position === 0 || message.sequence > messages[position - 1].sequence) ? messages
    : [...new Map(messages.map((message) => [message.sequence, message])).values()].sort((first, second) => first.sequence - second.sequence);
}

function reuseMessage(previous: Message, incoming: Message): Message {
  if (sameRecord(previous, incoming)) return previous;
  const savedAttachments = previous.attachments ?? [];
  const nextAttachments = incoming.attachments ?? [];
  if (savedAttachments.length !== nextAttachments.length || !nextAttachments.every((attachment, position) => sameRecord(savedAttachments[position]!, attachment))) return incoming;
  const normalized = { ...incoming, attachments: previous.attachments };
  return sameRecord({ ...previous, attachments: previous.attachments }, normalized) ? previous : normalized;
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return current;
  const previous = orderedMessages(current);
  const latest = orderedMessages(incoming);
  let low = 0;
  let high = previous.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (previous[middle]!.sequence < latest[0]!.sequence) low = middle + 1;
    else high = middle;
  }
  let items: Message[] | undefined;
  let previousIndex = low;
  let latestIndex = 0;
  while (previousIndex < previous.length && latestIndex < latest.length) {
    const saved = previous[previousIndex];
    const next = latest[latestIndex];
    if (saved.sequence < next.sequence) { items?.push(saved); previousIndex++; }
    else if (saved.sequence > next.sequence) {
      items ??= previous.slice(0, previousIndex);
      items.push(next);
      latestIndex++;
    } else {
      const message = reuseMessage(saved, next);
      if (message !== saved) items ??= previous.slice(0, previousIndex);
      items?.push(message);
      previousIndex++;
      latestIndex++;
    }
  }
  if (latestIndex < latest.length) {
    items ??= previous.slice(0, previousIndex);
    while (latestIndex < latest.length) items.push(latest[latestIndex++]);
  }
  if (!items) return previous;
  while (previousIndex < previous.length) items.push(previous[previousIndex++]);
  return items;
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
): Promise<SessionPage> {
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) return latest;
  const known = new Set(latest.items.map((item) => item.sequence));
  const dirtyRevisions = new Map((latest.dirtySequences ?? []).map((entry) => [entry.sequence, entry.revision]));
  const seenDirty = current.seenDirtyRevisions ?? {};
  const targets = current.items.filter((item) => !known.has(item.sequence) && (
    (item.turnId && item.turnId !== latest.activeTurnId && ["running", "awaitingApproval"].includes(item.turnStatus)) ||
    (includeRunning && item.turnId && item.turnId === latest.activeTurnId && item.role === "tool" && ["running", "queued", "pending", "dispatching", "input-available"].includes(item.toolStatus)) ||
    ((dirtyRevisions.get(item.sequence) ?? 0) > (seenDirty[item.sequence] ?? 0))
  )).map((item) => item.sequence).sort((left, right) => right - left);
  if (targets.length === 0) return latest;
  const items = new Map(latest.items.map((item) => [item.sequence, item]));
  let first = Math.min(latest.items[0]?.sequence ?? Number.POSITIVE_INFINITY, current.items[0]?.sequence ?? Number.POSITIVE_INFINITY);
  let nextBefore = latest.nextBefore;
  let previousBefore = Number.POSITIVE_INFINITY;
  for (const target of targets) {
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
  return hasAny ? next : undefined;
}

export function latestWindow(latest: SessionPage, current?: MessageWindow | null): MessageWindow {
  const seenDirtyRevisions = mergeSeenDirtyRevisions(latest, current);
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) {
    return { ...latest, atLatest: true, ...(seenDirtyRevisions ? { seenDirtyRevisions } : {}) };
  }
  const extendsHistory = latest.items[0] != null && (current.items[0] == null || latest.items[0].sequence < current.items[0].sequence);
  return {
    ...latest,
    collaborationState: reconcileCollaborationState(current.collaborationState, latest.collaborationState),
    items: mergeMessages(current.items, latest.items),
    nextBefore: extendsHistory ? latest.nextBefore : current.nextBefore,
    atLatest: current.atLatest,
    ...(seenDirtyRevisions ? { seenDirtyRevisions } : {}),
  };
}

export function olderWindow(current: MessageWindow, older: SessionPage): MessageWindow {
  if (current.runtimeId !== older.runtimeId || current.sessionId !== older.sessionId || older.items.length === 0) return current;
  const first = current.items[0]?.sequence ?? Number.POSITIVE_INFINITY;
  const items = [...older.items.filter((item) => item.sequence < first), ...current.items];
  return {
    ...current,
    collaborationState: reconcileCollaborationState(current.collaborationState, older.collaborationState),
    items,
    nextBefore: older.nextBefore,
    atLatest: false,
  };
}
