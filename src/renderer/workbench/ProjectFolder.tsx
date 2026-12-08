import { Folder, FolderOpen, MoreHorizontal, Pencil, SquarePen, X } from "lucide-react";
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
import type { WorkbenchProject } from "@/shared/workbench";
import { type SessionActions, SessionRow } from "./SessionRow";
import type { ProjectSessions } from "./sessionGroups";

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
                menuKey={`session:${session.id}`}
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
