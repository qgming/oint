import { describe, expect, it } from "vitest";
import { conversationMessages } from "./conversation-messages";
import type { WorkbenchMessage } from "./workbench";

describe("live input history", () => {
  it("keeps multiple inserted messages between stream segments and retains tool outcomes", () => {
    const user = (id: string): WorkbenchMessage => ({ id, role: "user", text: id, createdAt: 1 });
    const assistant: WorkbenchMessage = {
      id: "reply",
      role: "assistant",
      text: "ABC",
      createdAt: 1,
      outcome: "cancelled",
      parts: [
        { type: "text", text: "A" },
        { type: "tool", toolId: "read" },
        { type: "user-message", messageId: "first" },
        { type: "text", text: "B" },
        { type: "user-message", messageId: "second" },
        { type: "text", text: "C" },
      ],
      tools: [{ id: "read", name: "read", input: "", output: "done", status: "completed" }],
    };
    // A late acknowledgement may leave user records in a different array order.
    const messages = [user("second"), assistant, user("first")];
    const rows = conversationMessages({ messages });
    expect(rows.map((row) => row.text)).toEqual(["A", "first", "B", "second", "C"]);
    expect(rows[0]).toMatchObject({
      continues: true,
      outcome: "cancelled",
      tools: assistant.tools,
    });
    expect(rows[2]).toMatchObject({ continues: true, tools: [] });
    expect(rows[4]).toMatchObject({ id: "reply", outcome: "cancelled", tools: [] });
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(messages[1]).toBe(assistant);
    expect(assistant.parts).toHaveLength(6);
  });

  it("ignores an unacknowledged boundary and keeps an empty continuation free of earlier tools", () => {
    const assistant: WorkbenchMessage = {
      id: "reply",
      role: "assistant",
      text: "",
      createdAt: 1,
      parts: [
        { type: "tool", toolId: "read" },
        { type: "user-message", messageId: "input" },
      ],
      tools: [{ id: "read", name: "read", input: "", output: "", status: "running" }],
    };
    expect(conversationMessages({ messages: [assistant] })).toEqual([assistant]);
    const rows = conversationMessages({
      messages: [assistant, { id: "input", role: "user", text: "update", createdAt: 2 }],
    });
    expect(rows.map((row) => row.role)).toEqual(["assistant", "user", "assistant"]);
    expect(rows[2]).toMatchObject({ id: "reply", text: "", parts: [], tools: [] });
  });
});
