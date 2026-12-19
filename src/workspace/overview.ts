import type { Overview } from "../workbench";
import { reuseRows } from "../records";

export function reconcileOverview(previous: Overview, incoming: Overview): Overview {
  if (previous.runtimeId !== incoming.runtimeId) return incoming;
  return {
    ...incoming,
    projects: reuseRows(previous.projects, incoming.projects, (project) => project.id),
    sessions: reuseRows(previous.sessions, incoming.sessions, (session) => session.id),
    collaboration: reuseRows(previous.collaboration, incoming.collaboration, (member) => member.sessionId),
  };
}
