import { ArrowRight, ChevronDown, ScrollText, UserRound } from "lucide-react";
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Markdown } from "@/renderer/components/markdown";
import type { TeamMember, TeamMessage, WorkbenchSettings } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import type { UIStrings } from "./strings";

function toggleMessage(event: MouseEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    window.getSelection()?.isCollapsed === false ||
    (event.target instanceof Element &&
      event.target.closest(
        "button, a, input, textarea, select, summary, [role='button'], [role='link'], [contenteditable='true']",
      ))
  )
    return;
  // The native button remains the keyboard entry point; the whole row is its pointer target.
  event.currentTarget.querySelector<HTMLButtonElement>(".wb-team-message-expand")?.click();
}

function MessageContent({
  body,
  summary,
  expanded,
  label,
  visible,
  text,
  onToggle,
}: {
  body: string;
  summary?: string;
  expanded: boolean;
  label: string;
  visible: boolean;
  text: UIStrings;
  onToggle(): void;
}) {
  const contentId = useId();
  const content = useRef<HTMLDivElement>(null);
  const markdown = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const container = content.current;
    const inner = markdown.current;
    if (!visible || !container || !inner) return;
    const measure = () => {
      // Measure the rendered Markdown, including late code highlighting or images.
      if (container.clientWidth)
        setOverflowing(
          inner.scrollHeight > Number.parseFloat(getComputedStyle(container).lineHeight) * 3 + 1,
        );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [visible]);
  const toggleLabel = expanded ? text.teamCollapseMessage : text.teamExpandMessage;
  return (
    <div className="wb-team-message-copy">
      <div
        ref={content}
        id={contentId}
        className="wb-team-message-content"
        data-expanded={expanded}
      >
        <div ref={markdown} className="wb-team-markdown" inert={!expanded && overflowing}>
          {summary && summary.trim() !== body.trim() && (
            <p className="wb-team-message-summary">{summary}</p>
          )}
          <Markdown mode="static" isAnimating={false}>
            {body}
          </Markdown>
        </div>
      </div>
      {(overflowing || expanded) && (
        <button
          type="button"
          className="wb-team-message-expand"
          aria-label={`${toggleLabel}: ${label}`}
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={onToggle}
        >
          {toggleLabel}
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** Messages and the optional minutes share the graph's single scroll container. */
export function TeamMessages({
  id,
  visible,
  scrollRef,
  teamName,
  members,
  messages,
  minutes,
  selection,
  loading,
  failed,
  language,
  text,
  onRetry,
  onSelectMember,
}: {
  id: string;
  visible: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  teamName: string;
  members: TeamMember[];
  messages: TeamMessage[];
  minutes?: string;
  selection: { messageId: string } | null;
  loading: boolean;
  failed: boolean;
  language: WorkbenchSettings["language"];
  text: UIStrings;
  onRetry(): void;
  onSelectMember(id: string): void;
}) {
  const ordered = useMemo(
    () => [...messages].sort((a, b) => a.createdAt - b.createdAt),
    [messages],
  );
  const byName = useMemo(() => new Map(members.map((member) => [member.name, member])), [members]);
  const list = useRef<HTMLOListElement>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const following = useRef(false);
  const lastSelection = useRef<typeof selection>(null);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!visible || !container || ordered.length === 0) return;
    if (selection && selection !== lastSelection.current) {
      const item = items.current.get(selection.messageId);
      if (!item) return;
      following.current = false;
      const key = `message:${selection.messageId}`;
      if (!expanded.has(key)) {
        setExpanded((current) => new Set(current).add(key));
        return;
      }
      // Expand first, then position within the team page, never the conversation.
      container.scrollTop +=
        item.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
    } else if (following.current) {
      container.scrollTop = container.scrollHeight;
    }
    lastSelection.current = selection;
  }, [ordered, visible, selection, expanded, scrollRef]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!visible || !container || !list.current) return;
    const onScroll = () => {
      following.current =
        container.scrollTop > 0 &&
        container.scrollHeight - container.clientHeight - container.scrollTop < 48;
    };
    const observer = new ResizeObserver(() => {
      if (following.current) container.scrollTop = container.scrollHeight;
    });
    observer.observe(list.current);
    container.addEventListener("scroll", onScroll);
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", onScroll);
    };
  }, [visible, scrollRef]);

  function toggle(key: string) {
    following.current = false;
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const displayName = (name: string) => (name === "user" ? text.you : name);
  function participant(name: string) {
    const member = byName.get(name);
    return member ? (
      <button
        type="button"
        className="wb-team-participant"
        title={member.name}
        aria-label={`${text.teamOpenConversation}: ${member.name}`}
        onClick={() => onSelectMember(member.sessionId)}
      >
        {member.name}
      </button>
    ) : (
      <span className="wb-team-participant" title={displayName(name)}>
        {displayName(name)}
      </span>
    );
  }

  return (
    <section
      id={id}
      className="wb-team-messages"
      aria-label={text.teamActivity}
      aria-busy={loading}
    >
      {failed && (
        <div className="wb-team-load-error" role="alert">
          <span>{text.teamLoadFailed}</span>
          <button type="button" onClick={onRetry}>
            {text.retry}
          </button>
        </div>
      )}
      {loading && (
        <p className="wb-team-empty" role="status">
          {text.teamLoadingMessages}
        </p>
      )}
      {!loading && !failed && ordered.length === 0 && !minutes?.trim() && (
        <p className="wb-team-empty">
          {members.length === 1 ? text.teamOnlyLead : text.teamNoMessages}
        </p>
      )}
      <ol className="wb-team-message-list" ref={list} aria-label={text.teamActivity}>
        {minutes?.trim() && (
          <li className="wb-team-message wb-team-minutes">
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: The native expand button supplies equivalent keyboard activation for this compound row. */}
            <article
              className="wb-team-message-entry"
              aria-label={text.teamMinutes}
              onClick={toggleMessage}
            >
              <header className="wb-team-message-head">
                <span className="wb-team-message-avatar" aria-hidden="true">
                  <ScrollText size={28} />
                </span>
                <span className="wb-team-message-route wb-team-minutes-title">
                  {text.teamMinutes}
                </span>
                <span className="wb-team-message-time" title={teamName}>
                  {teamName}
                </span>
              </header>
              <MessageContent
                body={minutes}
                expanded={expanded.has("minutes")}
                label={text.teamMinutes}
                visible={visible}
                text={text}
                onToggle={() => toggle("minutes")}
              />
            </article>
          </li>
        )}
        {ordered.map((message) => {
          const date = new Date(message.createdAt);
          const sender = byName.get(message.from);
          const kind =
            message.kind === "task"
              ? text.teamTaskMessage
              : message.kind === "system"
                ? text.teamSystemMessage
                : message.kind === "shutdown"
                  ? text.teamShutdownMessage
                  : null;
          const key = `message:${message.id}`;
          return (
            <li
              key={message.id}
              id={`${id}-${message.id}`}
              ref={(element) => {
                if (element) items.current.set(message.id, element);
                else items.current.delete(message.id);
              }}
              className="wb-team-message"
              data-message-id={message.id}
              data-selected={selection?.messageId === message.id}
            >
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: The native expand button supplies equivalent keyboard activation for this compound row. */}
              <article className="wb-team-message-entry" onClick={toggleMessage}>
                <header className="wb-team-message-head">
                  <span className="wb-team-message-avatar" aria-hidden="true">
                    {sender ? (
                      <AgentIcon backend={sender.backend} size={32} />
                    ) : (
                      <UserRound size={28} />
                    )}
                  </span>
                  <div className="wb-team-message-route">
                    {participant(message.from)}
                    <ArrowRight size={12} aria-hidden="true" />
                    {participant(message.to)}
                    {kind && <span className="wb-team-message-kind">{kind}</span>}
                  </div>
                  <time
                    className="wb-team-message-time"
                    dateTime={date.toISOString()}
                    title={date.toLocaleString(language)}
                  >
                    {date.toLocaleString(language, {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                      hour12: false,
                    })}
                  </time>
                  <span
                    className="wb-team-message-status"
                    data-pending={message.deliveredAt === undefined}
                  >
                    {message.deliveredAt === undefined
                      ? text.teamMessagePending
                      : text.teamMessageDelivered}
                  </span>
                </header>
                <MessageContent
                  body={message.text}
                  summary={message.summary}
                  expanded={expanded.has(key)}
                  label={`${displayName(message.from)} → ${displayName(message.to)}`}
                  visible={visible}
                  text={text}
                  onToggle={() => toggle(key)}
                />
              </article>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
