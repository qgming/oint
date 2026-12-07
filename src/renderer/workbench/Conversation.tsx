import {
  ArrowLeft,
  ArrowUp,
  Check,
  CircleAlert,
  Copy,
  FileText,
  ImageIcon,
  LoaderCircle,
  Plus,
  Square,
  X,
} from "lucide-react";
import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AttachmentAction,
  AttachmentActions,
  Attachment as AttachmentCard,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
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
import type {
  Attachment,
  WorkbenchApi,
  WorkbenchMessage,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { ApprovalCard } from "./ApprovalCard";
import { ComposerConfiguration } from "./ComposerConfiguration";
import { ConversationNotice } from "./ConversationNotice";
import {
  ConversationRunStatus,
  MessageContent,
  ToolImagePreviewContext,
} from "./ConversationParts";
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

function NativeAttachments({
  attachments,
  previews,
  previewErrors,
  text,
  onView,
  onImageError,
  onRemove,
}: {
  attachments: Attachment[];
  previews: ReadonlyMap<string, string>;
  previewErrors: ReadonlySet<string>;
  text: UIStrings;
  onView(attachment: Attachment): void;
  onImageError(path: string): void;
  onRemove?(id: string): void;
}) {
  return (
    <AttachmentGroup>
      {attachments.map((attachment) => {
        const source = !previewErrors.has(attachment.path) && previews.get(attachment.path);
        const image = attachment.mimeType.startsWith("image/");
        return (
          <AttachmentCard key={attachment.id} data-attachment-id={attachment.id} size="sm">
            <AttachmentMedia variant={image ? "image" : "icon"}>
              {source ? (
                <img
                  src={source}
                  alt={attachment.name}
                  onError={() => onImageError(attachment.path)}
                />
              ) : image ? (
                <ImageIcon />
              ) : (
                <FileText />
              )}
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{attachment.name}</AttachmentTitle>
            </AttachmentContent>
            <AttachmentTrigger
              aria-label={`${text.viewAttachment}: ${attachment.name}`}
              onClick={() => onView(attachment)}
            />
            {onRemove && (
              <AttachmentActions>
                <AttachmentAction
                  type="button"
                  aria-label={`${text.removeAttachment}: ${attachment.name}`}
                  onClick={() => onRemove(attachment.id)}
                >
                  <X />
                </AttachmentAction>
              </AttachmentActions>
            )}
          </AttachmentCard>
        );
      })}
    </AttachmentGroup>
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
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  const [previewErrors, setPreviewErrors] = useState<ReadonlySet<string>>(new Set());
  const previewRequests = useRef(new Map<string, Promise<string | undefined>>());
  const [viewing, setViewing] = useState<Attachment>();
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const active = isActive(session.status);
  const child = Boolean(session.parentSessionId);
  const activeBackendId = session.pendingConfiguration?.backend ?? session.backend;
  const backend = snapshot.backends.find((item) => item.id === activeBackendId);
  const backendEnabled = snapshot.settings.backends[activeBackendId].enabled !== false;
  const importing = pendingFiles.size > 0;
  const canSend =
    session.status !== "stopping" &&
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

  // Late imports and failed submissions may be recovered by the parent after
  // this session has been reopened. Native attachment identity survives that.
  useEffect(() => {
    if (initialDraft && initialDraft !== latestDraft.current) {
      latestDraft.current = initialDraft;
      setDraft(initialDraft);
    }
  }, [initialDraft]);

  const preview = useCallback(
    (attachment: Attachment) => {
      if (!attachment.mimeType.startsWith("image/")) return Promise.resolve(undefined);
      let request = previewRequests.current.get(attachment.path);
      if (!request) {
        request = api.attachmentPreview(attachment.path).then(
          (source) => {
            if (mounted.current)
              setPreviews((previous) => new Map(previous).set(attachment.path, source));
            return source;
          },
          () => {
            if (mounted.current)
              setPreviewErrors((previous) => new Set(previous).add(attachment.path));
            return undefined;
          },
        );
        previewRequests.current.set(attachment.path, request);
      }
      return request;
    },
    [api],
  );
  useEffect(() => {
    for (const attachment of draft.attachments) void preview(attachment);
    for (const message of session.messages)
      for (const attachment of message.attachments ?? []) void preview(attachment);
  }, [draft.attachments, session.messages, preview]);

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
            for (const attachment of attachments) void preview(attachment);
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
      setViewing(attachment);
      void preview(attachment);
    } else void api.openPath(attachment.path).catch(reportError);
  }
  function imageError(path: string) {
    setPreviewErrors((previous) => new Set(previous).add(path));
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
    session.messages.flatMap((message) =>
      message.turnId && finalAnswerStart(message) !== undefined ? [message.turnId] : [],
    ),
  );
  const childIds = new Set([session.id]);
  for (const parent of childIds)
    for (const candidate of snapshot.sessions)
      if (candidate.parentSessionId === parent) childIds.add(candidate.id);
  const approvals = snapshot.approvals.filter(
    (request) => request.sessionId === session.id || childIds.has(request.sessionId),
  );
  const loadToolImage = useCallback(
    (toolId: string) => api.toolImagePreview(session.id, toolId),
    [api, session.id],
  );
  const current = currentAssistant(session);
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
                  {session.messages.map((message, index) => {
                    if (message.role === "system")
                      return (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <ConversationNotice
                            notice={message.notice}
                            fallback={message.text}
                            text={text}
                            alert={Boolean(
                              session.error && message.notice?.detail === session.error,
                            )}
                          />
                        </MessageScrollerItem>
                      );
                    const user = message.role === "user";
                    const finalStart = finalAnswerStart(message);
                    const lastInTurn = Boolean(
                      message.turnId && session.messages[index + 1]?.turnId !== message.turnId,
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
                                previewErrors={previewErrors}
                                text={text}
                                onView={view}
                                onImageError={imageError}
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
                                  !session.processStatus &&
                                  processOwnsRunStatus(message) ? (
                                    <span role="status" className="sr-only">
                                      {text.thinking}
                                    </span>
                                  ) : (
                                    <ConversationRunStatus session={session} text={text} />
                                  ))}
                                {!running && (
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
                  {approvals.map((request) => (
                    <MessageScrollerItem key={request.id} messageId={`approval:${request.id}`}>
                      <ApprovalCard
                        request={request}
                        text={text}
                        respond={(id, answer) => api.respondApproval(id, answer)}
                      />
                    </MessageScrollerItem>
                  ))}
                  {session.status === "interrupted" && !session.error && (
                    <MessageScrollerItem messageId={`interrupted:${session.id}`}>
                      <ConversationNotice
                        notice={{ kind: "interrupted" }}
                        detail={text.taskInterruptedDetail}
                        text={text}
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
                    {backendEnabled ? text.backendUnavailable : text.backendDisabled}
                  </p>
                )}
                <QueuedMessages
                  messages={session.pendingMessages ?? []}
                  sessionId={session.id}
                  api={api}
                  text={text}
                  disabled={!backendEnabled || stopping || session.status === "stopping"}
                  reportError={reportError}
                />
                <form
                  ref={formRef}
                  data-slot="prompt-input"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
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
                            previewErrors={previewErrors}
                            text={text}
                            onView={view}
                            onImageError={imageError}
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
                      value={draft.text}
                      placeholder={text.placeholder}
                      aria-label={text.placeholder}
                      className="max-h-64 p-3"
                      disabled={!backend?.available}
                      onChange={(event) =>
                        saveDraft({ ...latestDraft.current, text: event.target.value })
                      }
                      onKeyDown={(event) => {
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
                      {active && (
                        <InputGroupButton
                          size="icon-sm"
                          variant="default"
                          className="rounded-full"
                          aria-label={text.stop}
                          disabled={stopping || session.status === "stopping"}
                          onClick={() => void stop()}
                        >
                          <Square />
                        </InputGroupButton>
                      )}
                      <InputGroupButton
                        type="submit"
                        size="icon-sm"
                        variant="default"
                        className="rounded-full"
                        aria-label={active ? text.queueMessage : text.send}
                        title={active ? text.queueMessage : text.send}
                        disabled={!canSend}
                      >
                        {sending ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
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
              (previewErrors.has(viewing.path) ? (
                <p role="alert" className="text-muted-foreground">
                  {text.attachmentFailed}
                </p>
              ) : previews.get(viewing.path) ? (
                <img
                  src={previews.get(viewing.path)}
                  alt={viewing.name}
                  onError={() => imageError(viewing.path)}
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
