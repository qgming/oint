import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { Message } from "../src/workbench";
import { kanbanActionLabel, presentTool, relativeProjectPath, safeUrl } from "../src/conversation/timeline/tool-presentation";
import { localizeStatus } from "../src/conversation/timeline/tools/shared";

setLocale("zh-CN");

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

test("gateway calls use the same cards as their direct historical equivalents without rewriting messages", () => {
  const samples = [
    { name: "oint_todo", input: { action: "write", items: [{ id: "task", content: "计划", status: "pending" }] }, output: { saved: true } },
    { name: "oint_code_index", input: { action: "explore", query: "settings" }, output: "index results" },
    { name: "oint_swarm", input: { action: "status" }, output: { status: "active" } },
    { name: "oint_delegate", input: { action: "delegate", task: "Review" }, output: { childSessionId: "child" } },
    { name: "oint_board_post", input: { text: "ready" }, output: { seq: 1 } },
    { name: "oint_kanban", input: { action: "get_board" }, output: { projectId: "project", lanes: [], tasks: [], sessionId: "session" } },
    { name: "oint_search", input: { query: "Oint" }, output: { query: "Oint", results: [] } },
    { name: "oint_fetch", input: { url: "https://example.com" }, output: { content: "page" } },
  ];
  for (const sample of samples) {
    const direct = presentTool(tool(sample.name, sample.input, sample.output));
    for (const name of ["oint_tools", "functions.oint_tools", "mcp__oint__oint_tools", "oint / oint_tools"]) {
      const gateway = tool(name, { op: "call", tool: sample.name, input: sample.input }, sample.output);
      expect(presentTool(gateway)).toEqual(direct);
      expect(gateway.toolName).toBe(name);
      expect(JSON.parse(gateway.toolInput).op).toBe("call");
    }
  }
});

test("gateway discovery stays distinct from calls and malformed requests cannot impersonate tools", () => {
  const output = { tools: ["oint_todo"] };
  for (const op of ["list", "describe"]) {
    const result = presentTool(tool("mcp__oint__oint_tools", { op, group: "progress" }, output));
    expect(result).toMatchObject({ discovery: op, kind: "tool", title: "oint_tools · " + op + " · progress", output });
    expect(result.plan).toBeUndefined();
  }
  expect(presentTool(tool("oint_tools", { op: "call", tool: "oint_todo", input: [] })).kind).toBe("tool");
  expect(presentTool(tool("other", { op: "call", tool: "oint_swarm", input: {} })).swarm).toBeUndefined();
  expect(presentTool(tool("oint_tools", { op: "call", tool: "oint_todo" }, { error: "disabled" })).status).toBe("error");
});

test("presents command streams and nonzero exit without losing status", () => {
  const result = presentTool(tool("functions.exec_command", { cmd: "cargo test", workdir: "C:/repo" }, {
    stdout: "passed", stderr: "warning: unused", exit_code: 101,
  }));
  expect(result).toMatchObject({ kind: "terminal", label: "运行命令", title: "cargo test", subtitle: "退出代码 101", shell: { command: "cargo test", cwd: "C:/repo", output: "passed\nwarning: unused", exitCode: 101 } });
});

test("recognizes command payload aliases as the command text", () => {
  expect(presentTool(tool("exec_command", { script: "cargo test" })).title).toBe("cargo test");
  expect(presentTool(tool("shell", { code: "git status" })).title).toBe("git status");
});

test("recognizes shell argv arrays without changing the working directory", () => {
  const cases = [
    [{ command: ["pwsh", "-NoProfile", "-Command", "git status --short"], cwd: "C:/repo" }, "git status --short", "pwsh -NoProfile -Command \"git status --short\""],
    [{ cmd: ["bash", "-lc", "cargo test --locked"], workdir: "C:/repo" }, "cargo test --locked", "bash -lc \"cargo test --locked\""],
    [{ CommandLine: ["cmd.exe", "/d", "/s", "/c", "echo hello"], Cwd: "C:/repo" }, "echo hello", "cmd.exe /d /s /c \"echo hello\""],
    [{ script: ["zsh", "-c", "git status"] }, "git status", "zsh -c \"git status\""],
    [{ code: ["sh", "-c", "pwd"] }, "pwd", "sh -c pwd"],
    [{ argv: ["pwsh", "-Command", "git status"], cwd: "C:/repo" }, "git status", "pwsh -Command \"git status\""],
    [{ args: ["bash", "-lc", "cargo test"] }, "cargo test", "bash -lc \"cargo test\""],
  ] as const;

  for (const [input, title, command] of cases) {
    const result = presentTool(tool("shell", input));
    expect(result.kind).toBe("terminal");
    expect(result.title).toBe(title);
    expect(result.shell?.command).toBe(command);
    if ("cwd" in input) expect(result.shell?.cwd).toBe(input.cwd);
    if ("workdir" in input) expect(result.shell?.cwd).toBe(input.workdir);
  }
});

test("command titles unwrap known shells while preserving the full executable and command", () => {
  const cases = [
    ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -NoProfile -Command "git status --short"', "git status --short"],
    ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command 'Get-Content README.md'", "Get-Content README.md"],
    ["cmd.exe /d /s /c echo hello", "echo hello"],
    ["/bin/bash -lc 'cargo test --locked'", "cargo test --locked"],
    ["pwsh -NoProfile -Command & { Get-ChildItem }", "Get-ChildItem"],
  ];
  for (const [command, title] of cases) {
    const result = presentTool(tool("shell", { command, cwd: "C:/repo" }));
    expect(result.title).toBe(title);
    expect(result.shell?.command).toBe(command);
  }
});

