import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fixtureProgress, openApp } from "./workbench";
import { statusAgentName, statusAgents, statusElapsed, type StatusAgent } from "../src/workspace/status/agents";
import { themeTokens } from "../src/design/theme";
import type { CollaborationState } from "../src/collaboration/types";
import type { Message, PersistentCheckpoint } from "../src/workbench";

test("composer shows the current folder, Git branch, combined diff, and an unavailable metrics entry point", async () => {
  const { app } = await openApp((model) => {
    Object.assign(model.git, { branch: "feature/native", files: [{ path: "src/main.rs", oldPath: "", index: "M", worktree: "M", conflicted: false, combined: { added: 12, removed: 4, binary: false } }] });
  });
  await createProjectAndSession(app);
  await app.waitFor("id:composer-project-folder");
  await app.waitFor("id:composer-git-branch");
  await app.waitFor("id:composer-git-diff");
  expect(app.texts()).toContain("project");
  expect(app.texts()).toContain("feature/native");
  expect(app.texts()).toContain("+12");
  expect(app.texts()).toContain("−4");
  expect(app.shows("id:composer-api-metrics")).toBe(true);
  expect(app.texts("id:composer-api-speed")).toContain("—");
  expect(app.texts("id:composer-cache-rate")).toContain("—");

  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-header", { state: "gone" });
  await app.press("id:composer-project-folder");
  await app.waitFor("id:inspector-file-README.md");
  expect(app.shows("id:inspector-tab-files")).toBe(true);

  await app.press("id:composer-git-status");
  await app.waitFor("id:git-branch-trigger");
  expect(app.texts("id:git-branch-trigger")).toContain("feature/native");
  expect(app.shows("id:inspector-tab-git")).toBe(true);
});

test("the inset borderless composer status leaves the input's bottom corners visible", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);
  for (const mode of ["light", "dark"] as const) {
    await app.press("id:navigation-settings");
    await app.press("id:settings-appearance-" + mode);
    await app.window("settings").pressClose();

    const footer = app.viewStyle("id:composer-workspace-status")!;
    const input = app.viewStyle("id:composer-input-surface")!;
    expect(footer.backgroundColor).toBe(themeTokens(mode, "classic")["composer-status"] + "ff");
    expect(footer.backgroundColor).not.toBe(input.backgroundColor);
    expect(footer.borderWidths).toBeFalsy();
    expect(footer.cornerRadii?.slice(0, 2)).toEqual([0, 0]);
    expect(footer.cornerRadii?.[2]).toBeGreaterThan(0);
    expect(footer.cornerRadii?.[3]).toBeGreaterThan(0);
    expect(input.borderWidths?.every((width) => width > 0)).toBe(true);
    expect(input.cornerRadii?.[2]).toBeGreaterThan(0);
    expect(input.cornerRadii?.[3]).toBeGreaterThan(0);

    const footerBox = app.layout("id:composer-workspace-status")!;
    const inputBox = app.layout("id:composer-input-surface")!;
    const composerBox = app.layout("id:conversation-composer")!;
    const leftInset = footerBox.x - inputBox.x;
    const rightInset = inputBox.x + inputBox.width - (footerBox.x + footerBox.width);
    expect(leftInset).toBe(rightInset);
    expect(leftInset).toBeGreaterThan(0);
    expect(leftInset).toBeGreaterThanOrEqual(Math.max(input.cornerRadii![2], input.cornerRadii![3]));
    expect(footerBox.y).toBe(inputBox.y + inputBox.height);
    expect(composerBox.y + composerBox.height - (footerBox.y + footerBox.height)).toBe(10);
  }
});

const savedCheckpoint: PersistentCheckpoint = {
  goal: "恢复任务",
  completed: ["检查点中的已完成项"],
  nextSteps: ["检查点中的下一步"],
  status: "in_progress",
  notes: "仅来自检查点的备注",
  revision: 1,
  updatedAt: 1700000000000,
  updatedAtUtc: "2026-12-22T10:15:00Z",
};

