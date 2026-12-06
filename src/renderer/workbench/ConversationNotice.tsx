import {
  Archive,
  ArrowLeftRight,
  Bot,
  CircleAlert,
  CircleDot,
  CirclePause,
  Info,
  Puzzle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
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

/**
 * A centered divider notice. Native CLI notices keep their detail below the
 * label so every backend gets the same structure and iconography.
 */
export function ConversationNotice({
  notice,
  text,
  fallback,
  detail,
  alert = false,
}: {
  notice?: MessageNotice;
  text: UIStrings;
  fallback?: string;
  detail?: string;
  alert?: boolean;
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
      </span>
      <span className="wb-notice-rule" aria-hidden="true" />
      {body ? <p className="wb-notice-detail">{body}</p> : null}
    </div>
  );
}
