import { expect, test } from "nsh/test";
import type { Message } from "../src/workbench";
import { createProjectAndSession, openApp } from "./workbench";

function msg(id: string, sequence: number, role: string, text: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    sequence,
    role,
    text,
    createdAt: sequence * 1000,
    turnId: "turn-1",
    turnStartedAt: 1_000,
    turnFinishedAt: 16_000,
    backend: "pi",
    turnStatus: "completed",
    toolName: "",
    toolStatus: "",
    toolInput: "",
    toolInputBytes: 0,
    contentVersion: 0,
    textBytes: new TextEncoder().encode(text).length,
    textTruncated: false,
    ...overrides,
  };
}

test("FinalProcess renders clean duration trigger without a left vertical border and groups consecutive tools", async () => {
  const editInput = JSON.stringify({ path: "src/app.ts", old_string: "const a = 1;", new_string: "const a = 2;\nconst b = 3;" });
  const readInput = JSON.stringify({ path: "README.md" });
  const { app, model, changed } = await openApp();

  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("u1", 1, "user", "帮我重构一下样式"),
    msg("r1", 2, "reasoning", "先阅读文档并修改代码。"),
    msg("t1", 3, "tool", "README content", { toolName: "read_file", toolStatus: "completed", toolInput: readInput, toolInputBytes: readInput.length }),
    msg("t2", 4, "tool", "ok", { toolName: "edit_file", toolStatus: "completed", toolInput: editInput, toolInputBytes: editInput.length }),
    msg("a1", 5, "assistant", "样式已按旧版复刻完成。"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-turn-1");

  // Duration summary is collapsed by default, hugs content (not full width), with no left vertical bar and no box fill.
  expect(app.texts()).toContain("用时15秒");
  expect(app.accessibility("id:process-turn-1")?.expanded).toBe(false);
  expect(app.shows("id:process-content-turn-1")).toBe(false);
  const triggerLayout = app.layout("id:process-turn-1");
  expect(triggerLayout).not.toBeNull();
  expect(triggerLayout!.width).toBeLessThan(180);

  // User message bubble and assistant response stay cleanly separated without overlap.
  const userLayout = app.layout("id:message-u1");
  const assistantLayout = app.layout("id:message-a1");
  expect(userLayout).not.toBeNull();
  expect(assistantLayout).not.toBeNull();
  expect(assistantLayout!.y).toBeGreaterThan(userLayout!.y + 24);

  // Expanding FinalProcess reveals reasoning and the grouped "2 次工具调用" WITHOUT a left vertical border on FinalProcess itself.
  await app.press("id:process-turn-1");
  await app.waitFor("id:process-content-turn-1");
  expect(app.accessibility("id:process-turn-1")?.expanded).toBe(true);
  const processStyle = app.viewStyle("id:process-content-turn-1");
  expect(processStyle?.borderWidths?.[3] ?? 0).toBe(0);
  expect(app.viewStyle("id:process-turn-1")?.backgroundColor ?? null).toBeNull();

  expect(app.texts()).toContain("思考过程");
  expect(app.texts()).toContain("2 次工具调用");

  // Expanding inner ReasoningStep DOES have the 1px left guide line aligned beneath the icon.
  await app.press("id:trace-step-r1");
  await app.waitFor("id:trace-content-r1");
  const reasoningStyle = app.viewStyle("id:trace-content-r1");
  expect(reasoningStyle?.borderWidths?.[3]).toBe(1);
  expect(app.texts()).toContain("先阅读文档并修改代码。");

  // Expanding the consecutive ToolGroup reveals both individual tools, including edit +/- counts.
  await app.press("id:tool-group-t1");
  await app.waitFor("id:trace-step-t2");
  expect(app.texts()).toContain("README.md");
  expect(app.texts()).toContain("src/app.ts");
  expect(app.texts()).toContain("+2");
  expect(app.texts()).toContain("−1");

  // Expanding the edit tool shows the diff block.
  await app.press("id:trace-step-t2");
  await app.waitFor("id:tool-diff-t2-0");
});

test("failed turns keep process steps directly visible and render clean destructive error banners", async () => {
  const cmdInput = JSON.stringify({ command: "cargo check" });
  const { app, model, changed } = await openApp();

  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("u1", 1, "user", "检查编译", { turnStatus: "failed" }),
    msg("t1", 2, "tool", JSON.stringify({ stdout: "", stderr: "compile error", exit_code: 1 }), {
      turnStatus: "failed",
      toolName: "shell",
      toolStatus: "error",
      toolInput: cmdInput,
      toolInputBytes: cmdInput.length,
    }),
    msg("e1", 3, "error", "编译失败，请先修复语法错误。", { turnStatus: "failed" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:message-e1");

  // Failed turns do not fold tools behind FinalProcess.
  expect(app.shows("id:process-turn-1")).toBe(false);
  expect(app.shows("id:trace-step-t1")).toBe(true);
  expect(app.texts()).toContain("退出码: 1");
  expect(app.texts()).toContain("编译失败，请先修复语法错误。");
  // No redundant "处理未完成" header on error banners.
  expect(app.texts()).not.toContain("处理未完成");
});

test("left and right animated sidebars toggle cleanly, resize conversation width, and stay aligned", async () => {
  const { app } = await openApp();
  await createProjectAndSession(app);

  const initialList = app.layout("id:message-list");
  expect(initialList).not.toBeNull();
  expect(app.shows("id:navigation-sidebar")).toBe(true);
  expect(app.shows("id:inspector-panel")).toBe(true);

  // Collapse left sidebar: main message list grows wider immediately and toggle-sidebar appears.
  await app.press("id:navigation-collapse");
  await app.waitFor("id:toggle-sidebar");
  const afterLeftCollapse = app.layout("id:message-list");
  expect(afterLeftCollapse!.width).toBeGreaterThan(initialList!.width + 100);

  // Collapse right inspector: main message list expands to full width and header toggle-inspector appears cleanly.
  await app.press("id:toggle-inspector");
  await app.waitUntil(() => !app.shows("id:inspector-header"));
  const afterBothCollapse = app.layout("id:message-list");
  expect(afterBothCollapse!.width).toBeGreaterThan(afterLeftCollapse!.width + 200);

  // Reopen both panels: message list returns to its original width.
  await app.press("id:toggle-sidebar");
  await app.waitFor("id:navigation-collapse");
  await app.press("id:toggle-inspector");
  await app.waitFor("id:inspector-header");
  const restoredList = app.layout("id:message-list");
  expect(Math.abs(restoredList!.width - initialList!.width) <= 2).toBe(true);
});
