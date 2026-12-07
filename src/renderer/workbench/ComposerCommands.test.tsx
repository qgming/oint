import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentCommandCatalog,
  AgentCommandReference,
  BackendId,
  WorkbenchApi,
  WorkbenchSession,
} from "@/shared/workbench";
import { useComposerCommands } from "./ComposerCommands";
import { strings } from "./strings";

afterEach(cleanup);
const text = strings("zh-CN");
const catalog: AgentCommandCatalog = {
  commands: [
    { name: "compact", invocation: "/compact", description: "Reduce context", kind: "builtin" },
    {
      name: "review",
      invocation: "/review",
      description: "Check changes",
      argumentHint: "[branch]",
      aliases: ["check"],
      kind: "command",
    },
    {
      name: "test",
      invocation: "$test",
      description: "Run project tests",
      kind: "skill",
      scope: "project",
      path: "/project/SKILL.md",
    },
    {
      name: "test",
      invocation: "$test",
      description: "Run user tests",
      kind: "skill",
      scope: "user",
      path: "/user/SKILL.md",
    },
    {
      name: "explain",
      invocation: "/explain",
      description: "Explain implementation",
      kind: "prompt",
    },
    { name: "deploy", invocation: "/deploy", description: "Deploy extension", kind: "extension" },
  ],
};

function Harness({
  api,
  backend = "codex",
  selected = vi.fn(),
  send = vi.fn(),
  nativeCommands,
}: {
  api: WorkbenchApi;
  backend?: BackendId;
  selected?: (command: AgentCommandReference) => void;
  send?: () => void;
  nativeCommands?: WorkbenchSession["nativeCommands"];
}) {
  const [value, setValue] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const session = { id: "session", nativeCommands } as WorkbenchSession;
  const commands = useComposerCommands({
    api,
    session,
    backend,
    executable: `${backend}.exe`,
    enabled: true,
    value,
    textarea,
    text,
    onSelect(value, command) {
      setValue(value);
      selected(command);
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        ref={textarea}
        {...commands.textareaProps}
        aria-label="Message"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (commands.onKeyDown(event)) return;
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }}
      />
      {commands.popup}
    </form>
  );
}

function apiFor(load = vi.fn(async () => catalog)) {
  return { backendCommands: load } as unknown as WorkbenchApi;
}

function type(value: string) {
  const input = screen.getByRole("textbox", { name: "Message" });
  act(() => input.focus());
  fireEvent.change(input, { target: { value } });
  return input;
}

