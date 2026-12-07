import { describe, expect, it } from "vitest";
import type { DelegationTask, ToolActivity, WorkbenchSession } from "@/shared/workbench";
import { delegatedToolTasks, nativeAgents, sessionAgents } from "./subagents";

function session(tools: ToolActivity[], active = true): WorkbenchSession {
  return {
    id: "parent",
    projectId: "project",
    backend: "codex",
    title: "Parent",
    titleSource: "prompt",
    createdAt: 1,
    updatedAt: 1,
    status: active ? "running" : "idle",
    model: "",
    permissionMode: "",
    activeTurnId: active ? "turn" : undefined,
    messages: [
      {
        id: "answer",
        role: "assistant",
        text: "",
        turnId: "turn",
        createdAt: 1,
        ...(active ? {} : { outcome: "completed" as const }),
        tools,
      },
    ],
  };
}
function tool(id: string, input: unknown, output: unknown, name = "spawn_agent"): ToolActivity {
  return {
    id,
    name,
    input: JSON.stringify(input),
    output: JSON.stringify(output),
    status: "completed",
  };
}

describe("native subagent index", () => {
  it("reuses one index for every consumer of a snapshot and rebuilds for the next snapshot", () => {
    let inputReads = 0;
    const native = tool("review", { prompt: "Inspect the project" }, "Done", "Agent");
    const input = native.input;
    Object.defineProperty(native, "input", {
      get() {
        inputReads += 1;
        return input;
      },
    });
    const current = session([native]);
    const first = nativeAgents(current);
    const reads = inputReads;
    for (let consumer = 0; consumer < 100; consumer++) expect(nativeAgents(current)).toBe(first);
    expect(inputReads).toBe(reads);

    const next = {
      ...current,
      messages: [
        {
          ...current.messages[0]!,
          tools: [
            tool("review", { prompt: "Inspect the project" }, "Done", "Agent"),
            tool("second", { prompt: "Inspect the changes" }, "Done", "Agent"),
          ],
        },
      ],
    };
    const updated = nativeAgents(next);
    expect(updated).not.toBe(first);
    expect(updated).toHaveLength(2);
    expect(first).toHaveLength(1);
  });

  it("keeps the full dispatch instruction separately from a native child's short title", () => {
    const entries = nativeAgents(
      session([
        tool(
          "agent-call",
          { description: "Review", prompt: "Inspect cancellation races and report evidence." },
          "Done",
          "Agent",
        ),
      ]),
    );
    expect(entries[0]).toMatchObject({
      title: "Review",
      instruction: "Inspect cancellation races and report evidence.",
    });
  });
  it("includes text-only children and attaches messages to their owning Agent call", () => {
    const current = session([tool("agent-call", { prompt: "Inspect" }, "Done", "Agent")]);
    current.messages[0]!.nativeMessages = [
      {
        id: "a",
        agentId: "child-a",
        parentToolId: "agent-call",
        kind: "text",
        text: "Result",
        createdAt: 2,
      },
      {
        id: "b",
        agentId: "child-b",
        title: "Reviewer",
        kind: "text",
        text: "Review result",
        createdAt: 3,
      },
    ];
    const entries = nativeAgents(current);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ id: "agent-call", messages: [{ text: "Result" }] });
    expect(entries[1]).toMatchObject({
      id: "child-b",
      title: "Reviewer",
      messages: [{ text: "Review result" }],
    });
  });

  it("merges Codex spawn and wait records by child identity and follows the last reported state", () => {
    const entries = nativeAgents(
      session([
        tool(
          "spawn",
          { type: "collabAgentToolCall", prompt: "Review the API", receiverThreadIds: ["agent-a"] },
          { agentsStates: { "agent-a": { status: "running" } } },
        ),
        tool(
          "wait",
          { type: "collabAgentToolCall", receiverThreadIds: ["agent-a"] },
          { agentsStates: { "agent-a": { status: "completed", message: "No findings" } } },
          "wait",
        ),
      ]),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "agent-a",
      title: "Review the API",
      status: "completed",
    });
    expect(entries[0]?.tools.map((item) => item.id)).toEqual(["spawn", "wait"]);
  });
  it("attaches native child tools to the owning Agent call and keeps ordinary tools out", () => {
    const entries = nativeAgents(
      session([
        tool(
          "agent-call",
          { prompt: "Inspect files" },
          { native_task: { task_id: "task", status: "completed" } },
          "Agent",
        ),
        {
          ...tool("read", { path: "src" }, "read output", "Read"),
          nativeAgent: { id: "agent-call", parentToolId: "agent-call" },
        },
        tool("parent-read", { path: "README.md" }, "parent output", "Read"),
      ]),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.tools.map((item) => item.id)).toEqual(["agent-call", "read"]);
    expect(entries[0]?.status).toBe("completed");
  });
  it("keeps background shell, test and MCP tasks out of the native subagent index", () => {
    const entries = nativeAgents(
      session([
        tool(
          "bash-task",
          { command: "npm test", description: "Run tests", run_in_background: true },
          {
            content: [{ type: "text", text: "Command running in background" }],
            native_task: {
              task_id: "task-bash",
              task_type: "local_bash",
              description: "Run tests",
            },
          },
          "Bash",
        ),
        tool(
          "mcp-task",
          { tool: "some_mcp" },
          { native_task: { task_id: "task-mcp", task_type: "mcp_task" } },
          "some_mcp",
        ),
      ]),
    );
    expect(entries).toEqual([]);
  });
  it("keeps unlinked local agent tasks and excludes a backgrounded main session", () => {
    const entries = nativeAgents(
      session([
        tool(
          "agent-task",
          {},
          {
            native_task: {
              task_id: "agent-task",
              task_type: "local_agent",
              description: "Review the parser",
            },
          },
          "Task",
        ),
        tool(
          "main-session",
          { description: "Main session", subagent_type: "main-session" },
          {
            native_task: {
              task_id: "main-session",
              task_type: "local_agent",
              subagent_type: "main-session",
            },
          },
          "Task",
        ),
      ]),
    );
    expect(entries.map((entry) => entry.id)).toEqual(["agent-task"]);
    expect(entries[0]).toMatchObject({ title: "Review the parser" });
  });
  it("does not mark a child completed merely because its wait call or parent turn finished", () => {
    const entries = nativeAgents(
      session(
        [
          tool(
            "wait",
            { type: "collabAgentToolCall", receiverThreadIds: ["agent-a"] },
            { agentsStates: { "agent-a": { status: "running" } } },
            "wait",
          ),
          {
            ...tool("read", {}, "output", "Read"),
            nativeAgent: { id: "opencode-child", title: "Explore" },
          },
        ],
        false,
      ),
    );
    expect(entries.map((item) => item.status)).toEqual(["unconfirmed", "unconfirmed"]);
    expect(entries.every((item) => !item.active)).toBe(true);
  });
});

