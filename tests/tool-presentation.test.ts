import { expect, test } from "nsh/test";
import type { Message } from "../src/workbench";
import { presentTool, relativeProjectPath, safeUrl } from "../src/conversation/timeline/tool-presentation";

function tool(toolName: string, input: unknown, output: unknown = "", overrides: Partial<Message> = {}): Message {
  const toolInput = typeof input === "string" ? input : JSON.stringify(input);
  const text = typeof output === "string" ? output : JSON.stringify(output);
  return {
    id: "tool-" + toolName, sequence: 1, role: "tool", createdAt: 0, turnId: "turn-1",
    turnStartedAt: 1, turnFinishedAt: 2, backend: "fixture", turnStatus: "completed", toolName,
    toolStatus: "completed", toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length,
    contentVersion: 0, text, textBytes: new TextEncoder().encode(text).length, textTruncated: false, ...overrides,
  };
}

test("presents command streams and nonzero exit without losing status", () => {
  const result = presentTool(tool("functions.exec_command", { cmd: "cargo test", workdir: "C:/repo" }, {
    stdout: "passed", stderr: "warning: unused", exit_code: 101,
  }));
  expect(result).toMatchObject({ kind: "terminal", label: "运行命令", title: "cargo test", subtitle: "退出代码 101", shell: { command: "cargo test", cwd: "C:/repo", output: "passed\nwarning: unused", exitCode: 101 } });
});

test("reuses parsed tool presentations and invalidates every presentation input", () => {
  const message = tool("read_file", { path: "one.txt" }, "first");
  const first = presentTool(message);
  expect(presentTool(message)).toBe(first);
  message.text = "updated";
  const updated = presentTool(message);
  expect(updated).not.toBe(first);
  expect(updated.outputText).toBe("updated");
  expect(presentTool(message)).toBe(updated);
  message.toolInput = JSON.stringify({ path: "two.txt" });
  expect(presentTool(message).title).toBe("two.txt");
  message.toolName = "write_file";
  expect(presentTool(message).kind).toBe("write");
  message.toolStatus = "running";
  expect(presentTool(message).status).toBe("running");
  message.role = "error";
  expect(presentTool(message).status).toBe("error");
  message.role = "tool";
  message.toolStatus = "";
  message.turnStatus = "cancelled";
  expect(presentTool(message).status).toBe("stopped");
});

test("presents apply_patch and empty-string replacement additions and deletions", () => {
  const patch = "*** Begin Patch\n*** Add File: src/new.ts\n+export const answer = 42;\n*** Delete File: old.ts\n-export const answer = 0;\n*** End Patch";
  const add = presentTool(tool("apply_patch", { patch }, "ok"));
  expect(add.kind).toBe("edit");
  expect(add.diffs[0]).toMatchObject({ path: "src/new.ts", additions: 1 });
  const replacement = presentTool(tool("edit_file", { path: "gone.txt", old_string: "old", new_string: "" }));
  expect(replacement.kind).toBe("edit");
  expect(replacement.diffs[0]).toMatchObject({ path: "gone.txt", deletions: 1 });
  const create = presentTool(tool("write_file", { path: "new.txt", old_string: "", new_string: "first\nsecond" }));
  expect(create.diffs[0]).toMatchObject({ additions: 2, deletions: 0 });
});

test("supports several edit replacements while retaining each file target", () => {
  const result = presentTool(tool("multi_edit", { edits: [
    { path: "one.ts", oldText: "a", newText: "b" },
    { path: "two.ts", oldText: "", newText: "new" },
  ] }));
  expect(result.diffs.map(({ path }) => path)).toEqual(["one.ts", "two.ts"]);
  expect(result.subtitle).toBe("+2 / −1");
});

test("renders web search results and rejects unsafe links", () => {
  const result = presentTool(tool("WebSearch", { action: { type: "search", query: "shadcn trace", queries: ["trace", "AI Elements"] } }, {
    results: [{ url: "https://ui.shadcn.com/docs/ai-elements", title: "AI Elements", snippet: "Trace" }, { url: "javascript:alert(1)", title: "unsafe" }],
  }));
  expect(result.kind).toBe("web");
  expect(result.queries).toEqual(["shadcn trace", "trace", "AI Elements"]);
  expect(result.results).toHaveLength(1);
  expect(result.results[0]?.url).toBe("https://ui.shadcn.com/docs/ai-elements");
  expect(safeUrl("javascript:alert(1)")).toBe("");
  expect(safeUrl("https://user:secret@example.com")).toBe("");
});

