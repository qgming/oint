import type { BoardPost, CollaborationAgent, CollaborationState } from "../../collaboration/types";

export const TEAM_GRAPH_SIZE = 432;
export const TEAM_GRAPH_RADIUS = 162;
const CENTER = TEAM_GRAPH_SIZE / 2;
const AVATAR_RADIUS = 27;

export interface TeamGraphNode {
  id: string; name: string; agent?: CollaborationAgent; lead: boolean; x: number; y: number; colorIndex: number;
}
export interface TeamGraphEdge {
  id: string;
  seq: number;
  seqs: number[];
  count: number;
  post: BoardPost;
  from: TeamGraphNode;
  to: TeamGraphNode;
  delivered: boolean;
  path: string;
  tip: { x: number; y: number; angle: number };
  label: { x: number; y: number };
}
export interface TeamGraph {
  nodes: TeamGraphNode[];
  edges: TeamGraphEdge[];
  maxCount: number;
  posts: BoardPost[];
}

const point = (horizontal: number, vertical: number) => `${horizontal.toFixed(2)},${vertical.toFixed(2)}`;

function resolveFromId(state: CollaborationState, raw: string): string {
  if (!raw || raw === "coordinator" || raw === "lead" || raw === "user" || raw === state.root) return state.root;
  const byId = state.agents.find((agent) => agent.id === raw);
  if (byId) return byId.id;
  const byName = state.agents.find((agent) => agent.member && !agent.stopped && agent.name.toLowerCase() === raw.toLowerCase())
    ?? state.agents.find((agent) => agent.member && agent.name.toLowerCase() === raw.toLowerCase());
  return byName?.id ?? raw;
}

function resolveTargets(state: CollaborationState, post: BoardPost): string[] {
  const targets = new Set<string>();
  const allMembers = state.agents.filter((agent) => agent.member);
  const activeMembers = allMembers.filter((agent) => !agent.stopped);
  for (const mention of post.mentions) {
    const lower = mention.toLowerCase();
    if (lower === "all") {
      for (const member of activeMembers) if (member.id !== post.author) targets.add(member.id);
      continue;
    }
    if (lower === "coordinator" || lower === "lead" || mention === state.root) {
      targets.add(state.root);
      continue;
    }
    const direct = allMembers.find((agent) => agent.id === mention)
      ?? activeMembers.find((agent) => agent.name.toLowerCase() === lower)
      ?? allMembers.find((agent) => agent.name.toLowerCase() === lower);
    if (direct) {
      targets.add(direct.id);
      continue;
    }
    let matchedGroup = false;
    for (const member of activeMembers) {
      if (member.group && member.group.toLowerCase() === lower) {
        targets.add(member.id);
        matchedGroup = true;
      }
    }
    if (!matchedGroup && mention.trim()) targets.add(mention);
  }
  return [...targets];
}

