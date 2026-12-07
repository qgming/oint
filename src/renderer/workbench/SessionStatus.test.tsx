import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ProjectDiff,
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
  tasks: [],
  settings: { language: "en-US" },
} as unknown as WorkbenchSnapshot;
const summary: ProjectDiff = { git: true, files: [], added: 3, removed: 1, truncated: false };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