function planEvent(toolName: string, args: unknown, sequence: number, toolStatus = "completed"): Message {
  const toolInput = JSON.stringify(args);
  return {
    id: "plan-" + sequence, sequence, role: "tool", createdAt: sequence, turnId: "turn-plan", turnStartedAt: 1, turnFinishedAt: 10,
    turnStatus: "completed", backend: toolName === "TodoWrite" ? "claude" : "codex", toolName, toolStatus,
    toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length, text: "", textBytes: 0, textTruncated: false, contentVersion: 1,
  };
}

test("session status loads collaboration only after opening the menu", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.waitUntil(() => model.gitRequests > 0);
  const composerGitRequests = model.gitRequests;
  expect(model.collaborationReads).toHaveLength(0);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  expect(model.collaborationReads).toContain("session-2");
  expect(model.gitRequests).toBe(composerGitRequests);
  expect(app.shows("id:session-status-branch")).toBe(false);
  changed();
  await app.waitUntil(() => app.shows("id:session-status-panel"));
  expect(app.shows("id:session-status-panel")).toBe(true);
});

test("session status keeps its open snapshot and refreshes after reopening", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.waitUntil(() => model.gitRequests > 0);
  const composerGitRequests = model.gitRequests;
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  const initialCollaborationReads = model.collaborationReads.length;

  const index = model.overview.sessions.findIndex((item) => item.id === "session-2");
  model.overview = {
    ...model.overview,
    sessions: model.overview.sessions.map((session, sessionIndex) => sessionIndex === index
      ? { ...session, status: "running", title: "运行中的最新会话快照" }
      : session),
  };
  changed("workspace", "session-2");
  await new Promise<void>((resolve) => setTimeout(resolve, 40));

  expect(app.shows("id:session-status-panel")).toBe(true);
  expect(app.shows("id:session-status-workspace")).toBe(false);
  expect(model.collaborationReads).toHaveLength(initialCollaborationReads);
  expect(model.gitRequests).toBe(composerGitRequests);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel", { state: "gone" });
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  expect(model.collaborationReads.length).toBeGreaterThan(initialCollaborationReads);
});