export function teamGraph(state: CollaborationState, maxSeq?: number): TeamGraph {
  const agents = new Map<string, CollaborationAgent>();
  for (const agent of state.agents) if (!agents.has(agent.id)) agents.set(agent.id, agent);
  const identities: { id: string; name: string; agent?: CollaborationAgent; lead: boolean }[] = [
    { id: state.root, name: "coordinator", lead: true },
    ...state.agents.filter((agent) => agent.member).map((agent) => ({ id: agent.id, name: agent.name, agent, lead: false })),
  ];
  const known = new Set(identities.map((node) => node.id));

  const mentionPosts: BoardPost[] = [];
  const aggregated = new Map<string, { fromId: string; toId: string; seqs: number[]; latestPost: BoardPost }>();

  for (const post of state.posts) {
    const fromId = resolveFromId(state, post.author);
    const targets = resolveTargets(state, post);
    if (!targets.length) continue;
    mentionPosts.push(post);
    for (const toId of targets) {
      if (!known.has(fromId)) {
        known.add(fromId);
        const agent = agents.get(fromId);
        identities.push({ id: fromId, name: agent?.name ?? fromId, agent, lead: false });
      }
      if (!known.has(toId)) {
        known.add(toId);
        const agent = agents.get(toId);
        identities.push({ id: toId, name: agent?.name ?? toId, agent, lead: false });
      }
      if (maxSeq != null && post.seq > maxSeq) continue;
      const key = `${fromId}\u0000${toId}`;
      const existing = aggregated.get(key);
      if (existing) {
        existing.seqs.push(post.seq);
        existing.latestPost = post;
      } else {
        aggregated.set(key, { fromId, toId, seqs: [post.seq], latestPost: post });
      }
    }
  }

  const orbitCount = identities.length - 1;
  const nodes = identities.map((identity, index): TeamGraphNode => {
    const angle = ((index - 1) * 2 * Math.PI) / Math.max(orbitCount, 1) - Math.PI / 2;
    return {
      ...identity,
      x: identity.lead ? CENTER : CENTER + Math.cos(angle) * TEAM_GRAPH_RADIUS,
      y: identity.lead ? CENTER : CENTER + Math.sin(angle) * TEAM_GRAPH_RADIUS,
      colorIndex: identity.lead || identity.agent?.member ? index % 5 : -1,
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const edges: TeamGraphEdge[] = [];
  for (const item of aggregated.values()) {
    const from = byId.get(item.fromId);
    const to = byId.get(item.toId);
    if (!from || !to) continue;
    const delivered = to.lead ? true : (to.agent ? to.agent.lastReadSeq >= item.latestPost.seq : true);
    const id = `${item.fromId}->${item.toId}`;

    if (from === to) {
      const angle = Math.atan2(CENTER - from.y, CENTER - from.x);
      const reach = 66;
      const start = { x: from.x + Math.cos(angle - 0.85) * AVATAR_RADIUS, y: from.y + Math.sin(angle - 0.85) * AVATAR_RADIUS };
      const end = { x: to.x + Math.cos(angle + 0.85) * AVATAR_RADIUS, y: to.y + Math.sin(angle + 0.85) * AVATAR_RADIUS };
      const c1 = { x: from.x + Math.cos(angle - 0.7) * reach, y: from.y + Math.sin(angle - 0.7) * reach };
      const c2 = { x: from.x + Math.cos(angle + 0.7) * reach, y: from.y + Math.sin(angle + 0.7) * reach };
      const label = {
        x: 0.125 * start.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * end.x,
        y: 0.125 * start.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * end.y,
      };
      edges.push({
        id,
        seq: item.latestPost.seq,
        seqs: item.seqs,
        count: item.seqs.length,
        post: item.latestPost,
        from,
        to,
        delivered,
        path: `M ${point(start.x, start.y)} C ${point(c1.x, c1.y)} ${point(c2.x, c2.y)} ${point(end.x, end.y)}`,
        tip: { ...end, angle: Math.atan2(end.y - c2.y, end.x - c2.x) },
        label,
      });
      continue;
    }

    const hasReverse = aggregated.has(`${item.toId}\u0000${item.fromId}`);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.max(1, Math.hypot(dx, dy));
    // Perpendicular vector (left normal of from->to); opposite directions automatically separate!
    const nx = -dy / distance;
    const ny = dx / distance;
    const midpoint = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const curveOffset = hasReverse ? 24 : 0;
    const control = hasReverse
      ? { x: midpoint.x + nx * curveOffset, y: midpoint.y + ny * curveOffset }
      : { x: midpoint.x + (CENTER - midpoint.x) * 0.18, y: midpoint.y + (CENTER - midpoint.y) * 0.18 };

    const fromLength = Math.max(1, Math.hypot(control.x - from.x, control.y - from.y));
    const toLength = Math.max(1, Math.hypot(control.x - to.x, control.y - to.y));
    const start = { x: from.x + ((control.x - from.x) / fromLength) * AVATAR_RADIUS, y: from.y + ((control.y - from.y) / fromLength) * AVATAR_RADIUS };
    const end = { x: to.x + ((control.x - to.x) / toLength) * AVATAR_RADIUS, y: to.y + ((control.y - to.y) / toLength) * AVATAR_RADIUS };
    const label = {
      x: 0.25 * start.x + 0.5 * control.x + 0.25 * end.x,
      y: 0.25 * start.y + 0.5 * control.y + 0.25 * end.y,
    };

    edges.push({
      id,
      seq: item.latestPost.seq,
      seqs: item.seqs,
      count: item.seqs.length,
      post: item.latestPost,
      from,
      to,
      delivered,
      path: `M ${point(start.x, start.y)} Q ${point(control.x, control.y)} ${point(end.x, end.y)}`,
      tip: { ...end, angle: Math.atan2(end.y - control.y, end.x - control.x) },
      label,
    });
  }

  edges.sort((first, second) => first.seq - second.seq || first.id.localeCompare(second.id));
  const maxCount = edges.reduce((max, edge) => Math.max(max, edge.count), 1);
  return { nodes, edges, maxCount, posts: mentionPosts };
}
