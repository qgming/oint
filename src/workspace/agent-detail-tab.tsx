import { batch, cleanup, computed, effect, linkedSignal, List, Scroll, signal, Text, View, type ListRef, type PasteEvent, type ScrollEvent } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import { createWatchedHistory } from "../conversation/watched-history";
import { createCollaborationView } from "../collaboration/controller";
import { collaborationCopy, collaborationStatus } from "../collaboration/copy";
import { StatusDot } from "../collaboration/controls";
import { NativeTranscript } from "../collaboration/native/transcript";
import { activeDelegation, descendantNativeAgents, reconcileCollaborationState, type CollaborationLanguage, type Delegation } from "../collaboration/types";
import { ApprovalPanel } from "../conversation/approval-panel";
import { MAX_TOTAL_ATTACHMENT_BYTES, pasteAttachments, pickAttachments, pickImageAttachments } from "../conversation/attachments";
import { ConversationComposer } from "../conversation/conversation-composer";
import { createConversationRows, displayedSessionError, type ConversationRow } from "../conversation/conversation-rows";
import { ConversationMessageRow } from "../conversation/message-row";
import { FOCUS, QUIET_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon } from "../design/icons";
import { chevronStyle, COLLAPSIBLE_SPRING, scrollerButtonStyle } from "../design/motion";
import { t } from "../i18n";
import { agentDetailMessages } from "../inspector/agents-surface";
import { createKeyedListSource } from "../list-source";
import { reuseRows } from "../records";
import {
  answerApproval,
  cancelTurn,
  configureSession,
  startTurn,
  type AgentCatalog,
  type Approval,
  type ApprovalAnswer,
  type Attachment,
  type Message,
  type Project,
  type Session,
} from "../workbench";

const EMPTY_MESSAGES: Message[] = [];
const EMPTY_ATTACHMENTS: Attachment[] = [];

type QueuedMessage = {
  id: string;
  text: string;
  attachments?: Attachment[];
  status: "queued" | "sending" | "failed";
  error?: string;
  commandId?: string;
};

const makeCommandId = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

