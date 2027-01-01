import { batch, cleanup, computed, effect, linkedSignal, List, signal, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";
import { FOCUS, QUIET_BUTTON } from "../design/controls";
import { Icon } from "../design/icons";
import { t } from "../i18n";
import { createWorkspaceComposer } from "../workspace/composer";
import {
  answerApproval, configureSession, messages, watch,
  type AgentCatalog, type Project, type Session,
} from "../workbench";
import { ApprovalPanel } from "./approval-panel";
import { ConversationComposer, type ConversationComposerProps } from "./conversation-composer";
import { createConversationRows, displayedSessionError } from "./conversation-rows";
import { ConversationMessageRow } from "./message-row";
import { fillLatestGap, latestWindow, olderWindow, refreshCachedActivity, type MessageWindow } from "./message-window";

interface SideConversationProps {
  session: Session;
  project?: Project;
  catalog: AgentCatalog;
  onOpenFiles(projectId: string): void;
  onOpenGit(projectId: string): void;
  onInspectAgent?(id: string): void;
  readonlyPermission?: boolean;
  readOnly?: boolean;
  onEscape?(): void;
}

type SideDraft = Pick<ReturnType<typeof createWorkspaceComposer>, "drafts" | "attachmentDrafts" | "queued" | "pausedQueues"> & {
  submitting?: () => boolean;
};
const savedDrafts = new Map<string, SideDraft>();

function createSideHistory(id: string) {
  const page = signal<MessageWindow | null>(null);
  const loadError = signal("");
  const olderLoading = signal(false);
  let runtimeId: string | undefined;
  let version = 0;
  let disposed = false;
  let refreshTask: Promise<void> | undefined;
  let refreshAgain = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const invalidate = () => { version++; olderLoading.set(false); };
  const load = async (before?: number) => {
    const token = version;
    const read = async (cursor?: number) => {
      if (disposed || token !== version) throw new Error(t("workspace.error.historyChanged"));
      const next = await messages(id, cursor);
      if (disposed || token !== version || next.sessionId !== id || next.runtimeId !== runtimeId) {
        throw new Error(t("workspace.error.historyChanged"));
      }
      return next;
    };
    try {
      let next = await read(before);
      const current = page();
      if (before == null) {
        next = await fillLatestGap(next, current, read);
        next = await refreshCachedActivity(next, current, read);
      }
      if (disposed || token !== version) return;
      const visible = page();
      if (before == null) page.set(latestWindow(next, visible));
      else if (visible?.nextBefore === before) page.set(olderWindow(visible, next));
      loadError.set("");
    } catch (reason) {
      if (!disposed && token === version) loadError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed && token === version && before != null) olderLoading.set(false);
    }
  };
  const refresh = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error(t("conversation.collaboration.sessionChanged")));
    if (timer != null) { clearTimeout(timer); timer = undefined; }
    if (refreshTask) { refreshAgain = true; return refreshTask; }
    refreshTask = (async () => {
      do {
        refreshAgain = false;
        await load();
      } while (refreshAgain && !disposed);
      refreshTask = undefined;
    })();
    return refreshTask;
  };
  const loadOlder = () => {
    const before = page()?.nextBefore;
    if (disposed || before == null || olderLoading()) return;
    olderLoading.set(true);
    void load(before);
  };
  const stop = watch((stamp) => {
    if (stamp.runtimeId !== runtimeId) {
      runtimeId = stamp.runtimeId;
      version++;
      queueMicrotask(() => {
        if (disposed) return;
        page.set(null);
        olderLoading.set(false);
        void refresh();
      });
    } else if (timer == null) {
      timer = setTimeout(() => { timer = undefined; if (!disposed) void refresh(); }, 120);
    }
  }, { sessionId: id });
  cleanup(() => { disposed = true; stop(); clearTimeout(timer); });
  return { page, loadError, refresh, invalidate, loadOlder, olderLoading };
}

export function SideConversation(props: SideConversationProps) {
  return (
    <Each of={props.session?.id ? [props.session] : []} key={(session) => session.id}>
      {(session) => <SideSession session={session()} owner={props} />}
    </Each>
  );
}

