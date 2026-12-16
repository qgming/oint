import type { SessionPage } from "../workbench";

export type MessageWindow = SessionPage & { atLatest: boolean };

export function latestWindow(latest: SessionPage, current?: MessageWindow | null): MessageWindow {
  if (!current || current.runtimeId !== latest.runtimeId || current.sessionId !== latest.sessionId) {
    return { ...latest, atLatest: true };
  }
  // Notifications still refresh approvals and turn status while reading history,
  // but must not jump the reader back to the newest messages.
  if (!current.atLatest) {
    return { ...latest, items: current.items, nextBefore: current.nextBefore, atLatest: false };
  }
  const first = latest.items[0]?.sequence;
  const older = first == null ? [] : current.items.filter((item) => item.sequence < first);
  const items = [...older, ...latest.items];
  return {
    ...latest,
    items,
    nextBefore: older.length > 0 ? current.nextBefore : latest.nextBefore,
    atLatest: true,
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