describe("application subagent tool references", () => {
  const first: DelegationTask = {
    id: "task-first",
    parentSessionId: "parent",
    parentTurnId: "turn",
    childSessionId: "child",
    attemptId: "attempt",
    requestId: "dispatch-request",
    backend: "codex",
    task: "Inspect source",
    status: "completed",
    createdAt: 1,
    updatedAt: 2,
  };
  const next = { ...first, id: "task-next", requestId: "continuation", createdAt: 3 };
  const tasks = [first, next];
  const reply = { taskId: first.id, childSessionId: first.childSessionId };

  it.each([
    ["oint_delegate", reply],
    ["mcp__oint__oint_delegate", [{ type: "text", text: JSON.stringify(reply) }]],
    [
      "oint / oint_delegate",
      { contentItems: [{ type: "inputText", text: JSON.stringify(reply) }] },
    ],
    ["oint.oint_delegate", { content: [{ type: "text", text: JSON.stringify(reply) }] }],
  ])("resolves the real task from %s without using instruction text", (name, output) => {
    expect(delegatedToolTasks(tool("query", {}, output, name as string), tasks)).toEqual([first]);
  });

  it("uses exact input task IDs, child continuations and in-flight request IDs", () => {
    expect(
      delegatedToolTasks(tool("status", { taskId: first.id }, "", "oint_delegate"), tasks),
    ).toEqual([first]);
    expect(
      delegatedToolTasks(tool("send", { childSessionId: "child" }, "", "oint_delegate"), tasks),
    ).toEqual([next]);
    expect(delegatedToolTasks(tool("dispatch-request", {}, "", "oint_delegate"), tasks)).toEqual([
      first,
    ]);
  });

  it("does not turn unrelated tools, missing IDs or freeform result prose into agents", () => {
    expect(delegatedToolTasks(tool("read", {}, reply, "Read"), tasks)).toEqual([]);
    expect(
      delegatedToolTasks(tool("query", { taskId: "missing" }, reply, "oint_delegate"), []),
    ).toEqual([]);
    expect(delegatedToolTasks(tool("query", {}, "Inspect source", "oint_delegate"), tasks)).toEqual(
      [],
    );
  });
});

describe("conversation status agents", () => {
  it("counts only live native children and keeps nested native ownership", () => {
    const parent = session([
      tool("finished", { description: "Finished review" }, "Done", "Agent"),
      tool(
        "spawn",
        { type: "collabAgentToolCall", receiverThreadIds: ["live"] },
        { agentsStates: { live: { status: "running" } } },
      ),
    ]);
    const child = {
      ...session([tool("nested", { description: "Nested review" }, "Done", "Agent")]),
      id: "child",
      title: "Delegated task",
      parentSessionId: "parent",
    };
    const entries = sessionAgents(
      parent,
      [parent, child, { ...child, id: "unrelated", parentSessionId: "another" }],
      [],
    );
    expect(entries).toHaveLength(4);
    expect(entries.filter((entry) => entry.active)).toHaveLength(2);
    expect(entries.find((entry) => entry.title === "Finished review")?.active).toBe(false);
    expect(entries.find((entry) => entry.title === "Nested review")).toMatchObject({
      parentTitle: "Delegated task",
      selection: { kind: "native", sessionId: "child", toolId: "nested" },
    });
    expect(entries.every((entry) => entry.startedAt === undefined)).toBe(true);
  });

  it("uses the latest execution's timestamps and status when an existing child is resumed", () => {
    const parent = session([]);
    const child = {
      ...session([], false),
      id: "child",
      parentSessionId: "parent",
      turns: [{ id: "resumed", status: "failed" as const, createdAt: 20, completedAt: 45 }],
    };
    const task: DelegationTask = {
      id: "original",
      parentSessionId: "parent",
      parentTurnId: "turn",
      childSessionId: "child",
      attemptId: "attempt",
      requestId: "request",
      backend: "codex",
      task: "Initial run",
      status: "completed",
      createdAt: 1,
      updatedAt: 10,
    };
    const entries = sessionAgents(parent, [parent, child], [task]);
    expect(entries[0]).toMatchObject({
      status: "failed",
      active: false,
      startedAt: 20,
      completedAt: 45,
    });
    child.status = "running";
    child.activeTurnId = "resumed";
    expect(sessionAgents(parent, [parent, child], [task])[0]).toMatchObject({
      status: "running",
      active: true,
      startedAt: 20,
      completedAt: undefined,
    });
  });
});
