import { expect, it } from "vitest";
import type { Team, WorkbenchSession } from "@/shared/workbench";
import { sessionTeam } from "./team-state";

const team: Team = {
  id: "team",
  projectId: "project",
  leadSessionId: "lead",
  name: "Team",
  status: "active",
  createdAt: 1,
  updatedAt: 2,
  members: [],
};
const session = { id: "lead" } as WorkbenchSession;

it("resolves an explicit team before newer teams owned by the same lead", () => {
  const closed = { ...team, id: "closed", status: "closed" as const };
  expect(
    sessionTeam({ ...session, id: "member", teamId: closed.id, teamLeadSessionId: "lead" }, [
      team,
      closed,
    ]),
  ).toBe(closed);
});

it("falls back to the active team, then the most recent closed team, without changing snapshot order", () => {
  const old = { ...team, id: "old", status: "closed" as const, updatedAt: 1 };
  const recent = { ...old, id: "recent", updatedAt: 5 };
  const teams = [old, recent, team];
  expect(sessionTeam(session, teams)).toBe(team);
  expect(sessionTeam(session, teams.slice(0, 2))).toBe(recent);
  expect(teams).toEqual([old, recent, team]);
  expect(sessionTeam({ ...session, id: "unrelated" }, teams)).toBeUndefined();
  expect(sessionTeam(undefined, teams)).toBeUndefined();
});