test("session status preserves its snapshot during streaming and after a later open fails", async () => {
  const { app, model, changed } = await openApp((model) => {
    model.collaborations.set("session-2", {
      root: "session-2", agents: [{ id: "visible-child", parent: "session-2", name: "reviewer", backend: "pi", model: "", member: false, stopped: false, cwd: "C:/fixture/project", status: "running", role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
      tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
    });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-agent-visible-child");
  const initialReads = model.collaborationReads.length;
  model.collaborationError = "Collaboration fixture unavailable";
  model.collaborations.set("session-2", { root: "session-2", agents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, board: [], mailbox: [], receipts: [] });
  changed("content", "session-2");
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  expect(model.collaborationReads.length).toBe(initialReads);
  expect(app.shows("id:session-status-agent-visible-child")).toBe(true);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel", { state: "gone" });
  expect(model.collaborationReads.length).toBe(initialReads);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-group-error");
  expect(model.collaborationReads.length).toBe(initialReads + 1);
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.shows("id:session-status-agent-visible-child")).toBe(true);
});

test("session status does not duplicate Git branch details moved below the composer", async () => {
  const { app } = await openApp((model) => {
    Object.assign(model.git, { branch: "feature/native", upstream: "origin/feature/native", ahead: 2, behind: 3, files: [{ path: "src/main.rs", oldPath: "", index: "M", worktree: "M", conflicted: false, combined: { added: 12, removed: 4, binary: false } }] });
  });
  await createProjectAndSession(app);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.shows("id:session-status-diff")).toBe(false);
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

test("session status holds opened details until the user closes and reopens it", async () => {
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
      checkpointEnabled: true,
      checkpointStale: false,
      checkpointConflict: false,
      todosRecorded: true,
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
      todos: [
        { id: "query", content: "实现状态查询", status: "completed" },
        { id: "card", content: "优化卡片布局", status: "completed" },
        { id: "check", content: "执行完整测试集并核对所有边界条件", status: "in_progress" },
      ],
    });
  });
  await createProjectAndSession(app);

  await app.press("id:session-status");
  await app.waitFor("id:session-status-sleep");
  await app.waitFor("id:session-status-todo-check");
  const waitingText = app.texts("id:session-status-sleep").join(" ");
  expect(waitingText).toContain("约 25s 后唤醒");
  expect(waitingText).toContain("等待构建队列完成");
  expect(app.shows("id:session-status-persistent")).toBe(false);
  expect(app.shows("id:session-status-todos")).toBe(true);

  const initialPersistentReads = model.persistentReads.length;
  // New status data arrives while the user is still reading the open panel.
  model.overview = {
    ...model.overview,
    sessions: model.overview.sessions.map((item) => item.id === "session-2" ? { ...item, sessionMode: "persistent" } : item),
  };
  model.persistentStatuses.set("session-2", fixtureProgress({
    sessionMode: "persistent",
    active: true,
    checkpointEnabled: true,
    checkpoint: { ...savedCheckpoint, goal: "后台新进度" },
  }));
  changed("workspace", "session-2");
  await new Promise<void>((resolve) => setTimeout(resolve, 40));

  expect(model.persistentReads.length).toBe(initialPersistentReads);
  expect(app.shows("id:session-status-persistent")).toBe(false);
  expect(app.shows("id:session-status-sleep")).toBe(true);
  expect(app.texts()).not.toContain("后台新进度");
  expect(app.shows("id:session-status-persistent-checkpoint")).toBe(false);
  expect(app.shows("id:session-status-todo-check")).toBe(true);
  expect(app.shows("id:session-status-todos")).toBe(true);
  expect(app.texts()).not.toContain("持续模式");
  expect(app.texts()).toContain("待办");
  expect(app.texts()).toContain("2/3");
  expect(app.texts()).not.toContain("持续模式");
  expect(app.texts()).toContain("等待构建队列完成");
  expect(app.texts()).not.toContain("完成端到端回归测试");
  expect(app.texts()).not.toContain("检查点 #4");
  expect(app.texts()).not.toContain("已通过核心单元测试");
  expect(app.texts("id:session-status-persistent-checkpoint")).toEqual([]);
  expect(app.texts("id:session-status-todo-query")).toContain("实现状态查询");
  expect(app.texts("id:session-status-todo-card")).toContain("优化卡片布局");
  expect(app.texts("id:session-status-todo-check")).toContain("执行完整测试集并核对所有边界条件");

  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel", { state: "gone" });
  await app.press("id:session-status");
  await app.waitFor("id:session-status-persistent");
  expect(model.persistentReads.length).toBe(initialPersistentReads + 1);
  expect(app.shows("id:session-status-persistent-badge")).toBe(true);
  await app.waitFor("text:后台新进度");
  expect(app.shows("id:session-status-persistent-checkpoint")).toBe(true);
  expect(app.texts("id:session-status-persistent-checkpoint").join(" ")).toContain("后台新进度");
});

test("session status does not show Git errors after Git details move below the composer", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  await app.waitUntil(() => model.gitRequests > 0);
  const composerGitRequests = model.gitRequests;
  model.gitError = "无法打开 Git 仓库，请检查项目目录和访问权限。";
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel");
  await app.waitFor("id:session-status-empty");
  expect(app.shows("id:session-status-branch")).toBe(false);
  expect(app.shows("id:session-status-diff")).toBe(false);
  expect(app.shows("id:session-status-git-error")).toBe(false);
  expect(model.gitRequests).toBe(composerGitRequests);
});

