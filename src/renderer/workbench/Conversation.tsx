import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  groupPartByType,
  MessageNotSentError,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  Paperclip,
  Square,
} from "lucide-react";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import remarkGfm from "remark-gfm";
import {
  type Attachment,
  BACKEND_LABELS,
  type WorkbenchApi,
  type WorkbenchMessage,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { ApprovalCard } from "./ApprovalCard";
import { ComposerConfiguration } from "./ComposerConfiguration";
import { ContextDisplay } from "./ContextDisplay";
import { ConversationAttachment } from "./ConversationAttachments";
import {
  createAttachmentAdapter,
  nativeAttachment,
  toRuntimeAttachment,
  toRuntimeMessage,
} from "./conversation-runtime";
import { DelegationCard } from "./DelegationCard";
import { isActive, statusLabel, type UIStrings } from "./strings";

export interface ConversationDraft {
  text: string;
  attachments: Attachment[];
}

const groupParts = groupPartByType({ reasoning: ["group-reasoning"] });

function MessageCopy({ text }: { text: UIStrings }) {
  const copied = useAuiState((s) => s.message.isCopied);
  return (
    <ActionBarPrimitive.Root className="wb-message-actions">
      <ActionBarPrimitive.Copy
        className="wb-icon-button"
        aria-label={copied ? text.copied : text.copy}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
}

function ToolCall({ text }: { text: UIStrings }) {
  const part = useAuiState((s) => s.part);
  if (part.type !== "tool-call") return null;
  const running = part.status.type === "running";
  const error = part.isError || part.status.type === "incomplete";
  return (
    <details className={`wb-tool wb-aui-tool ${error ? "is-error" : ""}`}>
      <summary>
        {running ? (
          <LoaderCircle size={13} className="wb-spin" />
        ) : (
          <span className={`wb-status-dot status-${error ? "error" : "completed"}`} />
        )}
        <span className="wb-tool-name">{part.toolName}</span>
        <span className="wb-tool-input-preview">{part.argsText.slice(0, 120)}</span>
        <ChevronDown size={13} />
      </summary>
      <div className="wb-tool-detail">
        {part.argsText && (
          <>
            <small>{text.input}</small>
            <pre>{part.argsText}</pre>
          </>
        )}
        {part.result !== undefined && (
          <>
            <small>{text.output}</small>
            <pre>
              {typeof part.result === "string" ? part.result : JSON.stringify(part.result, null, 2)}
            </pre>
          </>
        )}
        {running && <span role="status">{text.toolRunning}</span>}
      </div>
    </details>
  );
}

function MessageContent({ text }: { text: UIStrings }) {
  const role = useAuiState((s) => s.message.role);
  return (
    <MessagePrimitive.GroupedParts groupBy={groupParts} indicator="empty">
      {({ part, children }) => {
        if (part.type === "group-reasoning")
          return (
            <details className="wb-aui-reasoning">
              <summary>
                {part.status.type === "running" ? (
                  <LoaderCircle size={13} className="wb-spin" />
                ) : (
                  <ChevronDown size={13} />
                )}
                {text.reasoning}
              </summary>
              <div>{children}</div>
            </details>
          );
        if (part.type === "text")
          return role === "user" ? (
            <p className="wb-user-text">{part.text}</p>
          ) : (
            <MarkdownTextPrimitive
              className="wb-markdown"
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={{
                a: ({ href, children }) => (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {children}
                  </a>
                ),
                img: ({ alt }) => (
                  <span className="wb-remote-image">{alt || text.viewAttachment}</span>
                ),
              }}
            />
          );
        if (part.type === "reasoning") return <p className="wb-reasoning-text">{part.text}</p>;
        if (part.type === "tool-call") return <ToolCall text={text} />;
        if (part.type === "indicator")
          return <LoaderCircle size={15} className="wb-spin" aria-label={text.toolRunning} />;
        return null;
      }}
    </MessagePrimitive.GroupedParts>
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
}: {
  session: WorkbenchSession;
  snapshot: WorkbenchSnapshot;
  text: UIStrings;
  api: WorkbenchApi;
  onSelect(id: string): void;
  reportError(error: unknown): void;
  initialDraft?: ConversationDraft;
  onDraftChange(sessionId: string, draft: ConversationDraft, recover?: boolean): void;
}) {
  const [sending, setSending] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [picking, setPicking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const initialized = useRef(false);
  const mounted = useRef(true);
  const latestDraft = useRef<ConversationDraft>(initialDraft ?? { text: "", attachments: [] });
  const pendingFiles = useRef(new Set<File>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const initial = useRef(initialDraft);
  const active = isActive(session.status);
  const child = Boolean(session.parentSessionId);
  const backend = snapshot.backends.find((item) => item.id === session.backend);
  const tasks = snapshot.tasks
    .filter((task) => task.parentSessionId === session.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  const childIds = new Set(
    tasks.filter((task) => isActive(task.status)).map((task) => task.childSessionId),
  );
  const approvals = snapshot.approvals.filter(
    (request) => request.sessionId === session.id || childIds.has(request.sessionId),
  );
  const restricted =
    (session.backend === "claude" && session.permissionMode === "plan") ||
    (session.backend === "codex" && ["read-only", ":read-only"].includes(session.permissionMode));
  const canDelegate = backend?.capabilities.delegation && !restricted;
  const placeholder = canDelegate ? text.placeholder : text.simplePlaceholder;
  const adapter = useMemo(
    () =>
      createAttachmentAdapter(api, reportError, (attachment, file) => {
        if (mounted.current || !pendingFiles.current.delete(file)) return;
        onDraftChange(session.id, { text: "", attachments: [attachment] }, true);
      }),
    [api, reportError, onDraftChange, session.id],
  );
  const runtime = useExternalStoreRuntime<WorkbenchMessage>({
    messages: session.messages,
    convertMessage: (message) => toRuntimeMessage(message, session),
    isRunning: active || sending,
    isDisabled: child,
    isSendDisabled: configuring || picking || !backend?.available,
    activeRunId: session.activeTurnId,
    adapters: { attachments: adapter },
    onNew: async (message) => {
      if (active || sending || child || configuring) throw new MessageNotSentError();
      setSending(true);
      try {
        await api.send({
          sessionId: session.id,
          text: message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("")
            .trim(),
          attachments: (message.attachments ?? [])
            .map(nativeAttachment)
            .filter((item): item is Attachment => Boolean(item)),
        });
      } catch (error) {
        reportError(error);
        if (!mounted.current)
          onDraftChange(
            session.id,
            {
              text: message.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join(""),
              attachments: (message.attachments ?? [])
                .map(nativeAttachment)
                .filter((item): item is Attachment => Boolean(item)),
            },
            true,
          );
        throw new MessageNotSentError(error instanceof Error ? error.message : String(error));
      } finally {
        setSending(false);
      }
    },
    onCancel: async () => {
      try {
        await api.stop(session.id);
      } catch (error) {
        reportError(error);
      }
    },
  });
  useEffect(() => {
    const composer = runtime.thread.composer;
    if (!initialized.current) {
      initialized.current = true;
      composer.setText(initial.current?.text ?? "");
      for (const attachment of initial.current?.attachments ?? [])
        void composer.addAttachment(toRuntimeAttachment(attachment));
    }
    let previous = "";
    const save = () => {
      const state = composer.getState();
      const draft = {
        text: state.text,
        attachments: state.attachments
          .map(nativeAttachment)
          .filter((item): item is Attachment => Boolean(item)),
      };
      const fingerprint = JSON.stringify(draft);
      latestDraft.current = draft;
      if (previous !== fingerprint) {
        previous = fingerprint;
        onDraftChange(session.id, draft);
      }
    };
    const unsubscribe = composer.subscribe(save);
    save();
    return () => {
      pendingFiles.current = new Set(
        composer
          .getState()
          .attachments.flatMap((attachment) =>
            "file" in attachment && attachment.file && !nativeAttachment(attachment)
              ? [attachment.file]
              : [],
          ),
      );
      unsubscribe();
    };
  }, [runtime, onDraftChange, session.id]);

  // Late imports and failed sends are merged into the parent's current draft.
  // Only apply external recoveries; ordinary composer changes already match the saved object.
  useEffect(() => {
    const composer = runtime.thread.composer;
    const state = composer.getState();
    if (sending || !initialDraft || initialDraft === latestDraft.current) return;
    if (initialDraft.text !== state.text) composer.setText(initialDraft.text);
    const existing = new Set(
      state.attachments.map((attachment) => nativeAttachment(attachment)?.id),
    );
    for (const attachment of initialDraft.attachments)
      if (!existing.has(attachment.id))
        void composer.addAttachment(toRuntimeAttachment(attachment));
  }, [initialDraft, runtime, sending]);

  async function pickAttachments() {
    setPicking(true);
    try {
      const files = await api.pickAttachments();
      if (runtime.thread.composer.getState().attachments.length + files.length > 12)
        throw new Error(text.tooManyAttachments);
      if (!mounted.current) {
        onDraftChange(session.id, { text: "", attachments: files }, true);
        return;
      }
      for (const file of files)
        await runtime.thread.composer.addAttachment(toRuntimeAttachment(file));
    } catch (error) {
      reportError(error);
    } finally {
      setPicking(false);
    }
  }
  async function addFiles(files: File[]) {
    if (child || active || sending) return;
    if (runtime.thread.composer.getState().attachments.length + files.length > 12) {
      reportError(new Error(text.tooManyAttachments));
      return;
    }
    await Promise.all(
      files.map((file) => runtime.thread.composer.addAttachment(file).catch(reportError)),
    );
  }
  async function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    await addFiles(Array.from(event.dataTransfer.files));
  }
  const stop = (id: string) => void api.stop(id).catch(reportError);
  const linkedTurns = new Set(session.messages.map((message) => message.turnId).filter(Boolean));
  const renderTask = (task: (typeof tasks)[number]) => (
    <DelegationCard
      key={task.id}
      task={task}
      language={snapshot.settings.language}
      text={text}
      onSelect={onSelect}
      onStop={stop}
    />
  );
  const attachmentProps = { api, text, reportError };

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root
        className={`wb-conversation ${dragging ? "is-dragging" : ""}`}
        role="region"
        aria-label={session.title}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files") && !child && !active) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => void drop(event)}
      >
        {dragging && (
          <div className="wb-drop-overlay">
            <Paperclip size={28} />
            <strong>{text.dropFiles}</strong>
          </div>
        )}
        {child && (
          <div className="wb-child-banner">
            <button
              type="button"
              className="wb-text-button"
              onClick={() => session.parentSessionId && onSelect(session.parentSessionId)}
            >
              <ArrowLeft size={15} />
              {text.backToParent}
            </button>
            <span>{text.childAgent}</span>
          </div>
        )}
        <ThreadPrimitive.Viewport className="wb-chat-scroll" autoScroll>
          <div className="wb-thread">
            <ThreadPrimitive.Empty>
              <div className="wb-conversation-empty">
                <div className="wb-agent-symbol">
                  <AgentIcon backend={session.backend} size={34} />
                </div>
                <h2>{text.sessionEmpty}</h2>
                <p>{text.sessionEmptyDescription}</p>
                {!child && canDelegate && <p className="wb-muted">{text.delegationHint}</p>}
                {!child && restricted && <p className="wb-muted">{text.delegationRestricted}</p>}
              </div>
            </ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages>
              {({ message }) => {
                const native = message.metadata.custom.native as WorkbenchMessage | undefined;
                const index = session.messages.findIndex((item) => item.id === message.id);
                const lastInTurn =
                  native?.turnId && session.messages[index + 1]?.turnId !== native.turnId;
                return (
                  <>
                    <MessagePrimitive.Root className={`wb-message wb-message-${message.role}`}>
                      <div className="wb-message-meta">
                        {message.role === "assistant" && (
                          <AgentIcon backend={session.backend} size={18} />
                        )}
                        <strong>
                          {message.role === "user"
                            ? text.you
                            : message.role === "system"
                              ? text.system
                              : BACKEND_LABELS[session.backend]}
                        </strong>
                        <time dateTime={message.createdAt.toISOString()}>
                          {new Intl.DateTimeFormat(undefined, {
                            hour: "2-digit",
                            minute: "2-digit",
                          }).format(message.createdAt)}
                        </time>
                        <MessageCopy text={text} />
                      </div>
                      <MessageContent text={text} />
                      <div className="wb-message-attachments">
                        <MessagePrimitive.Attachments>
                          {() => <ConversationAttachment {...attachmentProps} />}
                        </MessagePrimitive.Attachments>
                      </div>
                    </MessagePrimitive.Root>
                    {lastInTurn &&
                      tasks.filter((task) => task.parentTurnId === native.turnId).map(renderTask)}
                  </>
                );
              }}
            </ThreadPrimitive.Messages>
            {tasks.filter((task) => !linkedTurns.has(task.parentTurnId)).map(renderTask)}
            {active && (
              <div className="wb-working-line" role="status">
                <LoaderCircle size={14} className="wb-spin" />
                {statusLabel(session.status, snapshot.settings.language)}
              </div>
            )}
            {approvals.map((request) => (
              <ApprovalCard
                key={request.id}
                request={request}
                text={text}
                respond={(id, answer) => api.respondApproval(id, answer)}
              />
            ))}
            {session.status === "interrupted" && (
              <div className="wb-inline-notice">{text.taskInterrupted}</div>
            )}
            {session.error && (
              <p className="wb-session-error" role="alert">
                {session.error}
              </p>
            )}
          </div>
          <div className="wb-scroll-bottom-position">
            <ThreadPrimitive.ScrollToBottom
              className="wb-scroll-bottom"
              aria-label={text.scrollToBottom}
            >
              <ArrowDown size={16} />
            </ThreadPrimitive.ScrollToBottom>
          </div>
        </ThreadPrimitive.Viewport>
        <div className="wb-composer-area">
          {!child && !backend?.available && (
            <p className="wb-composer-notice">{text.backendUnavailable}</p>
          )}
          {child ? (
            <div className="wb-child-footer">
              <p>{text.childReadOnly}</p>
              {active && (
                <button
                  type="button"
                  className="wb-button"
                  onClick={() => stop(session.id)}
                  disabled={session.status === "stopping"}
                >
                  <Square size={13} />
                  {text.stopChild}
                </button>
              )}
            </div>
          ) : (
            <ComposerPrimitive.Root className="wb-composer">
              <fieldset className="wb-composer-attachments" aria-label={text.selectedFiles}>
                <ComposerPrimitive.Attachments>
                  {() => (
                    <ConversationAttachment
                      {...attachmentProps}
                      editable
                      disabled={active || sending}
                    />
                  )}
                </ComposerPrimitive.Attachments>
              </fieldset>
              <ComposerPrimitive.Input
                aria-label={placeholder}
                placeholder={placeholder}
                minRows={2}
                maxRows={7}
                disabled={active || sending}
                addAttachmentOnPaste={false}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files);
                  if (files.length) {
                    event.preventDefault();
                    void addFiles(files);
                  }
                }}
              />
              <div className="wb-composer-toolbar">
                <div className="wb-composer-context">
                  <button
                    type="button"
                    className="wb-icon-button"
                    aria-label={text.attach}
                    title={text.attach}
                    onClick={() => void pickAttachments()}
                    disabled={active || sending || picking}
                  >
                    {picking ? (
                      <LoaderCircle size={18} className="wb-spin" />
                    ) : (
                      <Paperclip size={18} />
                    )}
                  </button>
                  <span className="wb-agent-label">
                    <AgentIcon backend={session.backend} size={16} />
                    {BACKEND_LABELS[session.backend]}
                  </span>
                </div>
                <div className="wb-composer-right">
                  <ContextDisplay usage={session.contextUsage} text={text} />
                  {active || sending ? (
                    <ComposerPrimitive.Cancel
                      className="wb-send-button wb-stop-button"
                      aria-label={text.stop}
                      disabled={session.status === "stopping" || sending}
                    >
                      <Square size={14} fill="currentColor" />
                    </ComposerPrimitive.Cancel>
                  ) : (
                    <ComposerPrimitive.Send className="wb-send-button" aria-label={text.send}>
                      <ArrowUp size={19} />
                    </ComposerPrimitive.Send>
                  )}
                </div>
              </div>
              <ComposerConfiguration
                session={session}
                snapshot={snapshot}
                api={api}
                text={text}
                disabled={active || sending}
                onBusy={setConfiguring}
                reportError={reportError}
              />
            </ComposerPrimitive.Root>
          )}
          {!child && (
            <div className="wb-composer-caption">
              <span>
                {active
                  ? text.workingHelp
                  : session.status === "interrupted"
                    ? text.stoppedHelp
                    : text.composerHelp}
              </span>
              <span>{text.nextTurnConfiguration}</span>
            </div>
          )}
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