describe("composer native commands", () => {
  it("preloads the actual current agent catalog before typing and separates all native command types", async () => {
    const api = apiFor();
    render(<Harness api={api} />);
    expect(api.backendCommands).toHaveBeenCalledExactlyOnceWith("codex", "session", false);
    expect(screen.queryByRole("listbox")).toBeNull();
    await act(async () => {});
    type("/");
    expect(screen.queryByRole("status")).toBeNull();
    expect(await screen.findByRole("option", { name: /\/compact/ })).toBeTruthy();
    expect(api.backendCommands).toHaveBeenCalledExactlyOnceWith("codex", "session", false);
    const list = screen.getByRole("listbox");
    for (const name of [
      text.commandBuiltin,
      text.commandCustom,
      text.commandSkill,
      text.commandPrompt,
      text.commandExtension,
    ])
      expect(within(list).getByRole("group", { name })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Run project tests/ }).textContent).toContain(
      text.commandProject,
    );
    expect(screen.getByRole("option", { name: /Run user tests/ }).textContent).toContain(
      text.commandUser,
    );
  });

  it("selects with arrows and Enter without sending, then leaves native syntax and arguments editable", async () => {
    const selected = vi.fn();
    const send = vi.fn();
    render(<Harness api={apiFor()} selected={selected} send={send} />);
    const input = type("/");
    await screen.findByRole("option", { name: /\/compact/ });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /\/review/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect((input as HTMLTextAreaElement).value).toBe("/review ");
    expect(selected).toHaveBeenCalledWith({ backend: "codex", invocation: "/review" });
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "/review main" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("filters skills with their native $ sigil and retains the exact path of a same-named skill", async () => {
    const selected = vi.fn();
    render(<Harness api={apiFor()} selected={selected} />);
    const input = type("$test");
    await screen.findByRole("option", { name: /Run project tests/ });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(selected).toHaveBeenCalledWith({
      backend: "codex",
      invocation: "$test",
      path: "/user/SKILL.md",
    });
    expect((input as HTMLTextAreaElement).value).toBe("$test ");
  });

  it("keeps IME input intact and dismisses until the query changes", async () => {
    const selected = vi.fn();
    render(<Harness api={apiFor()} selected={selected} />);
    const input = type("/");
    await screen.findByRole("option", { name: /\/compact/ });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(selected).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(input, { target: { value: "/rev" } });
    expect(await screen.findByRole("option", { name: /\/review/ })).toBeTruthy();
    fireEvent.change(input, { target: { value: "/check" } });
    expect(await screen.findByRole("option", { name: /\/review/ })).toBeTruthy();
    fireEvent.change(input, { target: { value: "/unknown" } });
    expect(await screen.findByText(text.commandsNoMatch)).toBeTruthy();
  });

  it("only opens for a leading command and closes after selection without inserting placeholders", async () => {
    const api = apiFor();
    render(<Harness api={api} />);
    const input = type("Check branch main");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(api.backendCommands).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: "/rev" } });
    const option = await screen.findByRole("option", { name: /\/review/ });
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect((input as HTMLTextAreaElement).value).toBe("/review ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("ignores stale results from a different agent and replaces live command updates", async () => {
    let resolve!: (catalog: AgentCommandCatalog) => void;
    const load = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AgentCommandCatalog>((yes) => {
            resolve = yes;
          }),
      )
      .mockResolvedValue({
        commands: [{ name: "pi", invocation: "/pi", kind: "extension", description: "Pi only" }],
      });
    const api = apiFor(load);
    const view = render(<Harness api={api} />);
    type("/");
    expect(screen.getByRole("status").textContent).toContain(text.commandsLoading);
    view.rerender(<Harness api={api} backend="pi" />);
    expect(await screen.findByRole("option", { name: /Pi only/ })).toBeTruthy();
    await act(async () => resolve(catalog));
    expect(screen.queryByRole("option", { name: /\/compact/ })).toBeNull();
    view.rerender(
      <Harness
        api={api}
        backend="pi"
        nativeCommands={{
          backend: "pi",
          identity: "pi.exe",
          commands: [
            {
              name: "fresh",
              invocation: "/fresh",
              description: "Live replacement",
              kind: "extension",
            },
          ],
        }}
      />,
    );
    expect(await screen.findByRole("option", { name: /Live replacement/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Pi only/ })).toBeNull();
  });

  it("shows actual load errors, retries, and refreshes only on explicit request", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("Native CLI unavailable"))
      .mockResolvedValue(catalog);
    render(<Harness api={apiFor(load)} />);
    const input = type("/");
    expect((await screen.findByRole("alert")).textContent).toContain("Native CLI unavailable");
    fireEvent.click(screen.getByRole("button", { name: text.retry }));
    await screen.findByRole("option", { name: /\/compact/ });
    expect(load).toHaveBeenLastCalledWith("codex", "session", true);
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: "/" } });
    await screen.findByRole("option", { name: /\/compact/ });
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: text.commandsRefresh }));
    await waitFor(() => expect(load).toHaveBeenLastCalledWith("codex", "session", true));
  });

  it("keeps cached commands usable during a refresh and after a refresh failure", async () => {
    let reject!: (error: Error) => void;
    const load = vi
      .fn()
      .mockResolvedValueOnce(catalog)
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, no) => {
            reject = no;
          }),
      );
    const selected = vi.fn();
    render(<Harness api={apiFor(load)} selected={selected} />);
    const input = type("/");
    await screen.findByRole("option", { name: /\/compact/ });
    fireEvent.click(screen.getByRole("button", { name: text.commandsRefresh }));
    expect(screen.getByRole("option", { name: /\/compact/ })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => reject(new Error("Refresh failed")));
    expect(screen.getByRole("alert").textContent).toContain("Refresh failed");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(selected).toHaveBeenCalledWith({ backend: "codex", invocation: "/compact" });
  });
});
