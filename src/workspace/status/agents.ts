import { descendantOwners, type CollaborationState, type Delegation } from "../../collaboration/types";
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

const ACTIVE_STATUSES = new Set(["running", "busy", "queued", "dispatching", "starting", "pendingInit", "waiting", "awaitingApproval", "waiting-approval", "waiting-child", "waiting_child", "stopping"]);
const COMPLETED_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled", "stopped", "errored", "error", "notFound"]);

export function statusActive(status: string) {
  return ACTIVE_STATUSES.has(status);
}

export function statusAgentName(name: string) {
  return agentDisplayName(name) || name;
}

export function statusAgents(state: CollaborationState | null, sessionId: string): StatusAgent[] {
  const agentsById = new Map((state?.agents ?? []).map((agent) => [agent.id, agent]));
  const latestTasks = new Map<string, Delegation>();
  for (const task of state?.tasks ?? []) {
    const latest = latestTasks.get(task.childSessionId);
    if (!latest || task.createdAt >= latest.createdAt) latestTasks.set(task.childSessionId, task);
  }
  const parentName = (parent: string) => {
    const name = parent !== sessionId ? agentsById.get(parent)?.name ?? "" : "";
    return name ? statusAgentName(name) : "";
  };
  const owners = descendantOwners(state, sessionId);
  const delegated = (state?.agents ?? []).filter((agent) => agent.id !== sessionId && owners.has(agent.id)).map((agent): StatusAgent => {
    const task = latestTasks.get(agent.id);
    return {
      id: agent.id, selection: agent.id, name: statusAgentName(agent.name), backend: agent.backend, status: agent.status,
      native: false, member: agent.member, parentName: parentName(agent.parent),
      startedAt: task?.createdAt, completedAt: statusActive(agent.status) ? undefined : task?.finishedAt,
    };
  });
  const native = (state?.nativeAgents ?? []).filter((agent) => owners.has(agent.owner)).map((agent): StatusAgent => ({
    id: agent.id, selection: nativeSelection(agent), name: statusAgentName(agent.name), backend: agent.backend, status: agent.status,
    native: true, member: false, parentName: parentName(agent.owner), startedAt: agent.startedAt,
    completedAt: COMPLETED_STATUSES.has(agent.status) ? agent.updatedAt : undefined,
  }));
  const running: StatusAgent[] = [];
  const idle: StatusAgent[] = [];
  for (const agent of delegated) (statusActive(agent.status) ? running : idle).push(agent);
  for (const agent of native) (statusActive(agent.status) ? running : idle).push(agent);
  return [...running, ...idle];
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
