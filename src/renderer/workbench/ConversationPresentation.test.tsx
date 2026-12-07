import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DelegationTask, WorkbenchMessage, WorkbenchSession } from "@/shared/workbench";
import {
  ConversationRunStatus,
  MessageContent,
  ToolImagePreviewContext,
} from "./ConversationParts";
import { finalAnswerStart, formatRunDuration, messageCopyText } from "./conversation-runtime";
import { strings } from "./strings";
import { DelegationTasksContext, SubagentNavigationContext } from "./subagents";
import { ToolDetails } from "./ToolDetails";

const text = strings("en-US");
const createdAt = 1_730_000_000_000;
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=";
const imageSource = `data:image/png;base64,${PNG}`;

function task(overrides: Partial<DelegationTask> = {}): DelegationTask {
  return {
    id: "delegation-native-id",
    parentSessionId: "parent",
    parentTurnId: "turn",
    childSessionId: "codex-native-child",
    attemptId: "attempt",
    requestId: "request",
    backend: "codex",
    task: "Inspect the parser and report the failing case.",
    status: "running",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function session(overrides: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id: "parent",
    projectId: "project",
    backend: "claude",
    title: "Native conversation",
    titleSource: "native",
    status: "idle",
    model: "",
    permissionMode: "",
    createdAt,
    updatedAt: createdAt,
    messages: [],
    ...overrides,
  };
}

function MessageFixture({
  current,
  uiText = text,
}: {
  current: WorkbenchSession;
  uiText?: typeof text;
}) {
  return (
    <>
      {current.messages.map((message) => (
        <div key={message.id} data-role={message.role}>
          <MessageContent message={message} text={uiText} session={current} />
        </div>
      ))}
    </>
  );
}

function trigger(container: ParentNode, slot: string) {
  const result = container.querySelector<HTMLButtonElement>(`[data-slot="${slot}"]`);
  if (!result) throw new Error(`Missing ${slot}`);
  return result;
}

function openToolGroups(container: ParentNode = document.body) {
  for (const group of container.querySelectorAll<HTMLButtonElement>(
    '[data-tool-group] > [data-slot="trace-collapsible-trigger"]',
  )) {
    if (group.getAttribute("aria-expanded") === "false") fireEvent.click(group);
  }
}

function nativeTool(name: string, container: ParentNode = document.body) {
  openToolGroups(container);
  const root = [...container.querySelectorAll<HTMLElement>("[data-native-tool-name]")].find(
    (node) => node.getAttribute("data-native-tool-name") === name,
  );
  if (!root) throw new Error(`Missing native tool ${name}`);
  return trigger(root, "trace-collapsible-trigger");
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("conversation presentation", () => {
  it("indexes native agents once when rendering a long conversation", () => {
    let inputReads = 0;
    const messages: WorkbenchMessage[] = Array.from({ length: 100 }, (_, index) => ({
      id: `historical-${index}`,
      role: "assistant",
      text: "Historical answer",
      outcome: "completed",
      createdAt: createdAt + index,
      tools: [
        {
          id: `read-${index}`,
          name: "Read",
          status: "completed",
          get input() {
            inputReads += 1;
            return '{"file_path":"src/a.ts"}';
          },
          output: "File contents",
        },
      ],
    }));
    const current = session({ messages });
    const view = render(<MessageFixture current={current} />);
    // Ordinary tool presentation also reads each input. A full-session scan per
    // answer would need at least 10,000 reads for these 100 historical answers.
    expect(inputReads).toBeGreaterThanOrEqual(100);
    expect(inputReads).toBeLessThan(1_000);
    const previous = inputReads;
    view.rerender(<MessageFixture current={session({ ...current, updatedAt: createdAt + 100 })} />);
    expect(inputReads - previous).toBeLessThan(1_000);
  });

  it("groups consecutive application and native agents without crossing text or ordinary tools", () => {
    const inspect = vi.fn();
    const current = session({
      status: "running",
      activeTurnId: "turn",
      messages: [
        {
          id: "answer",
          role: "assistant",
          text: "Boundary",
          createdAt,
          turnId: "turn",
          tools: [
            {
              id: "app",
              name: "oint_delegate",
              input: "{}",
              output: JSON.stringify({
                taskId: "delegation-native-id",
                childSessionId: "codex-native-child",
              }),
              status: "completed",
            },
            {
              id: "native",
              name: "Agent",
              input: JSON.stringify({ prompt: "Native review" }),
              output: "",
              status: "running",
            },
            {
              id: "wait",
              name: "oint_delegate",
              input: JSON.stringify({ action: "status", taskId: "delegation-native-id" }),
              output: "",
              status: "completed",
            },
            { id: "read", name: "Read", input: "{}", output: "source", status: "completed" },
          ],
          parts: [
            { type: "tool", toolId: "app" },
            { type: "tool", toolId: "native" },
            { type: "tool", toolId: "wait" },
            { type: "text", text: "Boundary" },
            { type: "tool", toolId: "native" },
            { type: "tool", toolId: "read" },
            { type: "tool", toolId: "app" },
          ],
        },
      ],
    });
    const { container } = render(
      <SubagentNavigationContext value={inspect}>
        <DelegationTasksContext value={[task()]}>
          <MessageFixture current={current} />
        </DelegationTasksContext>
      </SubagentNavigationContext>,
    );
    const groups = screen.getAllByRole("group", { name: text.subagents });
    expect(groups.map((group) => within(group).getAllByRole("button").length)).toEqual([2, 1, 1]);
    expect(container.querySelector("[data-tool-group]")).toBeNull();
    expect(container.querySelectorAll('[data-native-tool-name="Read"]')).toHaveLength(1);
    expect(groups[0]!.querySelector('[data-slot="trace-collapsible"]')).toBeNull();
    const app = within(groups[0]!).getByRole("button", { name: /Inspect the parser/ });
    fireEvent.click(app);
    expect(inspect).toHaveBeenLastCalledWith({ kind: "child", sessionId: "codex-native-child" });
    fireEvent.click(within(groups[0]!).getByRole("button", { name: /Native review/ }));
    expect(inspect).toHaveBeenLastCalledWith({
      kind: "native",
      sessionId: "parent",
      toolId: "native",
    });
  });

  it("deduplicates a native multi-agent wait and opens each real agent separately", () => {
    const inspect = vi.fn();
    const current = session({
      status: "running",
      activeTurnId: "turn",
      messages: [
        {
          id: "answer",
          role: "assistant",
          text: "",
          createdAt,
          turnId: "turn",
          tools: [
            {
              id: "spawn",
              name: "spawn_agent",
              input: JSON.stringify({
                type: "collabAgentToolCall",
                prompt: "Review",
                receiverThreadIds: ["agent-a"],
              }),
              output: "",
              status: "completed",
            },
            {
              id: "wait",
              name: "wait",
              input: JSON.stringify({
                type: "collabAgentToolCall",
                receiverThreadIds: ["agent-a", "agent-b"],
              }),
              output: JSON.stringify({
                agentsStates: {
                  "agent-a": { status: "completed" },
                  "agent-b": { status: "running" },
                },
              }),
              status: "completed",
            },
          ],
        },
      ],
    });
    render(
      <SubagentNavigationContext value={inspect}>
        <MessageFixture current={current} />
      </SubagentNavigationContext>,
    );
    const group = screen.getByRole("group", { name: text.subagents });
    const avatars = within(group).getAllByRole("button");
    expect(avatars).toHaveLength(2);
    expect(avatars[0]!.querySelector('[data-state="completed"]')).toBeTruthy();
    expect(avatars[1]!.querySelector('[data-state="running"]')).toBeTruthy();
    fireEvent.click(avatars[1]!);
    expect(inspect).toHaveBeenCalledExactlyOnceWith({
      kind: "native",
      sessionId: "parent",
      toolId: "agent-b",
    });
  });

  it("keeps earlier dispatch instructions intact when a child is continued after intervening text", () => {
    const first = task({ status: "completed" });
    const followup = task({ id: "followup", task: "Now verify the fix", status: "running" });
    const current = session({
      status: "running",
      activeTurnId: "turn",
      messages: [
        {
          id: "answer",
          role: "assistant",
          text: "Continue after review",
          turnId: "turn",
          createdAt,
          tools: [first, followup].map((item) => ({
            id: item.id,
            name: "oint_delegate",
            input: "{}",
            output: JSON.stringify({ taskId: item.id, childSessionId: item.childSessionId }),
            status: "completed",
          })),
          parts: [
            { type: "tool", toolId: first.id },
            { type: "text", text: "Continue after review" },
            { type: "tool", toolId: followup.id },
          ],
        },
      ],
    });
    render(
      <SubagentNavigationContext value={vi.fn()}>
        <DelegationTasksContext value={[first, followup]}>
          <MessageFixture current={current} />
        </DelegationTasksContext>
      </SubagentNavigationContext>,
    );
    const groups = screen.getAllByRole("group", { name: text.subagents });
    expect(groups).toHaveLength(2);
    expect(
      within(groups[0]!).getByRole("button", { name: /Inspect the parser.*Completed/ }),
    ).toBeTruthy();
    expect(
      within(groups[1]!).getByRole("button", { name: /Now verify the fix.*Working/ }),
    ).toBeTruthy();
  });

  it("times an internal synthesis from its execution turn without inserting a user bubble", () => {
    const current = session({
      turns: [
        {
          id: "receipt",
          internal: "subagent-results",
          status: "completed",
          createdAt,
          completedAt: createdAt + 12_000,
        },
      ],
      messages: [
        {
          id: "answer",
          role: "assistant",
          text: "Final synthesis",
          createdAt: createdAt + 1,
          turnId: "receipt",
          completedAt: createdAt + 12_000,
          outcome: "completed",
          parts: [
            { type: "reasoning", text: "Internal analysis" },
            { type: "text", text: "Final synthesis", phase: "final_answer" },
          ],
        },
      ],
    });
    const { container } = render(<MessageFixture current={current} />);
    expect(screen.getByRole("button", { name: "Took 12s" })).toBeTruthy();
    expect(screen.getByText("Final synthesis")).toBeTruthy();
    expect(container.querySelector('[data-role="user"]')).toBeNull();
  });

  it("copies only the final answer body instead of the process commentary", () => {
    const message: WorkbenchMessage = {
      id: "copy-message",
      role: "assistant",
      text: "Looking into itFinal answer body",
      createdAt,
      outcome: "completed",
      parts: [
        { type: "text", text: "Looking into it", phase: "commentary" },
        { type: "text", text: "Final answer body", phase: "final_answer" },
      ],
    };
    expect(messageCopyText(message)).toBe("Final answer body");
    expect(messageCopyText({ id: "question", role: "user", text: "Explain", createdAt })).toBe(
      "Explain",
    );
  });

  it("colors edit addition and deletion counts with the diff palette in the tool row", () => {
    const current = session({
      messages: [
        {
          id: "edit-row",
          role: "assistant",
          text: "",
          createdAt,
          tools: [
            {
              id: "edit",
              name: "Edit",
              input: JSON.stringify({
                file_path: "src/parser.ts",
                old_string: "const token = 1;",
                new_string: "const token = 2;",
              }),
              output: "",
              status: "completed",
            },
          ],
          parts: [{ type: "tool", toolId: "edit" }],
        },
      ],
    });
    const view = render(<MessageFixture current={current} />);
    const row = nativeTool("Edit", view.container);
    const added = row.querySelector('[data-tool-diff-count] [data-kind="added"]');
    const removed = row.querySelector('[data-tool-diff-count] [data-kind="removed"]');
    expect(added?.textContent).toBe("+1");
    expect(removed?.textContent).toBe("−1");
    expect(added?.classList.contains("wb-diff-count")).toBe(true);
    expect(removed?.classList.contains("wb-diff-count")).toBe(true);
  });

  it("groups adjacent successful tools without crossing native text boundaries and expands each result", async () => {
    const tools = [
      {
        id: "read",
        name: "Read",
        input: '{"file_path":"src/parser.ts"}',
        output: "Parser source",
        status: "completed" as const,
      },
      {
        id: "grep",
        name: "Grep",
        input: '{"pattern":"parse"}',
        output: "Three native matches",
        status: "completed" as const,
      },
      {
        id: "last",
        name: "Read",
        input: '{"file_path":"README.md"}',
        output: "Project overview",
        status: "completed" as const,
      },
    ];
    const { container } = render(
      <MessageFixture
        current={session({
          messages: [
            {
              id: "answer",
              role: "assistant",
              text: "BeforeBetweenAfter",
              createdAt,
              tools,
              parts: [
                { type: "text", text: "Before" },
                { type: "tool", toolId: "read" },
                { type: "tool", toolId: "grep" },
                { type: "text", text: "Between" },
                { type: "tool", toolId: "last" },
                { type: "text", text: "After" },
              ],
            },
          ],
        })}
      />,
    );
    const group = await screen.findByRole("button", { name: "2 tool calls" });
    expect(container.querySelectorAll("[data-final-process]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-tool-group]")).toHaveLength(1);
    const standalone = screen.getByRole("button", { name: /README\.md/ });
    expect(standalone.closest("[data-tool-group]")).toBeNull();
    expect(standalone.getAttribute("aria-expanded")).toBe("false");
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-final-process]")).toBeNull();
    openToolGroups(container);
    const read = nativeTool("Read", container);
    const grep = nativeTool("Grep", container);
    fireEvent.click(read);
    fireEvent.click(grep);
    fireEvent.click(standalone);
    expect(read.getAttribute("aria-expanded")).toBe("true");
    expect(grep.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Parser source")).toBeTruthy();
    expect(screen.getByText("Three native matches")).toBeTruthy();
    const body = container.textContent!;
    expect(body.indexOf("Before")).toBeLessThan(body.indexOf("Parser source"));
    expect(body.indexOf("Three native matches")).toBeLessThan(body.indexOf("Between"));
    expect(body.indexOf("Between")).toBeLessThan(body.indexOf("Project overview"));
    expect(body.indexOf("Project overview")).toBeLessThan(body.indexOf("After"));
  });

  it("preserves native errors and streaming output in the official tool disclosures", async () => {
    const { container } = render(
      <MessageFixture
        current={session({
          status: "running",
          activeTurnId: "turn",
          messages: [
            {
              id: "answer",
              role: "assistant",
              turnId: "turn",
              text: "",
              createdAt,
              parts: [
                { type: "tool", toolId: "failed" },
                { type: "tool", toolId: "running" },
              ],
              tools: [
                {
                  id: "failed",
                  name: "Read",
                  input: '{"path":"missing.ts"}',
                  output: "Native file error",
                  status: "error",
                },
                {
                  id: "running",
                  name: "shell",
                  input: "npm test",
                  output: "old-one\nold-two\nthree\nfour\nfive\nsix\nseven\neight",
                  status: "running",
                },
              ],
            },
          ],
        })}
      />,
    );
    expect(container.querySelectorAll("[data-tool-group]")).toHaveLength(1);
    expect(container.querySelector("[data-final-process]")).toBeNull();
    const shell = nativeTool("shell", container);
    expect(shell.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/old-one/)).toBeNull();
    fireEvent.click(shell);
    const terminal = container.querySelector("[data-native-shell]")!;
    for (const line of ["old-one", "old-two", "three", "four", "five", "six", "seven", "eight"])
      expect(terminal.textContent).toContain(line);
    const failed = nativeTool("Read", container);
    expect(failed.textContent).toContain(text.processFailed);
    fireEvent.click(failed);
    expect(screen.getByText("Native file error")).toBeTruthy();
  });

  it("follows native reasoning state while preserving a user's disclosure choice during streaming", async () => {
    const current = session({
      status: "running",
      activeTurnId: "turn",
      messages: [
        {
          id: "reasoning-answer",
          role: "assistant",
          turnId: "turn",
          text: "",
          createdAt,
          parts: [{ type: "reasoning", text: "Verify the **native contract**." }],
        },
      ],
    });
    const view = render(<MessageFixture current={current} />);
    const reasoning = trigger(
      view.container.querySelector('[data-part-type="reasoning"]')!,
      "trace-collapsible-trigger",
    );
    expect(
      view.container.querySelector('[data-part-type="reasoning"]')?.getAttribute("data-slot"),
    ).toBe("trace-collapsible");
    expect(
      view.container.querySelector(
        '[data-part-type="reasoning"] [data-slot="trace-collapsible-content"]',
      ),
    ).toBeTruthy();
    expect(reasoning.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() =>
      expect(screen.getByText("native contract").getAttribute("data-streamdown")).toBe("strong"),
    );
    view.rerender(<MessageFixture current={{ ...current, status: "idle" }} />);
    await waitFor(() => expect(reasoning.getAttribute("aria-expanded")).toBe("false"));
    expect(view.container.querySelector("[data-final-process]")).toBeNull();
    view.rerender(<MessageFixture current={current} />);
    await waitFor(() => expect(reasoning.getAttribute("aria-expanded")).toBe("true"));
    fireEvent.click(reasoning);
    expect(reasoning.getAttribute("aria-expanded")).toBe("false");
    view.rerender(
      <MessageFixture
        current={{
          ...current,
          messages: current.messages.map((message) => ({
            ...message,
            parts: [{ type: "reasoning", text: "Verify the **native contract**. More tokens." }],
          })),
        }}
      />,
    );
    expect(reasoning.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/More tokens/)).toBeNull();
    fireEvent.click(reasoning);
    await screen.findByText(/More tokens/);
  });

  it("reports the current native lifecycle without a second custom tool timer", () => {
    const current = session({
      status: "running",
      activeTurnId: "current",
      messages: [
        {
          id: "old",
          role: "assistant",
          turnId: "old",
          text: "",
          createdAt,
          tools: [{ id: "old-tool", name: "OldTool", input: "", output: "", status: "running" }],
        },
        { id: "user", role: "user", turnId: "current", text: "Continue", createdAt },
        {
          id: "answer",
          role: "assistant",
          turnId: "current",
          text: "",
          createdAt,
          tools: [{ id: "native-tool", name: "Read", input: "", output: "", status: "running" }],
        },
      ],
    });
    const view = render(<ConversationRunStatus session={current} text={text} />);
    expect(within(screen.getByRole("status")).getByText(text.thinking)).toBeTruthy();
    expect(screen.queryByText(/OldTool/)).toBeNull();
    expect(screen.queryByText(/Read/)).toBeNull();
    view.rerender(<ConversationRunStatus session={{ ...current, status: "idle" }} text={text} />);
    expect(screen.queryByRole("status")).toBeNull();
    view.rerender(<ConversationRunStatus session={session({ status: "running" })} text={text} />);
    expect(within(screen.getByRole("status")).getByText(text.thinking)).toBeTruthy();
    expect(screen.queryByText(/\d+s$/)).toBeNull();
  });

  it("keeps mid-turn content separate, then folds all history only when an explicit final answer arrives", async () => {
    const current = session({
      status: "running",
      activeTurnId: "mixed-turn",
      messages: [
        {
          id: "mixed-user",
          role: "user",
          turnId: "mixed-turn",
          text: "Inspect the native presentation",
          createdAt,
        },
        {
          id: "mixed-message",
          role: "assistant",
          turnId: "mixed-turn",
          text: "Visible introduction",
          createdAt,
          tools: [
            {
              id: "read-native",
              name: "Read",
              input: '{"path":"src/file.ts"}',
              output: "Native file output",
              status: "completed",
            },
            {
              id: "grep-native",
              name: "Grep",
              input: '{"pattern":"native"}',
              output: "Actual grep matches",
              status: "completed",
            },
            {
              id: "shell-native",
              name: "shell",
              input: "npm test",
              output: "Actual test output",
              status: "completed",
            },
          ],
          parts: [
            { type: "text", text: "Visible introduction" },
            { type: "reasoning", text: "First native thought" },
            { type: "tool", toolId: "read-native" },
            { type: "text", text: "Visible progress body" },
            { type: "tool", toolId: "grep-native" },
            { type: "tool", toolId: "shell-native" },
            { type: "reasoning", text: "Second native thought" },
          ],
        },
      ],
    });
    const view = render(<MessageFixture current={current} />);
    const groups = [...view.container.querySelectorAll('[data-part-type="reasoning"]')];
    expect(groups).toHaveLength(2);
    expect(view.container.querySelectorAll("[data-tool-group]")).toHaveLength(1);
    expect(groups.every((root) => root.getAttribute("data-slot") === "trace-collapsible")).toBe(
      true,
    );
    expect(
      screen.getByRole("button", { name: /src\/file\.ts/ }).closest("[data-tool-group]"),
    ).toBeNull();
    expect(view.container.querySelector("[data-final-process]")).toBeNull();
    expect(
      groups.map((root) =>
        trigger(root, "trace-collapsible-trigger").getAttribute("aria-expanded"),
      ),
    ).toEqual(["false", "true"]);
    for (const body of ["Visible introduction", "Visible progress body"])
      expect((await screen.findByText(body)).closest("[data-final-process]")).toBeNull();
    const readBefore = nativeTool("Read", view.container);
    fireEvent.click(readBefore);
    expect(readBefore.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Native file output")).toBeTruthy();
    const withAnswer = {
      ...current,
      messages: current.messages.map((message) =>
        message.role === "assistant"
          ? {
              ...message,
              text: "Visible introductionVisible progress bodyFinal answer",
              parts: [
                ...message.parts!,
                { type: "text" as const, text: "Final answer", phase: "final_answer" as const },
              ],
            }
          : message,
      ),
    };
    view.rerender(<MessageFixture current={withAnswer} />);
    const outer = view.container.querySelector<HTMLElement>("[data-final-process]")!;
    expect(view.container.querySelectorAll("[data-final-process]")).toHaveLength(1);
    const outerTrigger = trigger(outer, "trace-collapsible-trigger");
    expect(outerTrigger.getAttribute("aria-expanded")).toBe("false");
    expect((await screen.findByText("Final answer")).closest("[data-final-process]")).toBeNull();
    expect(screen.queryByRole("button", { name: /src\/file\.ts/ })).toBeNull();
    fireEvent.click(outerTrigger);
    expect(outerTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(
      outer
        .querySelector('[data-slot="trace-collapsible-content-inner"]')
        ?.classList.contains("text-foreground"),
    ).toBe(true);
    for (const body of ["Visible introduction", "Visible progress body"])
      expect((await within(outer).findByText(body)).closest("[hidden]")).toBeNull();
    const innerGroups = [...outer.querySelectorAll('[data-part-type="reasoning"]')];
    expect(innerGroups).toHaveLength(2);
    expect(within(outer).queryByText("First native thought")).toBeNull();
    expect(within(outer).queryByText("Second native thought")).toBeNull();
    const readAfter = nativeTool("Read", outer);
    expect(readAfter.getAttribute("aria-expanded")).toBe("false");
    expect(within(outer).queryByText("Native file output")).toBeNull();
    fireEvent.click(readAfter);
    expect(within(outer).getByText("Native file output")).toBeTruthy();
    view.rerender(<MessageFixture current={{ ...withAnswer, status: "idle" }} />);
    expect(outerTrigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("retains explicit reasoning expansion when a native run is cancelled", async () => {
    const current = session({
      status: "running",
      activeTurnId: "run",
      messages: [
        {
          id: "reasoning-run",
          role: "assistant",
          turnId: "run",
          text: "",
          createdAt,
          parts: [{ type: "reasoning", text: "Recorded native thought" }],
        },
      ],
    });
    const view = render(<MessageFixture current={current} />);
    const disclosure = trigger(
      view.container.querySelector('[data-part-type="reasoning"]')!,
      "trace-collapsible-trigger",
    );
    fireEvent.click(disclosure);
    fireEvent.click(disclosure);
    const stopped = {
      ...current,
      status: "idle" as const,
      messages: current.messages.map((message) => ({ ...message, outcome: "cancelled" as const })),
    };
    view.rerender(<MessageFixture current={stopped} />);
    await waitFor(() => expect(disclosure.getAttribute("aria-expanded")).toBe("true"));
    expect(view.container.querySelector("[data-final-process]")).toBeNull();
    expect(screen.getByText("Recorded native thought")).toBeTruthy();
    expect(screen.queryByText(text.thinking)).toBeNull();
  });

  it("folds a failed tool's preview with its details after the final answer while retaining the failure marker", async () => {
    const message: WorkbenchMessage = {
      id: "tool-error-then-final",
      role: "assistant",
      turnId: "turn",
      createdAt,
      text: "ProgressFinal report",
      tools: [
        {
          id: "failed-read",
          name: "Read",
          input: '{"path":"missing.ts"}',
          output: "Native file error",
          status: "error",
        },
      ],
      parts: [
        { type: "text", text: "Progress" },
        { type: "tool", toolId: "failed-read" },
        { type: "text", text: "Final report", phase: "final_answer" },
      ],
      outcome: "completed",
      completedAt: createdAt + 83_000,
    };
    const view = render(
      <MessageFixture
        current={session({
          messages: [
            { id: "user", role: "user", turnId: "turn", text: "Inspect", createdAt },
            message,
          ],
        })}
      />,
    );
    const history = screen.getByRole("button", { name: "Took 1m 23s" });
    fireEvent.click(history);
    expect((await screen.findByText("Progress")).closest("[hidden]")).toBeNull();
    expect(screen.getByText("Final report").closest("[data-final-process]")).toBeNull();
    const tool = nativeTool("Read", view.container);
    expect(tool.getAttribute("aria-expanded")).toBe("false");
    expect(tool.textContent).toContain(text.processFailed);
    expect(tool.querySelector('[data-slot="trace-line"]')?.getAttribute("data-status")).toBe(
      "error",
    );
    expect(screen.queryByText("Native file error")).toBeNull();
    fireEvent.click(tool);
    expect(tool.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Native file error").closest("[hidden]")).toBeNull();
  });

  it("uses native compaction/retry and waiting states instead of another thinking label", () => {
    const view = render(
      <ConversationRunStatus
        session={session({ status: "running", processStatus: { phase: "compacting" } })}
        text={text}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(text.compacting);
    view.rerender(
      <ConversationRunStatus
        session={session({ status: "running", processStatus: { phase: "retrying" } })}
        text={text}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(text.retrying);
    view.rerender(
      <ConversationRunStatus session={session({ status: "waiting-approval" })} text={text} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Needs approval");
    expect(screen.queryByText(text.thinking)).toBeNull();
  });

  it("keeps only the explicit final answer outside the final history disclosure", async () => {
    const current = session({
      status: "running",
      activeTurnId: "phase-turn",
      backend: "codex",
      messages: [
        {
          id: "phased-answer",
          role: "assistant",
          turnId: "phase-turn",
          createdAt,
          text: "Native commentaryPublic partialUnmarked answerFinal native answer",
          tools: [
            {
              id: "phase-read",
              name: "Read",
              input: "",
              output: "Read output",
              status: "completed",
            },
          ],
          parts: [
            { type: "text", text: "Native commentary", phase: "commentary", sourceId: "progress" },
            { type: "reasoning", text: "Native thought beside commentary" },
            { type: "tool", toolId: "phase-read" },
            { type: "text", text: "Public partial", phase: "partial_answer", sourceId: "partial" },
            { type: "text", text: "Unmarked answer", sourceId: "unknown" },
            { type: "text", text: "Final native answer", phase: "final_answer", sourceId: "final" },
          ],
        },
      ],
    });
    const view = render(<MessageFixture current={current} />);
    const root = view.container.querySelector<HTMLElement>("[data-final-process]")!;
    const disclosure = trigger(root, "trace-collapsible-trigger");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(
      (await screen.findByText("Final native answer")).closest("[data-final-process]"),
    ).toBeNull();
    for (const answer of ["Native commentary", "Public partial", "Unmarked answer"])
      expect(screen.queryByText(answer)).toBeNull();
    fireEvent.click(disclosure);
    expect((await screen.findByText("Native commentary")).closest("[hidden]")).toBeNull();
    expect(screen.queryByText("Native thought beside commentary")).toBeNull();
    for (const answer of ["Public partial", "Unmarked answer"])
      expect(screen.getByText(answer).closest("[hidden]")).toBeNull();
    view.rerender(<MessageFixture current={{ ...current, status: "idle" }} />);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  });

  it("preserves the outer disclosure choice when native commentary metadata arrives late", async () => {
    const message: WorkbenchMessage = {
      id: "late-phase",
      role: "assistant",
      turnId: "turn",
      createdAt,
      text: "Native updateFinal result",
      parts: [
        { type: "text", text: "Native update", sourceId: "update" },
        { type: "text", text: "Final result", phase: "final_answer", sourceId: "result" },
      ],
    };
    const current = session({ messages: [message] });
    const view = render(<MessageFixture current={current} />);
    const root = view.container.querySelector<HTMLElement>("[data-final-process]")!;
    const disclosure = trigger(root, "trace-collapsible-trigger");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosure);
    expect((await screen.findByText("Native update")).closest("[hidden]")).toBeNull();
    view.rerender(
      <MessageFixture
        current={{
          ...current,
          messages: [
            {
              ...message,
              parts: message.parts!.map((part) =>
                part.type === "text" && part.sourceId === "update"
                  ? { ...part, phase: "commentary" }
                  : part,
              ),
            },
          ],
        }}
      />,
    );
    expect(view.container.querySelector("[data-final-process]")).toBe(root);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect((await screen.findByText("Final result")).closest("[data-final-process]")).toBeNull();
    expect((await screen.findByText("Native update")).closest("[data-final-process]")).toBe(root);
    expect(screen.getByText("Native update").closest("[data-final-process]")).toBeTruthy();
  });

  it("preserves a reasoning choice when late commentary stays separate from tools", async () => {
    const message: WorkbenchMessage = {
      id: "late-merged",
      role: "assistant",
      turnId: "turn",
      createdAt,
      text: "Native update",
      parts: [
        { type: "text", text: "Native update", sourceId: "update" },
        { type: "reasoning", text: "Native thought" },
        { type: "tool", toolId: "read" },
      ],
      tools: [{ id: "read", name: "Read", input: "src/file.ts", output: "", status: "running" }],
    };
    const current = session({ status: "running", activeTurnId: "turn", messages: [message] });
    const view = render(<MessageFixture current={current} />);
    const before = await screen.findByRole("button", { name: "Reasoning" });
    expect(before.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(before);
    fireEvent.click(before);
    expect(before.getAttribute("aria-expanded")).toBe("false");
    view.rerender(
      <MessageFixture
        current={{
          ...current,
          messages: [
            {
              ...message,
              parts: message.parts!.map((part) =>
                part.type === "text" ? { ...part, phase: "commentary" } : part,
              ),
            },
          ],
        }}
      />,
    );
    const after = await screen.findByRole("button", { name: "Reasoning" });
    expect(after.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelectorAll('[data-part-type="reasoning"]')).toHaveLength(1);
    fireEvent.click(after);
    expect((await screen.findByText("Native update")).closest("[data-final-process]")).toBeNull();
    expect(screen.getByText("Native update").closest("[hidden]")).toBeNull();
    expect(view.container.querySelector("[data-final-process]")).toBeNull();
    expect(view.container.querySelectorAll("[data-tool-group]")).toHaveLength(0);
    expect(nativeTool("Read", view.container).closest("[data-tool-group]")).toBeNull();
  });

  it.each(["claude", "pi"] as const)(
    "waits for successful completion before folding an unphased %s final answer",
    async (backend) => {
      const message: WorkbenchMessage = {
        id: "unphased",
        role: "assistant",
        turnId: "turn",
        createdAt: createdAt + 1_000,
        text: "Mid-turn updateUnphased final answer",
        tools: [
          {
            id: "read",
            name: "Read",
            input: "file.ts",
            output: "Actual result",
            status: "completed",
          },
        ],
        parts: [
          { type: "text", text: "Mid-turn update" },
          { type: "tool", toolId: "read" },
          { type: "reasoning", text: "Native thought before answer" },
          { type: "text", text: "Unphased final answer" },
        ],
      };
      const current = session({
        backend,
        status: "running",
        activeTurnId: "turn",
        messages: [
          { id: "user", role: "user", turnId: "turn", text: "Inspect", createdAt },
          message,
        ],
      });
      const view = render(<MessageFixture current={current} />);
      expect(view.container.querySelector("[data-final-process]")).toBeNull();
      expect((await screen.findByText("Mid-turn update")).closest("[hidden]")).toBeNull();
      expect((await screen.findByText("Unphased final answer")).closest("[hidden]")).toBeNull();
      expect(finalAnswerStart(message)).toBeUndefined();
      view.rerender(
        <MessageFixture
          current={{
            ...current,
            status: "idle",
            activeTurnId: undefined,
            messages: [
              current.messages[0]!,
              { ...message, outcome: "completed", completedAt: createdAt + 83_000 },
            ],
          }}
        />,
      );
      const outer = view.container.querySelector<HTMLElement>("[data-final-process]")!;
      expect(outer).toBeTruthy();
      const title = within(outer).getByRole("button", { name: "Took 1m 23s" });
      expect(title.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByText("Mid-turn update")).toBeNull();
      expect(screen.getByText("Unphased final answer").closest("[data-final-process]")).toBeNull();
      fireEvent.click(title);
      expect(screen.getByText("Mid-turn update").closest("[hidden]")).toBeNull();
      expect(screen.queryByText("Native thought before answer")).toBeNull();
    },
  );

  it.each(["cancelled", "error"] as const)(
    "does not treat trailing progress text as a final answer after %s",
    async (outcome) => {
      const message: WorkbenchMessage = {
        id: "unfinished-progress",
        role: "assistant",
        turnId: "turn",
        createdAt,
        outcome,
        completedAt: createdAt + 40_000,
        text: "Initial progressStill working",
        parts: [
          { type: "text", text: "Initial progress" },
          { type: "reasoning", text: "Actual interrupted reasoning" },
          { type: "text", text: "Still working" },
        ],
      };
      const view = render(<MessageFixture current={session({ messages: [message] })} />);
      expect(finalAnswerStart(message)).toBeUndefined();
      expect(view.container.querySelector("[data-final-process]")).toBeNull();
      for (const body of ["Initial progress", "Still working"])
        expect((await screen.findByText(body)).closest("[hidden]")).toBeNull();
      expect(screen.queryByText("Actual interrupted reasoning")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
      expect(await screen.findByText("Actual interrupted reasoning")).toBeTruthy();
      expect(screen.queryByRole("status")).toBeNull();
    },
  );

  it("uses the last native source for an unphased final answer and preserves all of its text parts", async () => {
    const message: WorkbenchMessage = {
      id: "native-boundaries",
      role: "assistant",
      turnId: "turn",
      createdAt,
      outcome: "completed",
      completedAt: createdAt + 42_000,
      text: "Earlier updateEarlier continuationFinal first paragraphFinal second paragraph",
      parts: [
        { type: "text", text: "Earlier update", sourceId: "progress-message" },
        { type: "text", text: "Earlier continuation", sourceId: "progress-message" },
        { type: "text", text: "Final first paragraph", sourceId: "final-message" },
        { type: "text", text: "Final second paragraph", sourceId: "final-message" },
      ],
    };
    const view = render(
      <MessageFixture
        current={session({
          messages: [
            { id: "user", role: "user", turnId: "turn", text: "Inspect", createdAt },
            message,
          ],
        })}
      />,
    );
    expect(finalAnswerStart(message)).toBe(2);
    const outer = view.container.querySelector<HTMLElement>("[data-final-process]")!;
    expect(view.container.querySelectorAll("[data-final-process]")).toHaveLength(1);
    const title = within(outer).getByRole("button", { name: "Took 42s" });
    expect(title.getAttribute("aria-expanded")).toBe("false");
    for (const progress of ["Earlier update", "Earlier continuation"]) {
      expect(screen.queryByText(progress)).toBeNull();
    }
    for (const final of ["Final first paragraph", "Final second paragraph"]) {
      const node = await screen.findByText(final);
      expect(node.closest("[data-final-process]")).toBeNull();
      expect(node.closest("[hidden]")).toBeNull();
    }
    fireEvent.click(title);
    for (const progress of ["Earlier update", "Earlier continuation"])
      expect(screen.getByText(progress).closest("[hidden]")).toBeNull();
  });

  it.each([
    { milliseconds: 83_000, expected: "用时1分23秒" },
    { milliseconds: 3_723_000, expected: "用时1小时2分3秒" },
    { milliseconds: 183_845_000, expected: "用时2天3小时4分5秒" },
  ])(
    "uses persisted completion time for the Chinese $expected history title",
    ({ milliseconds, expected }) => {
      vi.useFakeTimers();
      vi.setSystemTime(createdAt + milliseconds + 10_000_000);
      const current = session({
        updatedAt: createdAt + milliseconds + 1_000_000,
        messages: [
          { id: "user", role: "user", turnId: "timed", text: "Inspect", createdAt },
          {
            id: "timed-answer",
            role: "assistant",
            turnId: "timed",
            createdAt: createdAt + 1_000,
            completedAt: createdAt + milliseconds,
            outcome: "completed",
            text: "ProgressFinal answer",
            parts: [
              { type: "text", text: "Progress" },
              { type: "reasoning", text: "Native reasoning" },
              { type: "text", text: "Final answer" },
            ],
          },
        ],
      });
      const view = render(<MessageFixture current={current} uiText={strings("zh-CN")} />);
      expect(formatRunDuration(milliseconds, "zh-CN")).toBe(expected);
      const title = screen.getByRole("button", { name: expected });
      expect(title.getAttribute("aria-expanded")).toBe("false");
      act(() => vi.advanceTimersByTime(60_000));
      view.rerender(
        <MessageFixture
          current={{ ...current, updatedAt: Date.now() }}
          uiText={strings("zh-CN")}
        />,
      );
      expect(screen.getByRole("button", { name: expected })).toBe(title);
    },
  );

  it("does not invent a duration for an older final answer without a recorded completion time", () => {
    const { container } = render(
      <MessageFixture
        current={session({
          messages: [
            { id: "user", role: "user", turnId: "old", text: "Inspect", createdAt },
            {
              id: "old-final",
              role: "assistant",
              turnId: "old",
              createdAt,
              outcome: "completed",
              text: "Final answer",
              parts: [
                { type: "reasoning", text: "Recorded reasoning" },
                { type: "text", text: "Final answer" },
              ],
            },
          ],
        })}
      />,
    );
    const outer = container.querySelector<HTMLElement>("[data-final-process]")!;
    expect(within(outer).getByRole("button", { name: text.workProcess })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Took/ })).toBeNull();
  });

  it.each(["idle", "waiting-approval", "stopping"] as const)(
    "does not animate or fabricate completion for a native pending tool in %s",
    async (status) => {
      const current = session({
        status: "running",
        activeTurnId: "turn",
        messages: [
          {
            id: "unfinished",
            role: "assistant",
            turnId: "turn",
            createdAt,
            text: "",
            tools: [
              {
                id: "pending",
                name: "imageView",
                input: '{"path":"public/oint-logo.png"}',
                output: "Native partial output",
                status: "running",
              },
            ],
            parts: [{ type: "tool", toolId: "pending" }],
          },
        ],
      });
      const view = render(<MessageFixture current={current} />);
      const tool = nativeTool("imageView", view.container);
      fireEvent.click(tool);
      view.rerender(<MessageFixture current={{ ...current, status }} />);
      expect(tool.getAttribute("aria-expanded")).toBe("true");
      expect(view.container.querySelector("[data-final-process]")).toBeNull();
      expect(view.container.querySelector("[data-final-process]")).toBeNull();
      expect(tool.querySelector(".animate-spin")).toBeNull();
      expect(tool.querySelector('[data-status="error"]')).toBeNull();
      expect(tool.textContent).toContain(status === "idle" ? text.toolUnconfirmed : text.working);
      if (status === "idle") expect(tool.textContent).toContain(text.toolUnconfirmed);
      expect(screen.getByText("Native partial output")).toBeTruthy();
      expect(view.container.querySelector("[data-native-image]")).toBeNull();
    },
  );

  it("keeps a cancelled native pending tool neutral and preserves its last output", async () => {
    render(
      <MessageFixture
        current={session({
          messages: [
            {
              id: "cancelled-tool",
              role: "assistant",
              text: "",
              createdAt,
              outcome: "cancelled",
              tools: [
                {
                  id: "pending",
                  name: "shell",
                  input: "npm test",
                  output: "Last reported native output",
                  status: "running",
                },
              ],
              parts: [{ type: "tool", toolId: "pending" }],
            },
          ],
        })}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    const tool = nativeTool("shell");
    expect(tool.textContent).toContain(text.processInterrupted);
    fireEvent.click(tool);
    expect(document.querySelector("[data-final-process]")).toBeNull();
    expect(screen.getAllByText("Last reported native output").length).toBeGreaterThan(0);
    expect(tool.querySelector('[data-status="error"]')).toBeNull();
    expect(screen.queryByText(text.toolUnconfirmed)).toBeNull();
  });

  it.each([
    {
      name: "Agent",
      result: { native_task: { task_id: "task", status: "stopped" } },
      label: "Stopped",
    },
    {
      name: "spawnAgent",
      result: { type: "collabAgentToolCall", status: "interrupted" },
      label: "Interrupted",
    },
  ])(
    "shows explicit native $label without treating it as a failed tool",
    async ({ name, result }) => {
      const view = render(
        <MessageFixture
          current={session({
            messages: [
              {
                id: "native-stopped",
                role: "assistant",
                text: "",
                createdAt,
                tools: [
                  {
                    id: "native",
                    name,
                    input: "{}",
                    output: JSON.stringify(result),
                    status: "error",
                  },
                ],
                parts: [{ type: "tool", toolId: "native" }],
              },
            ],
          })}
        />,
      );
      const tool = nativeTool(name, view.container);
      expect(tool.textContent).toContain(text.processInterrupted);
      expect(view.container.querySelector("[data-tool-group]")).toBeNull();
      expect(view.container.querySelector("[data-final-process]")).toBeNull();
      expect(tool.querySelector('[data-status="error"]')).toBeNull();
      expect(tool.querySelector('[data-status="running"]')).toBeNull();
    },
  );

  it.each([
    {
      toolName: "Edit",
      argsText: JSON.stringify({
        file_path: "src/parser.ts",
        old_string: "const token = 1;",
        new_string: "const token = 2;",
      }),
      result: "Updated src/parser.ts",
    },
    {
      toolName: "file_change",
      argsText: JSON.stringify([
        { path: "src/parser.ts", diff: "@@ -1 +1 @@\n-const token = 1;\n+const token = 2;" },
      ]),
      result: "Updated src/parser.ts",
    },
    {
      toolName: "edit",
      argsText: JSON.stringify({ path: "src/parser.ts" }),
      result: JSON.stringify({
        content: [{ type: "text", text: "Updated src/parser.ts" }],
        details: { diff: "-1 const token = 1;\n+1 const token = 2;" },
      }),
    },
  ])(
    "renders the native $toolName diff and preserves its original source",
    ({ toolName, argsText, result }) => {
      const { container } = render(
        <ToolDetails
          toolName={toolName}
          argsText={argsText}
          result={result}
          text={text}
          running={false}
        />,
      );
      const diff = container.querySelector('[data-native-diff="src/parser.ts"]')!;
      expect(within(diff as HTMLElement).getByText("src/parser.ts")).toBeTruthy();
      expect(diff.textContent).toContain("const token = 1;");
      expect(diff.textContent).toContain("const token = 2;");
      expect(within(diff as HTMLElement).getByText("+1")).toBeTruthy();
      expect(within(diff as HTMLElement).getByText("−1")).toBeTruthy();
      expect(container.querySelector("[data-native-raw]")).toBeNull();
      expect(container.textContent).toContain("Updated src/parser.ts");
      expect(screen.getByText("Updated src/parser.ts")).toBeTruthy();
    },
  );

  it("loads an actual inline image, opens its full preview, and shows decode failures", async () => {
    const result = JSON.stringify({
      content: [
        { type: "image", data: PNG, mimeType: "image/png" },
        { type: "text", text: "Native screenshot result" },
      ],
    });
    const { container } = render(
      <ToolDetails toolName="Read" argsText="" result={result} text={text} running={false} />,
    );
    const thumbnail = screen.getByRole("img", { name: text.output });
    expect(thumbnail.getAttribute("src")).toBe(imageSource);
    const previewLabel = `${text.viewAttachment}: ${text.output}`;
    const open = screen.getByRole("button", { name: previewLabel });
    expect((open as HTMLButtonElement).disabled).toBe(true);
    fireEvent.load(thumbnail);
    fireEvent.click(open);
    const modal = await screen.findByRole("dialog", { name: previewLabel });
    expect(within(modal).getByRole("img", { name: text.output }).getAttribute("src")).toBe(
      imageSource,
    );
    const fit = within(modal).getByRole("button", { name: text.fitImage });
    expect(fit.textContent).toBe("100%");
    fireEvent.click(within(modal).getByRole("button", { name: text.zoomIn }));
    expect(fit.textContent).toBe("125%");
    fireEvent.click(within(modal).getByRole("button", { name: text.zoomOut }));
    expect(fit.textContent).toBe("100%");
    fireEvent.keyDown(modal, { key: "+" });
    expect(fit.textContent).toBe("125%");
    fireEvent.click(fit);
    expect(fit.textContent).toBe("100%");
    const download = within(modal).getByRole("link", { name: text.downloadImage });
    expect(download.getAttribute("href")).toBe(imageSource);
    expect(download.getAttribute("download")).toBe("image.png");
    fireEvent.click(within(modal).getByRole("button", { name: text.close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.error(thumbnail);
    expect(container.querySelector('[data-native-image][data-state="error"]')).toBeTruthy();
    expect(screen.getByText(text.attachmentFailed)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Native screenshot result")).toBeTruthy();
  });

  it("requests a recorded image only after completion and displays the returned native preview", async () => {
    const path = "D:/native/recorded-image.png";
    const argsText = JSON.stringify({ path });
    const loadImage = vi.fn(async () => imageSource);
    const props = {
      toolName: "imageView",
      argsText,
      result: "Recorded native image",
      text,
      loadImage,
    };
    const view = render(<ToolDetails {...props} running />);
    expect(loadImage).not.toHaveBeenCalled();
    view.rerender(<ToolDetails {...props} running={false} />);
    const image = await screen.findByRole("img", { name: path });
    expect(loadImage).toHaveBeenCalledExactlyOnceWith();
    expect(image.getAttribute("src")).toBe(imageSource);
    fireEvent.load(image);
    const previewLabel = `${text.viewAttachment}: ${path}`;
    fireEvent.click(screen.getByRole("button", { name: previewLabel }));
    const modal = await screen.findByRole("dialog", { name: previewLabel });
    expect(within(modal).getByRole("img", { name: path }).getAttribute("src")).toBe(imageSource);
    expect(screen.getByText("Recorded native image")).toBeTruthy();
  });

  it("retains the native image path after a preview failure without retrying unrelated rerenders", async () => {
    const argsText = JSON.stringify({ path: "D:/native/unavailable-image.png" });
    const loadImage = vi.fn(async () => {
      throw new Error("Native image unavailable");
    });
    const props = {
      toolName: "imageView",
      argsText,
      result: "Recorded image path",
      text,
      running: false,
      loadImage,
    };
    const view = render(<ToolDetails {...props} />);
    await screen.findByText(text.attachmentFailed);
    expect(loadImage).toHaveBeenCalledExactlyOnceWith();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open attachment/ })).toBeNull();
    expect(screen.getByText("Recorded image path")).toBeTruthy();
    view.rerender(<ToolDetails {...props} result="Recorded image path: native output updated" />);
    await screen.findByText("Recorded image path: native output updated");
    expect(loadImage).toHaveBeenCalledExactlyOnceWith();
    expect(screen.getByText(text.attachmentFailed)).toBeTruthy();
  });

  it.each(["Read", "functions.view_image"])(
    "expands a completed %s image separately from adjacent tools",
    async (name) => {
      const preview = vi.fn(async () => imageSource);
      const current = session({
        messages: [
          {
            id: "image-message",
            role: "assistant",
            createdAt,
            text: "",
            tools: [
              {
                id: "before",
                name: "Read",
                input: '{"file_path":"README.md"}',
                output: "readme",
                status: "completed",
              },
              {
                id: "picture",
                name,
                input: JSON.stringify({ file_path: "screen.png", path: "screen.png" }),
                output: "Native image result",
                status: "running",
              },
              { id: "after", name: "shell", input: "pwd", output: "/project", status: "completed" },
            ],
            parts: ["before", "picture", "after"].map((toolId) => ({ type: "tool", toolId })),
          },
        ],
        status: "running",
      });
      const view = render(
        <ToolImagePreviewContext value={preview}>
          <MessageFixture current={current} />
        </ToolImagePreviewContext>,
      );
      expect(preview).not.toHaveBeenCalled();
      const completed = {
        ...current,
        messages: current.messages.map((message) => ({
          ...message,
          tools: message.tools?.map((tool) => ({ ...tool, status: "completed" as const })),
        })),
      };
      view.rerender(
        <ToolImagePreviewContext value={preview}>
          <MessageFixture current={completed} />
        </ToolImagePreviewContext>,
      );
      const image = await screen.findByRole("img", { name: "screen.png" });
      expect(image.getAttribute("src")).toBe(imageSource);
      expect(preview).toHaveBeenCalledExactlyOnceWith("picture");
      expect(view.container.querySelector("[data-tool-group]")).toBeNull();
      const toggle = screen.getByRole("button", { name: text.imageViewed });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        view.container
          .querySelector('[data-native-tool-id="before"] button')
          ?.getAttribute("aria-expanded"),
      ).toBe("false");
    },
  );

  it("uses inline tool images without rereading the same local file", async () => {
    const loadImage = vi.fn(async () => imageSource);
    render(
      <ToolDetails
        toolName="Read"
        argsText='{"file_path":"screen.png"}'
        result={{ content: [{ type: "image", mimeType: "image/png", data: PNG }] }}
        text={text}
        running={false}
        loadImage={loadImage}
      />,
    );
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(loadImage).not.toHaveBeenCalled();
  });
});
