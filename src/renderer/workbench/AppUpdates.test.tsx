import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateState } from "@/shared/updates";
import type { WorkbenchApi } from "@/shared/workbench";
import { version } from "../../../package.json";
import { SidebarUpdate, UpdatePanel, useAppUpdates } from "./AppUpdates";
import { strings } from "./strings";

afterEach(cleanup);
const text = strings("en-US");
const state: UpdateState = {
  status: "available",
  currentVersion: "0.1.0",
  version: "0.2.0",
  releaseNotes: [
    "# A new release",
    "",
    "This is **important**.",
    "",
    "- Faster startup",
    "- Better teams",
  ].join("\n"),
};

function fixture() {
  let listener: (next: UpdateState) => void = () => {};
  const unsubscribe = vi.fn();
  const api = {
    updateState: vi.fn(async () => state),
    subscribeUpdates: vi.fn((callback) => {
      listener = callback;
      return unsubscribe;
    }),
    checkForUpdates: vi.fn(async () => state),
    downloadUpdate: vi.fn(async () => state),
    installUpdate: vi.fn(async () => {}),
  } as unknown as WorkbenchApi;
  return { api, unsubscribe, publish: (next: UpdateState) => listener(next) };
}

describe("update controls", () => {
  it("starts a download from the sidebar, shows progress and offers installation when ready", () => {
    const { api } = fixture();
    const view = render(<SidebarUpdate api={api} state={state} text={text} />);
    fireEvent.click(screen.getByRole("button", { name: "Update 0.2.0" }));
    expect(api.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(api.installUpdate).not.toHaveBeenCalled();
    view.rerender(
      <SidebarUpdate
        api={api}
        state={{ ...state, status: "downloading", progress: 36.8 }}
        text={text}
      />,
    );
    expect(screen.getByRole("button", { name: "Downloading 36%" }).hasAttribute("disabled")).toBe(
      true,
    );
    view.rerender(
      <SidebarUpdate api={api} state={{ ...state, status: "downloaded" }} text={text} />,
    );
    fireEvent.click(screen.getByRole("button", { name: text.installUpdate }));
    expect(api.installUpdate).toHaveBeenCalledTimes(1);
    view.rerender(
      <SidebarUpdate
        api={api}
        state={{ ...state, status: "up-to-date", version: undefined }}
        text={text}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("checks manually from About and renders Markdown notes in a dialog", () => {
    const { api } = fixture();
    const view = render(
      <UpdatePanel
        api={api}
        state={{ ...state, status: "idle", version: undefined }}
        text={text}
        language="en-US"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: text.checkForUpdates }));
    expect(api.checkForUpdates).toHaveBeenCalledTimes(1);
    view.rerender(
      <UpdatePanel
        api={api}
        state={{ ...state, status: "downloaded" }}
        text={text}
        language="en-US"
      />,
    );
    expect(screen.queryByRole("dialog", { name: text.releaseNotes })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.viewReleaseNotes }));
    const notes = screen.getByRole("dialog", { name: text.releaseNotes });
    expect(within(notes).getByRole("heading", { name: "A new release" })).toBeTruthy();
    expect(within(notes).getByText("important").getAttribute("data-streamdown")).toBe("strong");
    expect(
      within(notes)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Faster startup", "Better teams"]);
    fireEvent.click(within(notes).getByRole("button", { name: text.close }));
    expect(screen.queryByRole("dialog", { name: text.releaseNotes })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.installUpdate }));
    expect(api.installUpdate).toHaveBeenCalledTimes(1);
  });

  it.each(["idle", "checking", "up-to-date", "error", "disabled"] as const)(
    "keeps release notes readable when %s without online notes",
    (status) => {
      const { api } = fixture();
      render(
        <UpdatePanel
          api={api}
          state={{ status, currentVersion: version, releaseNotes: "  " }}
          text={text}
          language="en-US"
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: text.viewReleaseNotes }));
      const notes = screen.getByRole("dialog", { name: text.releaseNotes });
      expect(within(notes).getByRole("heading", { name: version })).toBeTruthy();
      expect(within(notes).getAllByRole("listitem").length).toBeGreaterThan(0);
      expect(api.checkForUpdates).not.toHaveBeenCalled();
      expect(api.downloadUpdate).not.toHaveBeenCalled();
      expect(api.installUpdate).not.toHaveBeenCalled();
    },
  );

  it("keeps a newer pushed state when the initial snapshot resolves late and unsubscribes", async () => {
    const test = fixture();
    let resolve!: (next: UpdateState) => void;
    vi.mocked(test.api.updateState).mockReturnValueOnce(
      new Promise((yes) => {
        resolve = yes;
      }),
    );
    const view = renderHook(() => useAppUpdates(test.api));
    act(() => test.publish({ ...state, status: "downloaded" }));
    await act(async () => resolve({ ...state, status: "checking" }));
    expect(view.result.current.status).toBe("downloaded");
    view.unmount();
    expect(test.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
