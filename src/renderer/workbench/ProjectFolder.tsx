import {
  Folder,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  SquarePen,
  X,
} from "lucide-react";
import { memo } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/renderer/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/renderer/components/ui/dropdown-menu";
import { BACKEND_LABELS, type WorkbenchProject, type WorkbenchSession } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { isActive, statusLabel, type UIStrings } from "./strings";

type ProjectSessions = { visible: WorkbenchSession[]; active: boolean };
export const emptyProjectSessions: ProjectSessions = { visible: [], active: false };

// Team members are reached through their lead's team graph; delegated children
// live in the status panel. Both still count as active for project removal.
export function indexProjectSessions(sessions: WorkbenchSession[], query: string) {
  const projects = new Map<string, WorkbenchSession[]>();
  for (const session of sessions) {
    const group = projects.get(session.projectId);
    if (group) group.push(session);
    else projects.set(session.projectId, [session]);
  }
  const result = new Map<string, ProjectSessions>();
  for (const [projectId, group] of projects) {
    result.set(projectId, {
      visible: group
        .filter(
          (session) =>
            session.archivedAt === undefined &&
            !session.parentSessionId &&
            !session.teamLeadSessionId &&
            session.teamRole !== "teammate" &&
            (!query || session.title.toLocaleLowerCase().includes(query)),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
      active: group.some((session) => isActive(session.status)),
    });
  }
  return result;
}

interface SessionActions {
  text: UIStrings;
  language: string;
  onSelect(id: string): void;
  onMenuChange(menu: string | null): void;
  onRename(session: WorkbenchSession): void;
  onArchive(session: WorkbenchSession): void;
  onDelete(session: WorkbenchSession): void;
}

const SessionRow = memo(function SessionRow({
  session,
  selected,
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
  selected: boolean;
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
        title={`${BACKEND_LABELS[session.backend]} · ${session.title}`}
        aria-current={selected ? "page" : undefined}
      >
        <AgentIcon backend={session.backend} size={15} />
        <span>{session.title}</span>
      </Button>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => onMenuChange(open ? `session:${session.id}` : null)}
      >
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

export const ProjectFolder = memo(function ProjectFolder({
  project,
  sessions,
  unread,
  current,
  collapsed,
  searching,
  selectedId,
  menu,
  text,
  language,
  onToggle,
  onSelect,
  onMenuChange,
  onNewSession,
  onRename,
  onArchive,
  onDelete,
  onOpenFolder,
  onEdit,
  onRemove,
}: SessionActions & {
  project: WorkbenchProject;
  sessions: ProjectSessions;
  unread: ReadonlySet<string>;
  current: boolean;
  collapsed: boolean;
  searching: boolean;
  selectedId: string | null;
  menu: string | null;
  onToggle(id: string, open: boolean): void;
  onNewSession(id: string): void;
  onOpenFolder(path: string): void;
  onEdit(project: WorkbenchProject): void;
  onRemove(project: WorkbenchProject): void;
}) {
  const hasUnread = sessions.visible.some((session) => unread.has(session.id));
  return (
    <section className={`wb-project-group ${collapsed ? "is-collapsed" : ""}`}>
      <Collapsible
        open={!collapsed}
        onOpenChange={(open) => {
          if (!searching) onToggle(project.id, open);
        }}
        className="wb-project-collapsible"
      >
        <div className={`wb-project-heading ${current ? "is-current" : ""}`}>
          <CollapsibleTrigger
            className="wb-project-toggle"
            data-project-id={project.id}
            title={project.path}
            aria-label={project.name}
            aria-controls={`project-sessions-${project.id}`}
            onClick={(event) => {
              if (!collapsed && document.activeElement?.closest(".wb-project-content"))
                event.currentTarget.focus();
              onMenuChange(null);
            }}
          >
            <span className="wb-project-icon" aria-hidden="true">
              {project.icon ? (
                <img src={project.icon} alt="" draggable={false} />
              ) : collapsed ? (
                <Folder size={16} />
              ) : (
                <FolderOpen size={16} />
              )}
            </span>
            <span className="wb-project-name">{project.name}</span>
          </CollapsibleTrigger>
          <Button
            variant="unstyled"
            size="unstyled"
            type="button"
            className="wb-icon-button wb-project-add"
            aria-label={`${text.newSession}: ${project.name}`}
            onClick={() => onNewSession(project.id)}
          >
            <SquarePen size={14} />
          </Button>
          <DropdownMenu
            open={menu === `project:${project.id}`}
            onOpenChange={(open) => onMenuChange(open ? `project:${project.id}` : null)}
          >
            <DropdownMenuTrigger
              className={`wb-icon-button wb-project-actions-trigger${hasUnread ? " is-unread" : ""}`}
              aria-label={`${text.projectOptions}: ${project.name}`}
              aria-description={hasUnread ? text.projectUnread : undefined}
            >
              {hasUnread && <span className="wb-project-unread-dot" aria-hidden="true" />}
              <MoreHorizontal size={15} className="wb-project-more" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="wb-menu-content">
              <DropdownMenuItem onClick={() => onEdit(project)}>
                <Pencil size={14} />
                {text.editProject}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onOpenFolder(project.path)}>
                <FolderOpen size={14} />
                {text.openFolder}
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={sessions.active}
                title={sessions.active ? text.stopBeforeRemove : undefined}
                onClick={() => onRemove(project)}
              >
                <X size={14} />
                {text.removeProject}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CollapsibleContent
          id={`project-sessions-${project.id}`}
          className="wb-project-content"
          keepMounted
        >
          <div className="wb-project-sessions">
            {sessions.visible.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                selected={session.id === selectedId}
                menuOpen={menu === `session:${session.id}`}
                unread={unread.has(session.id)}
                text={text}
                language={language}
                onSelect={onSelect}
                onMenuChange={onMenuChange}
                onRename={onRename}
                onArchive={onArchive}
                onDelete={onDelete}
              />
            ))}
            {sessions.visible.length === 0 && (
              <p className="wb-sidebar-empty">{searching ? text.noMatches : text.noSessions}</p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
});