test("presents plan explanation and status without assuming active work is complete", () => {
  const result = presentTool(tool("update_plan", {}, { plan: [{ step: "Read", status: "completed" }, { step: "Patch", status: "in_progress" }], explanation: "Start with the data model." }, { toolStatus: "running" }));
  expect(result).toMatchObject({ kind: "plan", planExplanation: "Start with the data model.", subtitle: "1/2" });
  expect(result.plan?.[1]).toMatchObject({ text: "Patch", status: "in_progress" });
});

test("handles delegation, mailbox messages, and MCP using distinct labels", () => {
  const child = presentTool(tool("spawn_agent", { task: "inspect diff" }, { childSessionId: "child-1", status: "running" }, { toolStatus: "running" }));
  expect(child).toMatchObject({ kind: "agent", label: "派遣子代理", title: "inspect diff", agent: { childSessionId: "child-1", status: "running" } });
  const message = presentTool(tool("oint_team_send", { to: "reviewer", message: "check changes" }));
  expect(message).toMatchObject({ kind: "message", label: "协作消息", title: "reviewer" });
  expect(presentTool(tool("mcp__files__read", { path: "src/main.ts" })).kind).toBe("mcp");
});

test("native Codex agent activities expose only dispatched, received, or sent content", () => {
  const dispatch = presentTool(tool("spawn_agent", {
    type: "subAgentActivity", kind: "started", agentThreadId: "child", agentPath: "workers/reviewer",
    prompt: "Inspect this patch.", cwd: "C:/repo",
  }, { type: "subAgentActivity", kind: "started", agentThreadId: "child", agentPath: "workers/reviewer" }));
  expect(dispatch.agent).toMatchObject({ action: "dispatch", name: "workers/reviewer", task: "Inspect this patch.", childSessionId: "child" });
  expect(dispatch.agent?.task).not.toContain("C:/repo");

  const received = presentTool(tool("subagent_result", {
    type: "subAgentActivity", kind: "completed", agentThreadId: "child", agentPath: "workers/reviewer",
  }, { type: "subAgentActivity", kind: "completed", agentThreadId: "child", agentPath: "workers/reviewer", summary: "Found one issue." }));
  expect(received.agent).toMatchObject({ action: "received", name: "workers/reviewer", content: "Found one issue." });

  const sent = presentTool(tool("send_message", {
    type: "subAgentActivity", kind: "interacted", agentThreadId: "child", agentPath: "workers/reviewer",
  }, { type: "subAgentActivity", kind: "interacted", agentThreadId: "child", agentPath: "workers/reviewer", content: "Please check edge cases." }));
  expect(sent.agent).toMatchObject({ action: "sent", name: "workers/reviewer", content: "Please check edge cases." });
});

test("exposes local image paths but validates embedded image signatures", () => {
  const local = presentTool(tool("view_image", { path: "C:/repo/assets/screen.png" }));
  expect(local).toMatchObject({ kind: "image", imagePath: "C:/repo/assets/screen.png" });
  const source = "data:image/png;base64,iVBORw0KGgo=";
  expect(presentTool(tool("image", {}, { type: "image", data: source })).images).toHaveLength(1);
  expect(presentTool(tool("image", {}, { type: "image", data: "data:image/png;base64,AAAA" })).images).toHaveLength(0);
});

test("keeps project image paths confined for Windows and POSIX roots", () => {
  expect(relativeProjectPath("C:/repo", "C:\\repo\\assets\\screen.png")).toBe("assets/screen.png");
  expect(relativeProjectPath("C:/repo", "C:/repos-other/screen.png")).toBeNull();
  expect(relativeProjectPath("C:/repo", "../secret.png")).toBeNull();
  expect(relativeProjectPath("/home/me/repo", "/home/me/repo/assets/a.png")).toBe("assets/a.png");
  expect(relativeProjectPath("/home/me/repo", "/etc/passwd")).toBeNull();
});