test("composer telemetry keeps the open details snapshot until reopened", async () => {
  const app = await open("./fixtures/composer-status.tsx", { platform: "windows", width: 800, height: 360, localeSettings: { languages: ["zh-CN"] } });
  await app.waitFor("id:composer-project-folder");
  expect(app.texts()).toContain("project");
  expect(app.shows("id:composer-api-metrics")).toBe(true);
  expect(app.texts("id:composer-api-speed")).toContain("—");
  expect(app.texts("id:composer-cache-rate")).toContain("—");
  expect(app.texts("id:composer-context-usage")).toContain("—");
  expect(app.shows("id:composer-api-metrics-popover")).toBe(false);
  await app.press("id:show-composer-metrics");
  expect(app.texts("id:composer-api-speed")).toContain("≈132 tok/s");
  expect(app.texts("id:composer-cache-rate")).toContain("11%");
  expect(app.texts("id:composer-context-usage")).toContain("55%");
  await app.press("id:composer-api-metrics");
  await app.waitFor("id:composer-api-metrics-popover");
  expect(app.texts("id:composer-api-speed-detail")).toContain("≈132 tok/s");
  expect(app.texts()).toContain("观测输出速度 · 流式估算");
  expect(app.texts("id:composer-context-usage-detail")).toContain("550 / 1,000");
  expect(app.texts()).toContain("上下文（已用 / 上限） · 估算");
  const trigger = app.layout("id:composer-api-metrics")!;
  const popover = app.layout("id:composer-api-metrics-popover")!;
  expect(popover.y + popover.height).toBeLessThan(trigger.y);
  await app.waitFor("text:150 tok/s");
  expect(app.texts("id:composer-api-speed-detail")).toContain("≈132 tok/s");
  await app.keyboard.press("escape");
  await app.waitFor("id:composer-api-metrics-popover", { state: "gone" });
  await app.press("id:composer-api-metrics");
  await app.waitFor("id:composer-api-metrics-popover");
  expect(app.texts("id:composer-api-speed-detail")).toContain("150 tok/s");
  expect(app.texts()).toContain("观测输出速度");
});

for (const source of ["todos", "checkpoint"] as const) {
  test("session status resolves conflicting progress with " + source + " and retries a failed request", async () => {
    const { app, model } = await openApp((fixture) => {
      fixture.persistentStatuses.set("session-2", fixtureProgress({
        todosRecorded: true,
        todos: [{ id: "original", content: "会话中的待办", status: "in_progress" }],
        checkpoint: savedCheckpoint,
        checkpointConflict: true,
      }));
    });
    await createProjectAndSession(app);
    await app.press("id:session-status");
    await app.waitFor("id:session-status-progress-conflict");
    expect(app.shows("id:session-status-todo-original")).toBe(true);
    expect(app.texts()).toContain("检查点中的下一步");
    expect(model.progressResolutions).toHaveLength(0);
    const choice = source === "todos" ? "id:session-status-keep-todos" : "id:session-status-use-checkpoint";
    model.progressResolutionError = "Progress unavailable";
    await app.press(choice);
    await app.waitFor("id:session-status-resolution-error");
    expect(app.shows("id:session-status-progress-conflict")).toBe(true);
    model.progressResolutionError = "";
    await app.press(choice);
    await app.waitUntil(() => !app.shows("id:session-status-progress-conflict"));
    expect(model.progressResolutions).toEqual([{ sessionId: "session-2", source }, { sessionId: "session-2", source }]);
    expect(app.shows("id:session-status-todo-original")).toBe(source === "todos");
    expect(app.shows("id:session-status-todo-next-0")).toBe(source === "checkpoint");
    expect(app.shows("id:session-status-resolution-error")).toBe(false);
  });
}

