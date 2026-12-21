import { expect, test } from "nsh/test";
import { createProjectAndSession, openApp } from "./workbench";
import { statusAgentName, statusAgents, statusElapsed, type StatusAgent } from "../src/workspace/status/agents";
import type { CollaborationState } from "../src/collaboration/types";

test("session status loads Git and collaboration only after opening the menu", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  expect(model.gitRequests).toBe(0);
  expect(model.collaborationReads).toHaveLength(0);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-branch");
  expect(model.collaborationReads).toContain("session-2");
  expect(model.gitRequests).toBe(1);
  expect(app.shows("id:session-status-branch")).toBe(true);
  changed();
  await app.waitUntil(() => app.shows("id:session-status-panel"));
  expect(app.shows("id:session-status-panel")).toBe(true);
});

test("session status stays open and refreshes the latest session snapshot", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  const initialCollaborationReads = model.collaborationReads.length;
  const initialGitRequests = model.gitRequests;

  const index = model.overview.sessions.findIndex((item) => item.id === "session-2");
  model.overview = {
    ...model.overview,
    sessions: model.overview.sessions.map((session, sessionIndex) => sessionIndex === index
      ? { ...session, status: "running", title: "运行中的最新会话快照" }
      : session),
  };
  changed("workspace", "session-2");
  await app.waitUntil(() => app.texts().includes("运行中的最新会话快照") && app.texts().includes("执行中"));

  expect(app.shows("id:session-status-panel")).toBe(true);
  expect(model.collaborationReads).toHaveLength(initialCollaborationReads);
  expect(model.gitRequests).toBe(initialGitRequests);
});

test("session status preserves snapshots when a later poll fails", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", {
      root: "session-2", agents: [{ id: "visible-child", parent: "session-2", name: "reviewer", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "running" }],
      tasks: [], team: null, mailbox: [], board: [], receipts: [],
    });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-visible-child");
  model.gitError = "Git fixture unavailable";
  model.collaborationError = "Collaboration fixture unavailable";
  await app.waitFor("id:session-status-git-error");
  await app.waitFor("id:session-status-group-error");
  expect(app.shows("id:session-status-branch")).toBe(true);
  expect(app.shows("id:session-status-agent-visible-child")).toBe(true);
});

test("session status formats real Git branch upstream counts and combined changes", async () => {
  const { app } = await openApp((model) => {
    Object.assign(model.git, { branch: "feature/native", upstream: "origin/feature/native", ahead: 2, behind: 3, files: [{ path: "src/main.rs", oldPath: "", index: "M", worktree: "M", conflicted: false, combined: { added: 12, removed: 4, binary: false } }] });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-branch");
  expect(app.texts()).toContain("feature/native");
  expect(app.texts()).toContain("origin/feature/native ↑2 ↓3");
  expect(app.accessibility("id:session-status-diff")?.label).toBe("差异: +12 −4");
});

test("session status displays only the final segment of qualified agent names", () => {
  expect(statusAgentName("/root/reviewer")).toBe("reviewer");
  expect(statusAgentName("C:\\agents\\worker")).toBe("worker");
  expect(statusAgentName("reviewer")).toBe("reviewer");
});

test("session status descendants sort active native agents and use only their recorded times", () => {
  const group: CollaborationState = {
    root: "root", agents: [{ id: "child", parent: "root", name: "verifier", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "completed" }],
    nativeAgents: [{ id: "native", owner: "child", backend: "codex", model: "", parentId: "", parentToolId: "", name: "native verifier", instruction: "Inspect code", status: "starting", startedAt: 10_000, updatedAt: 11_000, truncated: false, messages: [] }],
    tasks: [{ taskId: "task", parent: "root", childSessionId: "child", requestId: "request", task: "Inspect code", status: "completed", result: "Done", turn: "turn", createdAt: 0, finishedAt: 90_000, notify: false, prompt: "Inspect code", fingerprint: "fingerprint", freshContext: false, restart: false }],
    board: [], mailbox: [], receipts: [],
  };
  const entries = statusAgents(group, "root");
  expect(entries.map((agent) => agent.id)).toEqual(["native", "child"]);
  expect(entries[0].parentName).toBe("verifier");
  expect(statusElapsed(entries[0], 11_000)).toBe("1s");
  expect(statusElapsed(entries[1], 99_000)).toBe("1m 30s");
  expect(statusAgents(group, "other")).toHaveLength(0);
  expect(statusElapsed({ ...entries[0], status: "unconfirmed" }, 15_000)).toBeUndefined();
  const row: StatusAgent = { ...entries[1], startedAt: 0, completedAt: 90_060_000 };
  expect(statusElapsed(row, 0)).toBe("1d 1h");
});
