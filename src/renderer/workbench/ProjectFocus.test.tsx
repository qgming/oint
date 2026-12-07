import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi, WorkbenchSnapshot } from "@/shared/workbench";
import { strings } from "./strings";
import { WorkbenchApp } from "./WorkbenchApp";

const text = strings("en-US");

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("project editor keyboard navigation", () => {
  it("returns focus to the project actions after editing a collapsed project's appearance", async () => {
    const snapshot: WorkbenchSnapshot = {
      revision: 1,
      projects: [{ id: "project", name: "Example", path: "D:\\work\\example", createdAt: 1 }],
      sessions: [],
      tasks: [],
      teams: [],
      approvals: [],
      backends: [],
      settings: {
        language: "en-US",
        theme: "light",
        backends: {
          claude: { executable: "", model: "", permissionMode: "" },
          codex: { executable: "", model: "", permissionMode: "" },
          pi: { executable: "", model: "", permissionMode: "" },
          antigravity: { executable: "", model: "", permissionMode: "" },
          opencode: { executable: "", model: "", permissionMode: "" },
        },
      },
    };
    const api = {
      updateState: vi.fn(async () => ({
        status: "idle",
        currentVersion: "0.1.0",
        installation: "restart",
      })),
      subscribeUpdates: vi.fn(() => () => {}),
      snapshot: vi.fn(async () => snapshot),
      subscribe: vi.fn(() => () => {}),
      window: vi.fn(async () => {}),
    } as unknown as WorkbenchApi;
    render(<WorkbenchApp api={api} />);
    const project = await screen.findByRole("button", { name: "Example" });
    fireEvent.click(project);
    expect(project.getAttribute("aria-expanded")).toBe("false");
    const trigger = screen.getByRole("button", { name: `${text.projectOptions}: Example` });
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Enter", code: "Enter" });
    fireEvent.click(trigger, { detail: 0 });
    const edit = await screen.findByRole("menuitem", { name: text.editProject });
    await waitFor(() => expect(document.activeElement).toBe(edit));
    fireEvent.click(edit, { detail: 0 });
    const dialog = await screen.findByRole("dialog", { name: text.editProject });
    const input = within(dialog).getByRole("textbox", { name: text.projectName });
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(project.getAttribute("aria-expanded")).toBe("false");
  });
});
