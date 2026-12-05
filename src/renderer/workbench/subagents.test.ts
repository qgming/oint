import { describe, expect, it } from "vitest";
import type { ToolActivity, WorkbenchSession } from "@/shared/workbench";
import { nativeAgents } from "./subagents";

function session(tools: ToolActivity[], active = true): WorkbenchSession {
  return {
    id: "parent",
    projectId: "project",
    backend: "codex",
    title: "Parent",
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
