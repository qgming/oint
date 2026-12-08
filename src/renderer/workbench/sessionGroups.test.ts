import { describe, expect, it } from "vitest";
import type { WorkbenchSession } from "@/shared/workbench";
import { groupSessionsByDate } from "./sessionGroups";

function session(
  id: string,
  updatedAt: number,
  extra: Partial<WorkbenchSession> = {},
): WorkbenchSession {
  return {
    id,
    projectId: "project",
    title: id,
    titleSource: "prompt",
    backend: "claude",
    createdAt: 1,
    updatedAt,
    status: "idle",
    model: "",
    permissionMode: "auto-edit",
    messages: [],
    ...extra,
  };
}

const now = new Date(2026, 5, 15, 15).getTime();
const midnight = new Date(2026, 5, 15).getTime();
const weekStart = new Date(2026, 5, 9).getTime();
const monthStart = new Date(2026, 4, 17).getTime();

describe("sidebar date groups", () => {
  it("assigns each boundary to exactly one calendar range, including today in the 7 and 30 day windows", () => {
    const sessions = [
      session("older", monthStart - 1),
      session("today", midnight),
      session("yesterday", midnight - 1),
      session("week", weekStart),
      session("month", monthStart),
      session("beforeWeek", weekStart - 1),
      session("beforeYesterday", new Date(2026, 5, 14).getTime() - 1),
    ];
    expect(
      groupSessionsByDate(sessions, "", now).map(({ id, sessions }) => [
        id,
        sessions.map((s) => s.id),
      ]),
    ).toEqual([
      ["today", ["today"]],
      ["yesterday", ["yesterday"]],
      ["last7Days", ["beforeYesterday", "week"]],
      ["last30Days", ["beforeWeek", "month"]],
      ["month:2026-05", ["older"]],
    ]);
  });

  it("orders months across years and sorts by update time without mutating the input", () => {
    const sessions = [
      session("old", new Date(2025, 3, 3).getTime(), { createdAt: now }),
      session("january", new Date(2026, 0, 1).getTime()),
      session("lastDecember", new Date(2025, 11, 31).getTime()),
      session("recent", now, { createdAt: 1, projectId: "other" }),
      session("april", new Date(2026, 3, 1).getTime()),
      session("aprilNewer", new Date(2026, 3, 20).getTime()),
    ];
    const original = [...sessions];
    expect(
      groupSessionsByDate(sessions, "", now).map(({ id, sessions }) => [
        id,
        sessions.map((s) => s.id),
      ]),
    ).toEqual([
      ["today", ["recent"]],
      ["month:2026-04", ["aprilNewer", "april"]],
      ["month:2026-01", ["january"]],
      ["month:2025-12", ["lastDecember"]],
      ["month:2025-04", ["old"]],
    ]);
    expect(sessions).toEqual(original);
  });

  it("searches visible roots across projects while hiding archives, members and delegated children", () => {
    const result = groupSessionsByDate(
      [
        session("Review archive", now, { archivedAt: now }),
        session("Review teammate", now, { teamRole: "teammate" }),
        session("Review retired teammate", now, { teamLeadSessionId: "lead" }),
        session("Review child", now, { parentSessionId: "lead" }),
        session("Unmatched", now),
        session("Review lead", now, { teamRole: "lead", projectId: "one" }),
        session("Code review", now - 1, { projectId: "two" }),
      ],
      "review",
      now,
    );
    expect(result.flatMap((group) => group.sessions.map((s) => s.id))).toEqual([
      "Review lead",
      "Code review",
    ]);
    expect(groupSessionsByDate(result[0]!.sessions, "missing", now)).toEqual([]);
  });

  it("moves a conversation to yesterday at local midnight across a year boundary", () => {
    const updatedAt = new Date(2025, 11, 31, 23, 59).getTime();
    const sessions = [session("New year", updatedAt)];
    expect(groupSessionsByDate(sessions, "", updatedAt)[0]?.id).toBe("today");
    expect(groupSessionsByDate(sessions, "", new Date(2026, 0, 1).getTime())[0]?.id).toBe(
      "yesterday",
    );
  });

  it.each([new Date(2026, 2, 9, 12), new Date(2026, 10, 2, 12)])(
    "uses local calendar boundaries through daylight saving transitions: %s",
    (today) => {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      yesterday.setHours(0, 0, 0, 0);
      const sessions = [
        session("Yesterday", yesterday.getTime()),
        session("Earlier", yesterday.getTime() - 1),
      ];
      expect(groupSessionsByDate(sessions, "", today.getTime()).map((group) => group.id)).toEqual([
        "yesterday",
        "last7Days",
      ]);
    },
  );
});