test("command titles preserve scripts, payload arguments, and encoded shell input", () => {
  for (const command of [
    "C:/tools/git.exe status --short",
    '"C:/tools/notpwsh.exe" -command something',
    "pwsh -EncodedCommand YQ==",
    "pwsh -File audit.ps1 -Command benign",
    "powershell -File audit.ps1 -c benign",
    "bash audit.sh -c benign",
    "echo -command something",
    "bash script.sh",
  ]) {
    expect(presentTool(tool("shell", { command })).title).toBe(command);
  }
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

test("presents Oint search and fetch cards across all CLI transports", () => {
  const searchPayload = {
    query: "Oint 搜索", count: 1,
    results: [{ title: "示例结果", url: "https://example.com/a", snippet: "摘要内容", sources: ["bing", "baidu"] }],
    warnings: ["sogou: 验证码"], note: "",
  };
  const fetchPayload = { url: "https://example.com/page", title: "示例页面", characters: 12, content: "正文内容" };
  for (const backend of ["codex", "claude", "opencode", "antigravity", "pi"]) {
    const wrap = (value: unknown) => backend === "codex" ? value : backend === "claude"
      ? [{ type: "text", text: JSON.stringify(value) }]
      : { content: [{ type: "text", text: JSON.stringify(value) }], isError: false };
    const prefix = backend === "claude" ? "mcp__oint__" : backend === "opencode" || backend === "antigravity" ? "oint / " : "";
    const search = presentTool(tool(prefix + "oint_search", { query: "Oint 搜索" }, wrap(searchPayload), { backend }));
    expect(search).toMatchObject({ kind: "web", title: "Oint 搜索", warnings: ["sogou: 验证码"] });
    expect(search.results[0]).toMatchObject({ title: "示例结果", url: "https://example.com/a", snippet: "摘要内容", sources: ["bing", "baidu"] });
    const fetched = presentTool(tool(prefix + "oint_fetch", { url: "https://example.com/page" }, wrap(fetchPayload), { backend }));
    expect(fetched.kind).toBe("fetch");
    expect(fetched.fetch).toMatchObject({ url: "https://example.com/page", title: "示例页面", content: "正文内容", characters: 12 });
  }
  const codexCoded = [{ text: JSON.stringify(searchPayload) }];
  expect(presentTool(tool("oint_search", { query: "Oint 搜索" }, codexCoded, { backend: "codex" }))).toMatchObject({ kind: "web", title: "Oint 搜索" });
  expect(presentTool(tool("oint_search", { query: "Oint 搜索" }, codexCoded, { backend: "codex" })).results).toHaveLength(1);
  const executeSearch = presentTool(tool("execute", { code: "await tools.oint.oint_search({ query: 'Oint 搜索' })" }, { content: [{ content: { text: JSON.stringify(searchPayload), type: "text" }, type: "content" }], metadata: {} }, { backend: "opencode" }));
  expect(executeSearch).toMatchObject({ kind: "web", title: "Oint 搜索", results: [{ url: "https://example.com/a" }] });
  const executeFetch = presentTool(tool("execute", { code: "await tools.oint.oint_fetch({ url: 'https://example.com/page' })" }, { content: [{ content: { text: JSON.stringify(fetchPayload), type: "text" }, type: "content" }], metadata: {} }, { backend: "opencode" }));
  expect(executeFetch).toMatchObject({ kind: "fetch", title: "https://example.com/page", fetch: { url: "https://example.com/page", content: "正文内容" } });
});

test("adapts context-mode ctx_search and execute wrappers to unified web search and fetch cards", () => {
  const searchPayload = { query: "qgming", count: 1, results: [{ title: "示例结果", url: "https://example.com/a", snippet: "摘要内容", sources: ["bing"] }], warnings: [], note: "" };
  const fetchPayload = { url: "https://example.com/page", title: "示例页面", characters: 4, content: "正文内容" };
  const opencodeCtx = JSON.stringify({ content: [{ content: { text: `Source "execute:#call" in order, bytes 0-100 of 100:\n${JSON.stringify({ search: searchPayload, fetch: fetchPayload })}\n`, type: "text" }, type: "content" }], metadata: {} });
  const ctx = presentTool(tool("ctx_search", { queries: [""] }, opencodeCtx, { backend: "opencode" }));
  expect(ctx).toMatchObject({ kind: "web", queries: ["qgming"], results: [{ url: "https://example.com/a", title: "示例结果" }], fetch: { url: "https://example.com/page", content: "正文内容" } });
  const claudeCtx = JSON.stringify([{ text: `Query "mcp__oint__oint_search":\nmcp:oint:oint_search:#call #0: ${JSON.stringify(searchPayload)}` }]);
  const claude = presentTool(tool("mcp__plugin_context-mode_context-mode__ctx_search", { queries: ["qgming"] }, claudeCtx, { backend: "claude" }));
  expect(claude).toMatchObject({ kind: "web", queries: ["qgming"], results: [{ url: "https://example.com/a" }] });
  const compressed = JSON.stringify({ content: [{ content: { text: "Cut, 4102 B. Call ctx_search({queries:[\"qgming\"], source:\"s2b\"})", type: "text" }, type: "content" }], metadata: {} });
  const coded = presentTool(tool("execute", { code: "const [s, f] = await Promise.allSettled([tools.oint.oint_search({ query: 'qgming', limit: 5 }), tools.oint.oint_fetch({ url: 'https://example.com/page', maxChars: 1200 })]);" }, compressed, { backend: "opencode" }));
  expect(coded).toMatchObject({ kind: "web", title: "qgming", deferred: true, queries: ["qgming"], fetch: { url: "https://example.com/page", deferred: true } });
  const onlyFetch = presentTool(tool("execute", { code: "await tools.oint.oint_fetch({ url: \"https://example.com/only\" })" }, compressed, { backend: "opencode" }));
  expect(onlyFetch).toMatchObject({ kind: "fetch", title: "https://example.com/only", deferred: true, fetch: { url: "https://example.com/only", deferred: true } });

  const secondSearch = { query: "qgming more", count: 1, results: [{ title: "第二结果", url: "https://example.com/b", snippet: "更多摘要" }] };
  const splitPayloads = JSON.stringify({ content: [{ content: { text: `${JSON.stringify({ search: searchPayload })}\n${JSON.stringify(secondSearch)}\n${JSON.stringify({ fetch: fetchPayload })}`, type: "text" }, type: "content" }], metadata: {} });
  const combined = presentTool(tool("ctx_search", {}, splitPayloads, { backend: "opencode" }));
  expect(combined).toMatchObject({ kind: "web", queries: ["qgming"], results: [{ url: "https://example.com/a" }, { url: "https://example.com/b" }], fetch: { url: "https://example.com/page", content: "正文内容" } });
});

test("presents plan explanation and status without assuming active work is complete", () => {
  const result = presentTool(tool("update_plan", {}, { plan: [{ step: "Read", status: "completed" }, { step: "Patch", status: "in_progress" }], explanation: "Start with the data model." }, { toolStatus: "running" }));
  expect(result).toMatchObject({ kind: "plan", planExplanation: "Start with the data model.", subtitle: "1/2" });
  expect(result.plan?.[1]).toMatchObject({ text: "Patch", status: "in_progress" });
});

test("presents context compaction lifecycle and preserves its summary", () => {
  const running = presentTool(tool("context_compaction", {}, "", { toolStatus: "running" }));
  expect(running).toMatchObject({ kind: "compaction", title: "上下文压缩中", status: "running" });
  const completed = presentTool(tool("context_compaction", {}, "保留用户目标和当前实现约束。", { toolStatus: "completed" }));
  expect(completed).toMatchObject({ kind: "compaction", title: "压缩已完成", status: "completed", outputText: "保留用户目标和当前实现约束。" });
  expect(presentTool(tool("context_compaction", {}, "", { toolStatus: "failed" })).title).toBe("上下文压缩失败");
  expect(presentTool(tool("context_compaction", {}, "", { toolStatus: "cancelled" })).title).toBe("上下文压缩已停止");
});

test("handles delegation, swarm board posts, and MCP using distinct labels", () => {
  const child = presentTool(tool("spawn_agent", { task: "inspect diff" }, { childSessionId: "child-1", status: "running" }, { toolStatus: "running" }));
  expect(child).toMatchObject({ kind: "agent", label: "派遣子智能体", title: "inspect diff", agent: { childSessionId: "child-1", status: "running" } });
  const message = presentTool(tool("oint_team_send", { to: "reviewer", message: "check changes" }));
  expect(message).toMatchObject({ kind: "message", label: "协作消息", title: "reviewer" });
  const swarmPost = presentTool(tool("oint_board_post", { channel: "general", text: "@reviewer check changes" }, { seq: 4, channel: "general" }));
  expect(swarmPost).toMatchObject({ kind: "message", label: "协作消息", title: "#general · @reviewer check changes", outputText: "@reviewer check changes" });
  const swarmRead = presentTool(tool("oint_board_read", { sinceSeq: 2, channel: "general" }, { posts: [{ seq: 3, authorName: "reviewer", text: "Looks good" }] }));
  expect(swarmRead).toMatchObject({ kind: "message", label: "协作消息", title: "#general · since #2", outputText: "#3 [reviewer] Looks good" });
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

test("native agent metadata never becomes dispatch, sent, or received body text", () => {
  const activities = [
    { toolName: "spawn_agent", kind: "started", action: "dispatch" },
    { toolName: "send_message", kind: "interacted", action: "sent" },
    { toolName: "subagent_result", kind: "completed", action: "received" },
  ];
  for (const activity of activities) {
    const metadata = {
      type: "subAgentActivity", kind: activity.kind, agentThreadId: "child", agentPath: "/root/reviewer",
      id: "native-event", model: "group/model", reasoningEffort: "max", startedAtMs: 100, completedAtMs: 200,
    };
    const result = presentTool(tool(activity.toolName, { ...metadata, name: "", content: "" }, metadata));
    expect(result).toMatchObject({ kind: "agent", outputText: "", agent: { action: activity.action, name: "/root/reviewer", childSessionId: "child" } });
  }
});

test("parses persistent clock, sleep, checkpoint, and read metadata into structured views", () => {
  const clock = presentTool(tool("mcp__oint__oint_clock", {}, {
    status: "ok",
    currentTimeUtc: "2026-12-22T10:00:00Z",
    sessionElapsedSeconds: 125,
    turnElapsedSeconds: 42,
    budgetSeconds: 600,
    budgetRemainingSeconds: 475,
    budgetDeadlineUtc: "2026-12-22T10:07:55Z",
    compactionsObserved: 2,
  }));
  expect(clock).toMatchObject({
    kind: "clock",
    clock: {
      currentTimeUtc: "2026-12-22T10:00:00Z",
      sessionElapsedSeconds: 125,
      turnElapsedSeconds: 42,
      budgetSeconds: 600,
      budgetRemainingSeconds: 475,
      compactionsObserved: 2,
    },
  });

  const sleep = presentTool(tool("oint_sleep", { seconds: 30, reason: "等待 CI 完成" }, {
    status: "completed",
    requestedSeconds: 30,
    elapsedSeconds: 30,
    wokenBy: null,
    reason: "等待 CI 完成",
    currentTimeUtc: "2026-12-22T10:00:30Z",
    budgetRemainingSeconds: 445,
  }));
  expect(sleep).toMatchObject({
    kind: "sleep",
    sleep: {
      requestedSeconds: 30,
      elapsedSeconds: 30,
      state: "completed",
      reason: "等待 CI 完成",
      budgetRemainingSeconds: 445,
    },
  });

  const checkpoint = presentTool(tool("oint_checkpoint", { action: "read" }, {
    status: "ok",
    action: "read",
    exists: true,
    checkpoint: {
      goal: "验证持续模式 UI",
      status: "in_progress",
      completed: ["后端接口", "状态面板"],
      nextSteps: ["运行全量测试"],
      notes: "重点检查展开样式",
      revision: 3,
      updatedAtUtc: "2026-12-22T10:01:00Z",
    },
  }));
  expect(checkpoint).toMatchObject({
    kind: "checkpoint",
    title: "验证持续模式 UI",
    checkpoint: {
      action: "read",
      exists: true,
      goal: "验证持续模式 UI",
      status: "in_progress",
      completed: ["后端接口", "状态面板"],
      nextSteps: ["运行全量测试"],
      notes: "重点检查展开样式",
      revision: 3,
    },
  });

  const read = presentTool(tool("read_file", { path: "src/app.ts", offset: 10, limit: 25 }, "line1\nline2\nline3"));
  expect(read).toMatchObject({
    kind: "read",
    readMeta: { path: "src/app.ts", offset: 10, limit: 25 },
  });
});

test("native activities skip empty task aliases and prefer the explicit final result", () => {
  const dispatched = presentTool(tool("spawn_agent", {
    type: "subAgentActivity", kind: "started", agentThreadId: "child", agentName: "", agentPath: "/root/reviewer",
    task: "", prompt: "Inspect the saved transcript.", description: "", content: "",
  }, { type: "subAgentActivity", kind: "started", agentThreadId: "child" }));
  expect(dispatched).toMatchObject({ outputText: "Inspect the saved transcript.", agent: { task: "Inspect the saved transcript.", name: "/root/reviewer" } });
  const received = presentTool(tool("subagent_result", {
    type: "subAgentActivity", kind: "completed", agentThreadId: "child",
  }, { type: "subAgentActivity", kind: "completed", agentThreadId: "child", result: "Final assistant reply.", summary: "Older summary.", message: "", content: "" }));
  expect(received).toMatchObject({ outputText: "Final assistant reply.", agent: { action: "received", result: "Final assistant reply." } });
  const fallback = presentTool(tool("subagent_result", {
    type: "subAgentActivity", kind: "completed", agentThreadId: "child",
  }, { type: "subAgentActivity", kind: "completed", agentThreadId: "child", result: "", summary: "", message: "Fallback assistant reply.", content: "" }));
  expect(fallback).toMatchObject({ outputText: "Fallback assistant reply.", agent: { result: "Fallback assistant reply." } });
});

test("native completion body fields take precedence over a separate summary", () => {
  for (const field of ["result", "message", "content"]) {
    const received = presentTool(tool("subagent_result", { type: "subAgentActivity", kind: "completed", agentThreadId: "child" }, {
      type: "subAgentActivity", kind: "completed", agentThreadId: "child", summary: "Brief completion summary.", [field]: "Complete final assistant body.",
    }));
    expect(received).toMatchObject({ outputText: "Complete final assistant body.", agent: { action: "received", result: "Complete final assistant body." } });
  }
  const summary = presentTool(tool("subagent_result", {}, { type: "subAgentActivity", kind: "completed", agentThreadId: "child", summary: "Brief completion summary." }));
  expect(summary.agent).toMatchObject({ result: "", content: "Brief completion summary." });
});

test("presents delegate capabilities, list, streaming target backend, swarm, and announcement board structurally", () => {
  const caps = presentTool(tool("oint_delegate", { action: "capabilities" }, {
    defaultPermission: "ask",
    sendModes: ["steer", "queue"],
    workspaces: ["shared", "worktree"],
    backends: [
      { id: "claude", label: "Claude Code", enabled: true, available: true, status: "ready", defaultModel: "claude-sonnet-4-6", liveSteering: true, models: ["claude-sonnet-4-6", "claude-opus-4-6"] },
      { id: "codex", label: "Codex", enabled: true, available: false, status: "unavailable", error: "Missing API key" },
    ],
  }));
  expect(caps).toMatchObject({
    kind: "capabilities",
    icon: "cpu",
    capabilities: { defaultPermission: "ask", sendModes: ["steer", "queue"], workspaces: ["shared", "worktree"] },
  });
  expect(caps.capabilities?.backends).toHaveLength(2);
  expect(caps.capabilities?.backends[0]).toMatchObject({ id: "claude", modelCount: 2, liveSteering: true });
  expect(caps.capabilities?.backends[1]).toMatchObject({ id: "codex", available: false, error: "Missing API key" });

  const list = presentTool(tool("oint_delegate", { action: "list" }, {
    tasks: [
      { taskId: "task-1", childSessionId: "child-1", name: "reviewer", backend: "codex", status: "completed", task: "Audit parser" },
    ],
  }));
  expect(list).toMatchObject({ kind: "agent", icon: "listChecks" });
  expect(list.delegateList?.tasks).toHaveLength(1);
  expect(list.delegateList?.tasks[0]).toMatchObject({ taskId: "task-1", status: "completed", task: "Audit parser" });

  const streamingDispatch = presentTool(tool("oint_delegate", {
    action: "delegate", backend: "codex", name: "auditor", mode: "wait", task: "Check concurrency",
  }, "", { backend: "claude", toolStatus: "running" }));
  expect(streamingDispatch).toMatchObject({
    kind: "agent",
    agent: { action: "dispatch", backend: "codex", name: "auditor", mode: "wait", task: "Check concurrency" },
  });

  const swarmStatus = presentTool(tool("oint_swarm", { action: "status" }, {
    swarm: { id: "s1", name: "Core Swarm", status: "active" },
    members: [{ id: "m1", name: "reviewer", role: "qa", backend: "codex", status: "running", unreadCount: 2 }],
    tasks: [{ id: "t1", title: "Review parser", status: "in_progress", assignee: "reviewer" }],
    board: { nextSeq: 5 },
  }));
  expect(swarmStatus).toMatchObject({ kind: "swarm", icon: "radar", swarm: { action: "status", goal: "Core Swarm", latestSeq: 5 } });
  expect(swarmStatus.swarm?.members).toHaveLength(1);
  expect(swarmStatus.swarm?.tasks).toHaveLength(1);

  expect(presentTool(tool("oint_swarm", { action: "task_list" }, { tasks: [{ id: "t1", title: "Audit", status: "open" }] })).icon).toBe("listChecks");
  expect(presentTool(tool("oint_swarm", { action: "pause" }, { status: "paused" })).icon).toBe("pause");
  expect(presentTool(tool("oint_swarm", { action: "close" }, { status: "closed" })).icon).toBe("power");

  const boardPost = presentTool(tool("oint_board_post", { channel: "review", text: "@reviewer Looks good" }, { seq: 4, channel: "review", mentions: ["reviewer"] }));
  expect(boardPost).toMatchObject({ kind: "message", icon: "megaphone", displayLabel: "发布公告板", board: { mode: "post", channel: "review", seq: 4, mentions: ["reviewer"] } });

  const boardRead = presentTool(tool("oint_board_read", { channel: "review", sinceSeq: 1 }, {
    posts: [{ seq: 2, channel: "review", authorName: "reviewer", text: "Checked.", mentions: ["lead"] }],
    hasMore: false,
  }));
  expect(boardRead).toMatchObject({ kind: "message", icon: "inbox", displayLabel: "读取公告板", board: { mode: "read", channel: "review", hasMore: false } });
  expect(boardRead.board?.posts).toHaveLength(1);
});

const boardTask = { id: "task-review", title: "Review API", statusId: "review", agent: "codex", runStatus: "waitingMerge", description: "Check the request and response types." };
const projectBoard = {
  projectId: "project",
  sessionId: "session",
  lanes: [{ id: "backlog", title: "Backlog" }, { id: "review", title: "Review" }],
  tasks: [{ id: "task-other", title: "Other task", statusId: "backlog" }, boardTask],
};

test("presents project board reads with counts, bounded lists, and a single task", () => {
  const board = presentTool(tool("oint_kanban", { action: "get_board" }, projectBoard));
  expect(board).toMatchObject({ kind: "kanban", icon: "kanban", title: "查看看板", kanban: { action: "get_board", laneCount: 2, taskCount: 2 } });
  expect(board.kanban?.tasks).toBeUndefined();

  const tasks = Array.from({ length: 14 }, (_, index) => ({ ...boardTask, id: "task-" + index }));
  const list = presentTool(tool("oint_kanban", { action: "list_tasks", query: "Review" }, { tasks }));
  expect(list.kanban).toMatchObject({ action: "list_tasks", target: "Review", taskCount: 14 });
  expect(list.kanban?.tasks).toHaveLength(12);
  expect(list.kanban?.tasks?.[0]?.description).toBeUndefined();
  expect(presentTool(tool("oint_kanban", { action: "list_tasks" }, { tasks: [] })).kanban).toMatchObject({ taskCount: 0, tasks: [] });

  const task = presentTool(tool("oint_kanban", { action: "get_task", taskId: boardTask.id }, { task: boardTask }));
  expect(task).toMatchObject({ title: "查看任务 · Review API", kanban: { task: boardTask } });
  expect(task.kanban?.task?.statusTitle).toBe("待评审");
});

test("shows only the affected project board task, status column, or progress message", () => {
  const created = presentTool(tool("oint_kanban", { action: "create_task", title: boardTask.title }, { ...projectBoard, action: "create_task", taskId: boardTask.id }));
  expect(created.kanban?.task).toMatchObject({ id: boardTask.id, title: boardTask.title, statusTitle: "Review" });
  expect(created.kanban?.tasks).toBeUndefined();

  const moved = presentTool(tool("oint_kanban", { action: "move_task", taskId: boardTask.id, statusId: "review" }, { ...projectBoard, action: "move_task" }));
  expect(moved.kanban?.task?.id).toBe(boardTask.id);

  const updatedStatus = presentTool(tool("oint_kanban", { action: "update_status", statusId: "review", hidden: true }, { ...projectBoard, action: "update_status" }));
  expect(updatedStatus.kanban).toMatchObject({ action: "update_status", target: "Review" });
  expect(updatedStatus.kanban?.tasks).toBeUndefined();

  const progress = presentTool(tool("oint_kanban", { action: "report_progress", taskId: boardTask.id, message: "All checks passed." }, { ...projectBoard, action: "report_progress" }));
  expect(progress.kanban).toMatchObject({ action: "report_progress", target: boardTask.title, message: "All checks passed." });
  expect(presentTool(tool("oint_kanban", { action: "set_plan" }, { stages: [] })).kanban).toBeUndefined();
});

test("localizes project board actions and execution statuses in zh-CN and en", () => {
  try {
    setLocale("zh-CN");
    expect(kanbanActionLabel("create_task")).toBe("创建任务");
    expect(localizeStatus("waitingMerge")).toBe("待合并");
    expect(localizeStatus("merge_conflict")).toBe("合并冲突");
    setLocale("en");
    expect(presentTool(tool("oint_kanban", { action: "create_task", title: "Review API" })).title).toBe("Create task · Review API");
    expect(kanbanActionLabel("stop_task")).toBe("Stop task");
    expect(localizeStatus("waitingMerge")).toBe("Awaiting merge");
    expect(localizeStatus("merge_conflict")).toBe("Merge conflict");
    expect(localizeStatus("completed")).toBe("Completed");
  } finally {
    setLocale("zh-CN");
  }
});


test("Codex collaboration spawn calls display the prompt and skip empty receiver identifiers", () => {
  const input = { type: "collabAgentToolCall", tool: "functions.spawn_agent", receiverThreadIds: ["", "child"], prompt: "Review the timeline data path." };
  const result = presentTool(tool("collabAgentToolCall", input, { ...input, agentsStates: { child: { status: "running", message: "" } } }));
  expect(result).toMatchObject({ kind: "agent", outputText: "Review the timeline data path.", agent: { action: "dispatch", childSessionId: "child", task: "Review the timeline data path." } });
});

test("Codex collaboration send calls display the new instruction instead of a previous reply", () => {
  const input = { type: "collabAgentToolCall", tool: "send_input", receiverThreadIds: ["child"], prompt: "Also cover interrupted agents." };
  const result = presentTool(tool("send_input", input, { ...input, agentsStates: { child: { status: "running", message: "Previous assistant reply." } } }));
  expect(result).toMatchObject({ kind: "agent", outputText: "Also cover interrupted agents.", agent: { action: "sent", childSessionId: "child", content: "Also cover interrupted agents." } });
});

test("Claude SendMessage tool is a sent child-agent message", () => {
  const result = presentTool(tool("SendMessage", {
    type: "message", recipient: "reviewer", content: "Check recovery handling.", summary: "Recovery followup",
  }));
  expect(result).toMatchObject({
    kind: "agent",
    agent: { action: "sent", name: "reviewer", content: "Check recovery handling." },
  });
});

test("presents oint_code_index calls cleanly across all agent backends", () => {
  for (const name of ["oint_code_index", "mcp__oint__oint_code_index", "oint / oint_code_index"]) {
    const search = presentTool(tool(name, { action: "search", query: "authenticate" }, { ok: true, summary: "3 hits" }));
    expect(search).toMatchObject({
      kind: "search",
      icon: "inspectorIndex",
      label: "代码索引",
      displayLabel: "代码索引",
      title: "search · authenticate",
    });
  }
  const overview = presentTool(tool("oint_code_index", { action: "overview" }, { ok: true }));
  expect(overview).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "overview" });
  const outline = presentTool(tool("oint_code_index", { action: "outline", path: "src/auth.rs" }, { ok: true }));
  expect(outline).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "outline · src/auth.rs" });
  const explore = presentTool(tool("oint_code_index", { action: "explore", query: "kill-switch" }, { ok: true }));
  expect(explore).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "explore · kill-switch" });
  const grep = presentTool(tool("oint_code_index", { action: "grep", pattern: "/api/v1/kill-switch" }, { ok: true }));
  expect(grep).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "grep · /api/v1/kill-switch" });
  const impact = presentTool(tool("oint_code_index", { action: "impact", name: "Store.SetKillSwitch" }, { ok: true }));
  expect(impact).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "impact · Store.SetKillSwitch" });
  const batch = presentTool(tool("oint_code_index", { action: "batch_symbols", symbolIds: [1, 2], names: ["foo"] }, { ok: true }));
  expect(batch).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "batch_symbols · 3" });
  const symById = presentTool(tool("oint_code_index", { action: "symbol", symbolId: 42 }, { ok: true }));
  expect(symById).toMatchObject({ kind: "search", icon: "inspectorIndex", title: "symbol · #42" });
});

