import { batch, signal } from "nsh";
import { t } from "../i18n";
import type { SessionPage } from "../workbench";
import { fillLatestGap, latestWindow, olderWindow, refreshCachedActivity, type MessageWindow } from "./message-window";

const ACTIVITY_INTERVAL = 500;
interface HistoryOptions {
  sessionId(): string;
  runtimeId(): string | undefined;
  read(id: string, before?: number): Promise<SessionPage>;
  onError(reason: unknown): void;
  onLoaded(older: boolean, isCurrent: () => boolean): void;
  onActivityDue(): void;
  followingLatest?(): boolean;
  loadAllOnOpen?: boolean;
}

// One instance per surface. A prepend can finish during a tail refresh (or
// vice versa); commit against the visible snapshot, not the one we read from.
export function createMessageHistory(options: HistoryOptions) {
  const page = signal<MessageWindow | null>(null);
  const olderLoading = signal(false);
  const refreshing = signal(false);
  let generation = 0;
  let disposed = false;
  let task: Promise<void> | undefined;
  let queued = false;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let nextActivityAt = 0;
  let failedOlderCursor: number | undefined;

  function invalidate() {
    generation++;
    failedOlderCursor = undefined;
    queued = false;
    olderLoading.set(false);
    clearTimeout(activityTimer);
    activityTimer = undefined;
    nextActivityAt = 0;
  }

  async function load(before?: number) {
    const id = options.sessionId();
    const runtime = options.runtimeId();
    if (disposed || !id || !runtime) return;
    const token = generation;
    const isCurrent = () => !disposed && generation === token && options.sessionId() === id && options.runtimeId() === runtime;
    const read = async (cursor?: number) => {
      if (!isCurrent()) throw new Error(t("workspace.error.historyChanged"));
      const result = await options.read(id, cursor);
      if (!isCurrent() || result.runtimeId !== runtime || result.sessionId !== id) throw new Error(t("workspace.error.historyChanged"));
      return result;
    };
    if (before != null) olderLoading.set(true);
    try {
      let next = await read(before);
      if (!isCurrent()) return;
      if (before == null) {
        const current = page();
        if (current?.sessionId === id && current.runtimeId === runtime) {
          next = await fillLatestGap(next, current, read);
          if (!isCurrent()) return;
          const now = Date.now();
          const includeRunning = now >= nextActivityAt;
          let pending = false;
          next = await refreshCachedActivity(next, current, read, includeRunning, (value) => { pending = value; });
          if (!isCurrent()) return;
          if (!pending || includeRunning) {
            clearTimeout(activityTimer);
            activityTimer = undefined;
            if (pending) nextActivityAt = now + ACTIVITY_INTERVAL;
          } else if (activityTimer == null) {
            activityTimer = setTimeout(() => {
              activityTimer = undefined;
              if (isCurrent()) options.onActivityDue();
            }, Math.max(1, nextActivityAt - Date.now()));
          }
        }
      }
      const visible = page();
      batch(() => {
        if (before == null) {
          failedOlderCursor = undefined;
          page.set(latestWindow(next, visible));
        }
        else {
          if (!visible || visible.nextBefore !== before || visible.sessionId !== id || visible.runtimeId !== runtime) return;
          if (next.nextBefore != null && next.nextBefore >= before) throw new Error(t("conversation.pagination.noProgress"));
          const older = olderWindow(visible, next);
          if (older.nextBefore === before) throw new Error(t("conversation.pagination.noProgress"));
          failedOlderCursor = undefined;
          page.set(options.followingLatest ? { ...older, atLatest: options.followingLatest() } : older);
        }
        options.onLoaded(before != null, isCurrent);
      });
    } catch (reason) {
      if (before != null && isCurrent()) failedOlderCursor = before;
      if (isCurrent()) options.onError(reason);
    } finally {
      if (before != null && !disposed && generation === token) olderLoading.set(false);
    }
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (task) { queued = true; return task; }
    task = (async () => {
      refreshing.set(true);
      try {
        do {
          queued = false;
          const token = generation;
          const drain = options.loadAllOnOpen && !page();
          await load();
          while (drain && token === generation && page()?.nextBefore != null) {
            const cursor = page()!.nextBefore;
            await loadOlder(true);
            // A failed read leaves the cursor available for a manual retry.
            if (cursor === page()?.nextBefore) break;
          }
        } while (queued && !disposed);
      } finally {
        task = undefined;
        refreshing.set(false);
      }
    })();
    return task;
  }
  async function loadOlder(automatic = false) {
    const current = page();
    if (current?.nextBefore == null || olderLoading() || (automatic && current.nextBefore === failedOlderCursor)
      || current.sessionId !== options.sessionId() || current.runtimeId !== options.runtimeId()) return;
    await load(current.nextBefore);
  }
  function dispose() { disposed = true; invalidate(); }
  return { page, olderLoading, loading: () => refreshing() || olderLoading(), loadOlder, refresh, invalidate, dispose, version: () => generation };
}
