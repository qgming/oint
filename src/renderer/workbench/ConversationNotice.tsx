import { Popover } from "@base-ui/react/popover";
import {
  Archive,
  ArrowLeftRight,
  Bot,
  Check,
  CircleAlert,
  CircleDot,
  CirclePause,
  Copy,
  Info,
  Puzzle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { BACKEND_LABELS, type MessageNotice } from "@/shared/workbench";
import type { UIStrings } from "./strings";

function noticeIcon(kind: MessageNotice["kind"]) {
  switch (kind) {
    case "cancelled":
      return CircleDot;
    case "interrupted":
      return CirclePause;
    case "failed":
      return CircleAlert;
    case "model":
      return ArrowLeftRight;
    case "agent":
    case "agent-mode":
      return Bot;
    case "compaction":
      return Archive;
    case "retry":
      return RefreshCw;
    case "extension":
      return Puzzle;
    case "warning":
      return TriangleAlert;
    default:
      return Info;
  }
}

function withSource(label: string, notice: MessageNotice): string {
  return notice.backend ? `${BACKEND_LABELS[notice.backend]} · ${label}` : label;
}

/** One wording per notice kind, shared by every agent CLI. */
export function noticeLabel(notice: MessageNotice, text: UIStrings): string {
  switch (notice.kind) {
    case "cancelled":
      return text.noticeCancelled;
    case "interrupted":
      return text.noticeInterrupted;
    case "failed":
      return text.noticeFailed;
    case "model":
      return `${text.noticeModel} · ${notice.from || text.noticeDefaultModel} → ${
        notice.to || text.noticeDefaultModel
      }`;
    case "agent":
      return `${text.noticeAgent} · ${notice.from ?? ""} → ${notice.to ?? ""}`;
    case "agent-mode":
      return `${text.noticeAgentMode} · ${notice.from || text.noticeDefaultAgent} → ${
        notice.to || text.noticeDefaultAgent
      }`;
    case "compaction":
      return withSource(text.noticeCompaction, notice);
    case "retry":
      return withSource(text.noticeRetry, notice);
    case "extension":
      return withSource(text.noticeExtension, notice);
    case "warning":
      return withSource(text.noticeWarning, notice);
    default:
      return withSource(text.noticeInfo, notice);
  }
}

function NoticeDetails({
  body,
  text,
  reportError,
}: {
  body: string;
  text: UIStrings;
  reportError(error: unknown): void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
    } catch (error) {
      reportError(error);
    }
  }

  return (
    <Popover.Root
      onOpenChange={(open, event) => {
        // A click copies the detail, including when hover has already opened it.
        if (!open && event.reason === "trigger-press") event.cancel();
      }}
    >
      <Popover.Trigger
        className="wb-notice-details-trigger"
        aria-label={text.noticeDetails}
        openOnHover
        delay={200}
        closeDelay={150}
        onClick={() => void copy()}
      >
        {copied ? <Check aria-hidden="true" /> : <Info aria-hidden="true" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="wb-notice-details-positioner"
          side="top"
          align="center"
          sideOffset={8}
          collisionPadding={12}
        >
          <Popover.Popup
            className="wb-notice-details-popup"
            aria-label={text.noticeDetails}
            initialFocus={(interaction) => interaction === "keyboard"}
          >
            <button
              type="button"
              className="wb-notice-details-copy"
              aria-label={text.noticeCopyDetails}
              onClick={() => void copy()}
            >
              <span className="wb-notice-details-body">{body}</span>
              <span className="wb-notice-details-hint" role="status">
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? text.copied : text.noticeCopyDetails}
              </span>
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Centered divider notices reveal their original detail on hover or click. */
export function ConversationNotice({
  notice,
  text,
  fallback,
  detail,
  alert = false,
  reportError,
}: {
  notice?: MessageNotice;
  text: UIStrings;
  fallback?: string;
  detail?: string;
  alert?: boolean;
  reportError(error: unknown): void;
}) {
  if (!notice) {
    return <p className="text-center text-xs text-muted-foreground">{fallback}</p>;
  }
  const Icon = noticeIcon(notice.kind);
  const body = notice.detail ?? detail;
  return (
    <div className="wb-notice" data-kind={notice.kind} role={alert ? "alert" : "status"}>
      <span className="wb-notice-rule" aria-hidden="true" />
      <span className="wb-notice-label">
        <Icon aria-hidden="true" />
        <span>{noticeLabel(notice, text)}</span>
        {body?.trim() ? (
          <NoticeDetails key={body} body={body} text={text} reportError={reportError} />
        ) : null}
      </span>
      <span className="wb-notice-rule" aria-hidden="true" />
    </div>
  );
}