test("Codex collaboration wait calls use the final agent state message rather than an echoed prompt", () => {
  const input = { type: "collabAgentToolCall", tool: "wait", receiverThreadIds: [], prompt: "Original task prompt." };
  const result = presentTool(tool("wait", input, { ...input, agentsStates: { child: { status: "completed", message: "Completed review with no issues." } } }));
  expect(result).toMatchObject({ kind: "agent", outputText: "Completed review with no issues.", agent: { action: "received", childSessionId: "child", result: "Completed review with no issues." } });
});

test("Codex wait results retain the selected child status when the wait tool succeeds", () => {
  const detail = "Incomplete response returned, reason: max_output_tokens";
  for (const status of ["failed", "interrupted", "completed"]) {
    const output = {
      type: "collabAgentToolCall", tool: "wait", status: "completed", receiverThreadIds: ["limited"],
      agentsStates: { other: { status: "completed", message: "Other result." }, limited: { status, message: detail } },
    };
    for (const response of [output, { tool_use_result: output }]) {
      const result = presentTool(tool("wait", {}, response));
      expect(result.agent).toMatchObject({ action: "received", childSessionId: "limited", status, result: detail });
    }
  }

  for (const name of ["spawn_agent", "send_input"]) {
    const result = presentTool(tool(name, { prompt: "Continue review." }, {
      type: "collabAgentToolCall", tool: name, status: "completed", receiverThreadIds: ["limited"],
      agentsStates: { limited: { status: "failed", message: detail } },
    }));
    expect(result.agent?.status).toBe("completed");
  }
});