function mergeAttachments(existing: Attachment[], incoming: Attachment[]): Attachment[] {
  if (!incoming.length) return existing;
  const merged = new Map(existing.map((item) => [item.hash, item]));
  for (const item of incoming) merged.set(item.hash, item);
  const next = Array.from(merged.values());
  const totalBytes = next.reduce((total, item) => total + item.size, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(t("conversation.attachment.total"));
  return next;
}

export function ManagedAgentDetailTab(props: {
  parentSession?: Session | null;
  agentId: string;
  agentName: string;
  backend: string;
  sessions?: readonly Session[];
  catalog: AgentCatalog;
  projects?: readonly Project[];
  language?: CollaborationLanguage;
  expandedTasksByAgent?: Map<string, Set<string>>;
  attachmentDrafts: Record<string, Attachment[]>;
  onAttachmentsChange(id: string, files: Attachment[]): void;
  onAddDrawing(sessionId: string, file: File): Promise<boolean>;
  onOpenFiles(projectId: string): void;
  onOpenGit(projectId: string): void;
  onInspectAgent(id: string): void;
  onRefresh?(): void;
}) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.parentSession);
  const expanded = linkedSignal<Set<string>>(() => new Set(props.expandedTasksByAgent?.get(props.agentId)));
  const timeline = createWatchedHistory(() => props.agentId, { loadAllOnOpen: true });
  const messageList = signal<ListRef | undefined>(undefined);
  const followingLatest = linkedSignal(() => { props.agentId; return true; });
  const drafts = signal<Record<string, string>>({});
  const attachmentDrafts = () => props.attachmentDrafts;
  const queuedByAgent = signal<Record<string, QueuedMessage[]>>({});
  const pausedQueues = signal<Record<string, boolean>>({});
  const pickingAttachments = signal(false);
  const sending = signal(false);
  const configuring = signal(false);
  const actionError = linkedSignal(() => { props.agentId; return ""; });

  let disposed = false;
  let queueTask = false;
  let resetScrollFor = "";
  let initialScrollPending = false;
  let dragging = false;
  let momentum = false;
  let scrollIntentUntil = 0;
  let lastScroll: ScrollEvent | null = null;
  let errorClearTimer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    disposed = true;
    if (errorClearTimer) clearTimeout(errorClearTimer);
  });

  const showError = (reason: unknown) => {
    if (disposed) return;
    if (errorClearTimer) clearTimeout(errorClearTimer);
    actionError.set(reason instanceof Error ? reason.message : String(reason));
    errorClearTimer = setTimeout(() => { if (!disposed) actionError.set(""); }, 6000);
  };

  const resetScrollTrackers = () => {
    dragging = false;
    momentum = false;
    scrollIntentUntil = 0;
    lastScroll = null;
  };

  effect(() => {
    const id = props.agentId;
    if (id === resetScrollFor) return;
    resetScrollFor = id;
    initialScrollPending = !!id;
    resetScrollTrackers();
  });

  effect(() => {
    const id = props.agentId;
    const page = timeline.page();
    if (!id || id !== resetScrollFor || !initialScrollPending || timeline.loading() || !page?.items.length || page.nextBefore != null) return;
    initialScrollPending = false;
    setTimeout(() => {
      if (!disposed && props.agentId === id && resetScrollFor === id) messageList()?.scrollToEnd({ animated: false });
    }, 0);
  });

  const tasks = computed(() =>
    view.state()?.tasks.filter((item) => item.childSessionId === props.agentId).sort((a, b) => b.createdAt - a.createdAt) ?? []
  );
  const taskStatus = (task: Delegation) =>
    task.status === "completed" ? "completed" : ["failed", "error", "errored"].includes(task.status) ? "failed" : activeDelegation(task.status) ? "running" : task.status;
  const toggleTask = (id: string) => expanded.update((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    props.expandedTasksByAgent?.set(props.agentId, new Set(next));
    return next;
  });

  const collaborationState = computed(() => timeline.page()?.collaborationState);
  const collaboration = computed(() => collaborationState() ?? view.state());
  const detailCollaboration = computed((previous: ReturnType<typeof collaboration> | null | undefined) => {
    const state = collaboration();
    if (!state) return null;
    const next = { ...state, mailbox: state.mailbox.filter((letter) => letter.to !== props.agentId || letter.kind === "receipt") };
    return reconcileCollaborationState(previous ?? null, next);
  });
  const messageItems = computed((previous: Message[] | undefined) => reuseRows(
    previous ?? EMPTY_MESSAGES,
    agentDetailMessages(timeline.page()?.items ?? EMPTY_MESSAGES, props.agentId, collaboration(), !!timeline.page() && timeline.page()?.nextBefore == null),
    (message) => message.id,
  ));
  const activeTurnId = computed(() => timeline.page()?.activeTurnId ?? "");
  const approvals = computed(() => timeline.page()?.approvals ?? []);
  const buildRows = createConversationRows();
  const conversation = computed(() => buildRows(messageItems(), activeTurnId() || null, detailCollaboration(), props.agentId));
  const composerError = () => {
    const page = timeline.page();
    const current = page?.sessionId === props.agentId ? page : null;
    const displayedError = current?.error ? displayedSessionError(current, conversation()) : "";
    return actionError() || timeline.loadError() || (displayedError ? "" : current?.error ?? "");
  };
  const snapshotRows = createKeyedListSource<ConversationRow>((row) => row.key);
  const conversationList = computed(() => snapshotRows(conversation()));
  const showLatestButton = computed(() => conversation().length > 0 && !followingLatest());

  const agentSession = computed<Session>(() => {
    const real = props.sessions?.find((item) => item.id === props.agentId);
    if (real) return real;
    const collabAgent = collaboration()?.agents.find((item) => item.id === props.agentId);
    const parent = props.parentSession;
    return {
      id: props.agentId,
      projectId: parent?.projectId ?? "",
      title: collabAgent?.name || props.agentName || props.agentId,
      backend: collabAgent?.backend || props.backend || props.catalog.defaultBackend,
      model: collabAgent?.model || "",
      permissionMode: parent?.permissionMode || props.catalog.defaultPermissionMode,
      reasoningEffort: parent?.reasoningEffort || "",
      sessionMode: parent?.sessionMode || "default",
      executionMode: parent?.executionMode || "native",
      status: collabAgent?.status || (activeTurnId() ? "running" : "idle"),
      createdAt: parent?.createdAt ?? 0,
      updatedAt: parent?.updatedAt ?? 0,
      archived: parent?.archived ?? false,
    };
  });
  const project = computed(() => props.projects?.find((item) => item.id === (agentSession().projectId || props.parentSession?.projectId)));

  const draft = computed(() => drafts()[props.agentId] ?? "");
  const attachments = computed(() => attachmentDrafts()[props.agentId] ?? EMPTY_ATTACHMENTS);
  const queued = computed(() => queuedByAgent()[props.agentId] ?? []);
  const queuePaused = computed(() => !!pausedQueues()[props.agentId]);

  const setDraft = (id: string, value: string) => {
    drafts.update((current) => ({ ...current, [id]: value }));
  };
  const setAttachments = (id: string, files: Attachment[]) => {
    props.onAttachmentsChange(id, files);
  };

  const addAttachmentsWith = async (pick: (existing: Attachment[]) => Promise<Attachment[]>) => {
    const id = props.agentId;
    if (!id || disposed || pickingAttachments() || agentSession().archived || sending() || configuring()) return false;
    pickingAttachments.set(true);
    actionError.set("");
    try {
      const next = await pick(attachmentDrafts()[id] ?? EMPTY_ATTACHMENTS);
      if (disposed || props.sessions?.some((session) => session.id === id && session.archived)) return false;
      setAttachments(id, mergeAttachments(attachmentDrafts()[id] ?? EMPTY_ATTACHMENTS, next));
      return true;
    } catch (reason) {
      showError(reason);
      return false;
    } finally {
      if (!disposed) pickingAttachments.set(false);
    }
  };
  const addAttachments = () => addAttachmentsWith(pickAttachments);
  const addImageAttachments = () => addAttachmentsWith(pickImageAttachments);

  const pasteAttachmentFiles = (paste: PasteEvent, pasteMaxSize: number) => {
    const id = props.agentId;
    if (!id || pickingAttachments() || agentSession().archived) return;
    pickingAttachments.set(true);
    actionError.set("");
    void pasteAttachments(attachmentDrafts()[id] ?? EMPTY_ATTACHMENTS, paste, pasteMaxSize)
      .then((next) => { if (!disposed) setAttachments(id, next); })
      .catch(showError)
      .finally(() => { if (!disposed) pickingAttachments.set(false); });
  };

  const removeAttachment = (attachmentId: string) => {
    const id = props.agentId;
    if (!id) return;
    setAttachments(id, (attachmentDrafts()[id] ?? EMPTY_ATTACHMENTS).filter((item) => item.id !== attachmentId));
  };

  const send = () => {
    const id = props.agentId;
    const content = draft();
    const files = attachments();
    if (!id || sending() || pickingAttachments() || agentSession().archived || (!content.trim() && !files.length) || !!activeTurnId()) return;
    sending.set(true);
    actionError.set("");
    const cmdId = makeCommandId("agent-ui");
    void startTurn(id, cmdId, content, files)
      .then(async () => {
        if (disposed) return;
        batch(() => {
          if ((drafts()[id] ?? "") === content) setDraft(id, "");
          setAttachments(id, []);
          followingLatest.set(true);
        });
        await timeline.refresh();
        props.onRefresh?.();
        setTimeout(() => {
          if (!disposed && props.agentId === id) messageList()?.scrollToEnd({ animated: false });
        }, 0);
      })
      .catch(showError)
      .finally(() => { if (!disposed) sending.set(false); });
  };

  const queueMessage = () => {
    const id = props.agentId;
    const content = draft();
    const files = attachments();
    if (!id || (!content.trim() && !files.length) || pickingAttachments() || agentSession().archived || !activeTurnId()) return;
    batch(() => {
      queuedByAgent.update((current) => ({
        ...current,
        [id]: [...(current[id] ?? []), { id: makeCommandId("agent-queued"), text: content, attachments: files, status: "queued" }],
      }));
      setDraft(id, "");
      setAttachments(id, []);
    });
  };

  const editQueued = (message: { id: string; text: string; attachments?: Attachment[] }) => {
    const id = props.agentId;
    const currentText = drafts()[id] ?? "";
    const nextText = currentText && currentText !== message.text ? `${currentText}\n\n${message.text}` : currentText || message.text;
    try {
      const nextFiles = mergeAttachments(attachmentDrafts()[id] ?? EMPTY_ATTACHMENTS, message.attachments ?? EMPTY_ATTACHMENTS);
      batch(() => {
        setDraft(id, nextText);
        setAttachments(id, nextFiles);
        queuedByAgent.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((item) => item.id !== message.id) }));
      });
    } catch (reason) {
      showError(reason);
    }
  };

  const removeQueued = (messageId: string) => {
    const id = props.agentId;
    queuedByAgent.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((item) => item.id !== messageId) }));
  };

  const retryQueued = (messageId: string) => {
    const id = props.agentId;
    queuedByAgent.update((current) => ({
      ...current,
      [id]: (current[id] ?? []).map((item) => item.id === messageId && item.status === "failed" ? { ...item, status: "queued", error: "" } : item),
    }));
  };

  const resumeQueued = () => {
    const id = props.agentId;
    if (!id || agentSession().archived) return;
    pausedQueues.update((current) => ({ ...current, [id]: false }));
  };

  const cancelActive = () => {
    const id = props.agentId;
    const turnId = activeTurnId();
    if (!id || !turnId || sending()) return;
    sending.set(true);
    actionError.set("");
    pausedQueues.update((current) => ({ ...current, [id]: true }));
    void cancelTurn(id, turnId)
      .then(async () => {
        await timeline.refresh();
        props.onRefresh?.();
      })
      .catch(showError)
      .finally(() => { if (!disposed) sending.set(false); });
  };

  const sendQueuedNow = (messageId: string) => {
    const id = props.agentId;
    const list = queuedByAgent()[id] ?? [];
    const target = list.find((item) => item.id === messageId && item.status === "queued");
    if (!id || !target || sending() || agentSession().archived) return;
    batch(() => {
      queuedByAgent.update((current) => ({
        ...current,
        [id]: [target, ...(current[id] ?? []).filter((item) => item.id !== messageId)],
      }));
      pausedQueues.update((current) => ({ ...current, [id]: false }));
    });
    const turnId = activeTurnId();
    if (turnId) {
      sending.set(true);
      void cancelTurn(id, turnId)
        .then(async () => {
          await timeline.refresh();
          props.onRefresh?.();
        })
        .catch(showError)
        .finally(() => { if (!disposed) sending.set(false); });
    }
  };

  effect(() => {
    const id = props.agentId;
    const turn = activeTurnId();
    const paused = !!pausedQueues()[id];
    const nextItem = (queuedByAgent()[id] ?? []).find((item) => item.status === "queued");
    if (!id || turn || paused || sending() || queueTask || disposed || agentSession().archived || !nextItem) return;
    queueTask = true;
    const cmdId = nextItem.commandId ?? makeCommandId("agent-queue");
    queueMicrotask(() => {
      if (disposed) { queueTask = false; return; }
      batch(() => {
        queuedByAgent.update((current) => ({
          ...current,
          [id]: (current[id] ?? []).map((entry) => entry.id === nextItem.id ? { ...entry, commandId: cmdId, status: "sending", error: "" } : entry),
        }));
        sending.set(true);
      });
      void startTurn(id, cmdId, nextItem.text, nextItem.attachments ?? EMPTY_ATTACHMENTS)
        .then(async () => {
          if (disposed) return;
          queuedByAgent.update((current) => ({ ...current, [id]: (current[id] ?? []).filter((entry) => entry.id !== nextItem.id) }));
          followingLatest.set(true);
          await timeline.refresh();
          props.onRefresh?.();
        })
        .catch((reason) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          queuedByAgent.update((current) => ({
            ...current,
            [id]: (current[id] ?? []).map((entry) => entry.id === nextItem.id ? { ...entry, commandId: cmdId, status: "failed", error: message } : entry),
          }));
          showError(reason);
        })
        .finally(() => {
          queueTask = false;
          if (!disposed) sending.set(false);
        });
    });
  });

  const configureAgentSession = async (
    backend: string,
    model: string,
    permissionMode: string,
    reasoningEffort = "",
    sessionMode?: string,
  ): Promise<boolean> => {
    const id = props.agentId;
    if (!id || sending() || configuring() || agentSession().archived) return false;
    configuring.set(true);
    actionError.set("");
    try {
      await configureSession(id, backend, model, permissionMode, reasoningEffort, sessionMode);
      props.onRefresh?.();
      return true;
    } catch (reason) {
      showError(reason);
      return false;
    } finally {
      if (!disposed) configuring.set(false);
    }
  };

  const answerAgentApproval = (request: Approval, answer: ApprovalAnswer) => {
    const pending = approvals().some((item) =>
      item.id === request.id && item.sessionId === request.sessionId && item.turnId === request.turnId);
    if (!pending || sending()) return;
    sending.set(true);
    actionError.set("");
    void answerApproval(request.sessionId, request.id, request.turnId, answer)
      .then(async () => {
        await timeline.refresh();
        props.onRefresh?.();
      })
      .catch(showError)
      .finally(() => { if (!disposed) sending.set(false); });
  };

  return (
    <View testID="agent-detail-tab" class="min-h-0 min-w-0 flex-1 flex-col bg-background">
      <If when={tasks().length > 0}>
        <Scroll class="max-h-48 shrink-0 border-b border-border/60">
          <View class="mx-auto w-full max-w-3xl gap-1 px-8 py-2">
            <Each of={tasks()} key={(entry) => entry.taskId}>{(entry) => (
              <Collapsible
                open={expanded().has(entry().taskId)}
                reveal
                revealSpring={COLLAPSIBLE_SPRING}
                class="w-full"
                content={<View class="gap-2 py-2"><Text class="text-xs leading-5">{entry().task}</Text><TextView testID={`agent-result-${entry().taskId}`} markdown={entry().result || text().resultEmpty} selectable class="text-xs leading-5 text-muted-foreground" /></View>}
              >
                <Button testID={`agent-task-${entry().taskId}`} class="min-w-0 flex-row items-center gap-1.5 py-1 text-left text-muted-foreground hover:text-foreground" tooltip={<Hint text={collaborationStatus(entry().status, text())} />} expanded={expanded().has(entry().taskId)} onPress={() => toggleTask(entry().taskId)}>
                  <View class="h-3.5 w-3.5 shrink-0 items-center justify-center" style={chevronStyle(expanded().has(entry().taskId))}><Icon name="chevronRight" size={12} /></View>
                  <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{entry().task}</Text>
                  <StatusDot status={taskStatus(entry())} size={7} />
                </Button>
              </Collapsible>
            )}</Each>
          </View>
        </Scroll>
      </If>

      <View class="relative min-h-0 min-w-0 flex-1">
        <List
          testID="agent-messages"
          class="min-h-0 min-w-0 flex-1"
          contentClass="gap-6 pt-6 pb-8"
          each={conversationList()}
          keyExtractor={(row) => row.key}
          ref={(value) => messageList.set(value)}
          initialScrollAtEnd
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
          loadMoreAtStartThreshold={0.25}
          onLoadMoreAtStart={() => { if (timeline.page()?.nextBefore != null && !timeline.loading()) void timeline.loadOlder(); }}
          onScrollDragStart={() => { dragging = true; }}
          onScrollDragEnd={() => { dragging = false; }}
          onMomentumStart={() => { momentum = true; }}
          onMomentumEnd={() => { momentum = false; }}
          onWheel={({ delta, modifiers }) => { if (delta.y && !modifiers.control && !modifiers.shift) scrollIntentUntil = Date.now() + 500; }}
          onKeyDown={({ key, defaultPrevented, isComposing }) => {
            if (!defaultPrevented && !isComposing && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(key)) scrollIntentUntil = Date.now() + 500;
          }}
          onScrollEnd={() => { dragging = false; momentum = false; scrollIntentUntil = 0; }}
          onScroll={(event) => {
            const { offset, contentSize, size } = event;
            const previous = lastScroll;
            lastScroll = event;
            const offsetChanged = !previous || Math.abs(offset.y - previous.offset.y) > 0.5;
            const stableLayout = previous && Math.abs(contentSize.height - previous.contentSize.height) <= 0.5
              && Math.abs(contentSize.width - previous.contentSize.width) <= 0.5
              && Math.abs(size.height - previous.size.height) <= 0.5 && Math.abs(size.width - previous.size.width) <= 0.5;
            if (offsetChanged && (dragging || momentum || Date.now() <= scrollIntentUntil || stableLayout)) {
              followingLatest.set(contentSize.height - size.height - offset.y <= 48);
            }
          }}
          header={() => (
            <View class="mx-auto w-full max-w-3xl items-center px-8">
              {timeline.page()?.nextBefore != null && (
                <Button testID="agent-older-messages" class={`${QUIET_BUTTON} my-2 text-muted-foreground`} disabled={timeline.loading()} onPress={() => { followingLatest.set(false); void timeline.loadOlder(); }}>
                  {text().older}
                </Button>
              )}
            </View>
          )}
          empty={() => (
            <View class="mx-auto w-full max-w-3xl items-center px-8 py-8">
              <Text class="text-xs text-muted-foreground">{timeline.loading() ? text().loading : text().noHistory}</Text>
            </View>
          )}
        >
          {(row) => (
            <ConversationMessageRow
              row={row().value()}
              sessionId={props.agentId}
              projectId={agentSession().projectId || props.parentSession?.projectId}
              projectPath={project()?.path}
              collaboration={collaboration()}
              onInspectAgent={props.onInspectAgent}
            />
          )}
        </List>

        <View
          class="absolute bottom-4 left-1/2 z-10 -translate-x-1/2"
          style={scrollerButtonStyle(showLatestButton())}
          accessibilityElementsHidden={!showLatestButton()}
          importantForAccessibility={showLatestButton() ? "auto" : "no-hide-descendants"}
        >
          <Button
            testID={showLatestButton() ? "agent-latest-messages" : undefined}
            class={`h-8 w-8 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted ${FOCUS}`}
            accessibilityLabel={t("conversation.scrollLatest")}
            tooltip={<Hint text={t("conversation.scrollLatest")} />}
            onPress={() => {
              resetScrollTrackers();
              followingLatest.set(true);
              messageList()?.scrollToEnd({ animated: false });
            }}
          >
            <Icon name="arrowDown" size={15} />
          </Button>
        </View>
      </View>

      {!!approvals().length && (
        <ApprovalPanel
          backend={agentSession().backend}
          approvals={approvals()}
          disabled={sending()}
          onAnswer={answerAgentApproval}
        />
      )}

      <ConversationComposer
        session={agentSession()}
        project={project()}
        page={timeline.page()}
        catalog={props.catalog}
        value={draft()}
        attachments={attachments()}
        pickingAttachments={pickingAttachments()}
        sending={sending()}
        active={!!activeTurnId()}
        configuring={sending() || configuring()}
        error={composerError()}
        queued={queued()}
        queuePaused={queuePaused()}
        onOpenFiles={props.onOpenFiles}
        onOpenGit={props.onOpenGit}
        onChange={(value) => setDraft(props.agentId, value)}
        onAttach={() => { void addAttachments(); }}
        onAttachImages={() => { void addImageAttachments(); }}
        onAddDrawing={props.onAddDrawing}
        onPasteAttachments={pasteAttachmentFiles}
        onRemoveAttachment={removeAttachment}
        onSend={send}
        onQueue={queueMessage}
        onEditQueued={editQueued}
        onRemoveQueued={removeQueued}
        onRetryQueued={retryQueued}
        onSendQueuedNow={sendQueuedNow}
        onResumeQueued={resumeQueued}
        onCancel={cancelActive}
        onConfigure={configureAgentSession}
      />
    </View>
  );
}

export function NativeAgentDetailTab(props: {
  ownerSession?: Session | null;
  backend: string;
  agentId: string;
  agentName: string;
  language?: CollaborationLanguage;
  onInspectAgent(id: string): void;
}) {
  const text = () => collaborationCopy(props.language);
  const view = createCollaborationView(() => props.ownerSession);
  const nativeAgent = computed(() =>
    descendantNativeAgents(view.state(), props.ownerSession?.id ?? "")
      .find((item) => item.id === props.agentId && item.backend === props.backend)
  );
  return (
    <View testID="native-agent-detail-tab" class="min-h-0 min-w-0 flex-1 flex-col bg-background">
      <If
        when={!!nativeAgent()}
        else={
          <View class="mx-auto w-full max-w-3xl items-center px-8 py-8">
            <Text class="text-xs text-muted-foreground">{view.loading() ? text().loading : text().noHistory}</Text>
          </View>
        }
      >
        <NativeTranscript agent={nativeAgent()!} text={text()} english={props.language === "en"} collaboration={view.state()} onInspectAgent={props.onInspectAgent} />
      </If>
    </View>
  );
}