for (const backend of ["claude", "codex"]) {
  test("session status shows only the latest successful native plan from " + backend + " until Oint records progress", async () => {
    const { app, model, changed } = await openApp();
    await createProjectAndSession(app);
    const current = backend === "claude"
      ? planEvent("TodoWrite", { todos: [{ content: "界面原生计划", status: "completed" }] }, 2)
      : planEvent("functions.update_plan", { plan: [{ step: "界面原生计划", status: "completed" }] }, 2);
    model.messages.set("session-2", [
      planEvent("update_plan", { plan: [{ step: "旧计划", status: "pending" }] }, 1),
      current,
      planEvent("TodoWrite", { todos: [{ content: "失败的计划", status: "pending" }] }, 3, "failed"),
    ]);
    await app.press("id:navigation-project-session-session-2");
    await app.press("id:session-status");
    await app.waitFor("id:session-status-todo-native-plan-2-0");
    expect(app.texts()).toContain("执行计划 · " + backend);
    expect(app.texts()).toContain("界面原生计划");
    expect(model.persistentStatuses.has("session-2")).toBe(false);
    model.persistentStatuses.set("session-2", fixtureProgress({ todosRecorded: true, todos: [{ id: "oint", content: "正式进度", status: "pending" }] }));
    changed("workspace", "session-2");
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(app.shows("id:session-status-todo-native-plan-2-0")).toBe(true);
    expect(app.shows("id:session-status-todo-oint")).toBe(false);
    await app.press("id:session-status");
    await app.waitFor("id:session-status-panel", { state: "gone" });
    await app.press("id:session-status");
    await app.waitFor("id:session-status-todo-oint");
    expect(app.shows("id:session-status-todo-native-plan-2-0")).toBe(false);
    model.persistentStatuses.set("session-2", fixtureProgress({ todosRecorded: true }));
    changed("workspace", "session-2");
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(app.shows("id:session-status-todo-oint")).toBe(true);
    await app.press("id:session-status");
    await app.waitFor("id:session-status-panel", { state: "gone" });
    await app.press("id:session-status");
    await app.waitUntil(() => !app.shows("id:session-status-todos"));
    expect(app.shows("id:session-status-panel")).toBe(true);
  });
}

test("session status never revives a cleared list from stale or disabled checkpoint data", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.overview = { ...model.overview, sessions: model.overview.sessions.map((session) => ({ ...session, sessionMode: "persistent" })) };
  const progress = fixtureProgress({ sessionMode: "persistent", todosRecorded: true, checkpointEnabled: true, checkpoint: savedCheckpoint, checkpointStale: true });
  model.persistentStatuses.set("session-2", progress);
  changed("workspace", "session-2");
  await app.waitFor("text:持续");
  await app.press("id:session-status");
  await app.waitFor("id:session-status-checkpoint-stale");
  expect(app.shows("id:session-status-checkpoint-stale-goal")).toBe(true);
  expect(app.shows("id:session-status-checkpoint-stale-notes")).toBe(true);
  expect(app.texts()).toContain(savedCheckpoint.goal);
  expect(app.texts()).toContain(savedCheckpoint.notes);
  expect(app.shows("id:session-status-persistent-checkpoint")).toBe(false);
  expect(app.shows("id:session-status-todos")).toBe(false);
  model.persistentStatuses.set("session-2", { ...progress, checkpointEnabled: false, checkpointStale: false });
  changed("workspace", "session-2");
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  expect(app.shows("id:session-status-checkpoint-stale")).toBe(true);
  await app.press("id:session-status");
  await app.waitFor("id:session-status-panel", { state: "gone" });
  await app.press("id:session-status");
  await app.waitUntil(() => !app.shows("id:session-status-checkpoint-stale"));
  expect(app.shows("id:session-status-persistent")).toBe(true);
  expect(app.shows("id:session-status-persistent-checkpoint")).toBe(false);
  expect(app.shows("id:session-status-todos")).toBe(false);
});

test("session status renders regular session todos from oint_todo in the shared todo section", async () => {
  const { app } = await openApp((m) => {
    m.persistentStatuses.set("session-2", fixtureProgress({
      todosRecorded: true,
      todos: [
        { id: "t1", content: "梳理会话状态组件交互细节", status: "completed" },
        { id: "t2", content: "实现内置 oint_todo 工具并在普通模式中提供", status: "in_progress" },
        { id: "t3", content: "发布 1.2.3 版本与更新日志", status: "pending" },
      ],
    }));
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
