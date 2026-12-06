import { describe, expect, it } from "vitest";
import {
  inlineRaster,
  isImageTool,
  MAX_DIFF_TEXT,
  parseToolPatch,
  parseToolValue,
  recordedImagePath,
  toolDiffs,
  toolImages,
  toolNativeStopped,
  toolNativeTask,
  toolPlan,
  toolResultBody,
  toolSearch,
  toolShell,
  toolSubagent,
  toolSubject,
} from "./tool-details";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHyQAAAAASUVORK5CYII=";

describe("native tool presentation parsing", () => {
  it("renders only the actual supplied replacements and bounds large edits", () => {
    expect(
      toolDiffs("Edit", { file_path: "a.ts", old_string: "old", new_string: "new" }, undefined)[0],
    ).toMatchObject({ filename: "a.ts", additions: 1, deletions: 1 });
    expect(
      toolDiffs("edit", { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] }, undefined)[0]
        ?.lines,
    ).toEqual([
      { kind: "removed", text: "old" },
      { kind: "added", text: "new" },
    ]);
    expect(toolDiffs("Write", { path: "a.ts", content: "new file" }, undefined)).toEqual([]);
    expect(toolDiffs("Read", { old_string: "old", new_string: "new" }, undefined)).toEqual([]);
    expect(
      toolDiffs("Edit", { oldText: "a".repeat(MAX_DIFF_TEXT), newText: "x" }, undefined),
    ).toEqual([]);
  });

  it("recognizes real apply_patch and Codex fileChange hunks without treating status prose as diff", () => {
    const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch";
    expect(toolDiffs("functions.apply_patch", patch, undefined)[0]).toMatchObject({
      filename: "a.ts",
      additions: 1,
      deletions: 1,
    });
    expect(
      toolDiffs("file_change", [{ path: "b.ts", diff: "@@ -1 +1 @@\n-old\n+new" }], undefined)[0],
    ).toMatchObject({ filename: "b.ts", additions: 1, deletions: 1 });
    expect(parseToolPatch("-something failed\n+retry this")).toEqual([]);
    expect(parseToolPatch("@@ -1 +1 @@\n-context only")[0]?.deletions).toBe(1);
  });

  it("accepts Pi's numbered format only in native edit details.diff", () => {
    const result = {
      content: [{ type: "text", text: "Saved" }],
      details: { diff: "  9 before\n-10 old\n+10 new\n    ..." },
    };
    expect(
      toolDiffs("edit", { path: "a.ts", oldText: "old", newText: "new" }, result)[0]?.lines,
    ).toEqual([
      { kind: "context", number: "9", text: "before" },
      { kind: "removed", number: "10", text: "old" },
      { kind: "added", number: "10", text: "new" },
      { kind: "context", text: "…" },
    ]);
    expect(toolDiffs("Read", { path: "a.ts" }, result)).toEqual([]);
    expect(toolDiffs("edit", {}, { details: { diff: "-1 old\nnot a diff\n+1 new" } })).toEqual([]);
  });

  it("renders only validated inline raster data without remote or file reads", () => {
    const uri = `data:image/png;base64,${png}`;
    expect(inlineRaster(uri)).toBe(uri);
    expect(
      toolImages(
        parseToolValue(
          JSON.stringify({ content: [{ type: "image", mimeType: "image/png", data: png }] }),
        ),
      )[0]?.src,
    ).toBe(uri);
    expect(
      toolImages({
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
        ],
      })[0]?.src,
    ).toBe(uri);
    expect(
      toolImages({
        content: [
          { type: "image", image: "https://example.com/a.png" },
          { type: "image", image: "file:///C:/a.png" },
        ],
      }),
    ).toEqual([]);
    expect(inlineRaster(`data:image/jpeg;base64,${png}`)).toBeNull();
    expect(inlineRaster("data:image/svg+xml;base64,PHN2Zy8+")).toBeNull();
    expect(inlineRaster("data:image/png;base64,not-image")).toBeNull();
  });

  it("retains actual shell errors and does not invent exit zero", () => {
    expect(toolShell("Bash", { command: "npm test" }, "failure: missing file")).toEqual({
      command: "npm test",
      cwd: "",
      output: "failure: missing file",
      exitCode: undefined,
    });
    expect(
      toolShell(
        "functions.exec_command",
        { cmd: "npm test", workdir: "D:/a" },
        { stdout: "out", stderr: "failure", exitCode: 1 },
      ),
    ).toEqual({ command: "npm test", cwd: "D:/a", output: "out\nfailure", exitCode: 1 });
    expect(
      toolShell(
        "shell",
        { command: "npm run build", cwd: "D:/project" },
        { aggregatedOutput: "built", exitCode: 0, durationMs: 25 },
      ),
    ).toEqual({ command: "npm run build", cwd: "D:/project", output: "built", exitCode: 0 });
    expect(
      toolShell(
        "shell",
        { command: "exit 0", cwd: "D:/project" },
        { aggregatedOutput: "", exitCode: 0 },
      ),
    ).toEqual({ command: "exit 0", cwd: "D:/project", output: "", exitCode: 0 });
  });

  it("recognizes local image readers without mistaking ordinary reads or remote URLs for images", () => {
    expect(recordedImagePath("Read", { file_path: "D:\\demo\\screen.PNG" })).toBe(
      "D:\\demo\\screen.PNG",
    );
    expect(recordedImagePath("functions.view_image", '{"path":"screen.png"}')).toBe("screen.png");
    expect(recordedImagePath("Read", { file_path: "README.md" })).toBe("");
    expect(recordedImagePath("read", { filePath: "screen.png" })).toBe("screen.png");
    expect(recordedImagePath("Write", { path: "screen.png" })).toBe("");
    expect(recordedImagePath("Read", { file_path: "https://example.com/screen.png" })).toBe("");
    expect(recordedImagePath("view_image", { path: "file:///screen.png" })).toBe("");
    expect(recordedImagePath("Read", '{"file_path":')).toBe("");
    expect(isImageTool("Read", '{"file_path":"screen.png"}', "Viewed image")).toBe(true);
    expect(isImageTool("Read", '{"file_path":"README.md"}', "Contains screenshot.png")).toBe(false);
    const result = {
      tool_use_result: {
        content: [{ type: "image", source: { media_type: "image/png", data: png } }],
      },
    };
    expect(toolImages(result)[0]?.src).toBe(`data:image/png;base64,${png}`);
    expect(isImageTool("screenshot", "{}", result)).toBe(true);
  });

  it("keeps base64 image payloads out of visible result and shell previews", () => {
    const image = { type: "image", mimeType: "image/png", data: png };
    expect(toolResultBody({ content: [image] })).toBe("");
    expect(toolResultBody({ content: [{ type: "text", text: "Created screenshot" }, image] })).toBe(
      "Created screenshot",
    );
    expect(toolShell("bash", { command: "screenshot" }, { content: [image] })?.output).toBe("");
    expect(
      toolShell(
        "bash",
        { command: "screenshot" },
        { content: [{ type: "text", text: "Created screenshot" }, image] },
      )?.output,
    ).toBe("Created screenshot");
    expect(toolResultBody("native failure")).toBe("native failure");
  });

  it("recognizes real Claude and Codex subagent metadata without fabricating navigation", () => {
    expect(
      toolSubagent(
        "Agent",
        { prompt: "review", subagent_type: "Explore", model: "sonnet" },
        "done",
      ),
    ).toMatchObject({ prompt: "review", type: "Explore", model: "sonnet" });
    expect(toolSubagent("Task", { description: "review" }, "done")?.prompt).toBe("review");
    expect(
      toolSubagent(
        "spawnAgent",
        { type: "collabAgentToolCall", prompt: "review" },
        { agentsStates: { native: { status: "completed", message: "done" } } },
      )?.agents,
    ).toEqual([{ id: "native", status: "completed", message: "done" }]);
    expect(toolSubagent("plugin_Agent", { prompt: "review" }, "done")).toBeNull();
    expect(
      toolSubagent("Agent", { prompt: "review", subagent_type: "main-session" }, "done"),
    ).toBeNull();
  });

  it("reads the native task envelope without synthesizing a running state or parsing prose", () => {
    expect(
      toolNativeTask({
        content: [{ type: "text", text: "Original output" }],
        native_task: {
          task_id: "task-a",
          run_id: "run-1",
          description: "Inspect files",
          summary: "Checking tests",
          last_tool_name: "Read",
        },
      }),
    ).toEqual({
      id: "task-a",
      description: "Inspect files",
      summary: "Checking tests",
      lastTool: "Read",
      status: "",
    });
    expect(toolNativeTask({ native_task: { task_id: "task-a", status: "stopped" } })?.status).toBe(
      "stopped",
    );
    expect(toolNativeTask({ native_task: { task_id: "task-a", status: "unknown" } })?.status).toBe(
      "",
    );
    expect(toolNativeTask({ native_task: { summary: "No registered task id" } })).toBeNull();
    expect(toolNativeTask("Task task-a completed")).toBeNull();
    expect(toolNativeTask({ content: [{ native_task: { task_id: "nested" } }] })).toBeNull();
    expect(
      toolNativeTask({
        native_task: { task_id: "task-bash", task_type: "local_bash" },
      }),
    ).toMatchObject({ taskType: "local_bash" });
    expect(
      toolNativeTask({
        native_task: {
          task_id: "task-main",
          task_type: "local_agent",
          subagent_type: "main-session",
        },
      }),
    ).toMatchObject({ taskType: "local_agent", subagentType: "main-session" });
  });

  it.each([
    {
      native_task: { task_id: "task-a", status: "stopped" },
      content: [{ type: "text", text: "Last reported task output" }],
    },
    { native_task: { status: "stopped" } },
  ])("reads an explicit native stopped task from objects and JSON", (result) => {
    expect(toolNativeStopped(result)).toBe("stopped");
    expect(toolNativeStopped(JSON.stringify(result))).toBe("stopped");
  });

  it("reads only an explicit interrupted Codex collaboration tool", () => {
    const result = {
      type: "collabAgentToolCall",
      id: "native-collaboration",
      tool: "wait",
      status: "interrupted",
      agentsStates: { child: { status: "running" } },
    };
    expect(toolNativeStopped(result)).toBe("interrupted");
    expect(toolNativeStopped(JSON.stringify(result))).toBe("interrupted");
  });

  it.each([
    undefined,
    null,
    1,
    "Tool stopped after an error",
    '{"native_task":',
    { error: "interrupted", description: "Task stopped" },
    { status: "interrupted" },
    { type: "commandExecution", status: "interrupted" },
    { type: "collabAgentToolCall", status: "failed", error: "interrupted" },
    { type: "collabAgentToolCall", status: "unknown" },
    { type: "collabAgentToolCall", status: "stopped" },
    { type: "collabAgentToolCall", agentsStates: { child: { status: "interrupted" } } },
    { native_task: { status: "unknown", description: "stopped" } },
    { native_task: { status: "failed" }, error: "stopped" },
    { native_task: { status: "interrupted" } },
    { native_task: [{ status: "stopped" }] },
    { native_task: JSON.stringify({ status: "stopped" }) },
    { content: [{ type: "text", text: "Task stopped" }] },
    { content: [{ native_task: { status: "stopped" } }] },
    { output: { type: "collabAgentToolCall", status: "interrupted" } },
    { details: { native_task: { status: "stopped" } } },
    { tool_use_result: { native_task: { status: "stopped" } } },
    [{ native_task: { status: "stopped" } }],
  ])("does not infer native stops from unrelated result %j", (result) => {
    expect(toolNativeStopped(result)).toBeUndefined();
    if (result !== undefined) expect(toolNativeStopped(JSON.stringify(result))).toBeUndefined();
  });

  it("retains each real plan status even when completed steps are not contiguous", () => {
    const plan = [
      { step: "Inspect", status: "inProgress" },
      { step: "Verify", status: "completed" },
      { step: "Document", status: "pending" },
    ];
    expect(
      toolPlan("update_plan", { plan, explanation: "Parallel verification finished" }, undefined),
    ).toEqual({
      explanation: "Parallel verification finished",
      steps: [
        { text: "Inspect", status: "in_progress" },
        { text: "Verify", status: "completed" },
        { text: "Document", status: "pending" },
      ],
    });
    expect(
      toolPlan(
        "functions.update_plan",
        { plan: [{ step: "Unknown", status: "unknown" }] },
        undefined,
      ),
    ).toBeNull();
    expect(toolPlan("plugin_plan", { plan }, undefined)).toBeNull();
    expect(
      toolPlan("update_plan", { plan: Array.from({ length: 129 }, () => plan[0]) }, undefined),
    ).toBeNull();
  });

  it("prefers TodoWrite's true result list and supports clearing todos", () => {
    const input = {
      todos: [{ content: "Requested", status: "pending", activeForm: "Requesting" }],
    };
    const output = {
      content: [{ type: "text", text: "Updated" }],
      tool_use_result: {
        oldTodos: input.todos,
        newTodos: [{ content: "Actual", status: "completed", activeForm: "Completing" }],
      },
    };
    expect(toolPlan("TodoWrite", input, output)).toEqual({
      explanation: "",
      steps: [{ text: "Actual", status: "completed" }],
    });
    expect(toolPlan("TodoWrite", input, { tool_use_result: { newTodos: [] } })?.steps).toEqual([]);
    expect(
      toolPlan(
        "TodoWrite",
        { todos: [{ content: "Wrong enum", status: "inProgress" }] },
        undefined,
      ),
    ).toBeNull();
  });

  it("renders native Codex queries and opaque results only when explicit safe references exist", () => {
    const native = {
      type: "webSearch",
      query: "official documentation",
      action: { type: "search", queries: ["official documentation", "release notes"] },
      results: [
        { title: "Docs", url: "https://example.com/docs", snippet: "The official reference" },
        { title: "duplicate", url: "https://example.com/docs" },
        { title: "not a link", url: "javascript:alert(1)" },
        { title: "local file", url: "file:///private/key" },
        { title: "credentials", url: "https://user:pass@example.com/" },
        { unexpected: "future schema remains available in raw" },
      ],
    };
    expect(toolSearch("webSearch", native, native)).toEqual({
      action: "search",
      queries: ["official documentation", "release notes"],
      page: "",
      pattern: "",
      sources: [
        {
          title: "Docs",
          url: "https://example.com/docs",
          domain: "example.com",
          snippet: "The official reference",
        },
      ],
    });
    expect(
      toolSearch(
        "webSearch",
        {
          type: "webSearch",
          query: "",
          action: { type: "openPage", url: "https://example.com/docs" },
        },
        undefined,
      ),
    ).toMatchObject({ action: "openPage", page: "https://example.com/docs", sources: [] });
    expect(
      toolSearch(
        "webSearch",
        {
          type: "webSearch",
          query: "",
          action: { type: "findInPage", url: "https://example.com/docs", pattern: "permissions" },
        },
        undefined,
      ),
    ).toMatchObject({ action: "findInPage", pattern: "permissions" });
    expect(
      toolSearch(
        "webSearch",
        {
          type: "webSearch",
          query: "",
          action: {
            type: "futureAction",
            url: "https://example.com/unknown",
            query: "not a documented query",
            pattern: "not a documented pattern",
          },
        },
        undefined,
      ),
    ).toBeNull();
    expect(
      toolSearch(
        "webSearch",
        { type: "webSearch", query: "", action: { type: "openPage", url: "javascript:alert(1)" } },
        undefined,
      ),
    ).toBeNull();
    expect(
      toolSearch(
        "WebSearch",
        {},
        { results: [{ title: "embedded controls", url: "https://exam\nple.com/" }] },
      ),
    ).toBeNull();
  });

  it("reads Claude's structured WebSearch hits without extracting invented links from commentary", () => {
    const output = {
      content: [{ type: "text", text: "See https://not-a-search-hit.example" }],
      tool_use_result: {
        query: "real query",
        results: [
          "Commentary https://not-a-search-hit.example",
          {
            tool_use_id: "search",
            content: [{ title: "Actual hit", url: "https://example.com/actual" }],
          },
        ],
        durationSeconds: 1,
      },
    };
    expect(toolSearch("WebSearch", { query: "initial query" }, output)).toMatchObject({
      queries: ["real query"],
      sources: [{ title: "Actual hit", url: "https://example.com/actual" }],
    });
    expect(toolSearch("custom_search", { query: "x" }, output)).toBeNull();
    expect(toolSearch("WebSearch", {}, "https://just-prose.example")).toBeNull();
  });
});

