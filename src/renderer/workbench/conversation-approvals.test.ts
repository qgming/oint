import { expect, it } from "vitest";
import type {
  ApprovalRequest,
  Team,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { conversationApprovals } from "./conversation-approvals";

const sessions = [
  { id: "current" },
  { id: "local-child", parentSessionId: "current" },
  { id: "lead", teamId: "team", teamRole: "lead" },
  { id: "worker", teamId: "team", teamRole: "teammate" },
  { id: "worker-child", parentSessionId: "worker" },
  { id: "worker-grandchild", parentSessionId: "worker-child" },
  { id: "other-lead", teamId: "other-team", teamRole: "lead" },
  { id: "unrelated" },
] as WorkbenchSession[];
const teams = [
  {
    id: "team",
    leadSessionId: "lead",
    members: [
      { sessionId: "lead", name: "coordinator" },
      { sessionId: "worker", name: "reviewer" },
    ],
  },
  { id: "other-team", leadSessionId: "other-lead", members: [] },
] as Team[];
const snapshot = {
  sessions,
  teams,
  approvals: [...sessions]
    .reverse()
    .map(
      (session, index) =>
        ({
          id: `approval:${session.id}`,
          sessionId: session.id,
          createdAt: index,
        }) as ApprovalRequest,
    ),
} as WorkbenchSnapshot;

it("shows all team requests and local descendants in the current main conversation", () => {
  const approvals = conversationApprovals(sessions[0]!, snapshot);
  expect(approvals.map(({ request }) => request.sessionId)).toEqual([
    "other-lead",
    "worker-grandchild",
    "worker-child",
    "worker",
    "lead",
    "local-child",
    "current",
  ]);
  expect(approvals.map(({ memberName }) => memberName)).toEqual([
    "lead",
    "reviewer",
    "reviewer",
    "reviewer",
    "coordinator",
    undefined,
    undefined,
  ]);
});

it("scopes embedded inspectors to their own requests and preserves member attribution", () => {
  expect(
    conversationApprovals(sessions[3]!, snapshot, true).map(({ request, memberName }) => [
      request.sessionId,
      memberName,
    ]),
  ).toEqual([
    ["worker-grandchild", "reviewer"],
    ["worker-child", "reviewer"],
    ["worker", "reviewer"],
  ]);
  expect(conversationApprovals(sessions[7]!, snapshot, true)).toHaveLength(1);
});

it("still includes independent team sessions when their team metadata is unavailable", () => {
  const result = conversationApprovals(sessions[0]!, {
    ...snapshot,
    teams: [],
    sessions: sessions.map((session) => ({ ...session, title: `Conversation ${session.id}` })),
  });
  expect(result.find(({ request }) => request.sessionId === "worker-child")?.memberName).toBe(
    "Conversation worker",
  );
  expect(result.find(({ request }) => request.sessionId === "lead")?.memberName).toBe("lead");
});