test("Codex collaboration results retain dispatch prompts without a mirrored input", () => {
  const result = presentTool(tool("spawn_agent", {}, {
    type: "collabAgentToolCall", tool: "spawn_agent", receiverThreadIds: ["child"], prompt: "Inspect the native response.",
    agentsStates: { child: { status: "running", message: "" } },
  }));
  expect(result).toMatchObject({ kind: "agent", outputText: "Inspect the native response.", agent: { action: "dispatch", task: "Inspect the native response.", childSessionId: "child" } });
});

test("Codex collaboration response types classify direct and wrapped wait results as agents", () => {
  const response = { type: "collabAgentToolCall", tool: "wait", agentsStates: { child: { status: "completed", message: "Actual final assistant body." } } };
  for (const output of [response, { tool_use_result: response }]) {
    const result = presentTool(tool("wait", {}, output));
    expect(result).toMatchObject({ kind: "agent", outputText: "Actual final assistant body.", agent: { action: "received", result: "Actual final assistant body.", childSessionId: "child" } });
  }
});

test("known native activities do not leak truncated metadata JSON into tool body text", () => {
  for (const kind of ["started", "completed"]) {
    const activity = { type: "subAgentActivity", kind, agentThreadId: "child", agentPath: "/root/reviewer" };
    const output = JSON.stringify(activity).slice(0, -1);
    const result = presentTool(tool(kind === "started" ? "spawn_agent" : "subagent_result", { ...activity, prompt: kind === "started" ? "Inspect the stored task." : "" }, output, { textTruncated: true }));
    expect(result.outputText).toBe(kind === "started" ? "Inspect the stored task." : "");
  }
});

