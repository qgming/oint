import { expect, it } from "vitest";
import type { TeamMember, TeamMessage } from "@/shared/workbench";
import { TEAM_GRAPH_RADIUS, TEAM_GRAPH_SIZE, teamGraph } from "./team-graph";

it("keeps all repeated, reverse, self and external messages as distinct finite paths", () => {
  const members = ["lead", "worker"].map(
    (name, index) => ({ id: name, name, role: index ? "teammate" : "lead" }) as TeamMember,
  );
  const pairs = [
    ["lead", "worker"],
    ["lead", "worker"],
    ["worker", "lead"],
    ["lead", "lead"],
    ["lead", "lead"],
    ["user", "worker"],
    ["retired", "lead"],
  ];
  const messages = pairs.map(
    ([from, to], index) => ({ id: String(index), from, to }) as TeamMessage,
  );
  const graph = teamGraph(members, messages);
  expect(graph.edges).toHaveLength(messages.length);
  expect(new Set(graph.edges.map((edge) => edge.path)).size).toBe(messages.length);
  for (const edge of graph.edges) {
    expect(edge.from.name).toBe(edge.message.from);
    expect(edge.to.name).toBe(edge.message.to);
    expect(edge.path).not.toMatch(/NaN|Infinity/);
  }
  expect(graph.nodes.filter((node) => !node.member).map((node) => node.name)).toEqual([
    "user",
    "retired",
  ]);
  for (const node of graph.nodes)
    expect(Math.hypot(node.x - TEAM_GRAPH_SIZE / 2, node.y - TEAM_GRAPH_SIZE / 2)).toBeCloseTo(
      node.member?.role === "lead" ? 0 : TEAM_GRAPH_RADIUS,
    );
});

it("centers the lead by role and evenly spaces the other members regardless of list order", () => {
  const members = ["worker", "coordinator", "reviewer", "tester"].map(
    (name, index) => ({ id: name, name, role: index === 1 ? "lead" : "teammate" }) as TeamMember,
  );
  const graph = teamGraph(members, [{ id: "mail", from: "user", to: "worker" } as TeamMessage]);
  const center = TEAM_GRAPH_SIZE / 2;
  expect(graph.nodes.find((node) => node.name === "coordinator")).toMatchObject({
    x: center,
    y: center,
  });
  const outer = graph.nodes.filter((node) => node.member?.role !== "lead");
  const expected = [
    [center, center - TEAM_GRAPH_RADIUS],
    [center + TEAM_GRAPH_RADIUS, center],
    [center, center + TEAM_GRAPH_RADIUS],
    [center - TEAM_GRAPH_RADIUS, center],
  ];
  for (const [index, node] of outer.entries()) {
    expect(node.x).toBeCloseTo(expected[index]![0]!);
    expect(node.y).toBeCloseTo(expected[index]![1]!);
  }
});

it("handles a new team with no messages and an empty team", () => {
  expect(teamGraph([], [])).toEqual({ nodes: [], edges: [] });
  const graph = teamGraph([{ id: "lead", name: "lead", role: "lead" } as TeamMember], []);
  expect(graph.nodes).toHaveLength(1);
  expect(graph.nodes[0]).toMatchObject({ x: TEAM_GRAPH_SIZE / 2, y: TEAM_GRAPH_SIZE / 2 });
  expect(graph.edges).toEqual([]);
});

it("orders messages by creation time across pairs and preserves mailbox order for ties", () => {
  const members = ["lead", "worker", "reviewer"].map(
    (name, index) => ({ id: name, name, role: index ? "teammate" : "lead" }) as TeamMember,
  );
  const messages = [
    { id: "late", from: "lead", to: "worker", createdAt: 40 },
    { id: "first", from: "lead", to: "worker", createdAt: 10 },
    { id: "second", from: "worker", to: "reviewer", createdAt: 20 },
    { id: "same-time", from: "reviewer", to: "lead", createdAt: 20 },
    { id: "third", from: "worker", to: "lead", createdAt: 30 },
  ] as TeamMessage[];
  expect(teamGraph(members, messages).edges.map((edge) => edge.message.id)).toEqual([
    "first",
    "second",
    "same-time",
    "third",
    "late",
  ]);
  expect(messages[0]?.id).toBe("late");
});
