import {
  ArrowLeft,
  ArrowUp,
  Check,
  CircleAlert,
  Copy,
  LoaderCircle,
  Plus,
  Square,
  X,
} from "lucide-react";
import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AttachmentAction,
  AttachmentActions,
  Attachment as AttachmentCard,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from "@/renderer/components/ui/attachment";
import { Bubble, BubbleContent } from "@/renderer/components/ui/bubble";
import { Button } from "@/renderer/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/renderer/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/renderer/components/ui/input-group";
import {
  Message,
  MessageContent as MessageBody,
  MessageFooter,
} from "@/renderer/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/renderer/components/ui/message-scroller";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/renderer/components/ui/tooltip";
import { UILocaleProvider } from "@/renderer/lib/ui-locale";
import { conversationMessages } from "@/shared/conversation-messages";
import {
  type AgentCommandReference,
  type Attachment,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  type WorkbenchApi,
  type WorkbenchMessage,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { ApprovalCard } from "./ApprovalCard";
import { AttachmentPreviews } from "./attachment-previews";
import { useComposerCommands } from "./ComposerCommands";
import { ComposerConfiguration } from "./ComposerConfiguration";
import { NativeAttachments } from "./ConversationAttachments";
import { ConversationNotice } from "./ConversationNotice";
import {
  ConversationRunStatus,
  MessageContent,
  ToolImagePreviewContext,
} from "./ConversationParts";
import { conversationApprovals } from "./conversation-approvals";
import {
  currentAssistant,
  finalAnswerStart,
  messageCopyText,
  processOwnsRunStatus,
} from "./conversation-runtime";
import { DelegationGroup } from "./DelegationCard";
import { QueuedMessages } from "./QueuedMessages";
import { isActive, statusLabel, type UIStrings } from "./strings";
import { DelegationTasksContext, delegatedToolTasks } from "./subagents";

export interface ConversationDraft {
  text: string;
  attachments: Attachment[];
  command?: AgentCommandReference;
}

function mergeDraft(current: ConversationDraft, recovered: ConversationDraft): ConversationDraft {
  return {
    text:
      current.text && recovered.text && current.text !== recovered.text
        ? `${recovered.text}\n\n${current.text}`
        : current.text || recovered.text,
    attachments: [
      ...new Map(
        [...current.attachments, ...recovered.attachments].map((item) => [item.id, item]),
      ).values(),
    ],
    command: current.text ? current.command : recovered.command,
  };
}

function MessageCopy({
  message,
  text,
  reportError,
  className,
}: {
  message: WorkbenchMessage;
  text: UIStrings;
  reportError(error: unknown): void;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const content = messageCopyText(message);
  if (!content.trim()) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className={className}
            aria-label={copied ? text.copied : text.copy}
          />
        }
        onClick={() => {
          void navigator.clipboard.writeText(content).then(() => setCopied(true), reportError);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </TooltipTrigger>
      <TooltipContent>{copied ? text.copied : text.copy}</TooltipContent>
    </Tooltip>
  );
}

export function Conversation({
  session,
  snapshot,
  text,
  api,
  onSelect,
  reportError,
  initialDraft,
  onDraftChange,
  embedded = false,
}: {
  session: WorkbenchSession;
  snapshot: WorkbenchSnapshot;
  text: UIStrings;
  api: WorkbenchApi;
  onSelect(id: string): void;
  reportError(error: unknown): void;
  initialDraft?: ConversationDraft;
  onDraftChange(sessionId: string, draft: ConversationDraft, recover?: boolean): void;
  embedded?: boolean;
}) {
  const [draft, setDraft] = useState<ConversationDraft>(
    () => initialDraft ?? { text: "", attachments: [] },
  );
  const latestDraft = useRef(draft);
  const mounted = useRef(true);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [configuring, setConfiguring] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<ReadonlyMap<string, File>>(new Map());
  const imports = useRef(new Map<string, File>());
  const previews = useMemo(() => new AttachmentPreviews(api), [api]);
  const [viewing, setViewing] = useState<Attachment>();
  const [viewer, setViewer] = useState<{ source?: string; failed?: boolean }>({});
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const active = isActive(session.status);
  const messages = useMemo(() => conversationMessages(session), [session]);
  const child = Boolean(session.parentSessionId);
  const activeBackendId = session.pendingConfiguration?.backend ?? session.backend;
  const backend = snapshot.backends.find((item) => item.id === activeBackendId);
  const backendEnabled = snapshot.settings.backends[activeBackendId].enabled !== false;
  const importing = pendingFiles.size > 0;
  const hasDraft = Boolean(draft.text.trim() || draft.attachments.length || importing);
  const showStop = active && !hasDraft && !sending;
  const actionLabel = showStop ? text.stop : active ? text.queueMessage : text.send;
  const canSend =
    session.status !== "stopping" &&
    !stopping &&
    !sending &&
    !configuring &&
    !importing &&
    Boolean(backend?.available) &&
    backendEnabled &&
    Boolean(draft.text.trim() || draft.attachments.length);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const saveDraft = useCallback(
    (next: ConversationDraft) => {
      latestDraft.current = next;
      setDraft(next);
      onDraftChange(session.id, next);
    },
    [onDraftChange, session.id],
  );
  const commands = useComposerCommands({
    api,
    session,
    backend: activeBackendId,
    executable: backendCatalogIdentity(backend),
    catalogIdentity: backendCommandCatalogIdentity(
      backend,
      session.cwd ?? snapshot.projects.find((item) => item.id === session.projectId)?.path,
    ),
    enabled: Boolean(backend?.path) && backendEnabled && !configuring,
    value: draft.text,
    textarea: textareaRef,
    text,
    onSelect: (value, command) => saveDraft({ ...latestDraft.current, text: value, command }),
  });

  // Late imports and failed submissions may be recovered by the parent after
  // this session has been reopened. Native attachment identity survives that.
  useEffect(() => {
    if (initialDraft && initialDraft !== latestDraft.current) {
      latestDraft.current = initialDraft;
      setDraft(initialDraft);
    }
  }, [initialDraft]);

  useEffect(() => {
    setViewer({});
    if (!viewing) return;
    let active = true;
    void api.attachmentPreview(viewing.path).then(
      (source) => {
        if (active) setViewer({ source });
      },
      () => {
        if (active) setViewer({ failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [api, viewing]);

  async function importFiles(files: File[]) {
    if (sendingRef.current || configuring || !files.length) return;
    if (latestDraft.current.attachments.length + imports.current.size + files.length > 12) {
      reportError(new Error(text.tooManyAttachments));
      return;
    }
    if (files.some((file) => file.size > 20 * 1024 * 1024)) {
      reportError(new Error(text.attachmentTooLarge));
      return;
    }
    const pending = files.map((file) => ({ id: crypto.randomUUID(), file }));
    for (const item of pending) imports.current.set(item.id, item.file);
    setPendingFiles(new Map(imports.current));
    await Promise.all(
      pending.map(async ({ id, file }) => {
        try {
          const path = api.filePath(file);
          const attachments = path
            ? await api.importAttachments([path])
            : [await api.importAttachmentData(file.name, new Uint8Array(await file.arrayBuffer()))];
          if (!imports.current.has(id)) return;
          if (mounted.current) {
            saveDraft(mergeDraft(latestDraft.current, { text: "", attachments }));
          } else {
            onDraftChange(session.id, { text: "", attachments }, true);
          }
        } catch (error) {
          reportError(error);
        } finally {
          imports.current.delete(id);
          if (mounted.current) setPendingFiles(new Map(imports.current));
        }
      }),
    );
  }

  async function send() {
    if (!canSend || sendingRef.current || imports.current.size) return;
    sendingRef.current = true;
    setSending(true);
    const submitted = {
      text: latestDraft.current.text.trim(),
      attachments: latestDraft.current.attachments,
      ...(latestDraft.current.command?.backend === activeBackendId &&
      latestDraft.current.text.trim().split(/\s/u)[0] === latestDraft.current.command.invocation
        ? { command: latestDraft.current.command }
        : {}),
    };
    saveDraft({ text: "", attachments: [] });
    try {
      await api.send({
        sessionId: session.id,
        ...submitted,
        ...(active ? { mode: "queue" as const } : {}),
      });
    } catch (error) {
      reportError(error);
      if (mounted.current) saveDraft(mergeDraft(latestDraft.current, submitted));
      else onDraftChange(session.id, submitted, true);
    } finally {
      sendingRef.current = false;
      if (mounted.current) setSending(false);
    }
  }

  async function stop() {
    if (stopping || session.status === "stopping") return;
    setStopping(true);
    try {
      await api.stop(session.id);
    } catch (error) {
      reportError(error);
    } finally {
      if (mounted.current) setStopping(false);
    }
  }

  function drop(event: DragEvent<HTMLElement>) {
    if (event.defaultPrevented || !event.dataTransfer.files.length) return;
    event.preventDefault();
    void importFiles(Array.from(event.dataTransfer.files));
  }
  function view(attachment: Attachment) {
    if (attachment.mimeType.startsWith("image/")) {
      setViewer({});
      setViewing(attachment);
    } else void api.openPath(attachment.path).catch(reportError);
  }
  const delegatedTasks = snapshot.tasks.filter((task) => task.parentSessionId === session.id);
  const linkedTaskIds = new Set(
    session.messages.flatMap((message) =>
      (message.tools ?? []).flatMap((tool) =>
        delegatedToolTasks(tool, delegatedTasks).map((task) => task.id),
      ),
    ),
  );
  const tasks = delegatedTasks.filter((task) => !linkedTaskIds.has(task.id));
  const linkedTurns = new Set(session.messages.map((message) => message.turnId).filter(Boolean));
  const foldedTaskTurns = new Set(
    messages.flatMap((message) =>
      message.turnId && finalAnswerStart(message) !== undefined ? [message.turnId] : [],
    ),
  );
  const approvals = useMemo(
    () => conversationApprovals(session, snapshot, embedded),
    [session, snapshot, embedded],
  );
  const loadToolImage = useCallback(
    (toolId: string) => api.toolImagePreview(session.id, toolId),
    [api, session.id],
  );
  const currentId = currentAssistant(session)?.id;
  const current = messages.find((message) => message.id === currentId);
  const renderTasks = (items: typeof tasks) =>
    items.length > 0 ? (
      <DelegationGroup tasks={items} language={snapshot.settings.language} onSelect={onSelect} />
    ) : null;
  const unlinkedTasks = tasks.filter((task) => !linkedTurns.has(task.parentTurnId));
  const errorInNotice = Boolean(
    session.error &&
      session.messages.some(
        (message) => message.role === "system" && message.notice?.detail === session.error,
      ),
  );

  return (
    <UILocaleProvider language={snapshot.settings.language}>
      <ToolImagePreviewContext.Provider value={loadToolImage}>
        <MessageScrollerProvider autoScroll defaultScrollPosition="end">
          <section
            className={`wb-conversation${embedded ? " wb-conversation-embedded" : ""}`}
            aria-label={session.title}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={drop}
          >
            {child && !embedded && (
              <div className="wb-child-banner">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => session.parentSessionId && onSelect(session.parentSessionId)}
                >
                  <ArrowLeft />
                  {text.backToParent}
                </Button>
                <span>{text.childAgent}</span>
              </div>
            )}
            <MessageScroller>
              <MessageScrollerViewport aria-label={text.messageHistory}>
                <MessageScrollerContent
                  className="mx-auto w-full max-w-3xl px-5 py-6 sm:px-8"
                  aria-busy={active}
                >
                  {session.messages.length === 0 && !active && (
                    <MessageScrollerItem
                      messageId={`empty:${session.id}`}
                      className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center"
                    >
                      <h2 className="text-lg font-medium">{text.sessionEmpty}</h2>
                      <p className="max-w-sm text-sm text-muted-foreground">
                        {text.sessionEmptyDescription}
                      </p>
                    </MessageScrollerItem>
                  )}
                  {messages.map((message, index) => {
                    if (message.role === "system")
                      return (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <ConversationNotice
                            notice={message.notice}
                            fallback={message.text}
                            text={text}
                            reportError={reportError}
                            alert={Boolean(
                              session.error && message.notice?.detail === session.error,
                            )}
                          />
                        </MessageScrollerItem>
                      );
                    const user = message.role === "user";
                    const finalStart = finalAnswerStart(message);
                    const lastInTurn = Boolean(
                      message.turnId && messages[index + 1]?.turnId !== message.turnId,
                    );
                    const turnTasks =
                      !user &&
                      message.turnId &&
                      (finalStart !== undefined ||
                        (lastInTurn && !foldedTaskTurns.has(message.turnId)))
                        ? tasks
                            .filter((task) => task.parentTurnId === message.turnId)
                            .sort((a, b) => a.createdAt - b.createdAt)
                        : [];
                    const historyTasks = renderTasks(turnTasks);
                    const running =
                      !user && Boolean(session.activeTurnId) && current?.id === message.id;
                    return (
                      // Deliberately not a scrollAnchor: @shadcn/react 0.3.1
                      // re-anchors a stale historical turn when a same-count row
                      // swap happens (shadcn-ui/ui#11128, shadcn-ui/ui#11181),
                      // which yanks the reader backwards after sending. autoScroll
                      // already keeps the viewport on the newest row.
                      <MessageScrollerItem
                        key={message.id}
                        messageId={message.id}
                        className={user ? "-mb-5" : undefined}
                      >
                        <Message
                          align={user ? "end" : "start"}
                          data-role={message.role}
                          data-native-message-id={message.id}
                        >
                          <MessageBody className="gap-3">
                            {!!message.attachments?.length && (
                              <NativeAttachments
                                attachments={message.attachments}
                                previews={previews}
                                text={text}
                                onView={view}
                              />
                            )}
                            {user ? (
                              <>
                                {message.text && (
                                  <Bubble align="end" variant="muted">
                                    <BubbleContent className="whitespace-pre-wrap">
                                      {message.text}
                                    </BubbleContent>
                                  </Bubble>
                                )}
                                {message.text?.trim() && (
                                  <div
                                    data-user-copy
                                    className="-mt-2 flex h-7 w-full items-center justify-end opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 group-focus-within/message:opacity-100"
                                  >
                                    <MessageCopy
                                      message={message}
                                      text={text}
                                      reportError={reportError}
                                      className="pointer-events-none group-hover/message:pointer-events-auto group-focus-within/message:pointer-events-auto"
                                    />
                                  </div>
                                )}
                              </>
                            ) : (
                              <>
                                <DelegationTasksContext value={delegatedTasks}>
                                  <MessageContent
                                    message={message}
                                    text={text}
                                    session={session}
                                    reportError={reportError}
                                    historyExtra={
                                      finalStart !== undefined && turnTasks.length > 0
                                        ? historyTasks
                                        : undefined
                                    }
                                  />
                                </DelegationTasksContext>
                                {finalStart === undefined && historyTasks}
                                {running &&
                                  (session.status === "running" &&
                                  processOwnsRunStatus(
                                    currentAssistant(session),
                                    session.processStatus,
                                  ) ? (
                                    !session.processStatus && (
                                      <span role="status" className="sr-only">
                                        {text.thinking}
                                      </span>
                                    )
                                  ) : (
                                    <ConversationRunStatus session={session} text={text} />
                                  ))}
                                {!running && !message.continues && (
                                  <MessageFooter className="px-0">
                                    <MessageCopy
                                      message={message}
                                      text={text}
                                      reportError={reportError}
                                    />
                                  </MessageFooter>
                                )}
                              </>
                            )}
                          </MessageBody>
                        </Message>
                      </MessageScrollerItem>
                    );
                  })}
                  {active && !current && (
                    <MessageScrollerItem messageId={`status:${session.activeTurnId ?? session.id}`}>
                      <ConversationRunStatus session={session} text={text} />
                    </MessageScrollerItem>
                  )}
                  {unlinkedTasks.length > 0 && (
                    <MessageScrollerItem messageId={`tasks:${session.id}`}>
                      {renderTasks(unlinkedTasks)}
                    </MessageScrollerItem>
                  )}
                  {session.status === "interrupted" && !session.error && (
                    <MessageScrollerItem messageId={`interrupted:${session.id}`}>
                      <ConversationNotice
                        notice={{ kind: "interrupted" }}
                        detail={text.taskInterruptedDetail}
                        text={text}
                        reportError={reportError}
                      />
                    </MessageScrollerItem>
                  )}
                  {session.error && !errorInNotice && (
                    <MessageScrollerItem messageId={`error:${session.id}`}>
                      <p className="wb-session-error" role="alert">
                        <CircleAlert aria-hidden="true" />
                        <span>{session.error}</span>
                      </p>
                    </MessageScrollerItem>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton aria-label={text.scrollToBottom} />
            </MessageScroller>
            {
              <div className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-5 sm:px-8">
                {(!backend?.available || !backendEnabled) && (
                  <p className="wb-composer-notice">
                    {!backendEnabled
                      ? text.backendDisabled
                      : backend?.detecting
                        ? text.backendChecking
                        : text.backendUnavailable}
                  </p>
                )}
                <QueuedMessages
                  messages={session.pendingMessages ?? []}
                  sessionId={session.id}
                  api={api}
                  text={text}
                  disabled={
                    sending || configuring || importing || stopping || session.status === "stopping"
                  }
                  sendDisabled={!backendEnabled || !backend?.available}
                  onEdit={(message) => {
                    const recovered: ConversationDraft = {
                      text: message.text,
                      attachments: message.attachments,
                      ...(message.command ? { command: message.command } : {}),
                    };
                    if (mounted.current) {
                      saveDraft({
                        ...mergeDraft(latestDraft.current, recovered),
                        command: recovered.text ? recovered.command : latestDraft.current.command,
                      });
                      textareaRef.current?.focus();
                    } else onDraftChange(session.id, recovered, true);
                  }}
                  reportError={reportError}
                />
                {approvals.length > 0 && (
                  <div className="wb-composer-approvals">
                    {approvals.map(({ request, memberName }) => (
                      <ApprovalCard
                        key={request.id}
                        request={request}
                        memberName={memberName}
                        text={text}
                        respond={(id, answer) => api.respondApproval(id, answer)}
                      />
                    ))}
                  </div>
                )}
                <form
                  ref={formRef}
                  data-slot="prompt-input"
                  className="wb-composer-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
                  {commands.popup}
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="sr-only"
                    tabIndex={-1}
                    aria-label={text.attach}
                    disabled={sending || configuring}
                    onChange={(event) => {
                      void importFiles(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                  <InputGroup className="rounded-2xl">
                    {(draft.attachments.length > 0 || importing) && (
                      <InputGroupAddon align="block-start" className="flex-wrap">
                        {!!draft.attachments.length && (
                          <NativeAttachments
                            attachments={draft.attachments}
                            previews={previews}
                            eager
                            text={text}
                            onView={view}
                            onRemove={(id) =>
                              saveDraft({
                                ...latestDraft.current,
                                attachments: latestDraft.current.attachments.filter(
                                  (item) => item.id !== id,
                                ),
                              })
                            }
                          />
                        )}
                        {[...pendingFiles].map(([id, file]) => (
                          <AttachmentCard key={id} size="sm" state="uploading">
                            <AttachmentMedia>
                              <LoaderCircle className="animate-spin" />
                            </AttachmentMedia>
                            <AttachmentContent>
                              <AttachmentTitle>{file.name}</AttachmentTitle>
                            </AttachmentContent>
                            <span role="status" className="sr-only">
                              {text.importingAttachment}
                            </span>
                            <AttachmentActions>
                              <AttachmentAction
                                type="button"
                                aria-label={`${text.removeAttachment}: ${file.name}`}
                                onClick={() => {
                                  imports.current.delete(id);
                                  setPendingFiles(new Map(imports.current));
                                }}
                              >
                                <X />
                              </AttachmentAction>
                            </AttachmentActions>
                          </AttachmentCard>
                        ))}
                      </InputGroupAddon>
                    )}
                    <InputGroupTextarea
                      ref={textareaRef}
                      {...commands.textareaProps}
                      value={draft.text}
                      placeholder={text.placeholder}
                      aria-label={text.placeholder}
                      className="max-h-64 p-3"
                      disabled={
                        !backend?.available &&
                        !(backendEnabled && (backend?.detecting || backend?.path))
                      }
                      onChange={(event) =>
                        saveDraft({ ...latestDraft.current, text: event.target.value })
                      }
                      onKeyDown={(event) => {
                        if (commands.onKeyDown(event)) return;
                        if (
                          event.key === "Enter" &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing &&
                          event.keyCode !== 229
                        ) {
                          event.preventDefault();
                          formRef.current?.requestSubmit();
                        }
                      }}
                      onPaste={(event) => {
                        const files = Array.from(event.clipboardData.files);
                        if (files.length && !sending) {
                          event.preventDefault();
                          void importFiles(files);
                        }
                      }}
                    />
                    <InputGroupAddon align="block-end">
                      <InputGroupButton
                        size="icon-sm"
                        variant="outline"
                        className="rounded-full"
                        aria-label={text.attach}
                        disabled={
                          sending ||
                          configuring ||
                          draft.attachments.length + pendingFiles.size >= 12
                        }
                        onClick={() => fileRef.current?.click()}
                      >
                        <Plus />
                      </InputGroupButton>
                      <ComposerConfiguration
                        session={session}
                        snapshot={snapshot}
                        api={api}
                        text={text}
                        disabled={active || sending || importing}
                        onBusy={setConfiguring}
                        reportError={reportError}
                      />
                      <InputGroupButton
                        type={showStop ? "button" : "submit"}
                        size="icon-sm"
                        variant="default"
                        className="rounded-full"
                        aria-label={actionLabel}
                        title={actionLabel}
                        disabled={showStop ? stopping || session.status === "stopping" : !canSend}
                        onClick={showStop ? () => void stop() : undefined}
                      >
                        {sending ? (
                          <LoaderCircle className="animate-spin" />
                        ) : showStop ? (
                          <Square />
                        ) : (
                          <ArrowUp />
                        )}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                </form>
              </div>
            }
            <span className="sr-only" aria-live="polite">
              {stopping ? statusLabel("stopping", snapshot.settings.language) : ""}
            </span>
          </section>
        </MessageScrollerProvider>
        <Dialog
          open={Boolean(viewing)}
          onOpenChange={(open) => {
            if (!open) setViewing(undefined);
          }}
        >
          <DialogContent className="sm:max-w-3xl" aria-describedby={undefined}>
            <DialogTitle>{viewing?.name}</DialogTitle>
            {viewing &&
              (viewer.failed ? (
                <p role="alert" className="text-muted-foreground">
                  {text.attachmentFailed}
                </p>
              ) : viewer.source ? (
                <img
                  src={viewer.source}
                  alt={viewing.name}
                  onError={() => setViewer({ failed: true })}
                  className="max-h-[75vh] w-full object-contain"
                />
              ) : (
                <p role="status" className="flex items-center gap-2 text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />
                  {text.loadingPreview}
                </p>
              ))}
          </DialogContent>
        </Dialog>
      </ToolImagePreviewContext.Provider>
    </UILocaleProvider>
  );
}
