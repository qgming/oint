import type { CollaborationAgent, CollaborationState, TeamLetter } from "../../collaboration/types";

export const TEAM_GRAPH_SIZE = 432;
export const TEAM_GRAPH_RADIUS = 174;
const CENTER = TEAM_GRAPH_SIZE / 2;
const AVATAR_RADIUS = 27;

export interface TeamGraphNode {
  id: string; name: string; agent?: CollaborationAgent; lead: boolean; x: number; y: number; colorIndex: number;
}
export interface TeamGraphEdge {
  message: TeamLetter; from: TeamGraphNode; to: TeamGraphNode; path: string; tip: { x: number; y: number; angle: number };
}
export interface TeamGraph { nodes: TeamGraphNode[]; edges: TeamGraphEdge[] }

const point = (horizontal: number, vertical: number) => `${horizontal.toFixed(2)},${vertical.toFixed(2)}`;

export function teamGraph(state: CollaborationState): TeamGraph {
  const agents = new Map<string, CollaborationAgent>();
  for (const agent of state.agents) if (!agents.has(agent.id)) agents.set(agent.id, agent);
  const identities: { id: string; name: string; agent?: CollaborationAgent; lead: boolean }[] = [
    { id: state.root, name: "lead", lead: true },
    ...state.agents.filter((agent) => agent.member).map((agent) => ({ id: agent.id, name: agent.name, agent, lead: false })),
  ];
  const known = new Set(identities.map((node) => node.id));
  for (const message of state.mailbox) {
    for (const id of [message.from, message.to]) {
      if (known.has(id)) continue;
      known.add(id);
      const agent = agents.get(id);
      identities.push({ id, name: agent?.name ?? id, agent, lead: false });
    }
  }
  const orbitCount = identities.length - 1;
  const nodes = identities.map((identity, index): TeamGraphNode => {
    const angle = ((index - 1) * 2 * Math.PI) / Math.max(orbitCount, 1) - Math.PI / 2;
    return { ...identity, x: identity.lead ? CENTER : CENTER + Math.cos(angle) * TEAM_GRAPH_RADIUS, y: identity.lead ? CENTER : CENTER + Math.sin(angle) * TEAM_GRAPH_RADIUS, colorIndex: identity.lead || identity.agent?.member ? index % 5 : -1 };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const groups = new Map<string, TeamLetter[]>();
  for (const message of state.mailbox) {
    const key = JSON.stringify([message.from, message.to].sort());
    const group = groups.get(key);
    if (group) group.push(message); else groups.set(key, [message]);
  }
  const edges: TeamGraphEdge[] = [];
  for (const group of groups.values()) {
    group.forEach((message, index) => {
      const from = byId.get(message.from);
      const to = byId.get(message.to);
      if (!from || !to) return;
      if (from === to) {
        const angle = Math.atan2(CENTER - from.y, CENTER - from.x);
        const reach = 65 + index * Math.min(14, 100 / group.length);
        const start = { x: from.x + Math.cos(angle - 0.85) * AVATAR_RADIUS, y: from.y + Math.sin(angle - 0.85) * AVATAR_RADIUS };
        const end = { x: to.x + Math.cos(angle + 0.85) * AVATAR_RADIUS, y: to.y + Math.sin(angle + 0.85) * AVATAR_RADIUS };
        const control = { x: from.x + Math.cos(angle + 0.7) * reach, y: from.y + Math.sin(angle + 0.7) * reach };
        edges.push({ message, from, to, path: `M ${point(start.x, start.y)} C ${point(from.x + Math.cos(angle - 0.7) * reach, from.y + Math.sin(angle - 0.7) * reach)} ${point(control.x, control.y)} ${point(end.x, end.y)}`, tip: { ...end, angle: Math.atan2(end.y - control.y, end.x - control.x) } });
        return;
      }
      const first = from.id < to.id ? from : to;
      const second = first === from ? to : from;
      const horizontal = second.x - first.x;
      const vertical = second.y - first.y;
      const distance = Math.hypot(horizontal, vertical);
      const offset = (index - (group.length - 1) / 2) * Math.min(24, 160 / group.length);
      const midpoint = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const control = { x: midpoint.x + (CENTER - midpoint.x) * 0.22 - (vertical / distance) * offset, y: midpoint.y + (CENTER - midpoint.y) * 0.22 + (horizontal / distance) * offset };
      const fromLength = Math.hypot(control.x - from.x, control.y - from.y);
      const toLength = Math.hypot(control.x - to.x, control.y - to.y);
      const start = { x: from.x + ((control.x - from.x) / fromLength) * AVATAR_RADIUS, y: from.y + ((control.y - from.y) / fromLength) * AVATAR_RADIUS };
      const end = { x: to.x + ((control.x - to.x) / toLength) * AVATAR_RADIUS, y: to.y + ((control.y - to.y) / toLength) * AVATAR_RADIUS };
      edges.push({ message, from, to, path: `M ${point(start.x, start.y)} Q ${point(control.x, control.y)} ${point(end.x, end.y)}`, tip: { ...end, angle: Math.atan2(end.y - control.y, end.x - control.x) } });
    });
  }
  const order = new Map(state.mailbox.map((message, index) => [message.id, index]));
  edges.sort((first, second) => first.message.createdAt - second.message.createdAt || (order.get(first.message.id) ?? 0) - (order.get(second.message.id) ?? 0));
  return { nodes, edges };
}
