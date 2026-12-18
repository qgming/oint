import type { Overview } from "../workbench";
import { sameItems, sameRecord } from "../records";

function reuseRows<Row extends object>(previous: Row[], incoming: Row[], key: (row: Row) => string): Row[] {
  if (previous === incoming || previous.length === 0) return incoming;
  const index = new Map(previous.map((row) => [key(row), row]));
  const rows = incoming.map((row) => {
    const saved = index.get(key(row));
    return saved && sameRecord(saved, row) ? saved : row;
  });
  return sameItems(previous, rows) ? previous : rows;
}

export function reconcileOverview(previous: Overview, incoming: Overview): Overview {
  if (previous.runtimeId !== incoming.runtimeId) return incoming;
  return {
    ...incoming,
    projects: reuseRows(previous.projects, incoming.projects, (project) => project.id),
    sessions: reuseRows(previous.sessions, incoming.sessions, (session) => session.id),
    collaboration: reuseRows(previous.collaboration, incoming.collaboration, (member) => member.sessionId),
  };
}
