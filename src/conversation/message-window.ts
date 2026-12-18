import type { SessionPage } from "../workbench";

export type MessageWindow = SessionPage & { atLatest: boolean };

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
      throw new Error("消息分页游标未向更早位置推进。");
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
  const targets = current.items.filter((item) => item.turnId && !known.has(item.sequence) && (
    (item.turnId !== latest.activeTurnId && ["running", "awaitingApproval"].includes(item.turnStatus)) ||
    (includeRunning && item.turnId === latest.activeTurnId && item.role === "tool" && ["running", "queued", "pending", "dispatching", "input-available"].includes(item.toolStatus))
  )).map((item) => item.sequence).sort((left, right) => right - left);
  if (targets.length === 0) return latest;
  const items = new Map(latest.items.map((item) => [item.sequence, item]));
  let first = Math.min(latest.items[0]?.sequence ?? Number.POSITIVE_INFINITY, current.items[0]?.sequence ?? Number.POSITIVE_INFINITY);
  let nextBefore = latest.nextBefore;
  let previousBefore = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    if (items.has(target)) continue;
    const before = target + 1;
    if (before >= previousBefore) throw new Error("消息分页游标未向更早位置推进。");
    const older = await readOlder(before);
    if (older.runtimeId !== latest.runtimeId || older.sessionId !== latest.sessionId) throw new Error("会话记录来源已变化，请重新加载。");
    if ((older.nextBefore != null && older.nextBefore >= before) || older.items.some((item) => item.sequence >= before) || !older.items.some((item) => item.sequence === target)) {
      throw new Error("缓存消息分页未覆盖目标位置。");
    }
    for (const item of older.items) items.set(item.sequence, item);
    const oldest = older.items[0]?.sequence;
    if (oldest != null && oldest < first) { first = oldest; nextBefore = older.nextBefore; }
    previousBefore = before;
  }
  return { ...latest, items: [...items.values()].sort((left, right) => left.sequence - right.sequence), nextBefore };
}

export function latestWindow(latest: SessionPage, current?: MessageWindow | null): MessageWindow {
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) {
    return { ...latest, atLatest: true };
  }
  const items = new Map(current.items.map((item) => [item.sequence, item]));
  for (const item of latest.items) items.set(item.sequence, item);
  const extendsHistory = latest.items[0] != null && (current.items[0] == null || latest.items[0].sequence < current.items[0].sequence);
  return {
    ...latest,
    items: [...items.values()].sort((left, right) => left.sequence - right.sequence),
    nextBefore: extendsHistory ? latest.nextBefore : current.nextBefore,
    atLatest: current.atLatest,
  };
}

export function olderWindow(current: MessageWindow, older: SessionPage): MessageWindow {
  if (current.runtimeId !== older.runtimeId || current.sessionId !== older.sessionId || older.items.length === 0) return current;
  const first = current.items[0]?.sequence ?? Number.POSITIVE_INFINITY;
  const items = [...older.items.filter((item) => item.sequence < first), ...current.items];
  return {
    ...current,
    items,
    nextBefore: older.nextBefore,
    atLatest: false,
  };
}
