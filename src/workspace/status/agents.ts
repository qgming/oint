import { descendantAgents, descendantNativeAgents, type CollaborationState, type Delegation } from "../../collaboration/types";
import { nativeSelection } from "../../collaboration/native/types";
import { agentDisplayName } from "../../collaboration/agent-name";

export interface StatusAgent {
  id: string;
  selection: string;
  name: string;
  backend: string;
  status: string;
  native: boolean;
  member: boolean;
  parentName: string;
  startedAt?: number;
  completedAt?: number | null;
}

export function statusActive(status: string) {
  return ["running", "busy", "queued", "dispatching", "starting", "pendingInit", "waiting", "awaitingApproval", "waiting-approval", "waiting-child", "waiting_child", "stopping"].includes(status);
}

export function statusAgentName(name: string) {
  return agentDisplayName(name) || name;
}

export function statusAgents(state: CollaborationState | null, sessionId: string): StatusAgent[] {
  const parentName = (parent: string) => {
    const name = parent !== sessionId ? state?.agents.find((agent) => agent.id === parent)?.name ?? "" : "";
    return name ? statusAgentName(name) : "";
  };
  const delegated = descendantAgents(state, sessionId).map((agent): StatusAgent => {
    const task = state?.tasks.filter((task) => task.childSessionId === agent.id).reduce<Delegation | undefined>((latest, task) => !latest || task.createdAt >= latest.createdAt ? task : latest, undefined);
    return {
      id: agent.id, selection: agent.id, name: statusAgentName(agent.name), backend: agent.backend, status: agent.status,
      native: false, member: agent.member, parentName: parentName(agent.parent),
      startedAt: task?.createdAt, completedAt: statusActive(agent.status) ? undefined : task?.finishedAt,
    };
  });
  const native = descendantNativeAgents(state, sessionId).map((agent): StatusAgent => ({
    id: agent.id, selection: nativeSelection(agent), name: statusAgentName(agent.name), backend: agent.backend, status: agent.status,
    native: true, member: false, parentName: parentName(agent.owner), startedAt: agent.startedAt,
    completedAt: ["completed", "failed", "interrupted", "cancelled", "stopped", "errored", "error", "notFound"].includes(agent.status) ? agent.updatedAt : undefined,
  }));
  return [...delegated, ...native].sort((first, second) => Number(statusActive(second.status)) - Number(statusActive(first.status)));
}

export function statusElapsed(entry: StatusAgent, now: number) {
  const end = statusActive(entry.status) ? now : entry.completedAt;
  if (entry.startedAt === undefined || end == null || end < entry.startedAt) return undefined;
  const seconds = Math.floor((end - entry.startedAt) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
