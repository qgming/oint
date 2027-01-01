import { batch, cleanup, effect, signal, untracked } from "nsh";
import { t } from "../i18n";
import { messages, watch } from "../workbench";
import { createMessageHistory } from "./message-history";

// Managed agents open with their whole transcript; side chats page on demand.
export function createWatchedHistory(session: () => string, options: {
  loadAllOnOpen?: boolean;
  onLatest?(isCurrent: () => boolean): void;
}) {
  const loadError = signal("");
  let selected = untracked(session);
  let runtimeId: string | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const history = createMessageHistory({
    sessionId: () => selected, runtimeId: () => runtimeId, read: messages,
    loadAllOnOpen: options.loadAllOnOpen,
    onError: (reason) => loadError.set(reason instanceof Error ? reason.message : String(reason)),
    onLoaded: (older, isCurrent) => {
      loadError.set("");
      if (!older) options.onLatest?.(isCurrent);
    },
    onActivityDue: () => { void refresh(); },
  });
  function refresh(): Promise<void> {
    if (disposed) return Promise.reject(new Error(t("conversation.collaboration.sessionChanged")));
    clearTimeout(timer);
    timer = undefined;
    return history.refresh();
  }
  let resetVersion = 0;
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    const version = ++resetVersion;
    queueMicrotask(() => {
      if (disposed || version !== resetVersion) return;
      batch(() => { history.invalidate(); history.page.set(null); loadError.set(""); });
      if (selected && runtimeId) void refresh();
    });
  }
  const stop = watch((stamp) => {
    if (stamp.runtimeId !== runtimeId) {
      runtimeId = stamp.runtimeId;
      reset();
    } else if (selected && timer == null) {
      timer = setTimeout(() => { if (!disposed) void refresh(); }, options.loadAllOnOpen ? 200 : 120);
    }
  }, { sessionId: () => selected });
  effect(() => {
    const id = session();
    if (selected === id) return;
    selected = id;
    reset();
  });
  cleanup(() => { disposed = true; stop(); clearTimeout(timer); history.dispose(); });
  return { ...history, refresh, loadError, error: () => loadError() || history.page()?.error || "" };
}
