import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  BackgroundTask,
  ProjectDiff,
  Team,
  WorkbenchApi,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { SessionStatus } from "./SessionStatus";
import { strings } from "./strings";

const text = strings("en-US");
const session: WorkbenchSession = {
  id: "session",
  projectId: "project",
  backend: "claude",
  title: "Example",
  titleSource: "prompt",
  status: "running",
  model: "",
  permissionMode: "",
  createdAt: 1,
  updatedAt: 1,
  messages: [],
};
const snapshot = {
  sessions: [session],
  teams: [],
  tasks: [],
  settings: { language: "en-US" },
} as unknown as WorkbenchSnapshot;
const summary: ProjectDiff = { git: true, files: [], added: 3, removed: 1, truncated: false };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows only running background processes below subagents, removes exited tasks and stops polling when closed", async () => {
  let tasks: BackgroundTask[] = [
    { id: "job:42:1", name: "node", pid: 42, backend: "codex", status: "running" },
    { id: "job:43:1", name: "finished", pid: 43, backend: "pi", status: "exited" },
  ];
  const backgroundTasks = vi.fn(async () => tasks);
  const child: WorkbenchSession = {
    ...session,
    id: "child",
    parentSessionId: session.id,
    title: "Worker",
  };
  render(
    <SessionStatus
      anchorRef={{ current: null }}
      session={session}
      snapshot={{ ...snapshot, sessions: [session, child] }}
      api={
        {
          projectDiff: async () => summary,
          backgroundTasks,
          workspaceOpeners: async () => [],
        } as unknown as WorkbenchApi
      }
      text={text}
      reportError={vi.fn()}
      onInspect={vi.fn()}
      onOpenDiff={vi.fn()}
      onOpenGit={vi.fn()}
      onOpenTeam={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
  const section = await screen.findByRole("region", { name: text.backgroundTasks });
  await within(section).findByText("node · 42");
  expect(within(section).queryByText("finished · 43")).toBeNull();
  expect(within(section).queryByText(text.backgroundExited)).toBeNull();
  expect(section.previousElementSibling?.getAttribute("aria-label")).toBe(text.subagents);
  expect(
    within(section).getByText(text.backgroundRunning).classList.contains("wb-status-value"),
  ).toBe(true);
  vi.useFakeTimers();
  // The initial response scheduled a real timer; reopen to switch polling to the fake clock.
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
  await act(async () => {});
  tasks = [{ ...tasks[0]!, status: "exited" }];
  await act(async () => vi.advanceTimersByTime(2000));
  expect(screen.queryByText("node · 42")).toBeNull();
  expect(screen.queryByText(text.backgroundExited)).toBeNull();
  expect(screen.getByText(text.noBackgroundTasks)).toBeTruthy();
  backgroundTasks.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => vi.advanceTimersByTime(2000));
  expect(screen.getByText(text.backgroundTasksUnavailable)).toBeTruthy();
  const calls = backgroundTasks.mock.calls.length;
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await act(async () => vi.advanceTimersByTime(20_000));
  expect(backgroundTasks).toHaveBeenCalledTimes(calls);
});

it.each(["active", "paused", "closed"] as const)(
  "shows the team's %s state directly below the agent and opens its sidebar page",
  async (status) => {
    const team: Team = {
      id: "team",
      projectId: session.projectId,
      leadSessionId: session.id,
      name: "Review team",
      status,
      createdAt: 1,
      updatedAt: 1,
      members: [],
    };
    const onOpenTeam = vi.fn();
    render(
      <SessionStatus
        anchorRef={{ current: null }}
        session={session}
        snapshot={{ ...snapshot, teams: [team] }}
        api={
          {
            projectDiff: vi.fn(async () => summary),
            backgroundTasks: vi.fn(async () => []),
            workspaceOpeners: vi.fn(async () => []),
          } as unknown as WorkbenchApi
        }
        text={text}
        reportError={vi.fn()}
        onInspect={vi.fn()}
        onOpenDiff={vi.fn()}
        onOpenGit={vi.fn()}
        onOpenTeam={onOpenTeam}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
    const panel = await screen.findByRole("dialog", { name: text.sessionStatus });
    const label =
      status === "active"
        ? text.teamActive
        : status === "paused"
          ? text.teamPaused
          : text.teamClosed;
    const row = within(panel).getByRole("button", { name: `${text.teamPanelTitle}: ${label}` });
    expect(row.previousElementSibling?.classList.contains("wb-status-row")).toBe(true);
    expect(row.previousElementSibling?.textContent).toContain("Claude Code");
    expect(row.querySelector("[data-status]")?.getAttribute("data-status")).toBe(status);
    fireEvent.click(row);
    expect(onOpenTeam).toHaveBeenCalledExactlyOnceWith();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);

it("coalesces streaming snapshots and reopened panels, polls after completion and stops on close", async () => {
  const pending: Array<(diff: ProjectDiff) => void> = [];
  const projectDiff = vi.fn(
    () =>
      new Promise<ProjectDiff>((resolve) => {
        pending.push(resolve);
      }),
  );
  const api = {
    projectDiff,
    backgroundTasks: vi.fn(async () => []),
    workspaceOpeners: vi.fn(async () => []),
  } as unknown as WorkbenchApi;
  const props = {
    api,
    snapshot,
    text,
    anchorRef: { current: null },
    reportError: vi.fn(),
    onInspect: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenGit: vi.fn(),
    onOpenTeam: vi.fn(),
  };
  const view = render(<SessionStatus {...props} session={session} />);
  fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
  await waitFor(() => expect(projectDiff).toHaveBeenCalledTimes(1));
  for (let revision = 2; revision <= 21; revision++) {
    view.rerender(<SessionStatus {...props} session={{ ...session, updatedAt: revision }} />);
  }
  expect(projectDiff).toHaveBeenCalledTimes(1);

  fireEvent.keyDown(screen.getByRole("dialog", { name: text.sessionStatus }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: text.sessionStatus }));
  await screen.findByRole("dialog", { name: text.sessionStatus });
  expect(projectDiff).toHaveBeenCalledTimes(1);

  vi.useFakeTimers();
  await act(async () => pending[0]?.(summary));
  expect(screen.getByRole("button", { name: "Changes: +3 −1" })).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(1_999));
  expect(projectDiff).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(1));
  expect(projectDiff).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(projectDiff).toHaveBeenCalledTimes(2);
  // A background refresh keeps the previous summary visible.
  expect(screen.getByRole("button", { name: "Changes: +3 −1" })).toBeTruthy();
  await act(async () => pending[1]?.({ ...summary, added: 4 }));
  expect(screen.getByRole("button", { name: "Changes: +4 −1" })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog", { name: text.sessionStatus }), { key: "Escape" });
  await act(async () => vi.advanceTimersByTime(20_000));
  expect(projectDiff).toHaveBeenCalledTimes(2);
});
