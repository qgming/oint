import { describe, expect, it } from "vitest";
import type { StoredUsageBucket, WorkbenchProject, WorkbenchSession } from "@/shared/workbench";
import { buildUsageReport, usageBucketKey } from "./usage";

const project: WorkbenchProject = {
  id: "project",
  name: "Example",
  path: "D:\\work\\example",
  createdAt: 1,
};

function bucket(overrides: Partial<StoredUsageBucket> = {}): StoredUsageBucket {
  return {
    date: "2026-12-06",
    sessionId: "session",
    projectId: project.id,
    backend: "claude",
    model: "sonnet",
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    firstAt: new Date(2026, 11, 6, 9).getTime(),
    lastAt: new Date(2026, 11, 6, 9).getTime(),
    updates: 1,
    ...overrides,
  };
}

function session(id: string, overrides: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id,
    projectId: project.id,
    backend: "claude",
    title: id,
    titleSource: "prompt",
    createdAt: 1,
    updatedAt: 1,
    status: "idle",
    model: "sonnet",
    permissionMode: "",
    messages: [],
    ...overrides,
  };
}

const now = new Date(2026, 11, 6, 12).getTime();

describe("build usage report", () => {
  it("keeps native contexts separate in the ledger while preserving legacy bucket identities", () => {
    const legacy = bucket();
    const first = { ...legacy, nativeSessionId: "first" };
    const second = { ...legacy, nativeSessionId: "second" };
    expect(usageBucketKey(legacy)).toBe("2026-12-06\u0000session\u0000claude\u0000sonnet");
    expect(new Set([legacy, first, second].map(usageBucketKey)).size).toBe(3);
  });

  it("folds buckets into totals, days, models, projects and session kinds", () => {
    const report = buildUsageReport({
      buckets: [
        bucket({ inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400 }),
        bucket({
          date: "2026-12-05",
          inputTokens: 500,
          outputTokens: 100,
          firstAt: new Date(2026, 11, 5, 9).getTime(),
          lastAt: new Date(2026, 11, 5, 9).getTime(),
        }),
        bucket({
          sessionId: "child",
          backend: "pi",
          model: "pi-default",
          inputTokens: 300,
          outputTokens: 50,
        }),
        bucket({
          date: "2026-12-03",
          sessionId: "other",
          projectId: "other-project",
          backend: "codex",
          model: "gpt",
          inputTokens: 100,
        }),
      ],
      sessions: [
        session("session"),
        session("child", { parentSessionId: "session", backend: "pi", model: "pi-default" }),
        session("other", { projectId: "other-project", backend: "codex", model: "gpt" }),
      ],
      projects: [project, { ...project, id: "other-project", name: "Other" }],
      now,
    });

    expect(report.empty).toBe(false);
    expect(report.today).toBe("2026-12-06");
    expect(report.totals).toEqual({
      inputTokens: 1900,
      outputTokens: 350,
      cachedInputTokens: 400,
      reasoningTokens: 0,
      totalTokens: 2250,
    });
    expect(report.activeDays).toBe(3);
    expect(report.peak).toEqual({ date: "2026-12-06", tokens: 1550 });
    expect(report.days.map((day) => day.date)).toEqual(["2026-12-03", "2026-12-05", "2026-12-06"]);
    expect(report.days[2]?.models).toEqual({ "claude/sonnet": 1200, "pi/pi-default": 350 });
    expect(report.models.map((model) => model.key)).toEqual([
      "claude/sonnet",
      "pi/pi-default",
      "codex/gpt",
    ]);
    expect(report.models[0]).toMatchObject({ tokens: 1800, share: 1800 / 2250 });
    expect(report.agents.map((agent) => agent.backend)).toEqual(["claude", "pi", "codex"]);
    expect(report.agents[0]).toMatchObject({
      tokens: 1800,
      sessions: 1,
      models: 1,
      share: 1800 / 2250,
    });
    expect(report.agents[1]).toMatchObject({ tokens: 350, sessions: 1, models: 1 });
    expect(report.projects[0]).toMatchObject({
      projectId: "project",
      name: "Example",
      tokens: 2150,
      sessions: 2,
    });
    expect(report.sessions).toEqual({
      total: 3,
      tokens: 2250,
      chat: { sessions: 2, tokens: 1900 },
      subagent: { sessions: 1, tokens: 350 },
    });
    expect(report.streak).toEqual({ current: 2, longest: 2 });
    expect(report.longestSession.sessionId).toBe("session");
    expect(report.longestSession.ms).toBe(
      new Date(2026, 11, 6, 9).getTime() - new Date(2026, 11, 5, 9).getTime(),
    );
  });

  it("returns an empty report without any buckets", () => {
    const report = buildUsageReport({
      buckets: [],
      sessions: [],
      projects: [project],
      now,
    });
    expect(report.empty).toBe(true);
    expect(report.totals.totalTokens).toBe(0);
    expect(report.days).toEqual([]);
    expect(report.models).toEqual([]);
    expect(report.agents).toEqual([]);
    expect(report.peak).toEqual({ date: null, tokens: 0 });
    expect(report.streak).toEqual({ current: 0, longest: 0 });
  });
});
