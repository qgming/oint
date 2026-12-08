import type { TeamMember, TeamMessage } from "@/shared/workbench";

export const TEAM_GRAPH_SIZE = 432;
export const TEAM_GRAPH_RADIUS = 174;
const CENTER = TEAM_GRAPH_SIZE / 2;
const AVATAR_RADIUS = 27;

export interface TeamGraphNode {
  id: string;
  name: string;
  member?: TeamMember;
  x: number;
  y: number;
  color: string;
}

export interface TeamGraphEdge {
  message: TeamMessage;
  from: TeamGraphNode;
  to: TeamGraphNode;
  path: string;
}

const point = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;

/** Keep every message, including repeats, self-mail and messages from former members. */
export function teamGraph(members: TeamMember[], messages: TeamMessage[]) {
  const identities: Array<Pick<TeamGraphNode, "id" | "name" | "member">> = members.map(
    (member) => ({ id: member.id, name: member.name, member }),
  );
  const names = new Set(identities.map((node) => node.name));
  for (const message of messages) {
    for (const name of [message.from, message.to]) {
      if (names.has(name)) continue;
      names.add(name);
      identities.push({ id: `external:${name}`, name });
    }
  }
  const leadIndex = identities.findIndex((identity) => identity.member?.role === "lead");
  const orbitCount = identities.length - (leadIndex >= 0 ? 1 : 0);
  const nodes: TeamGraphNode[] = identities.map((identity, index) => {
    const isLead = index === leadIndex;
    const orbitIndex = index - (leadIndex >= 0 && index > leadIndex ? 1 : 0);
    const angle = (orbitIndex * 2 * Math.PI) / Math.max(orbitCount, 1) - Math.PI / 2;
    return {
      ...identity,
      x: isLead ? CENTER : CENTER + Math.cos(angle) * TEAM_GRAPH_RADIUS,
      y: isLead ? CENTER : CENTER + Math.sin(angle) * TEAM_GRAPH_RADIUS,
      color: identity.member ? `var(--wb-chart-${(index % 5) + 1})` : "var(--wb-muted)",
    };
  });
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const groups = new Map<string, TeamMessage[]>();
  for (const message of messages) {
    const key = JSON.stringify([message.from, message.to].sort());
    const group = groups.get(key);
    if (group) group.push(message);
    else groups.set(key, [message]);
  }
  const edges: TeamGraphEdge[] = [];
  for (const group of groups.values()) {
    group.forEach((message, index) => {
      const from = byName.get(message.from);
      const to = byName.get(message.to);
      if (!from || !to) return;
      if (from === to) {
        const angle = Math.atan2(CENTER - from.y, CENTER - from.x);
        const reach = 65 + index * Math.min(14, 100 / group.length);
        const start = {
          x: from.x + Math.cos(angle - 0.85) * AVATAR_RADIUS,
          y: from.y + Math.sin(angle - 0.85) * AVATAR_RADIUS,
        };
        const end = {
          x: to.x + Math.cos(angle + 0.85) * AVATAR_RADIUS,
          y: to.y + Math.sin(angle + 0.85) * AVATAR_RADIUS,
        };
        edges.push({
          message,
          from,
          to,
          path: `M ${point(start.x, start.y)} C ${point(from.x + Math.cos(angle - 0.7) * reach, from.y + Math.sin(angle - 0.7) * reach)} ${point(from.x + Math.cos(angle + 0.7) * reach, from.y + Math.sin(angle + 0.7) * reach)} ${point(end.x, end.y)}`,
        });
        return;
      }
      // A canonical direction gives both directions separate, stable lanes.
      const first = from.name < to.name ? from : to;
      const second = first === from ? to : from;
      const dx = second.x - first.x;
      const dy = second.y - first.y;
      const distance = Math.hypot(dx, dy);
      const offset = (index - (group.length - 1) / 2) * Math.min(24, 160 / group.length);
      const midpoint = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const control = {
        x: midpoint.x + (CENTER - midpoint.x) * 0.22 - (dy / distance) * offset,
        y: midpoint.y + (CENTER - midpoint.y) * 0.22 + (dx / distance) * offset,
      };
      const fromLength = Math.hypot(control.x - from.x, control.y - from.y);
      const toLength = Math.hypot(control.x - to.x, control.y - to.y);
      const start = point(
        from.x + ((control.x - from.x) / fromLength) * AVATAR_RADIUS,
        from.y + ((control.y - from.y) / fromLength) * AVATAR_RADIUS,
      );
      const end = point(
        to.x + ((control.x - to.x) / toLength) * AVATAR_RADIUS,
        to.y + ((control.y - to.y) / toLength) * AVATAR_RADIUS,
      );
      edges.push({ message, from, to, path: `M ${start} Q ${point(control.x, control.y)} ${end}` });
    });
  }
  // Pair grouping separates overlapping paths; playback must follow the mailbox timeline.
  const messageOrder = new Map(messages.map((message, index) => [message.id, index]));
  edges.sort(
    (a, b) =>
      a.message.createdAt - b.message.createdAt ||
      (messageOrder.get(a.message.id) ?? 0) - (messageOrder.get(b.message.id) ?? 0),
  );
  return { nodes, edges };
}
