import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { StoredUsageBucket, WorkbenchProject } from "@/shared/workbench";
import { foldOintUsage, type OintUsageSession, scanNativeUsage } from "./native-usage";
import { buildUsageReport } from "./usage";

const now = new Date(2026, 11, 6, 12).getTime();
const cwd = "D:\\work\\example";
const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const directory of temporaryRoots.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixtureRoots(prefix: string) {
  const home = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  temporaryRoots.push(home);
  const roots = {
    home,
    claudeRoot: path.join(home, "claude"),
    codexRoot: path.join(home, "codex"),
    piRoot: path.join(home, "pi"),
    opencodeData: path.join(home, "opencode"),
  };
  for (const root of [roots.claudeRoot, roots.codexRoot, roots.piRoot, roots.opencodeData])
    await mkdir(root, { recursive: true });
  return roots;
}

function line(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

describe("native usage scan", () => {
  it("folds CLI session files, deduplicating replayed assistant lines", async () => {
    const roots = await fixtureRoots("oint-native");
    const claude = [
      {
        type: "assistant",
        sessionId: "c1",
        cwd,
        timestamp: "2026-12-06T10:00:00.000Z",
        message: {
          id: "msg_1",
          model: "claude-sonnet",
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 10,
            output_tokens: 20,
            output_tokens_details: { thinking_tokens: 5 },
          },
        },
      },
      {
        type: "assistant",
        sessionId: "c1",
        cwd,
        timestamp: "2026-12-06T10:00:00.000Z",
        message: {
          id: "msg_1",
          model: "claude-sonnet",
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 10,
            output_tokens: 20,
            output_tokens_details: { thinking_tokens: 5 },
          },
        },
      },
    ];
    await writeFile(path.join(roots.claudeRoot, "c1.jsonl"), claude.map(line).join(""), "utf8");

    const codex = [
      {
        timestamp: "2026-12-06T11:00:00.000Z",
        type: "session_meta",
        payload: { session_id: "x1", cwd },
      },
      {
        timestamp: "2026-12-06T11:00:01.000Z",
        type: "turn_context",
        payload: { model: "gpt-5" },
      },
      {
        timestamp: "2026-12-06T11:00:02.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 50,
              cached_input_tokens: 0,
              output_tokens: 5,
              reasoning_output_tokens: 2,
              total_tokens: 55,
            },
            total_token_usage: {
              input_tokens: 50,
              cached_input_tokens: 0,
              output_tokens: 5,
              reasoning_output_tokens: 2,
              total_tokens: 55,
            },
          },
        },
      },
    ];
    await writeFile(path.join(roots.codexRoot, "x1.jsonl"), codex.map(line).join(""), "utf8");

    const pi = [
      {
        type: "session",
        id: "p1",
        cwd,
        timestamp: "2026-12-06T09:00:00.000Z",
      },
      {
        type: "message",
        id: "m1",
        timestamp: "2026-12-06T09:00:05.000Z",
        message: {
          role: "assistant",
          model: "pi-default",
          provider: "magpie",
          usage: { input: 30, output: 7, cacheRead: 5, cacheWrite: 0, reasoning: 2 },
        },
      },
    ];
    await writeFile(path.join(roots.piRoot, "p1.jsonl"), pi.map(line).join(""), "utf8");

    const project: WorkbenchProject = {
      id: "app-project",
      name: "App",
      path: cwd,
      createdAt: 0,
    };
    const scan = await scanNativeUsage(roots, [project]);
    expect(scan.buckets).toHaveLength(3);
    const report = buildUsageReport({
      buckets: scan.buckets,
      sessions: scan.sessions,
      projects: [project, ...scan.projects],
      now,
    });
    expect(report.totals).toEqual({
      inputTokens: 195,
      outputTokens: 32,
      cachedInputTokens: 15,
      reasoningTokens: 9,
      totalTokens: 227,
    });
    expect(report.models.map((model) => model.key)).toEqual([
      "claude/claude-sonnet",
      "codex/gpt-5",
      "pi/pi-default",
    ]);
    expect(report.agents.map((agent) => agent.backend)).toEqual(["claude", "codex", "pi"]);
    expect(report.projects[0]).toMatchObject({ projectId: "app-project", tokens: 227 });
    expect(report.sessions.total).toBe(3);
  });

  it("persists a per-file cache and re-reads a file only after it changes", async () => {
    const roots = await fixtureRoots("oint-native-cache");
    const cacheFile = path.join(roots.home, "cache.json");
    const file = path.join(roots.claudeRoot, "c1.jsonl");
    const reading = (id: string, inputTokens: number) =>
      line({
        type: "assistant",
        sessionId: "c1",
        cwd,
        timestamp: "2026-12-06T10:00:00.000Z",
        message: { id, model: "claude-sonnet", usage: { input_tokens: inputTokens } },
      });

    await writeFile(file, reading("m1", 10), "utf8");
    const first = await scanNativeUsage({ ...roots, cacheFile });
    expect(first.buckets.reduce((sum, bucket) => sum + bucket.inputTokens, 0)).toBe(10);
    const cache = JSON.parse(await readFile(cacheFile, "utf8")) as {
      version: number;
      files: Record<string, unknown>;
    };
    expect(cache.version).toBe(2);
    expect(Object.keys(cache.files)).toEqual([file]);

    // The file is unchanged: a different scan key still reuses its cached fold.
    const project: WorkbenchProject = { id: "app-project", name: "App", path: cwd, createdAt: 0 };
    const unchanged = await scanNativeUsage({ ...roots, cacheFile }, [project]);
    expect(unchanged.buckets.map((bucket) => bucket.projectId)).toEqual(["app-project"]);
    expect(unchanged.buckets.reduce((sum, bucket) => sum + bucket.inputTokens, 0)).toBe(10);

    // An appended reading invalidates the cache entry and is picked up. A new
    // project list also bypasses the short-lived in-memory report memo.
    await writeFile(file, reading("m1", 10) + reading("m2", 5), "utf8");
    const changed = await scanNativeUsage({ ...roots, cacheFile }, [
      { ...project, id: "app-project-2" },
    ]);
    expect(changed.buckets.map((bucket) => bucket.projectId)).toEqual(["app-project-2"]);
    expect(changed.buckets.reduce((sum, bucket) => sum + bucket.inputTokens, 0)).toBe(15);
  });

  it("uses Codex cumulative field deltas, ignoring status replays and handling counter resets", async () => {
    const roots = await fixtureRoots("oint-native-codex-replays");
    const usage = (input: number, output: number, cached = 0, reasoning = 0) => ({
      input_tokens: input,
      output_tokens: output,
      cached_input_tokens: cached,
      reasoning_output_tokens: reasoning,
      total_tokens: input + output,
    });
    const event = (second: number, total: object, last?: object) => ({
      timestamp: `2026-12-06T11:00:${String(second).padStart(2, "0")}.000Z`,
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: last } },
    });
    await writeFile(
      path.join(roots.codexRoot, "replay.jsonl"),
      [
        { type: "session_meta", payload: { id: "replay", cwd } },
        { type: "turn_context", payload: { model: "gpt" } },
        event(1, usage(100, 20, 30, 5), usage(100, 20, 30, 5)),
        event(2, usage(100, 20, 30, 5), usage(100, 20, 30, 5)),
        event(3, usage(150, 30, 40, 7), usage(50, 10, 10, 2)),
        event(4, usage(200, 45, 50, 10)),
        // Compaction can reset cumulative counters. last_token_usage, when
        // present, describes the newly charged call rather than retained context.
        event(5, usage(20, 4, 5, 1), usage(10, 2, 3, 1)),
        event(6, usage(20, 4, 5, 1), usage(10, 2, 3, 1)),
        event(7, usage(30, 7, 7, 2), usage(10, 3, 2, 1)),
      ]
        .map(line)
        .join(""),
    );
    const scan = await scanNativeUsage(roots);
    expect(scan.buckets).toHaveLength(1);
    expect(scan.buckets[0]).toMatchObject({
      inputTokens: 220,
      outputTokens: 50,
      cachedInputTokens: 55,
      reasoningTokens: 12,
      updates: 5,
    });
  });

  it("invalidates old persisted native scans after the Codex parser changes", async () => {
    const roots = await fixtureRoots("oint-native-cache-version");
    const cacheFile = path.join(roots.home, "cache.json");
    const file = path.join(roots.codexRoot, "new.jsonl");
    await writeFile(
      cacheFile,
      JSON.stringify({
        version: 1,
        files: {
          [file]: { size: 0, mtimeMs: 0, scan: { buckets: [{ inputTokens: 999 }], sessions: [] } },
        },
      }),
    );
    await writeFile(file, "");
    const scan = await scanNativeUsage({ ...roots, cacheFile });
    expect(scan.buckets).toEqual([]);
    expect(JSON.parse(await readFile(cacheFile, "utf8")).version).toBe(2);
  });

  it("links explicit native Codex subagents while keeping user forks independent", async () => {
    const roots = await fixtureRoots("oint-native-codex-parent");
    const entries = (id: string, relation: object) =>
      [
        { type: "session_meta", payload: { id, cwd, ...relation } },
        {
          type: "event_msg",
          timestamp: "2026-12-06T11:00:00Z",
          payload: {
            type: "token_count",
            info: { total_token_usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } },
          },
        },
      ]
        .map(line)
        .join("");
    await writeFile(
      path.join(roots.codexRoot, "child.jsonl"),
      entries("child", { parent_thread_id: "root" }),
    );
    await writeFile(
      path.join(roots.codexRoot, "fork.jsonl"),
      entries("fork", { forked_from_id: "root" }),
    );
    const scan = await scanNativeUsage(roots);
    expect(scan.sessions).toContainEqual({ id: "codex:child", parentSessionId: "codex:root" });
    expect(scan.sessions).toContainEqual({ id: "codex:fork" });
    const result = foldOintUsage({
      scan,
      sessions: [{ id: "app", projectId: "p1", backend: "codex", nativeSessionId: "root" }],
      ledger: [],
    });
    expect(result.buckets.map((bucket) => bucket.sessionId)).toEqual(["codex:child"]);
  });

  it("retains ledger usage from a previous CLI when current native history covers only the new CLI", () => {
    const bucket = (overrides: Partial<StoredUsageBucket>): StoredUsageBucket => ({
      date: "2026-12-06",
      sessionId: "app",
      projectId: "p1",
      backend: "claude",
      model: "sonnet",
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: now,
      lastAt: now,
      updates: 1,
      ...overrides,
    });
    const current = bucket({
      sessionId: "codex:current",
      backend: "codex",
      model: "gpt",
      inputTokens: 30,
      outputTokens: 5,
    });
    const result = foldOintUsage({
      scan: { buckets: [current], sessions: [{ id: "codex:current" }], projects: [] },
      sessions: [{ id: "app", projectId: "p1", backend: "codex", nativeSessionId: "current" }],
      ledger: [bucket({}), { ...current, sessionId: "app" }],
    });
    expect(result.buckets.map((entry) => entry.backend).sort()).toEqual(["claude", "codex"]);
    expect(
      result.buckets.reduce((sum, entry) => sum + entry.inputTokens + entry.outputTokens, 0),
    ).toBe(155);
  });

  it("matches all saved native executions while preserving missing days and contexts", () => {
    const bucket = (overrides: Partial<StoredUsageBucket>): StoredUsageBucket => ({
      date: "2026-12-06",
      sessionId: "app",
      projectId: "p1",
      backend: "claude",
      model: "sonnet",
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: now,
      lastAt: now,
      updates: 1,
      ...overrides,
    });
    const result = foldOintUsage({
      scan: {
        buckets: [
          bucket({ sessionId: "claude:old" }),
          bucket({ sessionId: "codex:current", backend: "codex" }),
        ],
        sessions: [{ id: "claude:old" }, { id: "codex:current" }],
        projects: [],
      },
      sessions: [
        {
          id: "app",
          projectId: "p1",
          backend: "codex",
          nativeSessionId: "current",
          nativeUsageSessions: [{ backend: "claude", nativeSessionId: "old" }],
        },
      ],
      ledger: [
        bucket({ nativeSessionId: "old" }),
        bucket({ backend: "codex", nativeSessionId: "current" }),
        bucket({ nativeSessionId: "missing" }),
        bucket({ date: "2026-12-05", nativeSessionId: "old" }),
      ],
    });
    expect(result.buckets.map((entry) => entry.sessionId)).toEqual([
      "claude:old",
      "codex:current",
      "app",
      "app",
    ]);
    expect(
      result.buckets
        .filter((entry) => entry.sessionId === "app")
        .map((entry) => entry.nativeSessionId),
    ).toEqual(["missing", "old"]);
  });

  it("folds the default scope to Oint sessions without double counting", () => {
    const at = new Date(2026, 11, 6, 10).getTime();
    const bucket = (
      over: Pick<StoredUsageBucket, "sessionId" | "projectId"> &
        Partial<Pick<StoredUsageBucket, "backend" | "model" | "inputTokens">>,
    ): StoredUsageBucket => ({
      date: "2026-12-06",
      backend: "claude",
      model: "claude-sonnet",
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: at,
      lastAt: at,
      updates: 1,
      ...over,
    });
    const scan = {
      buckets: [
        // A known session running in a worktree.
        bucket({ sessionId: "claude:n1", projectId: "native:worktree" }),
        // A CLI session Oint never launched, even inside an Oint project
        // directory: someone else's history, not the app's usage.
        bucket({ sessionId: "claude:foreign", projectId: "p1" }),
        // Unrelated CLI history outside every Oint project.
        bucket({ sessionId: "claude:outsider", projectId: "native:elsewhere" }),
        // A subagent of the known session.
        bucket({ sessionId: "claude:n1:agent:a1", projectId: "native:worktree" }),
      ],
      sessions: [{ id: "claude:n1" }, { id: "claude:n1:agent:a1", parentSessionId: "claude:n1" }],
      projects: [],
    };
    const sessions: OintUsageSession[] = [
      { id: "app-1", projectId: "p1", backend: "claude", nativeSessionId: "n1", title: "One" },
      { id: "app-child", projectId: "p1", backend: "claude", nativeSessionId: "a1" },
      { id: "app-agy", projectId: "p1", backend: "antigravity", title: "Agy" },
    ];
    const ledger = [
      // Same session the native scan covers: keep the native reading only.
      bucket({ sessionId: "app-1", projectId: "p1" }),
      // Antigravity has no readable file, so its ledger stays.
      bucket({ sessionId: "app-agy", projectId: "p1", backend: "antigravity", model: "gemini" }),
    ];

    const fold = foldOintUsage({
      scan,
      sessions,
      ledger,
    });
    expect(fold.buckets.map((entry) => entry.sessionId).sort()).toEqual([
      "app-agy",
      "claude:n1",
      "claude:n1:agent:a1",
    ]);
    expect(fold.buckets.every((entry) => entry.projectId === "p1")).toBe(true);
    expect(fold.sessions.map((session) => session.id)).toContain("app-agy");
    expect(fold.sessions.map((session) => session.id)).toContain("claude:n1");

    const narrowed = foldOintUsage({
      scan,
      sessions,
      ledger,
      projectId: "p2",
    });
    expect(narrowed.buckets).toEqual([]);
  });

  it("keeps Oint child attribution for current and historical native identities", () => {
    const bucket = (
      sessionId: string,
      backend: StoredUsageBucket["backend"] = "codex",
      nativeSessionId?: string,
    ): StoredUsageBucket => ({
      date: "2026-12-06",
      sessionId,
      projectId: "p1",
      backend,
      model: "test",
      ...(nativeSessionId ? { nativeSessionId } : {}),
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: now - 1000,
      lastAt: now,
      updates: 1,
    });
    const scan = {
      buckets: [
        bucket("codex:root"),
        bucket("claude:old", "claude"),
        bucket("codex:current"),
        bucket("codex:native-child"),
      ],
      sessions: [
        { id: "codex:root", title: "Native root" },
        { id: "claude:old" },
        { id: "codex:current", parentSessionId: "codex:root", title: "Native worker" },
        { id: "codex:native-child", parentSessionId: "codex:current", title: "Native child" },
      ],
      projects: [],
    };
    const result = foldOintUsage({
      scan,
      sessions: [
        {
          id: "app-root",
          projectId: "p1",
          backend: "codex",
          nativeSessionId: "root",
          title: "Lead",
        },
        {
          id: "app-child",
          projectId: "p1",
          backend: "codex",
          nativeSessionId: "current",
          nativeUsageSessions: [{ backend: "claude", nativeSessionId: "old" }],
          parentSessionId: "app-root",
          title: "Worker",
        },
      ],
      ledger: [
        bucket("app-root", "codex", "root"),
        bucket("app-child", "claude", "old"),
        bucket("app-child", "codex", "current"),
      ],
    });
    expect(result.sessions).toEqual([
      { id: "codex:root", title: "Lead" },
      { id: "claude:old", parentSessionId: "app-root", title: "Worker" },
      { id: "codex:current", parentSessionId: "app-root", title: "Worker" },
      { id: "codex:native-child", parentSessionId: "codex:current", title: "Native child" },
    ]);
    const report = buildUsageReport({ ...result, projects: [], now });
    expect(report.sessions).toEqual({
      total: 4,
      tokens: 48,
      chat: { sessions: 1, tokens: 12 },
      subagent: { sessions: 3, tokens: 36 },
    });
    expect(scan.sessions[0]?.title).toBe("Native root");
    expect(scan.sessions[1]?.parentSessionId).toBeUndefined();
  });

  it("does not discard ambiguous legacy usage when only one of several native contexts survives", () => {
    const bucket: StoredUsageBucket = {
      date: "2026-12-06",
      sessionId: "app",
      projectId: "p1",
      backend: "codex",
      model: "gpt",
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: now,
      lastAt: now,
      updates: 1,
    };
    const result = foldOintUsage({
      scan: {
        buckets: [{ ...bucket, sessionId: "codex:new", inputTokens: 10, outputTokens: 2 }],
        sessions: [{ id: "codex:new" }],
        projects: [],
      },
      sessions: [
        {
          id: "app",
          projectId: "p1",
          backend: "codex",
          nativeSessionId: "new",
          nativeUsageSessions: [{ backend: "codex", nativeSessionId: "old" }],
        },
      ],
      ledger: [bucket],
    });
    expect(result.buckets).toHaveLength(2);
    expect(result.buckets).toContainEqual(bucket);
  });

  it("attributes native OpenCode descendants through recorded parent links without replacing parent ledger", () => {
    const bucket = (sessionId: string, projectId = "p1"): StoredUsageBucket => ({
      date: "2026-12-06",
      sessionId,
      projectId,
      backend: "opencode",
      model: "gpt",
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      firstAt: now,
      lastAt: now,
      updates: 1,
    });
    const result = foldOintUsage({
      scan: {
        buckets: [
          bucket("opencode:child", "native:worktree"),
          bucket("opencode:grandchild"),
          bucket("opencode:cycle"),
        ],
        sessions: [
          { id: "opencode:child", parentSessionId: "opencode:parent" },
          { id: "opencode:grandchild", parentSessionId: "opencode:child" },
          { id: "opencode:cycle", parentSessionId: "opencode:cycle" },
        ],
        projects: [],
      },
      sessions: [{ id: "app", projectId: "p1", backend: "opencode", nativeSessionId: "parent" }],
      ledger: [bucket("app")],
    });
    expect(result.buckets.map((entry) => entry.sessionId)).toEqual([
      "opencode:child",
      "opencode:grandchild",
      "app",
    ]);
    expect(result.buckets.every((entry) => entry.projectId === "p1")).toBe(true);
  });

  it("reads assistant tokens from an OpenCode database", async () => {
    const roots = await fixtureRoots("oint-native-opencode");
    const db = new DatabaseSync(path.join(roots.opencodeData, "opencode.db"));
    try {
      db.exec(`create table session_v2 (
        id text primary key, parent_id text, directory text, title text
      )`);
      db.exec(`create table session_message (
        id text primary key, session_id text not null, type text not null,
        time_created integer not null, data text not null
      )`);
      db.prepare(
        "insert into session_v2 (id, parent_id, directory, title) values (?, ?, ?, ?)",
      ).run("s1", null, cwd, "Example");
      db.prepare(
        "insert into session_message (id, session_id, type, time_created, data) values (?, ?, ?, ?, ?)",
      ).run(
        "msg1",
        "s1",
        "assistant",
        new Date(2026, 11, 6, 10).getTime(),
        JSON.stringify({
          time: { created: new Date(2026, 11, 6, 10).getTime() },
          model: { id: "auto/deepseek" },
          tokens: { input: 40, output: 6, reasoning: 1, cache: { read: 4, write: 0 } },
        }),
      );
      db.prepare(
        "insert into session_message (id, session_id, type, time_created, data) values (?, ?, ?, ?, ?)",
      ).run(
        "msg2",
        "s1",
        "assistant",
        new Date(2026, 11, 6, 11).getTime(),
        JSON.stringify({
          time: { created: new Date(2026, 11, 6, 11).getTime() },
          model: { id: "auto/deepseek" },
          tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
      );
    } finally {
      db.close();
    }

    const scan = await scanNativeUsage(roots);
    const report = buildUsageReport({
      buckets: scan.buckets,
      sessions: scan.sessions,
      projects: [...scan.projects],
      now,
    });
    expect(report.totals.inputTokens).toBe(54);
    expect(report.totals.outputTokens).toBe(8);
    expect(report.totals.totalTokens).toBe(62);
    expect(report.models[0]?.key).toBe("opencode/auto/deepseek");
    expect(report.days.map((day) => day.date)).toEqual(["2026-12-06"]);
    expect(scan.sessions).toEqual([{ id: "opencode:s1", title: "Example" }]);
  });
});
