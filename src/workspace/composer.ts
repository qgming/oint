import { batch, computed, effect, signal, type Accessor, type Signal } from "nsh";
import type { PasteEvent } from "nsh";
import { importAttachments, MAX_TOTAL_ATTACHMENT_BYTES, pasteAttachments, pickAttachments, pickImageAttachments } from "../conversation/attachments";
import type { MessageWindow } from "../conversation/message-window";
import { isActive } from "../navigation/navigation";
import { cancelTurn, startTurn, type Attachment, type Overview, type Session } from "../workbench";
import type { TranslationKey } from "../i18n";

const EMPTY = "";
const DRAFT_HOME_SESSION_ID = "draft-home";

type QueuedMessage = { id: string; text: string; attachments?: Attachment[]; status: "queued" | "sending" | "failed"; error?: string; commandId?: string };
type PendingCommand = { commandId: string; text: string; attachmentsKey: string; files: Attachment[] };

export type WorkspaceComposerDependencies = {
  state: Accessor<Overview>;
  selectedSession: Accessor<string>;
  selected: Accessor<Session | undefined>;
  page: Accessor<MessageWindow | null>;
  busy: Signal<boolean>;
  configurationBusy: Accessor<boolean>;
  error: Signal<string>;
  disposed: () => boolean;
  refresh: () => Promise<void>;
  materializeHomeSession: () => Promise<Session>;
  invalidateMessages: () => void;
  markScrollLatest: () => void;
  showError: (reason: unknown) => void;
  message: (key: TranslationKey) => string;
};

