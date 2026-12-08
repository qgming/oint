import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ITheme } from "@xterm/xterm";
import { afterEach, expect, it, vi } from "vitest";
import type { TerminalEvent, WorkbenchApi } from "@/shared/workbench";
import { strings } from "./strings";
import { TerminalPane } from "./TerminalPane";
import { applyWorkbenchTheme } from "./useWorkbenchTheme";

const terminal = vi.hoisted(() => ({
  create: vi.fn(),
  write: vi.fn(),
  dispose: vi.fn(),
  options: { theme: {} as ITheme },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = terminal.options;
    constructor(options: { theme: ITheme }) {
      terminal.create();
      this.options.theme = options.theme;
    }
    open() {}
    loadAddon() {}
    focus() {}
    onData() {
      return { dispose: vi.fn() };
    }
    onResize() {
      return { dispose: vi.fn() };
    }
    write = terminal.write;
    dispose = terminal.dispose;
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.themeStyle;
});

it("recolors an open terminal across styles and modes without resetting its output or subscription", async () => {
  let listener: ((event: TerminalEvent) => void) | undefined;
  const unsubscribe = vi.fn();
  const api = {
    subscribeTerminal: vi.fn((callback: (event: TerminalEvent) => void) => {
      listener = callback;
      return unsubscribe;
    }),
    readyTerminal: vi.fn(),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
  } as unknown as WorkbenchApi;
  applyWorkbenchTheme("light", "classic");
  const { unmount } = render(
    <TerminalPane api={api} id="terminal" visible text={strings("en-US")} />,
  );
  act(() => listener?.({ id: "terminal", type: "data", data: "Keep this output" }));
  expect(terminal.write).toHaveBeenCalledWith("Keep this output");
  act(() => applyWorkbenchTheme("light", "sand"));
  await waitFor(() => expect(terminal.options.theme.background).toBe("#faf7f2"));
  expect(terminal.options.theme.foreground).toBe("#45362a");
  expect(terminal.options.theme.red).toBe("#b4434d");
  act(() => applyWorkbenchTheme("dark", "sand"));
  await waitFor(() => expect(terminal.options.theme.background).toBe("#211c18"));
  expect(terminal.options.theme.red).toBe("#e88c94");
  act(() => applyWorkbenchTheme("dark", "blue"));
  await waitFor(() => expect(terminal.options.theme.background).toBe("#151c28"));
  expect(terminal.options.theme.foreground).toBe("#dfe8f7");
  expect(terminal.options.theme.selectionBackground).toBe("#354e70");
  expect(terminal.create).toHaveBeenCalledTimes(1);
  expect(api.subscribeTerminal).toHaveBeenCalledTimes(1);
  expect(terminal.dispose).not.toHaveBeenCalled();
  expect(unsubscribe).not.toHaveBeenCalled();
  act(() => listener?.({ id: "terminal", type: "data", data: "Still connected" }));
  expect(terminal.write).toHaveBeenLastCalledWith("Still connected");
  unmount();
  expect(terminal.dispose).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
