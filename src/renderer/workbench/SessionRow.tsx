import { LoaderCircle, MoreHorizontal } from "lucide-react";
import { memo } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/renderer/components/ui/dropdown-menu";
import { BACKEND_LABELS, type WorkbenchSession } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { isActive, statusLabel, type UIStrings } from "./strings";

export interface SessionActions {
  text: UIStrings;
  language: string;
  onSelect(id: string): void;
  onMenuChange(menu: string | null): void;
  onRename(session: WorkbenchSession): void;
  onArchive(session: WorkbenchSession): void;
  onDelete(session: WorkbenchSession): void;
}

export const SessionRow = memo(function SessionRow({
  session,
  projectName,
  selected,
  menuKey,
  menuOpen,
  unread,
  text,
  language,
  onSelect,
  onMenuChange,
  onRename,
  onArchive,
  onDelete,
}: SessionActions & {
  session: WorkbenchSession;
  projectName?: string;
  selected: boolean;
  menuKey: string;
  menuOpen: boolean;
  unread: boolean;
}) {
  const active = isActive(session.status);
  const showUnread = unread && !active;
  return (
    <div
      data-session-actions={session.id}
      className={`wb-session-row ${selected ? "is-selected" : ""}`}
    >
      <Button
        variant="unstyled"
        size="unstyled"
        type="button"
        data-session-id={session.id}
        className={`wb-session-item ${selected ? "is-selected" : ""}`}
        onClick={() => onSelect(session.id)}
        title={[projectName, BACKEND_LABELS[session.backend], session.title]
          .filter(Boolean)
          .join(" · ")}
        aria-description={projectName}
        aria-current={selected ? "page" : undefined}
      >
        <AgentIcon backend={session.backend} size={15} />
        <span>{session.title}</span>
      </Button>
      <DropdownMenu open={menuOpen} onOpenChange={(open) => onMenuChange(open ? menuKey : null)}>
        <DropdownMenuTrigger
          className={`wb-icon-button wb-session-actions-trigger${active ? " is-active" : ""}${showUnread ? " is-unread" : ""}`}
          aria-label={`${text.sessionOptions}: ${session.title}`}
          aria-description={
            active
              ? statusLabel(session.status, language)
              : showUnread
                ? text.sessionUnread
                : undefined
          }
          data-session-actions-trigger={session.id}
        >
          {active && (
            <LoaderCircle size={15} className="wb-session-running wb-spinning" aria-hidden="true" />
          )}
          {showUnread && <span className="wb-session-unread-dot" aria-hidden="true" />}
          <MoreHorizontal size={15} className="wb-session-more" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wb-menu-content">
          <DropdownMenuItem onClick={() => onRename(session)}>{text.rename}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => onArchive(session)}>
            {text.archiveSession}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            disabled={active}
            title={active ? text.activeSession : undefined}
            onClick={() => onDelete(session)}
          >
            {text.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
});