function SideSession(props: { session: Session; owner: SideConversationProps }) {
  const id = props.session.id;
  const history = createSideHistory(id);
  const { page, refresh } = history;
  const session = linkedSignal(() => props.session);
  const active = () => !!page()?.activeTurnId;
  const selected = computed(() => ({ ...session(), status: active() ? "running" : "idle" }));
  const busy = signal(false);
  const configuring = signal(false);
  const error = signal("");
  const list = signal<ListRef>();
  const following = signal(true);
  let disposed = false;
  let submitting = false;
  let scrollPending = true;
  const showError = (reason: unknown) => {
    if (!disposed) error.set(reason instanceof Error ? reason.message : String(reason));
  };
  const scrollLatest = () => {
    following.set(true);
    list()?.scrollToEnd({ animated: false });
  };
  const composer = createWorkspaceComposer({
    state: () => ({
      runtimeId: page()?.runtimeId ?? "", sequence: page()?.sequence ?? 0, workspaceSequence: 0, revision: 0,
      projects: props.owner.project ? [props.owner.project] : [], sessions: [selected()], collaboration: [],
    }),
    selectedSession: () => disposed ? "" : id, selected, page, busy, configurationBusy: configuring,
    error, disposed: () => disposed, refresh, showError, message: t,
    materializeHomeSession: async () => session(),
    invalidateMessages: history.invalidate,
    markScrollLatest: () => { scrollPending = true; },
  });

  const saved = savedDrafts.get(id);
  const restored = signal(!saved);
  if (saved) {
    effect(() => {
      if (restored() || saved.submitting?.() || saved.queued()[id]?.some((item) => item.status === "sending")) return;
      queueMicrotask(() => {
        if (disposed || restored()) return;
        savedDrafts.delete(id);
        batch(() => {
          composer.saveDraft(id, saved.drafts()[id] ?? "");
          composer.saveAttachments(id, saved.attachmentDrafts()[id] ?? []);
          composer.queued.set(saved.queued());
          composer.pausedQueues.set(saved.pausedQueues());
          restored.set(true);
        });
      });
    });
  }
  cleanup(() => {
    disposed = true;
    if (!restored()) return;
    const { drafts, attachmentDrafts, queued, pausedQueues } = composer;
    if (drafts()[id] || attachmentDrafts()[id]?.length || queued()[id]?.length) {
      savedDrafts.set(id, { drafts, attachmentDrafts, queued, pausedQueues, submitting: submitting ? busy : undefined });
    }
  });

  const act = async (action: () => Promise<unknown>) => {
    if (disposed || props.owner.readOnly || !restored() || !page() || busy() || configuring() || session().archived) return;
    submitting = action === composer.send;
    busy.set(true);
    error.set("");
    try {
      await action();
      if (!disposed && action !== composer.cancelActiveTurn) await refresh();
    } catch (reason) { showError(reason); }
    finally { submitting = false; busy.set(false); }
  };
  const configure: ConversationComposerProps["onConfigure"] = async (backend, model, permission, effort, mode) => {
    if (disposed || props.owner.readOnly || busy() || configuring() || session().archived || active()) return false;
    configuring.set(true);
    error.set("");
    try {
      const permissionMode = props.owner.readonlyPermission ? props.session.permissionMode : permission;
      const next = await configureSession(id, backend, model, permissionMode, effort, mode);
      if (disposed || next.id !== id || next.updatedAt < props.session.updatedAt) return false;
      session.set(next);
      return true;
    } catch (reason) { showError(reason); return false; }
    finally { if (!disposed) configuring.set(false); }
  };
  const buildRows = createConversationRows();
  const rows = computed(() => buildRows(page()?.items ?? [], page()?.activeTurnId, page()?.collaborationState, id));
  const composerError = () => {
    const current = page();
    return error() || history.loadError() || (current?.error && !displayedSessionError(current, rows()) ? current.error : "");
  };
  effect(() => {
    if (!page()?.items.length || !scrollPending) return;
    scrollPending = false;
    setTimeout(() => { if (!disposed) scrollLatest(); }, 0);
  });

  return (
    <View testID="side-conversation" class="min-h-0 min-w-0 flex-1">
      {props.owner.readOnly && <Text testID="side-session-readonly" class="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">{t("projectBoard.task.readOnly")}</Text>}
      <View class="relative min-h-0 min-w-0 flex-1">
        <List testID="side-session-messages" class="min-h-0 min-w-0 flex-1" contentClass="gap-5 py-4"
          each={rows()} keyExtractor={(row) => row.key} ref={list.set} initialScrollAtEnd
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
          loadMoreAtStartThreshold={0.25} onLoadMoreAtStart={history.loadOlder}
          onScroll={({ offset, contentSize, size }) => following.set(contentSize.height - size.height - offset.y <= 48)}
          header={() => <View class="items-center">
            {page()?.nextBefore != null && <Button testID="side-session-older" class={QUIET_BUTTON} disabled={history.olderLoading()}
              onPress={history.loadOlder}>{history.olderLoading() ? t("conversation.olderLoading") : t("conversation.loadOlder")}</Button>}
          </View>}
          empty={() => <View class="items-center px-4 py-8">
            {!history.loadError() && <Text class="text-center text-sm text-muted-foreground">
              {page() ? t("workspace.header.emptyPromptNoProject") : t("conversation.olderLoading")}
            </Text>}
          </View>}>
          {(row) => <ConversationMessageRow embedded row={row()} sessionId={id} projectId={props.owner.project?.id ?? session().projectId}
            projectPath={props.owner.project?.path} collaboration={page()?.collaborationState} onInspectAgent={props.owner.onInspectAgent} />}
        </List>
        {!following() && !!rows().length && <Button testID="side-session-latest" accessibilityLabel={t("conversation.scrollLatest")}
          class={`h-8 w-8 absolute bottom-3 left-1/2 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-popover shadow-sm hover:bg-hover ${FOCUS}`}
          onPress={scrollLatest}><Icon name="arrowDown" size={15} /></Button>}
      </View>
      {!!history.loadError() && <Button class={QUIET_BUTTON} onPress={() => { void refresh(); }}>{t("conversation.model.retry")}</Button>}
      {!!page()?.approvals.length && <ApprovalPanel backend={session().backend} approvals={page()!.approvals}
        disabled={busy() || session().archived || !!props.owner.readOnly} onAnswer={(request, answer) => {
          const pending = page()?.approvals.some((entry) => entry.id === request.id && entry.sessionId === request.sessionId && entry.turnId === request.turnId);
          if (pending) void act(() => answerApproval(request.sessionId, request.id, request.turnId, answer));
        }} />}
      {!props.owner.readOnly && <ConversationComposer compact onEscape={props.owner.onEscape} readonlyPermission={props.owner.readonlyPermission}
        session={session()} project={props.owner.project} page={page()} catalog={props.owner.catalog}
        value={composer.draft()} attachments={composer.attachments()} pickingAttachments={composer.pickingAttachments()}
        sending={busy() || !restored()} active={active()} configuring={configuring() || !page()} error={composerError()}
        queued={composer.selectedQueue()} queuePaused={composer.selectedQueuePaused()}
        onOpenFiles={props.owner.onOpenFiles} onOpenGit={props.owner.onOpenGit}
        onChange={(value) => composer.saveDraft(id, value)} onAttach={composer.addAttachments} onAttachImages={composer.addImageAttachments}
        onAddDrawing={composer.addDrawingAttachment} onPasteAttachments={composer.pasteAttachmentFiles} onRemoveAttachment={composer.removeAttachment}
        onSend={() => { void act(composer.send); }} onCancel={() => { void act(composer.cancelActiveTurn); }}
        onQueue={composer.queueMessage} onEditQueued={composer.editQueued} onRemoveQueued={composer.removeQueued}
        onRetryQueued={composer.retryQueued} onSendQueuedNow={composer.sendQueuedNow} onResumeQueued={composer.resumeQueued}
        onConfigure={configure} />}
    </View>
  );
}