test("native agent tools suppress metadata when both parent bodies are truncated", () => {
  const prefix = '{"type":"subAgentActivity","kind":';
  for (const toolName of ["spawn_agent", "send_input", "subagent_result", "wait", "functions.wait"]) {
    const result = presentTool(tool(toolName, prefix, prefix, {
      toolInputBytes: 100_000, textBytes: 100_000, textTruncated: true,
    }));
    expect(result.kind).toBe("agent");
    expect(result.outputText).toBe("");
  }
});

test("native agent presentations recover content after parent bodies are completed", () => {
  for (const activity of [
    { toolName: "spawn_agent", kind: "started", field: "prompt", body: "The full dispatch prompt." },
    { toolName: "send_input", kind: "interacted", field: "message", body: "The full sent instruction." },
    { toolName: "subagent_result", kind: "completed", field: "summary", body: "The full returned assistant body." },
  ]) {
    const metadata = { type: "subAgentActivity", kind: activity.kind, agentThreadId: "child", [activity.field]: activity.body };
    const full = JSON.stringify(metadata);
    const message = tool(activity.toolName, full.slice(0, 20), full.slice(0, 20), {
      toolInputBytes: new TextEncoder().encode(full).length, textBytes: new TextEncoder().encode(full).length, textTruncated: true,
    });
    expect(presentTool(message).outputText).toBe("");
    message.toolInput = full;
    message.text = full;
    message.textTruncated = false;
    expect(presentTool(message).outputText).toBe(activity.body);
    expect(presentTool(message).agent?.childSessionId).toBe("child");
  }
});

