import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  GitBranch,
  ImageIcon,
  Paperclip,
  Square,
  X,
} from "lucide-react";
import { type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import {
  type Attachment,
  BACKEND_LABELS,
  type DelegationTask,
  type WorkbenchApi,
  type WorkbenchMessage,
  type WorkbenchSession,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { ApprovalCard } from "./ApprovalCard";
import { Markdown } from "./Markdown";
import { permissionLabel } from "./permissions";
import { fileSize, isActive, statusLabel, type UIStrings } from "./strings";

export interface ConversationDraft {
  text: string;
  attachments: Attachment[];
}

function Message({
  message,
  session,
  text,
  api,
  reportError,
}: {
  message: WorkbenchMessage;
  session: WorkbenchSession;
  text: UIStrings;
  api: WorkbenchApi;
  reportError: (error: unknown) => void;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const speaker =
    message.role === "user"
      ? text.you
      : message.role === "system"
        ? text.system
        : BACKEND_LABELS[session.backend];
  return (
    <article className={`wb-message wb-message-${message.role}`}>
      <div className="wb-message-meta">
        <span className={`wb-speaker-mark wb-speaker-${message.role}`}>
          {message.role === "assistant" ? (
            <AgentIcon backend={session.backend} size={15} />
          ) : message.role === "user" ? (
            <span />
          ) : (
            <GitBranch size={13} />
          )}
        </span>
        <strong>{speaker}</strong>
        <time dateTime={new Date(message.createdAt).toISOString()}>
          {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
            message.createdAt,
          )}
        </time>
        {message.text && (
          <button
            type="button"
            className="wb-icon-button wb-copy"
            aria-label={copied ? text.copied : text.copy}
            onClick={() => void copy()}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        )}
      </div>
      {message.reasoning && (
        <details className="wb-reasoning">
          <summary>
            <ChevronRight size={13} />
            {text.reasoning}
          </summary>
          <div>{message.reasoning}</div>
        </details>
      )}
      {message.text &&
        (message.role === "user" ? (
          <p className="wb-user-text">{message.text}</p>
        ) : (
          <Markdown text={message.text} />
        ))}
      {message.attachments && message.attachments.length > 0 && (
        <div className="wb-message-attachments">
          {message.attachments.map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              title={attachment.path}
              className="wb-attachment"
              onClick={() => void api.openPath(attachment.path).catch(reportError)}
            >
              {attachment.mimeType.startsWith("image/") ? (
                <ImageIcon size={15} />
              ) : (
                <File size={15} />
              )}
              <span>{attachment.name}</span>
              <small>{fileSize(attachment.size)}</small>
            </button>
          ))}
        </div>
      )}
      {message.tools && message.tools.length > 0 && (
        <div className="wb-tools">
          {message.tools.map((tool) => (
            <details className="wb-tool" key={tool.id}>
              <summary>
                <span className={`wb-status-dot status-${tool.status}`} />
                <span className="wb-tool-name">{tool.name}</span>
                <span className="wb-tool-input-preview">{tool.input.slice(0, 85)}</span>
                <ChevronDown size={13} />
              </summary>
              <div className="wb-tool-detail">
                {tool.input && (
                  <>
                    <small>{text.input}</small>
                    <pre>{tool.input}</pre>
                  </>
                )}
                {tool.output && (
                  <>
                    <small>{text.output}</small>
                    <pre>{tool.output}</pre>
                  </>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
    </article>
  );
}

function DelegationCard({
  task,
  language,
  text,
  onSelect,
  onStop,
}: {
  task: DelegationTask;
  language: string;
  text: UIStrings;
  onSelect: (id: string) => void;
  onStop: (id: string) => void;
}) {
  return (
    <section className={`wb-delegation task-${task.status}`}>
      <div className="wb-delegation-top">
        <AgentIcon backend={task.backend} size={18} />
        <strong>{BACKEND_LABELS[task.backend]}</strong>
        <span>{text.childAgent}</span>
        <span className={`wb-status status-${task.status}`}>
          <span className="wb-status-dot" />
          {statusLabel(task.status, language)}
        </span>
      </div>
      <p>{task.task}</p>
      {task.result && (
        <details className="wb-task-result" open={task.status === "failed"}>
          <summary>{text.result}</summary>
          <Markdown text={task.result} />
        </details>
      )}
      <div className="wb-delegation-actions">
        <button
          type="button"
          className="wb-text-button"
          onClick={() => onSelect(task.childSessionId)}
        >
          {text.openChild}
          <ChevronRight size={14} />
        </button>
        {isActive(task.status) && (
          <button
            type="button"
            className="wb-text-button wb-danger-text"
            onClick={() => onStop(task.childSessionId)}
            disabled={task.status === "stopping"}
          >
            <Square size={11} />
            {text.stopChild}
          </button>
        )}
      </div>
    </section>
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
  onSelect: (id: string) => void;
  reportError: (error: unknown) => void;
  initialDraft?: ConversationDraft;
  onDraftChange: (sessionId: string, draft: ConversationDraft) => void;
}) {
  const [draft, setDraft] = useState(initialDraft?.text ?? "");
  const [attachments, setAttachments] = useState<Attachment[]>(initialDraft?.attachments ?? []);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const active = isActive(session.status);
  const child = Boolean(session.parentSessionId);
  const tasks = snapshot.tasks
    .filter((task) => task.parentSessionId === session.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  const childIds = new Set(
    tasks.filter((task) => isActive(task.status)).map((task) => task.childSessionId),
  );
  const approvals = snapshot.approvals.filter(
    (request) => request.sessionId === session.id || childIds.has(request.sessionId),
  );
  const backend = snapshot.backends.find((item) => item.id === session.backend);
  const restrictedDelegation =
    (session.backend === "claude" && session.permissionMode === "plan") ||
    (session.backend === "codex" && ["read-only", ":read-only"].includes(session.permissionMode));
  const canDelegate = backend?.capabilities.delegation && !restrictedDelegation;
  const placeholder = canDelegate ? text.placeholder : text.simplePlaceholder;
  const messageTail = session.messages.at(-1);

  useEffect(() => {
    onDraftChange(session.id, { text: draft, attachments });
  }, [onDraftChange, session.id, draft, attachments]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Scroll follows rendered message changes while respecting the user's scroll position.
  useEffect(() => {
    if (stick.current) bottom.current?.scrollIntoView({ block: "end", behavior: "instant" });
  }, [
    messageTail?.text,
    messageTail?.reasoning,
    messageTail?.tools,
    session.messages.length,
    approvals.length,
    tasks.length,
    session.status,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Textarea measurement must run after each draft update reaches the DOM.
  useEffect(() => {
    const element = composer.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [draft]);

  function addAttachments(incoming: Attachment[]) {
    setAttachments((previous) => {
      const paths = new Set(previous.map((item) => item.path));
      return [...previous, ...incoming.filter((item) => !paths.has(item.path))];
    });
  }

  async function pickAttachments() {
    try {
      addAttachments(await api.pickAttachments());
    } catch (error) {
      reportError(error);
    }
  }

  async function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (child || active) return;
    try {
      const paths = Array.from(event.dataTransfer.files)
        .map((file) => api.filePath(file))
        .filter(Boolean);
      if (paths.length) addAttachments(await api.importAttachments(paths));
    } catch (error) {
      reportError(error);
    }
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (
      child ||
      active ||
      sending ||
      !backend?.available ||
      (!draft.trim() && attachments.length === 0)
    )
      return;
    setSending(true);
    const sentDraft = draft;
    const sentAttachments = attachments;
    setDraft("");
    setAttachments([]);
    stick.current = true;
    try {
      await api.send({
        sessionId: session.id,
        text: sentDraft.trim(),
        attachments: sentAttachments,
      });
    } catch (error) {
      setDraft(sentDraft);
      setAttachments(sentAttachments);
      onDraftChange(session.id, { text: sentDraft, attachments: sentAttachments });
      reportError(error);
    } finally {
      setSending(false);
      composer.current?.focus();
    }
  }

  function stop(id = session.id) {
    void api.stop(id).catch(reportError);
  }
  const linkedTurns = new Set(session.messages.map((message) => message.turnId).filter(Boolean));

  return (
    <section
      aria-label={session.title}
      className={`wb-conversation ${dragging ? "is-dragging" : ""}`}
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
      <div
        className="wb-chat-scroll"
        ref={scroll}
        onScroll={() => {
          const element = scroll.current;
          if (element)
            stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96;
        }}
      >
        <div className="wb-thread">
          {session.messages.length === 0 && (
            <div className="wb-conversation-empty">
              <div className="wb-agent-symbol">
                <AgentIcon backend={session.backend} size={32} />
              </div>
              <h2>{text.sessionEmpty}</h2>
              <p>{text.sessionEmptyDescription}</p>
              {!child && canDelegate && <p className="wb-muted">{text.delegationHint}</p>}
              {!child && restrictedDelegation && (
                <p className="wb-muted">{text.delegationRestricted}</p>
              )}
            </div>
          )}
          {session.messages.map((message, index) => {
            const isLastInTurn =
              message.turnId && session.messages[index + 1]?.turnId !== message.turnId;
            return (
              <div key={message.id}>
                <Message
                  message={message}
                  session={session}
                  text={text}
                  api={api}
                  reportError={reportError}
                />
                {isLastInTurn &&
                  tasks
                    .filter((task) => task.parentTurnId === message.turnId)
                    .map((task) => (
                      <DelegationCard
                        key={task.id}
                        task={task}
                        language={snapshot.settings.language}
                        text={text}
                        onSelect={onSelect}
                        onStop={stop}
                      />
                    ))}
              </div>
            );
          })}
          {tasks
            .filter((task) => !linkedTurns.has(task.parentTurnId))
            .map((task) => (
              <DelegationCard
                key={task.id}
                task={task}
                language={snapshot.settings.language}
                text={text}
                onSelect={onSelect}
                onStop={stop}
              />
            ))}
          {active &&
            session.status !== "waiting-approval" &&
            session.status !== "waiting-child" && (
              <div className="wb-working-line" role="status">
                <span className={`wb-status-dot status-${session.status}`} />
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
          <div ref={bottom} />
        </div>
      </div>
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
                onClick={() => stop()}
                disabled={session.status === "stopping"}
              >
                <Square size={13} />
                {session.status === "stopping"
                  ? statusLabel(session.status, snapshot.settings.language)
                  : text.stopChild}
              </button>
            )}
          </div>
        ) : (
          <form className="wb-composer" onSubmit={(event) => void send(event)}>
            {attachments.length > 0 && (
              <fieldset className="wb-composer-attachments" aria-label={text.selectedFiles}>
                {attachments.map((attachment) => (
                  <div className="wb-attachment" key={attachment.id}>
                    {attachment.mimeType.startsWith("image/") ? (
                      <ImageIcon size={15} />
                    ) : (
                      <File size={15} />
                    )}
                    <span title={attachment.path}>{attachment.name}</span>
                    <small>{fileSize(attachment.size)}</small>
                    <button
                      type="button"
                      className="wb-icon-button"
                      aria-label={`${text.removeAttachment}: ${attachment.name}`}
                      onClick={() =>
                        setAttachments((previous) =>
                          previous.filter((item) => item.id !== attachment.id),
                        )
                      }
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </fieldset>
            )}
            <textarea
              ref={composer}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={placeholder}
              placeholder={placeholder}
              rows={2}
              disabled={active || sending}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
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
                  disabled={active || sending}
                >
                  <Paperclip size={18} />
                </button>
                <span className="wb-agent-label">
                  <AgentIcon backend={session.backend} size={16} />
                  {BACKEND_LABELS[session.backend]}
                </span>
                {session.model && (
                  <span className="wb-model-tag" title={session.model}>
                    {session.model}
                  </span>
                )}
              </div>
              {active ? (
                <button
                  type="button"
                  className="wb-send-button wb-stop-button"
                  aria-label={text.stop}
                  title={text.stop}
                  disabled={session.status === "stopping"}
                  onClick={() => stop()}
                >
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="wb-send-button"
                  aria-label={text.send}
                  title={text.send}
                  disabled={
                    sending || (!draft.trim() && attachments.length === 0) || !backend?.available
                  }
                >
                  <ArrowUp size={19} />
                </button>
              )}
            </div>
          </form>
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
            {session.permissionMode && (
              <span title={text.permission}>
                {permissionLabel(session.backend, session.permissionMode, text)}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
