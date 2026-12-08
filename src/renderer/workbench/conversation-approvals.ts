import type { WorkbenchSession, WorkbenchSnapshot } from "@/shared/workbench";

/** Team requests follow the user across main conversations; inspectors stay local. */
export function conversationApprovals(
  session: WorkbenchSession,
  snapshot: WorkbenchSnapshot,
  embedded = false,
) {
  const members = new Map<string, string>();
  for (const team of snapshot.teams) {
    members.set(team.leadSessionId, "lead");
    for (const member of team.members) members.set(member.sessionId, member.name);
  }
  for (const candidate of snapshot.sessions) {
    if (candidate.teamId && !members.has(candidate.id))
      members.set(candidate.id, candidate.teamRole === "lead" ? "lead" : candidate.title);
  }
  // Children retain their own session identity but identify the member they work for.
  for (const [parentId, name] of members)
    for (const candidate of snapshot.sessions)
      if (candidate.parentSessionId === parentId && !members.has(candidate.id))
        members.set(candidate.id, name);

  const localIds = new Set([session.id]);
  for (const parentId of localIds)
    for (const candidate of snapshot.sessions)
      if (candidate.parentSessionId === parentId) localIds.add(candidate.id);

  return snapshot.approvals
    .filter(
      (request) => localIds.has(request.sessionId) || (!embedded && members.has(request.sessionId)),
    )
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((request) => ({ request, memberName: members.get(request.sessionId) }));
}
