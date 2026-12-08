import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MotionProvider } from "@/renderer/lib/motion";
import type { WorkbenchSession } from "@/shared/workbench";
import { SessionHistory } from "./SessionHistory";
import { strings } from "./strings";

const text = strings("en-US");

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
    backend: "codex",
    createdAt: 1,
    updatedAt,
    status: "idle",
    model: "",
    permissionMode: "auto-edit",
    messages: [],
    ...extra,
  };
}

function history(sessions: WorkbenchSession[], language = "en-US", menu: string | null = null) {
  const actions = {
    onSelect: vi.fn(),
    onMenuChange: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onDelete: vi.fn(),
  };
  const view = render(
    <MotionProvider>
      <SessionHistory
        sessions={sessions}
        projects={[{ id: "project", name: "Oint", path: "D:/oint", createdAt: 1 }]}
        query=""
        selectedId={sessions[0]?.id ?? null}
        unread={new Set(["Unread task"])}
        menu={menu}
        text={strings(language)}
        language={language}
        {...actions}
      />
    </MotionProvider>,
  );
  return { ...view, ...actions };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("chronological conversations", () => {
  it.each(["en-US", "zh-CN"])("renders localized month headings with years in %s", (language) => {
    const date = new Date(2024, 1, 10).getTime();
    history([session("Review changes", date)], language);
    const month = new Intl.DateTimeFormat(language, { year: "numeric", month: "long" }).format(
      date,
    );
    expect(screen.getByRole("heading", { name: month })).toBeTruthy();
    const row = screen.getByRole("button", { name: "Review changes" });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(row.getAttribute("aria-description")).toBe("Oint");
  });

  it("keeps selection, unread indicators and independent menu actions in the history list", () => {
    const { onSelect, onMenuChange } = history([session("Unread task", Date.now())]);
    fireEvent.click(screen.getByRole("button", { name: "Unread task" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("Unread task");
    const options = screen.getByRole("button", { name: `${text.sessionOptions}: Unread task` });
    expect(options.querySelector(".wb-session-unread-dot")).toBeTruthy();
    fireEvent.click(options);
    expect(onMenuChange).toHaveBeenCalledWith("history-session:Unread task");
  });

  it("allows archiving an active conversation and keeps delete disabled", async () => {
    const active = session("Running task", Date.now(), { status: "running" });
    const { onArchive } = history([active], "en-US", "history-session:Running task");
    const menu = await screen.findByRole("menu");
    expect(
      within(menu).getByRole("menuitem", { name: text.delete }).getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(within(menu).getByRole("menuitem", { name: text.archiveSession }));
    expect(onArchive).toHaveBeenCalledExactlyOnceWith(active);
  });

  it("refreshes date headings at midnight without a snapshot update", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 23, 59, 59));
    history([session("Late task", Date.now())]);
    expect(screen.getByRole("heading", { name: text.today })).toBeTruthy();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("heading", { name: text.today })).toBeNull();
    expect(screen.getByRole("heading", { name: text.yesterday })).toBeTruthy();
  });

  it("refreshes the calendar after the app resumes from sleep", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 14));
    history([session("Afternoon task", Date.now())]);
    vi.setSystemTime(new Date(2026, 11, 9, 10));
    fireEvent.focus(window);
    expect(screen.queryByRole("heading", { name: text.today })).toBeNull();
    expect(screen.getByRole("heading", { name: text.yesterday })).toBeTruthy();
  });
});
