import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { nativeAgentStatusLabel, strings } from "./strings";
import { ToolDetails } from "./ToolDetails";

afterEach(cleanup);

describe("native plan and web search presentations", () => {
  it("renders real native task progress and terminal state while preserving the original content and metadata", () => {
    const text = strings("en-US");
    const result = {
      content: [{ type: "text", text: "Original native output" }],
      native_task: {
        task_id: "task-1",
        run_id: "run-1",
        description: "Inspect regressions",
        summary: "Checking test assertions",
        last_tool_name: "Read",
        usage: { total_tokens: 20, tool_uses: 2, duration_ms: 300 },
      },
    };
    const view = render(
      <ToolDetails
        toolName="Agent"
        argsText={JSON.stringify({ prompt: "Inspect" })}
        result={result}
        text={text}
        running
      />,
    );
    const activity = screen.getByRole("region", { name: text.workProcess });
    expect(within(activity).getByText("Inspect regressions")).toBeTruthy();
    expect(within(activity).getByText("Checking test assertions")).toBeTruthy();
    expect(within(activity).getByText("Read")).toBeTruthy();
    expect(within(activity).queryByRole("progressbar")).toBeNull();
    expect(activity.textContent).not.toContain("Completed");
    expect(screen.getByText("Original native output", { selector: "code" })).toBeTruthy();
    expect(view.container.querySelector("[data-native-raw]")?.textContent).toContain(
      '"duration_ms": 300',
    );
    view.rerender(
      <ToolDetails
        toolName="Agent"
        argsText={JSON.stringify({ prompt: "Inspect" })}
        result={{
          ...result,
          native_task: { ...result.native_task, summary: "Stopped by user", status: "stopped" },
        }}
        text={text}
        running={false}
      />,
    );
    const finished = screen.getByRole("region", { name: text.workProcess });
    expect(within(finished).getByText("Stopped by user")).toBeTruthy();
    expect(finished.textContent).toContain(nativeAgentStatusLabel("stopped", text));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("renders actual non-contiguous plan states and updates the count from the latest native result", () => {
    const text = strings("en-US");
    const plan = {
      explanation: "Verification ran independently",
      plan: [
        { step: "Inspect implementation", status: "inProgress" },
        { step: "Run verification", status: "completed" },
        { step: "Write documentation", status: "pending" },
      ],
    };
    const argsText = JSON.stringify(plan);
    const view = render(
      <ToolDetails
        toolName="update_plan"
        argsText={argsText}
        result={plan}
        text={text}
        running={false}
      />,
    );
    const panel = screen.getByRole("region", { name: text.plan });
    expect(within(panel).getByText("1/3")).toBeTruthy();
    expect(within(panel).queryByRole("progressbar")).toBeNull();
    expect(
      within(panel)
        .getByText("Inspect implementation")
        .closest("li")
        ?.getAttribute("data-native-step-status"),
    ).toBe("in_progress");
    expect(
      within(panel)
        .getByText("Run verification")
        .closest("li")
        ?.getAttribute("data-native-step-status"),
    ).toBe("completed");
    expect(
      within(panel)
        .getByText("Write documentation")
        .closest("li")
        ?.getAttribute("data-native-step-status"),
    ).toBe("pending");
    const raw = view.container.querySelector("[data-native-raw]");
    expect(raw?.textContent).toContain(argsText);
    expect(raw?.textContent).toContain('"status": "inProgress"');
    view.rerender(
      <ToolDetails
        toolName="update_plan"
        argsText={argsText}
        result={{ plan: plan.plan.map((step) => ({ ...step, status: "completed" })) }}
        text={text}
        running={false}
      />,
    );
    expect(within(screen.getByRole("region", { name: text.plan })).getByText("3/3")).toBeTruthy();
  });

  it.each(["en-US", "zh-CN"] as const)(
    "renders translated TodoWrite statuses with no guessed task completion: %s",
    (language) => {
      const text = strings(language);
      render(
        <ToolDetails
          toolName="TodoWrite"
          argsText={JSON.stringify({
            todos: [
              { content: "Review source", status: "in_progress", activeForm: "Reviewing source" },
              { content: "Build", status: "pending", activeForm: "Building" },
            ],
          })}
          result="Todos updated"
          text={text}
          running={false}
        />,
      );
      const panel = screen.getByRole("region", { name: text.plan });
      const active = within(panel).getByText("Review source").closest("li");
      const pending = within(panel).getByText("Build").closest("li");
      expect(active?.getAttribute("data-native-step-status")).toBe("in_progress");
      expect(pending?.getAttribute("data-native-step-status")).toBe("pending");
      expect(active?.querySelector(".sr-only")?.textContent).toBe(
        language === "zh-CN" ? "进行中" : "In progress",
      );
      expect(pending?.querySelector(".sr-only")?.textContent).toBe(
        language === "zh-CN" ? "待开始" : "Pending",
      );
      expect(within(panel).getByText("0/2")).toBeTruthy();
      expect(screen.queryByText(text.planCompleted)).toBeNull();
      expect(screen.getByText("Todos updated")).toBeTruthy();
    },
  );

  it("shows native search queries, real source links and raw output without external images", () => {
    const text = strings("en-US");
    const result = {
      type: "webSearch",
      query: "official documentation",
      action: { type: "search", queries: ["official documentation", "release notes"] },
      results: [
        {
          title: "Official docs",
          url: "https://example.com/docs",
          snippet: "Actual result excerpt",
        },
        { title: "Unsafe", url: "javascript:alert(1)" },
      ],
    };
    const view = render(
      <ToolDetails
        toolName="webSearch"
        argsText={JSON.stringify(result)}
        result={result}
        text={text}
        running={false}
      />,
    );
    const search = screen.getByRole("region", { name: text.webSearch });
    expect(within(search).getByText(/official documentation\s+release notes/)).toBeTruthy();
    const link = within(search).getByRole("link", { name: /Official docs/ });
    expect(link.getAttribute("href")).toBe("https://example.com/docs");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(search).getByText("Actual result excerpt")).toBeTruthy();
    expect(within(search).queryByRole("link", { name: /Unsafe/ })).toBeNull();
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("[data-native-raw]")?.textContent).toContain(
      "javascript:alert(1)",
    );
    const toggle = within(search).getByRole("button", { name: /Sources/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not claim zero search results when native output omits its sources", () => {
    const text = strings("en-US");
    render(
      <ToolDetails
        toolName="WebSearch"
        argsText={JSON.stringify({ query: "real query" })}
        result="Search is unavailable"
        text={text}
        running={false}
      />,
    );
    expect(screen.getByRole("region", { name: text.webSearch })).toBeTruthy();
    expect(screen.queryByRole("button", { name: new RegExp(text.searchSources) })).toBeNull();
    expect(screen.getByText("Search is unavailable")).toBeTruthy();
    expect(screen.queryByText("No sources found")).toBeNull();
  });

  it("renders an actual zero exit code without printing metadata as terminal output", () => {
    const text = strings("en-US");
    const { container } = render(
      <ToolDetails
        toolName="shell"
        argsText={JSON.stringify({ command: "exit 0", cwd: "D:/project" })}
        result={{ aggregatedOutput: "", exitCode: 0 }}
        text={text}
        running={false}
      />,
    );
    const terminal = container.querySelector("[data-native-shell]") as HTMLElement;
    expect(within(terminal).getByText("exit 0")).toBeTruthy();
    expect(within(terminal).getByText(`${text.toolExitCode}: 0`)).toBeTruthy();
    expect(terminal.textContent).toContain("D:/project");
    expect(terminal.textContent).not.toContain("aggregatedOutput");
    expect(terminal.getAttribute("data-native-exit-code")).toBe("0");
    expect(terminal.querySelector('[data-status="running"],[data-status="error"]')).toBeNull();
    expect(container.querySelector("[data-native-raw]")?.textContent).toContain('"exitCode": 0');
  });

  it("preserves shell stdout and stderr without reporting an unknown exit code as success", () => {
    const text = strings("en-US");
    const { container } = render(
      <ToolDetails
        toolName="shell"
        argsText={JSON.stringify({ command: "check", cwd: "D:/project" })}
        result={{ stdout: "actual stdout", stderr: "actual stderr" }}
        text={text}
        running={false}
      />,
    );
    const terminal = container.querySelector("[data-native-shell]") as HTMLElement;
    fireEvent.click(within(terminal).getByRole("button", { name: "check" }));
    expect(within(terminal).getByText(text.toolExitUnknown)).toBeTruthy();
    expect(within(terminal).getByText(/actual stdout\s+actual stderr/)).toBeTruthy();
    expect(terminal.getAttribute("data-native-exit-code")).toBeNull();
    expect(terminal.querySelector('[data-status="running"],[data-status="error"]')).toBeNull();
    expect(screen.queryByText("exit 0")).toBeNull();
    expect(container.querySelector("[data-native-raw]")?.textContent).toContain(
      '"stderr": "actual stderr"',
    );
  });

  it("keeps a settled native task with no explicit final status unknown", () => {
    const text = strings("en-US");
    const { container } = render(
      <ToolDetails
        toolName="Agent"
        argsText={JSON.stringify({ prompt: "Inspect actual source" })}
        result={{
          native_task: { task_id: "unknown-1", description: "Inspect source", summary: "Working" },
        }}
        text={text}
        running={false}
      />,
    );
    const activity = screen.getByRole("region", { name: text.workProcess });
    expect(within(activity).getByText("Inspect source")).toBeTruthy();
    expect(within(activity).getByText("Inspect actual source")).toBeTruthy();
    expect(container.querySelector('[data-native-task-id="unknown-1"]')).toBeTruthy();
    expect(activity.querySelector('[data-status="running"],[data-status="error"]')).toBeNull();
    expect(activity.textContent).not.toContain("Completed");
    expect(activity.textContent).not.toContain("waiting");
  });

  it("keeps an outstanding shell pending during a native pause without claiming an exit, then shows its actual result", () => {
    const text = strings("en-US");
    const props = {
      toolName: "shell",
      argsText: JSON.stringify({ command: "native-check", cwd: "D:/project" }),
      result: { stdout: "Real output before pause" },
      text,
    };
    const view = render(<ToolDetails {...props} running busy={false} />);
    const terminal = view.container.querySelector("[data-native-shell]") as HTMLElement;
    expect(
      within(terminal).getByRole("button", { name: "native-check" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(within(terminal).getByText("Real output before pause")).toBeTruthy();
    expect(terminal.querySelector('[data-status="pending"]')).toBeTruthy();
    expect(terminal.querySelector('[data-status="running"],[data-status="error"]')).toBeNull();
    expect(within(terminal).queryByText(text.toolExitUnknown)).toBeNull();
    expect(terminal.getAttribute("data-native-exit-code")).toBeNull();
    view.rerender(<ToolDetails {...props} running busy />);
    expect(terminal.querySelector('[data-status="running"]')).toBeTruthy();
    view.rerender(
      <ToolDetails
        {...props}
        result={{ stdout: "Real final failure", exitCode: 7 }}
        running={false}
        busy={false}
      />,
    );
    expect(terminal.querySelector('[data-status="error"]')).toBeTruthy();
    expect(terminal.getAttribute("data-native-exit-code")).toBe("7");
    expect(within(terminal).getByText(`${text.toolExitCode}: 7`)).toBeTruthy();
    fireEvent.click(within(terminal).getByRole("button", { name: /native-check/ }));
    expect(within(terminal).getByText("Real final failure")).toBeTruthy();
  });

  it("preserves real native agent states while suspending their busy animation", () => {
    const text = strings("en-US");
    const props = {
      toolName: "spawnAgent",
      argsText: JSON.stringify({ type: "collabAgentToolCall", prompt: "Review independently" }),
      result: {
        agentsStates: {
          "agent-running": { status: "running", message: "Actual current progress" },
          "agent-failed": { status: "failed", message: "Actual failure" },
        },
      },
      text,
    };
    const view = render(<ToolDetails {...props} running busy={false} />);
    const agent = view.container.querySelector('[data-native-agent-id="agent-running"]')!;
    expect(agent.getAttribute("data-native-status")).toBe("running");
    expect(agent.querySelector('[data-status="pending"]')).toBeTruthy();
    expect(view.container.querySelector('[data-status="running"]')).toBeNull();
    expect(screen.getByText("Actual current progress")).toBeTruthy();
    expect(
      view.container.querySelector('[data-native-agent-id="agent-failed"] [data-status="error"]'),
    ).toBeTruthy();
    view.rerender(<ToolDetails {...props} running busy />);
    expect(agent.querySelector('[data-status="running"]')).toBeTruthy();
  });

  it("maps actual Codex agent states independently without inventing progress or a terminal state", () => {
    const text = strings("en-US");
    const { container } = render(
      <ToolDetails
        toolName="spawnAgent"
        argsText={JSON.stringify({ type: "collabAgentToolCall", prompt: "Review independently" })}
        result={{
          agentsStates: {
            "agent-failed": { status: "failed", message: "Actual failure" },
            "agent-completed": { status: "completed", message: "Actual findings" },
            "agent-unknown": { status: "future-status", message: "Actual native state" },
          },
        }}
        text={text}
        running={false}
      />,
    );
    expect(
      container
        .querySelector('[data-native-agent-id="agent-failed"] [data-slot="trace-line"]')
        ?.getAttribute("data-status"),
    ).toBe("error");
    expect(
      container
        .querySelector('[data-native-agent-id="agent-completed"]')
        ?.getAttribute("data-native-status"),
    ).toBe("completed");
    const unknown = container.querySelector('[data-native-agent-id="agent-unknown"]')!;
    expect(unknown.getAttribute("data-native-status")).toBe("future-status");
    expect(
      unknown.querySelector('[data-slot="trace-line"]')?.getAttribute("data-status"),
    ).toBeNull();
    expect(screen.getByText("future-status")).toBeTruthy();
    expect(screen.getByText("Actual failure")).toBeTruthy();
    expect(screen.getByText("Actual findings")).toBeTruthy();
    expect(screen.getByText("Actual native state")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
