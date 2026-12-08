import type { Team, WorkbenchSession } from "@/shared/workbench";
import type { UIStrings } from "./strings";

export function sessionTeam(session: WorkbenchSession | undefined, teams: Team[]) {
  if (!session) return undefined;
  const linked = teams.find((team) => team.id === session.teamId);
  if (linked) return linked;
  const leadId = session.teamLeadSessionId ?? session.id;
  return teams
    .filter(
      (team) =>
        team.leadSessionId === leadId ||
        team.members.some((member) => member.sessionId === session.id),
    )
    .sort(
      (a, b) =>
        Number(a.status === "closed") - Number(b.status === "closed") || b.updatedAt - a.updatedAt,
    )[0];
}

export function teamStatusLabel(team: Team, text: UIStrings): string {
  if (team.status === "closed") return text.teamClosed;
  if (team.status === "paused") return text.teamPaused;
  return text.teamActive;
}
