import { addDays, dayKeyOf, diffDays } from "@/shared/local-day";
import type {
  BackendId,
  StoredUsageBucket,
  UsageAgentPoint,
  UsageDayPoint,
  UsageModelPoint,
  UsageProjectPoint,
  UsageSessionBreakdown,
  UsageSessionRecord,
  UsageStatsReport,
  UsageTokenTotals,
  WorkbenchProject,
} from "@/shared/workbench";

/** Stable bucket identity: one local day + conversation + backend + model + native execution. */
export function usageBucketKey(
  bucket: Pick<StoredUsageBucket, "date" | "sessionId" | "backend" | "model" | "nativeSessionId">,
): string {
  const key = `${bucket.date}\u0000${bucket.sessionId}\u0000${bucket.backend}\u0000${bucket.model}`;
  return bucket.nativeSessionId === undefined ? key : `${key}\u0000${bucket.nativeSessionId}`;
}

/** Stable model key shared by the trend chart and the donut legend. */
export function usageModelKey(backend: BackendId, model: string): string {
  return `${backend}/${model}`;
}

function tokens(bucket: StoredUsageBucket): number {
  return bucket.inputTokens + bucket.outputTokens;
}

export interface UsageReportInput {
  buckets: readonly StoredUsageBucket[];
  sessions: readonly UsageSessionRecord[];
  projects: readonly WorkbenchProject[];
  now: number;
}

/**
 * Fold the persisted ledger into one report.
 *
 * Everything the renderer needs is returned at once: switching the 7/30-day
 * range or the heatmap mode is a local slice, never another IPC round trip.
 */
