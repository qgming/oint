import type { CollaborationMembershipView, Overview, Project, Session } from "../workbench";
import { reuseRows } from "../records";

// The bridge emits fresh DTO objects on every read. These comparators mirror the
// generated views field by field so unchanged rows keep their previous identity
// without the generic for-in walk in sameRecord.
function sameProject(previous: Project, incoming: Project): boolean {
  return previous === incoming || previous.id === incoming.id && previous.name === incoming.name
    && previous.path === incoming.path && previous.icon === incoming.icon;
}

function sameSession(previous: Session, incoming: Session): boolean {
  return previous === incoming || previous.id === incoming.id && previous.projectId === incoming.projectId
    && previous.title === incoming.title && previous.backend === incoming.backend
    && previous.model === incoming.model && previous.reasoningEffort === incoming.reasoningEffort
    && previous.permissionMode === incoming.permissionMode && previous.sessionMode === incoming.sessionMode
    && previous.executionMode === incoming.executionMode
    && previous.status === incoming.status && previous.createdAt === incoming.createdAt
    && previous.updatedAt === incoming.updatedAt && previous.archived === incoming.archived
    && (previous.ownerKind ?? null) === (incoming.ownerKind ?? null)
    && (previous.ownerId ?? null) === (incoming.ownerId ?? null)
    && (previous.notice ?? null) === (incoming.notice ?? null)
    && (previous.collaborationRootId ?? null) === (incoming.collaborationRootId ?? null);
}

function sameMembership(previous: CollaborationMembershipView, incoming: CollaborationMembershipView): boolean {
  return previous === incoming || previous.rootId === incoming.rootId && previous.sessionId === incoming.sessionId
    && previous.name === incoming.name && previous.backend === incoming.backend
    && previous.member === incoming.member && previous.stopped === incoming.stopped
    && previous.status === incoming.status;
}

export function reconcileOverview(previous: Overview, incoming: Overview): Overview {
  if (previous.runtimeId !== incoming.runtimeId) return incoming;
  return {
    ...incoming,
    projects: reuseRows(previous.projects, incoming.projects, (project) => project.id, sameProject),
    sessions: reuseRows(previous.sessions, incoming.sessions, (session) => session.id, sameSession),
    collaboration: reuseRows(previous.collaboration, incoming.collaboration, (member) => member.sessionId, sameMembership),
  };
}
