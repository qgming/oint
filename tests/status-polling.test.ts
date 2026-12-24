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
  await app.waitUntil(() => app.texts().includes("运行中的最新会话快照"));

  expect(app.shows("id:session-status-panel")).toBe(true);
  expect(app.shows("id:session-status-workspace")).toBe(false);
  expect(model.collaborationReads).toHaveLength(initialCollaborationReads);
  expect(model.gitRequests).toBe(initialGitRequests);
});

test("session status preserves snapshots when a later poll fails", async () => {
  const { app, model } = await openApp((model) => {
    model.collaborations.set("session-2", {
      root: "session-2", agents: [{ id: "visible-child", parent: "session-2", name: "reviewer", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
      tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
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

test("session status formats real Git branch upstream counts and combined changes in one row", async () => {
  const { app } = await openApp((model) => {
    Object.assign(model.git, { branch: "feature/native", upstream: "origin/feature/native", ahead: 2, behind: 3, files: [{ path: "src/main.rs", oldPath: "", index: "M", worktree: "M", conflicted: false, combined: { added: 12, removed: 4, binary: false } }] });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-branch");
  expect(app.texts()).toContain("feature/native");
  expect(app.texts()).toContain("↑2 ↓3");
  expect(app.shows("id:session-status-diff")).toBe(true);
  expect(app.texts()).toContain("+12");
  expect(app.texts()).toContain("−4");
  expect(app.accessibility("id:session-status-branch")?.label).toBe("feature/native (+12 −4)");
});

test("session status displays only the final segment of qualified agent names", () => {
  expect(statusAgentName("/root/reviewer")).toBe("reviewer");
  expect(statusAgentName("C:\\agents\\worker")).toBe("worker");
  expect(statusAgentName("reviewer")).toBe("reviewer");
});

test("session status descendants sort active native agents and use only their recorded times", () => {
  const group: CollaborationState = {
    root: "root", agents: [{ id: "child", parent: "root", name: "verifier", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "completed", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    nativeAgents: [{ id: "native", owner: "child", backend: "codex", model: "", parentId: "", parentToolId: "", name: "native verifier", instruction: "Inspect code", status: "starting", startedAt: 10_000, updatedAt: 11_000, truncated: false, messages: [] }],
    tasks: [{ taskId: "task", parent: "root", childSessionId: "child", requestId: "request", task: "Inspect code", status: "completed", result: "Done", turn: "turn", createdAt: 0, finishedAt: 90_000, notify: false, prompt: "Inspect code", fingerprint: "fingerprint", freshContext: false, restart: false }],
    posts: [], nextSeq: 0, board: [], mailbox: [], receipts: [],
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

test("session status renders persistent mode card and unified full todo list only when persistent mode is enabled", async () => {
  const { app, model, changed } = await openApp((m) => {
    m.persistentStatuses.set("session-2", {
      sessionMode: "persistent",
      active: true,
      sessionElapsedSeconds: 300,
      turnElapsedSeconds: 45,
      budgetSeconds: 1200,
      budgetRemainingSeconds: 900,
      budgetDeadlineUtc: "2026-12-22T10:30:00Z",
      compactionCount: 2,
      sleeping: true,
      sleepRequestedSeconds: 60,
      sleepRemainingSeconds: 25,
      sleepReason: "等待构建队列完成",
      checkpoint: {
        goal: "完成端到端回归测试",
        status: "in_progress",
        completed: ["实现状态查询", "优化卡片布局"],
        nextSteps: ["执行完整测试集并核对所有边界条件"],
        notes: "已通过核心单元测试",
        revision: 4,
        updatedAt: 1700000000000,
        updatedAtUtc: "2026-12-22T10:15:00Z",
      },
      todos: [],
    });
  });
  await createProjectAndSession(app);

  // In default mode, persistent section must NOT appear even if a stale checkpoint exists in storage.
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  expect(app.shows("id:session-status-persistent")).toBe(false);
  expect(app.shows("id:session-status-todos")).toBe(false);

  // Enable persistent mode on the session and refresh workspace state.
  model.overview = {
    ...model.overview,
    sessions: model.overview.sessions.map((item) => item.id === "session-2" ? { ...item, sessionMode: "persistent" } : item),
  };
  changed("workspace", "session-2");

  await app.waitFor("id:session-status-persistent");
  expect(model.persistentReads).toContain("session-2");
  expect(app.shows("id:session-status-persistent-badge")).toBe(true);
  expect(app.shows("id:session-status-persistent-sleep")).toBe(true);
  expect(app.shows("id:session-status-persistent-checkpoint")).toBe(true);
  expect(app.shows("id:session-status-todos")).toBe(true);
  expect(app.texts()).toContain("持续模式");
  expect(app.texts()).toContain("待办");
  expect(app.texts()).toContain("2/3");
  expect(app.texts()).toContain("定时等待");
  expect(app.texts()).toContain("等待构建队列完成");
  expect(app.texts()).toContain("完成端到端回归测试");
  expect(app.texts()).toContain("检查点 #4");
  expect(app.texts()).toContain("实现状态查询");
  expect(app.texts()).toContain("优化卡片布局");
  expect(app.texts()).toContain("执行完整测试集并核对所有边界条件");
});

test("session status hides Git branch, diff, and missing-repo error when project has no Git info", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.gitError = "无法打开 Git 仓库，请检查项目目录和访问权限。";
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  await app.waitUntil(() => model.gitRequests > 0);
  await app.waitFor("id:session-status-empty");
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.shows("id:session-status-diff")).toBe(false);
  expect(app.shows("id:session-status-git-error")).toBe(false);
});

test("session status renders regular session todos from oint_todo in the shared todo section", async () => {
  const { app } = await openApp((m) => {
    m.persistentStatuses.set("session-2", {
      sessionMode: "default",
      active: false,
      sessionElapsedSeconds: 0,
      turnElapsedSeconds: 0,
      budgetSeconds: 86400,
      budgetRemainingSeconds: 86400,
      budgetDeadlineUtc: "",
      compactionCount: 0,
      sleeping: false,
      sleepRequestedSeconds: 0,
      sleepRemainingSeconds: 0,
      sleepReason: "",
      checkpoint: null,
      todos: [
        { id: "t1", content: "梳理会话状态组件交互细节", status: "completed" },
        { id: "t2", content: "实现内置 oint_todo 工具并在普通模式中提供", status: "in_progress" },
        { id: "t3", content: "发布 1.2.3 版本与更新日志", status: "pending" },
      ],
    });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-todos");
  expect(app.shows("id:session-status-persistent")).toBe(false);
  expect(app.texts()).toContain("待办");
  expect(app.texts()).toContain("1/3");
  expect(app.texts()).toContain("梳理会话状态组件交互细节");
  expect(app.texts()).toContain("实现内置 oint_todo 工具并在普通模式中提供");
  expect(app.texts()).toContain("发布 1.2.3 版本与更新日志");
});