export function buildUsageReport(input: UsageReportInput): UsageStatsReport {
  const sessionById = new Map(input.sessions.map((session) => [session.id, session]));
  const projectById = new Map(input.projects.map((project) => [project.id, project]));

  const totals: UsageTokenTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
  const days = new Map<string, UsageDayPoint>();
  const models = new Map<string, { backend: BackendId; model: string; tokens: number }>();
  const agents = new Map<
    BackendId,
    { tokens: number; sessions: Set<string>; models: Set<string> }
  >();
  const projects = new Map<string, { tokens: number; sessions: Set<string> }>();
  const sessions = new Map<
    string,
    { tokens: number; firstAt: number; lastAt: number; models: Map<string, number> }
  >();

  for (const bucket of input.buckets) {
    const value = tokens(bucket);
    totals.inputTokens += bucket.inputTokens;
    totals.outputTokens += bucket.outputTokens;
    totals.cachedInputTokens += bucket.cachedInputTokens;
    totals.reasoningTokens += bucket.reasoningTokens;
    totals.totalTokens += value;

    if (value > 0) {
      const modelKey = usageModelKey(bucket.backend, bucket.model);
      const day = days.get(bucket.date);
      if (day) {
        day.tokens += value;
        day.inputTokens += bucket.inputTokens;
        day.outputTokens += bucket.outputTokens;
        day.models[modelKey] = (day.models[modelKey] ?? 0) + value;
      } else {
        days.set(bucket.date, {
          date: bucket.date,
          tokens: value,
          inputTokens: bucket.inputTokens,
          outputTokens: bucket.outputTokens,
          models: { [modelKey]: value },
        });
      }

      const model = models.get(modelKey);
      if (model) model.tokens += value;
      else models.set(modelKey, { backend: bucket.backend, model: bucket.model, tokens: value });

      const agent = agents.get(bucket.backend);
      if (agent) {
        agent.tokens += value;
        agent.sessions.add(bucket.sessionId);
        agent.models.add(modelKey);
      } else {
        agents.set(bucket.backend, {
          tokens: value,
          sessions: new Set([bucket.sessionId]),
          models: new Set([modelKey]),
        });
      }

      const project = projects.get(bucket.projectId);
      if (project) {
        project.tokens += value;
        project.sessions.add(bucket.sessionId);
      } else {
        projects.set(bucket.projectId, {
          tokens: value,
          sessions: new Set([bucket.sessionId]),
        });
      }
    }

    const session = sessions.get(bucket.sessionId);
    if (session) {
      session.tokens += value;
      session.firstAt = Math.min(session.firstAt, bucket.firstAt);
      session.lastAt = Math.max(session.lastAt, bucket.lastAt);
      if (value > 0) {
        const modelKey = usageModelKey(bucket.backend, bucket.model);
        session.models.set(modelKey, (session.models.get(modelKey) ?? 0) + value);
      }
    } else {
      const modelKey = usageModelKey(bucket.backend, bucket.model);
      sessions.set(bucket.sessionId, {
        tokens: value,
        firstAt: bucket.firstAt,
        lastAt: bucket.lastAt,
        models: new Map(value > 0 ? [[modelKey, value]] : []),
      });
    }
  }

  const totalTokens = totals.totalTokens;
  const shareOf = (value: number) => (totalTokens > 0 ? value / totalTokens : 0);

  const dayPoints = [...days.values()].sort((left, right) =>
    left.date < right.date ? -1 : left.date > right.date ? 1 : 0,
  );
  const peak = dayPoints.reduce<{ date: string | null; tokens: number }>(
    (best, day) => (day.tokens > best.tokens ? { date: day.date, tokens: day.tokens } : best),
    { date: null, tokens: 0 },
  );

  const modelPoints: UsageModelPoint[] = [...models.entries()]
    .map(([key, entry]) => ({
      key,
      backend: entry.backend,
      model: entry.model,
      tokens: entry.tokens,
      share: shareOf(entry.tokens),
    }))
    .sort((left, right) => right.tokens - left.tokens);

  const agentPoints: UsageAgentPoint[] = [...agents.entries()]
    .map(([backend, entry]) => ({
      backend,
      tokens: entry.tokens,
      sessions: entry.sessions.size,
      models: entry.models.size,
      share: shareOf(entry.tokens),
    }))
    .sort((left, right) => right.tokens - left.tokens);

  const projectPoints: UsageProjectPoint[] = [...projects.entries()]
    .map(([projectId, entry]) => ({
      projectId,
      name: projectById.get(projectId)?.name ?? "",
      tokens: entry.tokens,
      sessions: entry.sessions.size,
      share: shareOf(entry.tokens),
    }))
    .sort((left, right) => right.tokens - left.tokens);

  const breakdown: UsageSessionBreakdown = {
    total: sessions.size,
    tokens: totalTokens,
    chat: { sessions: 0, tokens: 0 },
    subagent: { sessions: 0, tokens: 0 },
  };
  let longest: { sessionId: string | null; title: string | null; ms: number } = {
    sessionId: null,
    title: null,
    ms: 0,
  };
  for (const [sessionId, entry] of sessions) {
    const stored = sessionById.get(sessionId);
    const bucket = stored?.parentSessionId ? breakdown.subagent : breakdown.chat;
    bucket.sessions += 1;
    bucket.tokens += entry.tokens;
    const span = Math.max(0, entry.lastAt - entry.firstAt);
    if (span > longest.ms) longest = { sessionId, title: stored?.title ?? null, ms: span };
  }

  const today = dayKeyOf(input.now);
  const active = new Set(dayPoints.map((day) => day.date));
  const streak = longestStreak(active);
  let current = 0;
  let cursor = active.has(today) ? today : addDays(today, -1);
  while (active.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }

  return {
    generatedAt: input.now,
    today,
    totals,
    sessions: breakdown,
    activeDays: dayPoints.length,
    peak,
    longestSession: longest,
    streak: { current, longest: streak },
    days: dayPoints,
    models: modelPoints,
    agents: agentPoints,
    projects: projectPoints,
    empty: totalTokens === 0,
  };
}

function longestStreak(dates: Set<string>): number {
  const sorted = [...dates].sort();
  let longest = 0;
  let run = 0;
  let previous: string | null = null;
  for (const date of sorted) {
    run = previous !== null && diffDays(previous, date) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = date;
  }
  return longest;
}