export function createWorkspaceComposer(dependencies: WorkspaceComposerDependencies) {
  const { state, selectedSession, selected, page, busy, configurationBusy, error, disposed, refresh, materializeHomeSession, invalidateMessages, markScrollLatest, showError, message } = dependencies;
  const draft = signal(EMPTY);
  const drafts = signal<Record<string, string>>({});
  const attachmentDrafts = signal<Record<string, Attachment[]>>({});
  const pickingSession = signal(EMPTY);
  const attachments = computed(() => attachmentDrafts()[selectedSession()] ?? []);
  const pickingAttachments = computed(() => !!selectedSession() && pickingSession() === selectedSession());
  const queued = signal<Record<string, QueuedMessage[]>>({});
  const pausedQueues = signal<Record<string, boolean>>({});
  const pendingCommands = signal<Record<string, PendingCommand[]>>({});
  let queueTask = false;

  const commandId = (prefix: string) => prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const saveDraft = (sessionId: string, value: string) => {
    if (selectedSession() === sessionId) draft.set(value);
    drafts.update((current) => ({ ...current, [sessionId]: value }));
  };
  const saveAttachments = (sessionId: string, value: Attachment[]) => {
    attachmentDrafts.update((current) => ({ ...current, [sessionId]: value }));
  };
  const restoreDraft = (sessionId: string) => draft.set(drafts()[sessionId] ?? EMPTY);
  const saveSelectedDraft = () => {
    const id = selectedSession();
    if (id) drafts.update((current) => ({ ...current, [id]: draft() }));
  };
  const clearPendingHome = () => {
    saveDraft(DRAFT_HOME_SESSION_ID, EMPTY);
    saveAttachments(DRAFT_HOME_SESSION_ID, []);
  };
  const transferHomeDraft = (sessionId: string, currentDraft: string) => {
    saveDraft(sessionId, currentDraft);
    saveAttachments(sessionId, attachmentDrafts()[DRAFT_HOME_SESSION_ID] ?? []);
    clearPendingHome();
  };
  const removeSessions = (ids: Set<string>) => {
    drafts.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    attachmentDrafts.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    queued.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    pausedQueues.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
    pendingCommands.update((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
  };
  const resetSelectedDraft = () => draft.set(EMPTY);
  const sessionAvailable = (sessionId: string) => {
    const session = state().sessions.find((item) => item.id === sessionId) ?? (selected()?.id === sessionId ? selected() : undefined);
    if (session) return !session.archived;
    const collaboration = page()?.collaborationState;
    return sessionId === DRAFT_HOME_SESSION_ID || !!collaboration?.agents.some((agent) => agent.id === sessionId && !agent.stopped)
      && state().sessions.some((item) => item.id === collaboration.root && !item.archived);
  };
  const mergeAttachments = (existing: Attachment[], incoming: Attachment[]) => {
    const merged = [...new Map([...existing, ...incoming].map((attachment) => [attachment.id, attachment])).values()];
    if (merged.reduce((total, attachment) => total + attachment.size, 0) > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(message("workspace.error.attachmentTotal"));
    return merged;
  };
  const addAttachmentsWith = async (pick: (existing: Attachment[]) => Promise<Attachment[]>, id = selectedSession()) => {
    if (!id || disposed() || pickingSession() || !sessionAvailable(id) || busy() || configurationBusy()) return false;
    pickingSession.set(id);
    error.set(EMPTY);
    try {
      const picked = await pick(attachmentDrafts()[id] ?? []);
      if (disposed() || !sessionAvailable(id)) return false;
      saveAttachments(id, mergeAttachments(attachmentDrafts()[id] ?? [], picked));
      return true;
    } catch (reason) {
      if (!disposed() && selectedSession() === id) showError(reason);
      return false;
    } finally {
      if (!disposed() && pickingSession() === id) pickingSession.set(EMPTY);
    }
  };
  const addAttachments = () => addAttachmentsWith(pickAttachments);
  const addImageAttachments = () => addAttachmentsWith(pickImageAttachments);
  const addDrawingAttachment = async (sessionId: string, file: File) => addAttachmentsWith((existing) => importAttachments(existing, [file]), sessionId);
  const pasteAttachmentFiles = async (paste: PasteEvent, pasteMaxSize: number) => {
    const id = selectedSession();
    if (!id || disposed() || pickingSession() || selected()?.archived || busy() || configurationBusy()) return;
    pickingSession.set(id);
    error.set(EMPTY);
    try {
      const existing = attachmentDrafts()[id] ?? [];
      const pasted = await pasteAttachments(existing, paste, pasteMaxSize);
      if (disposed() || !sessionAvailable(id)) return;
      saveAttachments(id, mergeAttachments(existing, pasted));
    } catch (reason) {
      if (!disposed() && selectedSession() === id) showError(reason);
    } finally {
      if (!disposed() && pickingSession() === id) pickingSession.set(EMPTY);
    }
  };
  const removeAttachment = (attachmentId: string) => {
    const id = selectedSession();
    if (!id || selected()?.archived || busy() || pickingAttachments()) return;
    saveAttachments(id, (attachmentDrafts()[id] ?? []).filter((attachment) => attachment.id !== attachmentId));
  };
  const send = async () => {
    let id = selectedSession();
    const text = draft();
    let session = selected();
    let files = attachmentDrafts()[id] ?? [];
    const attachmentsKey = JSON.stringify(files);
    if (!id || session?.archived || (!text.trim() && !files.length) || pickingAttachments() || page()?.activeTurnId || isActive(session?.status ?? "")) return;
    if (id === DRAFT_HOME_SESSION_ID) {
      session = await materializeHomeSession();
      id = session.id;
      files = attachmentDrafts()[id] ?? [];
    }
    const pending = pendingCommands()[id] ?? [];
    const current = pending.find((entry) => entry.text === text && entry.attachmentsKey === attachmentsKey) ?? { commandId: commandId("ui"), text, attachmentsKey, files };
    pendingCommands.update((commands) => ({ ...commands, [id]: pending.some((entry) => entry.commandId === current.commandId) ? pending : [...pending, current] }));
    await startTurn(id, current.commandId, text, current.files);
    pendingCommands.update((commands) => ({ ...commands, [id]: (commands[id] ?? []).filter((entry) => entry.commandId !== current.commandId) }));
    if ((drafts()[id] ?? EMPTY) === text && JSON.stringify(attachmentDrafts()[id] ?? []) === attachmentsKey) batch(() => { saveDraft(id, EMPTY); saveAttachments(id, []); });
    if (selectedSession() === id && drafts()[id] === EMPTY) { markScrollLatest(); invalidateMessages(); }
  };
  const queueMessage = () => {
    const id = selectedSession();
    const text = draft();
    const files = attachmentDrafts()[id] ?? [];
    if (!id || (!text.trim() && !files.length) || pickingAttachments() || selected()?.archived || !isActive(selected()?.status ?? "")) return;
    batch(() => {
      queued.update((current) => ({ ...current, [id]: [...(current[id] ?? []), { id: commandId("queued"), text, attachments: files, status: "queued" }] }));
      saveDraft(id, EMPTY);
      saveAttachments(id, []);
    });
  };
  const editQueued = (message: { id: string; text: string; attachments?: Attachment[] }) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === message.id));
    if (!owner) return;
    const [id] = owner;
    const current = drafts()[id] ?? EMPTY;
    const next = current && current !== message.text ? current + "\n\n" + message.text : current || message.text;
    try {
      const files = mergeAttachments(attachmentDrafts()[id] ?? [], message.attachments ?? []);
      batch(() => { saveDraft(id, next); saveAttachments(id, files); queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).filter((item) => item.id !== message.id) })); });
    } catch (reason) { showError(reason); }
  };
  const removeQueued = (messageId: string) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === messageId));
    if (!owner) return;
    const [id] = owner;
    queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).filter((item) => item.id !== messageId) }));
  };
  const retryQueued = (messageId: string) => {
    const owner = Object.entries(queued()).find(([, messages]) => messages.some((item) => item.id === messageId));
    if (!owner) return;
    const [id] = owner;
    queued.update((messages) => ({ ...messages, [id]: (messages[id] ?? []).map((item) => item.id === messageId && item.status === "failed" ? { ...item, status: "queued", error: EMPTY } : item) }));
  };
  const resumeQueued = () => {
    const id = selectedSession();
    if (!id || selected()?.archived) return;
    pausedQueues.update((current) => ({ ...current, [id]: false }));
  };
  const cancelActiveTurn = async () => {
    const current = page();
    if (!current?.activeTurnId || current.sessionId !== selectedSession()) return;
    pausedQueues.update((queues) => ({ ...queues, [current.sessionId]: true }));
    await cancelTurn(current.sessionId, current.activeTurnId);
    await refresh();
  };
  const runQueued = async (id: string, item: QueuedMessage) => {
    if (queueTask || disposed()) return;
    const session = state().sessions.find((entry) => entry.id === id);
    if (!id || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || !session || session.archived || isActive(session.status) || pausedQueues()[id] || item.status !== "queued") return;
    queueTask = true;
    const command = item.commandId ?? commandId("queue");
    queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === item.id ? { ...entry, commandId: command, status: "sending", error: EMPTY } : entry) }));
    busy.set(true);
    error.set(EMPTY);
    try {
      const currentSession = state().sessions.find((entry) => entry.id === id);
      if (!currentSession || currentSession.archived || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || isActive(currentSession.status)) throw new Error(message("workspace.error.stateChanged"));
      await startTurn(id, command, item.text, item.attachments ?? []);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry.id !== item.id) }));
      if (selectedSession() === id) { markScrollLatest(); invalidateMessages(); }
      await refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === item.id ? { ...entry, commandId: command, status: "failed", error: message } : entry) }));
      if (selectedSession() === id) showError(reason);
    } finally { queueTask = false; if (!disposed()) busy.set(false); }
  };
  const waitForTurnToStop = async (id: string) => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await refresh();
      const current = page();
      if (current?.sessionId === id && !current.activeTurnId && !isActive(state().sessions.find((entry) => entry.id === id)?.status ?? EMPTY)) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(message("workspace.error.stillStopping"));
  };
  const sendQueuedNow = async (messageId: string) => {
    if (queueTask || disposed()) return;
    const id = selectedSession();
    const item = queued()[id]?.find((entry) => entry.id === messageId);
    const session = state().sessions.find((entry) => entry.id === id);
    if (!id || !item || item.status === "sending" || !session || session.archived) return;
    queueTask = true;
    busy.set(true);
    error.set(EMPTY);
    const command = item.commandId ?? commandId("queue");
    queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === messageId ? { ...entry, commandId: command, status: "sending", error: EMPTY } : entry) }));
    try {
      const activeTurnId = page()?.sessionId === id ? page()?.activeTurnId : null;
      if (activeTurnId) {
        const cancelled = await cancelTurn(id, activeTurnId);
        if (!cancelled) throw new Error(message("workspace.error.stopFailed"));
        await waitForTurnToStop(id);
      } else await refresh();
      const currentSession = state().sessions.find((entry) => entry.id === id);
      if (!currentSession || currentSession.archived || selectedSession() !== id || page()?.sessionId !== id || page()?.activeTurnId || isActive(currentSession.status)) throw new Error(message("workspace.error.stillProcessing"));
      await startTurn(id, command, item.text, item.attachments ?? []);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry.id !== messageId) }));
      if (selectedSession() === id) { markScrollLatest(); invalidateMessages(); }
      await refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      queued.update((current) => ({ ...current, [id]: (current[id] ?? []).map((entry) => entry.id === messageId ? { ...entry, commandId: command, status: "failed", error: message } : entry) }));
      if (selectedSession() === id) showError(reason);
    } finally { queueTask = false; if (!disposed()) busy.set(false); }
  };
  effect(() => {
    const id = selectedSession();
    const currentPage = page();
    const item = queued()[id]?.[0];
    if (!id || currentPage?.sessionId !== id || currentPage.activeTurnId || !item || item.status !== "queued" || selected()?.archived || pausedQueues()[id] || busy()) return;
    queueMicrotask(() => { void runQueued(id, item); });
  });

  return { draft, drafts, attachmentDrafts, attachments, pickingAttachments, queued, pausedQueues, saveDraft, saveAttachments, restoreDraft, saveSelectedDraft, clearPendingHome, transferHomeDraft, removeSessions, resetSelectedDraft, send, addAttachments, addImageAttachments, addDrawingAttachment, pasteAttachmentFiles, removeAttachment, queueMessage, editQueued, removeQueued, retryQueued, resumeQueued, cancelActiveTurn, sendQueuedNow, selectedQueue: () => queued()[selectedSession()] ?? [], selectedQueuePaused: () => pausedQueues()[selectedSession()] ?? false };
}