test("native agent presentation cache invalidates the parent truncation state", () => {
  const message = tool("wait", {}, '{"value":"a JSON reply"}', { textTruncated: true });
  const partial = presentTool(message);
  expect(partial.outputText).toBe("");
  message.textTruncated = false;
  const complete = presentTool(message);
  expect(complete).not.toBe(partial);
  expect(complete.outputText).toContain("a JSON reply");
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

test("presents persistent-mode built-in tools across bare and MCP names", () => {
  const clock = presentTool(tool("mcp__oint__oint_clock", {}, { currentTimeUtc: "2026-12-22T09:15:30Z", sessionElapsedSeconds: 120 }));
  expect(clock).toMatchObject({ kind: "clock", icon: "clock", title: "2026-12-22T09:15:30Z" });

  const sleep = presentTool(tool("oint_sleep", { seconds: 45, reason: "等待 CI 构建" }, "", { toolStatus: "running" }));
  expect(sleep).toMatchObject({ kind: "sleep", icon: "clock3", title: "等待 CI 构建 (45s)", status: "running" });

  const checkpoint = presentTool(tool("oint__oint_checkpoint", { action: "save", goal: "完成持续模式联调" }, { saved: true }));
  expect(checkpoint).toMatchObject({ kind: "checkpoint", icon: "notebook", title: "完成持续模式联调" });

  const todo = presentTool(
    tool(
      "mcp__oint__oint_todo",
      { action: "write", items: [{ content: "检查配置", status: "completed" }, { content: "运行测试", status: "in_progress" }] },
      JSON.stringify({
        status: "ok",
        action: "write",
        items: [
          { id: "todo-1", content: "检查配置", status: "completed" },
          { id: "todo-2", content: "运行测试", status: "in_progress" },
        ],
        revision: 1,
      }),
    ),
  );
  expect(todo).toMatchObject({
    kind: "plan",
    icon: "plan",
    plan: [
      { text: "检查配置", status: "completed" },
      { text: "运行测试", status: "in_progress" },
    ],
  });
});

test("connection retry titles retain attempt limits and actual state while preserving error details", () => {
  const input = { attempt: 3, maxAttempts: 5, delaySeconds: 4 };
  const failure = "Temporary error: connection reset; permission denied by upstream proxy.";
  const waiting = presentTool(tool("connection_retry", input, failure, { toolStatus: "pending" }));
  expect(waiting).toMatchObject({ kind: "connection", displayLabel: "自动重试", title: "等待自动重试 · 第 3/5 次 · 重试间隔 4 秒", status: "pending", statusLabel: "等待自动重试", outputText: failure });
  const running = presentTool(tool("connection_retry", input, failure, { toolStatus: "running" }));
  expect(running).toMatchObject({ title: "正在自动重试 · 第 3/5 次", status: "running", outputText: failure });
  const resumed = presentTool(tool("connection_retry", input, "会话已恢复", { toolStatus: "completed" }));
  expect(resumed).toMatchObject({ title: "Agent 会话已恢复 · 第 3/5 次", status: "completed", outputText: "会话已恢复" });
  const failed = presentTool(tool("connection_retry", input, failure, { toolStatus: "error" }));
  expect(failed).toMatchObject({ title: "本次重试未完成 · 第 3/5 次", status: "error", outputText: failure });
  const cancelled = presentTool(tool("connection_retry", input, failure, { toolStatus: "stopped" }));
  expect(cancelled).toMatchObject({ title: "已取消连接恢复 · 第 3/5 次", status: "stopped" });
  const legacy = presentTool(tool("connection_retry", { attempt: 1, delaySeconds: 1 }, "正在恢复会话。", { toolStatus: "running" }));
  expect(legacy.title).toBe("正在自动重试 · 第 1/5 次");
});

test("presentTool consumes structured ToolMeta for compaction, swarm controls, board fallback, and delivery degradation", () => {
  const compaction = presentTool(tool("context_compaction", "{}", "## Retained\nAll invariants.", {
    toolMeta: JSON.stringify({
      kind: "compaction",
      compactionId: "cmp-1",
      trigger: "auto",
      tokensBefore: 120_000,
      tokensAfter: 28_000,
      hasSummary: true,
      backend: "codex",
    }),
  }));
  expect(compaction).toMatchObject({
    kind: "compaction",
    outputText: "## Retained\nAll invariants.",
    compaction: {
      compactionId: "cmp-1",
      trigger: "auto",
      tokensBefore: 120_000,
      tokensAfter: 28_000,
      hasSummary: true,
      backend: "codex",
    },
  });

  const swarmStatus = presentTool(tool("oint_swarm", { action: "status" }, { ok: true, status: "active", summary: "3 members running" }, {
    toolMeta: JSON.stringify({
      kind: "agent",
      action: "status",
      source: "managed_swarm",
      swarmAction: "status",
      resultPreview: "3 members running",
    }),
  }));
  expect(swarmStatus).toMatchObject({
    kind: "swarm",
    icon: "radar",
    outputText: "3 members running",
    swarm: {
      action: "status",
      status: "active",
      text: "3 members running",
    },
  });

  const truncatedBoardPost = presentTool(tool("oint_board_post", '{"channel":', "", {
    textTruncated: true,
    toolMeta: JSON.stringify({
      kind: "agent",
      action: "sent",
      source: "managed_swarm",
      channel: "architecture",
      messagePreview: "Completed bottom-up crate split",
    }),
  }));
  expect(truncatedBoardPost).toMatchObject({
    kind: "message",
    title: "#architecture · Completed bottom-up crate split",
    outputText: "Completed bottom-up crate split",
  });

  const degradedSend = presentTool(tool("oint_delegate", { action: "send", taskId: "task-1", message: "Switch strategy" }, {
    taskId: "task-1", childSessionId: "child-1", deliveryMode: "queue", degradedFrom: "steer",
  }, {
    toolMeta: JSON.stringify({
      kind: "agent",
      action: "sent",
      source: "managed_delegate",
      childSessionId: "child-1",
      taskId: "task-1",
      deliveryMode: "queue",
      degradedFrom: "steer",
      messagePreview: "Switch strategy",
    }),
  }));
  expect(degradedSend.agent).toMatchObject({
    action: "sent",
    deliveryMode: "queue",
    degradedFrom: "steer",
    childSessionId: "child-1",
  });
});