describe("backend-neutral tool subjects", () => {
  it("prefers real command, path and query content over internal tool names", () => {
    expect(toolSubject("Bash", JSON.stringify({ command: "npm test" }), "")).toMatchObject({
      kind: "terminal",
      title: "npm test",
    });
    expect(
      toolSubject("functions.exec_command", JSON.stringify({ command: "git status" }), ""),
    ).toMatchObject({ kind: "terminal", title: "git status" });
    expect(
      toolSubject("Read", JSON.stringify({ file_path: "src/parser.ts" }), "source"),
    ).toMatchObject({ kind: "read", title: "src/parser.ts" });
    expect(
      toolSubject("Write", JSON.stringify({ file_path: "src/new.ts", content: "x" }), "Created"),
    ).toMatchObject({ kind: "write", title: "src/new.ts" });
    expect(toolSubject("Grep", JSON.stringify({ pattern: "parse" }), "matches")).toMatchObject({
      kind: "search",
      title: "parse",
    });
    expect(toolSubject("WebSearch", JSON.stringify({ query: "claude code" }), "")).toMatchObject({
      kind: "web",
      title: "claude code",
    });
    expect(
      toolSubject("functions.webfetch", JSON.stringify({ url: "https://example.com" }), ""),
    ).toMatchObject({ kind: "fetch", title: "https://example.com" });
  });

  it("adapts structured plans, diffs and MCP tools without backend-specific labels", () => {
    expect(
      toolSubject(
        "TodoWrite",
        JSON.stringify({
          todos: [
            { content: "Inspect", status: "completed" },
            { content: "Verify", status: "in_progress" },
          ],
        }),
        "",
      ),
    ).toMatchObject({ kind: "plan", detail: "1/2" });
    expect(
      toolSubject(
        "Edit",
        JSON.stringify({
          file_path: "src/parser.ts",
          old_string: "const token = 1;",
          new_string: "const token = 2;",
        }),
        "",
      ),
    ).toMatchObject({ kind: "edit", title: "src/parser.ts", additions: 1, deletions: 1 });
    expect(toolSubject("mcp__context7__resolve-library-id", "{}", "")).toMatchObject({
      kind: "mcp",
      title: "resolve library id",
      detail: "context7",
    });
  });

  it("treats native command exit codes as row metadata, including explicit failures", () => {
    expect(
      toolSubject("shell", JSON.stringify({ command: "false" }), JSON.stringify({ exitCode: 7 })),
    ).toMatchObject({ kind: "terminal", title: "false", exitCode: 7 });
    expect(
      toolSubject("shell", JSON.stringify({ command: "true" }), JSON.stringify({ exitCode: 0 })),
    ).toMatchObject({ kind: "terminal", exitCode: 0 });
  });
});
