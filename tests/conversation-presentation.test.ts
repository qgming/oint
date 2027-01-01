import { expect, open, test } from "nsh/test";
import type { Message } from "../src/workbench";
import { createProjectAndSession, fakeWorkbench, openApp } from "./workbench";
import { truncateModelLabel } from "../src/conversation/model-picker/use-model-picker";
import { longToolContents, longToolIds, longToolMarkers, type LongToolSample } from "./fixtures/long-tool-data";

async function openLongTool(sample: LongToolSample, failNative = false) {
  const workbench = fakeWorkbench();
  const reads: { id: string; offset: number; input: boolean }[] = [];
  let nativeFailures = failNative ? 1 : 0;
  const read = (id: string, offset: number, input: boolean) => {
    reads.push({ id, offset, input });
    const content = longToolContents[sample];
    const bytes = new TextEncoder().encode(input ? content.input : content.text);
    return new TextDecoder().decode(bytes.slice(offset, offset + 64 * 1024), { stream: true });
  };
  const readNative = (_owner: string, _backend: string, _agent: string, id: string, offset: number, input: boolean) => {
    if (nativeFailures > 0) {
      nativeFailures--;
      reads.push({ id, offset, input });
      throw new Error("Native output read failed once.");
    }
    return read(id, offset, input);
  };
  const readBody = (id: string, offset: number, input: boolean) => {
    if (!id.startsWith("nsh-native:")) return read(id, offset, input);
    const parts = JSON.parse(decodeURIComponent(id.slice("nsh-native:".length))) as string[];
    return readNative("", "", "", parts[3]!, offset, input);
  };
  const app = await open("./fixtures/long-tool.tsx", {
    width: 1000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: {
      ...workbench.modules,
      "oint-workbench": {
        ...workbench.modules["oint-workbench"],
        "Workbench.messageText": (id: string, offset: number) => readBody(id, offset, false),
        "Workbench.toolInput": (id: string, offset: number) => readBody(id, offset, true),
        "Workbench.nativeTranscriptText": readNative,
      },
    },
  });
  await app.waitFor("id:long-tool-select-shell");
  if (sample !== "shell") await app.press("id:long-tool-select-" + sample);
  return { app, reads };
}

test("completed structured shell output above 256KiB remains expandable beyond its preview", async () => {
  const { app, reads } = await openLongTool("shell");
  const button = "id:tool-output-more-" + longToolIds.shell;
  await app.waitFor(button);
  expect(reads).toHaveLength(0);
  expect(app.texts().some((text) => text.includes(longToolMarkers.shell))).toBe(false);
  for (let chunk = 0; chunk < 5; chunk++) {
    await app.press(button);
    await app.waitUntil(() => reads.length === chunk + 1);
    await app.waitUntil(() => !app.shows(button) || app.enabled(button));
  }
  await app.waitUntil(() => app.texts().some((text) => text.includes(longToolMarkers.shell)));
  expect(app.shows(button)).toBe(false);
  expect(reads.every((request) => request.id === longToolIds.shell && !request.input)).toBe(true);
  expect(reads.map((request) => request.offset)).toEqual([16_384, 81_920, 147_456, 212_992, 278_528]);
});

test("structured plan input above 256KiB remains expandable while a plan preview is visible", async () => {
  const { app, reads } = await openLongTool("plan");
  const button = "id:tool-input-more-" + longToolIds.plan;
  const toggle = "id:tool-plan-toggle-" + longToolIds.plan;
  await app.waitFor("id:tool-plan-long-plan");
  await app.press(toggle);
  expect(app.accessibility(toggle)?.expanded).toBe(true);
  await app.waitFor(button);
  expect(reads).toHaveLength(0);
  expect(app.texts().some((text) => text.includes(longToolMarkers.plan))).toBe(false);
  for (let chunk = 0; chunk < 5; chunk++) {
    await app.press(button);
    await app.waitUntil(() => reads.length === chunk + 1);
    await app.waitUntil(() => !app.shows(button) || app.enabled(button));
  }
  await app.waitUntil(() => app.texts().some((text) => text.includes(longToolMarkers.plan)));
  expect(app.shows(button)).toBe(false);
  expect(reads.every((request) => request.id === longToolIds.plan && request.input)).toBe(true);
});

test("native structured shell output can retry a failed automatic read and load the complete UTF8 body", async () => {
  const { app, reads } = await openLongTool("native", true);
  const button = "id:tool-output-more-" + longToolIds.native;
  await app.waitFor("text:Native output read failed once.");
  expect(app.texts()).toContain("重试读取输出");
  expect(reads).toHaveLength(1);
  await app.press(button);
  await app.waitUntil(() => app.texts().some((text) => text.includes(longToolMarkers.native)));
  expect(app.shows(button)).toBe(false);
  expect(app.texts()).not.toContain("Native output read failed once.");
  expect(reads.length).toBeGreaterThan(2);
  expect(reads.every((request) => request.id === "native-long-shell" && !request.input)).toBe(true);
  expect(reads[0]!.offset).toBe(reads[1]!.offset);
});

async function openTraceRow(sample: "collaboration" | "classification" | "process" | "recycled" | "output-limit" | "retry") {
  const workbench = fakeWorkbench();
  const reads: number[] = [];
  let failures = 1;
  const readNative = (offset: number, input: boolean) => {
    reads.push(offset);
    if (failures > 0) { failures--; throw new Error("Trace detail read failed once."); }
    const bytes = new TextEncoder().encode(input ? longToolContents.native.input : longToolContents.native.text);
    return new TextDecoder().decode(bytes.slice(offset, offset + 64 * 1024), { stream: true });
  };
  const baseBridge = workbench.modules["oint-workbench"];
  const app = await open("./fixtures/trace-row.tsx", {
    width: 1000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: {
      ...workbench.modules,
      "oint-workbench": {
        ...baseBridge,
        "Workbench.messageText": (id: string, offset: number) => id.startsWith("nsh-native:") ? readNative(offset, false) : baseBridge["Workbench.messageText"](id, offset),
        "Workbench.toolInput": (id: string, offset: number) => id.startsWith("nsh-native:") ? readNative(offset, true) : baseBridge["Workbench.toolInput"](id, offset),
        "Workbench.nativeTranscriptText": (_owner: string, _backend: string, _agent: string, _id: string, offset: number, input: boolean) => readNative(offset, input),
      },
    },
  });
  await app.waitFor("id:trace-select-collaboration");
  if (sample !== "collaboration") await app.press("id:trace-select-" + sample);
  return { app, reads };
}

test("collaboration trace updates status and agent metadata without losing explicit expansion", async () => {
  const { app } = await openTraceRow("collaboration");
  const step = "id:trace-step-reactive-delegation";
  await app.waitFor(step);
  expect(app.accessibility(step)?.label).toBe("派遣@pending reviewer");
  expect(app.accessibility(step)?.description).toBe("执行中…");
  expect(app.accessibility(step)?.expanded).toBe(false);
  await app.press(step);
  expect(app.accessibility(step)?.expanded).toBe(true);
  await app.press("id:trace-advance");
  await app.waitUntil(() => app.accessibility(step)?.description === "已完成");
  expect(app.accessibility(step)?.label).toBe("派遣@verified reviewer");
  expect(app.accessibility(step)?.expanded).toBe(true);
  expect(app.shows("label:查看执行: verified reviewer")).toBe(true);
});

test("automatic retry attempts stay visible outside tool groups and follow real waiting, running, and recovered events", async () => {
  const { app } = await openTraceRow("retry");
  const previous = "id:trace-step-retry-attempt-1";
  const current = "id:trace-step-retry-attempt-2";
  await app.waitFor(previous);
  await app.waitFor(current);
  expect(app.accessibility(previous)?.label).toBe("本次重试未完成 · 第 1/5 次");
  expect(app.accessibility(current)?.label).toBe("等待自动重试 · 第 2/5 次 · 重试间隔 2 秒");
  expect(app.accessibility(current)?.description).toBe("等待自动重试");
  expect(app.accessibility(current)?.expanded).toBe(true);
  expect(app.texts()).toContain("Temporary error: upstream permission denied; retry remains scheduled.");
  expect(app.shows("id:tool-group-before-retry-tool")).toBe(false);
  expect(app.shows("id:tool-group-retry-attempt-1")).toBe(false);

  await app.press("id:trace-advance");
  await app.waitUntil(() => app.accessibility(current)?.description === "正在自动重试");
  expect(app.accessibility(current)?.label).toBe("正在自动重试 · 第 2/5 次");
  expect(app.texts()).toContain("Resuming existing Agent session.");
  await app.press("id:trace-advance");
  await app.waitUntil(() => app.accessibility(current)?.description === "Agent 会话已恢复");
  expect(app.accessibility(current)?.label).toBe("Agent 会话已恢复 · 第 2/5 次");
  expect(app.accessibility(current)?.expanded).toBe(false);
  await app.press(current);
  await app.waitFor("text:Agent connection restored.");
  expect(app.accessibility(previous)?.label).toBe("本次重试未完成 · 第 1/5 次");
});

test("max_output_tokens ignores successful dispatch quotes and appears when an expanded dispatch fails", async () => {
  const { app } = await openTraceRow("output-limit");
  const succeeded = "id:trace-step-successful-dispatch";
  const limited = "id:trace-step-limited-dispatch";
  await app.press(succeeded);
  await app.waitFor("text:Reviewed the reported failure.");
  expect(app.accessibility(succeeded)?.description).toBe("已完成");
  expect(app.shows("id:output-limit-hint")).toBe(false);

  await app.press(limited);
  await app.waitFor("text:Inspect reactive trace details.");
  expect(app.accessibility(limited)?.expanded).toBe(true);
  await app.press("id:trace-advance");
  await app.waitFor("id:output-limit-hint");
  expect(app.accessibility(limited)?.expanded).toBe(true);
  expect(app.accessibility(limited)?.description).toBe("处理未完成");
  expect(app.texts()).toContain("Partial verification retained.");
});

test("max_output_tokens uses the receipt's task result instead of the delivery status or another task's result", async () => {
  const { app } = await openTraceRow("output-limit");
  await app.press("id:trace-step-collaboration-completed-receipt");
  await app.waitUntil(() => app.texts().some((text) => text.includes("completed receipt result.")));
  expect(app.shows("id:output-limit-hint")).toBe(false);

  await app.press("id:trace-step-collaboration-failed-receipt");
  await app.waitFor("id:output-limit-hint");
  expect(app.texts().some((text) => text.includes("failed receipt result."))).toBe(true);
});

test("tool trace changes presentation when collaboration metadata arrives for the same message", async () => {
  const { app } = await openTraceRow("classification");
  const step = "id:trace-step-classified-tool";
  await app.waitFor(step);
  expect(app.accessibility(step)?.label).toBe("lookup_metadata");
  await app.press("id:trace-advance");
  await app.waitUntil(() => app.accessibility(step)?.label === "派遣@pending reviewer");
  expect(app.accessibility(step)?.description).toBe("执行中…");
  expect(app.accessibility(step)?.expanded).toBe(false);
});

test("new assistant output preserves a failed native tool read until the user retries", async () => {
  const { app, reads } = await openTraceRow("process");
  const step = "id:trace-step-" + longToolIds.native;
  await app.waitFor(step);
  expect(app.accessibility(step)?.expanded).toBe(false);
  await app.press(step);
  await app.waitFor("text:Trace detail read failed once.");
  expect(reads).toHaveLength(1);
  await app.press("id:trace-advance");
  await app.waitFor("text:Another streamed block.");
  expect(app.texts()).toContain("Trace detail read failed once.");
  expect(reads).toHaveLength(1);
  expect(app.accessibility("id:trace-step-" + longToolIds.native)?.expanded).toBe(true);
  await app.press("id:tool-output-more-" + longToolIds.native);
  await app.waitUntil(() => app.texts().some((text) => text.includes(longToolMarkers.native)));
  expect(app.texts()).not.toContain("Trace detail read failed once.");
});

test("a recycled response uses its own process expansion and restores the previous turn", async () => {
  const { app } = await openTraceRow("recycled");
  await app.waitFor("id:process-recycled-first");
  await app.press("id:process-recycled-first");
  await app.waitFor("id:process-content-recycled-first");
  expect(app.accessibility("id:process-recycled-first")?.expanded).toBe(true);
  await app.press("id:trace-advance");
  await app.waitFor("id:process-recycled-second");
  expect(app.accessibility("id:process-recycled-second")?.expanded).toBe(false);
  expect(app.shows("id:process-content-recycled-second")).toBe(false);
  await app.press("id:trace-advance");
  await app.waitFor("id:process-recycled-first");
  expect(app.accessibility("id:process-recycled-first")?.expanded).toBe(true);
});

async function openNativeTraceRow() {
  const workbench = fakeWorkbench();
  type NativePage = { items: { id: string; sequence: number; source: string; role: string; createdAt: number; text: string; textBytes: number; textTruncated: boolean }[]; nextBefore: null };
  const reads: { agent: string; resolve(page: NativePage): void; reject(reason: Error): void }[] = [];
  const app = await open("./fixtures/trace-row.tsx", {
    width: 1_000, height: 720, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: {
      ...workbench.modules,
      "oint-workbench": {
        ...workbench.modules["oint-workbench"],
        "Workbench.nativeTranscriptPage": (_owner: string, _backend: string, agent: string) => new Promise<NativePage>((resolve, reject) => reads.push({ agent, resolve, reject })),
      },
    },
  });
  const selection = app.press("id:trace-select-native");
  await app.waitFor("id:trace-step-native-tool-event");
  await selection;
  const opening = app.press("id:trace-step-native-tool-event");
  await app.waitUntil(() => reads.length === 1);
  const page = (text: string): NativePage => ({ items: text ? [{ id: "native-task", sequence: 1, source: "native-tool-event", role: "user", createdAt: 1_000, text, textBytes: new TextEncoder().encode(text).length, textTruncated: false }] : [], nextBefore: null });
  return { app, reads, page, opening };
}

test("native subagent trace keeps an in-flight read through running heartbeats", async () => {
  const { app, reads, page, opening } = await openNativeTraceRow();
  const task = "Successful native task stays visible.";
  const advance = app.press("id:trace-advance");
  await app.wait(80);
  expect(reads).toHaveLength(1);
  expect(app.texts()).toContain("正在读取任务提示词…");
  reads[0]!.resolve(page(task));
  await Promise.all([opening, advance]);
  await app.waitFor("text:" + task);
  expect(app.texts()).toContain(task);
  expect(app.texts()).not.toContain("正在读取任务提示词…");
});

test("native subagent trace caches an empty read across heartbeats until an explicit reopen", async () => {
  const { app, reads, page, opening } = await openNativeTraceRow();
  reads[0]!.resolve(page(""));
  await opening;
  await app.waitFor("text:原生记录中暂无任务提示词。");
  await app.press("id:trace-advance");
  await app.wait(80);
  expect(reads).toHaveLength(1);
  expect(app.texts()).not.toContain("正在读取任务提示词…");
  expect(app.texts()).toContain("原生记录中暂无任务提示词。");
  await app.press("id:trace-step-native-tool-event");
  const reopened = app.press("id:trace-step-native-tool-event");
  await app.waitUntil(() => reads.length === 2);
  const task = "Reopened native task.";
  reads[1]!.resolve(page(task));
  await reopened;
  await app.waitFor("text:" + task);
});

test("native subagent trace clears the old body on identity changes and ignores stale requests", async () => {
  const { app, reads, page, opening } = await openNativeTraceRow();
  const switched = app.press("id:trace-native-switch");
  await app.waitUntil(() => reads.length === 2);
  expect(reads[1]!.agent).toBe("second-native-reviewer");
  expect(app.texts()).toContain("正在读取任务提示词…");
  reads[0]!.resolve(page("Stale native task must not return."));
  await app.wait(20);
  expect(app.texts()).not.toContain("Stale native task must not return.");
  reads[1]!.resolve(page("New native task."));
  await Promise.all([opening, switched]);
  await app.waitFor("text:New native task.");
  expect(app.texts()).not.toContain("Stale native task must not return.");
});

test("native subagent trace prefers inline task and result records over the cached transcript", async () => {
  const { app, reads, page, opening } = await openNativeTraceRow();
  reads[0]!.resolve(page("Cached native task."));
  await opening;
  await app.waitFor("text:Cached native task.");
  await app.press("id:trace-native-inline");
  await app.waitFor("text:Inline event task takes priority.");
  expect(app.texts()).not.toContain("Cached native task.");
  expect(reads).toHaveLength(1);
  await app.press("id:trace-native-inline-result");
  await app.waitFor("text:Inline event result takes priority.");
  expect(reads).toHaveLength(1);
});

test("native subagent trace preserves a failed read across heartbeats until explicit retry", async () => {
  const { app, reads, page, opening } = await openNativeTraceRow();
  reads[0]!.reject(new Error("Initial native read failed."));
  await opening;
  await app.waitFor("text:Initial native read failed.");
  await app.press("id:trace-advance");
  await app.wait(80);
  expect(reads).toHaveLength(1);
  expect(app.texts()).toContain("Initial native read failed.");
  const retry = app.press("text:重试读取子智能体消息");
  await app.waitUntil(() => reads.length === 2);
  const task = "Retried native task.";
  reads[1]!.resolve(page(task));
  await retry;
  await app.waitFor("text:" + task);
  expect(app.texts()).not.toContain("Initial native read failed.");
});

test("native subagent trace replaces a failed read when inline task content arrives", async () => {
  const { app, reads, opening } = await openNativeTraceRow();
  reads[0]!.reject(new Error("Initial native read failed."));
  await opening;
  await app.waitFor("text:Initial native read failed.");
  await app.press("id:trace-native-inline");
  await app.waitFor("text:Inline event task takes priority.");
  expect(app.texts()).not.toContain("Initial native read failed.");
  expect(reads).toHaveLength(1);
});


test("model labels truncate after twenty Unicode code points", () => {
  expect(truncateModelLabel("Claude Opus 4.6 Thinking")).toBe("Claude Opus 4.6 Thin…");
  expect(truncateModelLabel("模型🙂".repeat(8))).toBe("模型🙂".repeat(6) + "模型…");
});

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

test("streaming reasoning stays visible until the answer starts", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "请分析并回答。");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");

  const turnId = model.turns.get("session-2")!.activeTurnId!;
  const startedAt = Date.now();
  const messages = model.messages.get("session-2")!;
  messages[messages.length - 1] = { ...messages[messages.length - 1]!, turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" };
  messages.push(msg("stream-reasoning", 2, "reasoning", "正在分析问题。", { turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" }));
  changed("content", "session-2");
  await app.waitFor("id:trace-content-stream-reasoning");
  expect(app.accessibility("id:trace-step-stream-reasoning")?.expanded).toBe(true);

  messages.push(msg("stream-progress", 3, "assistant", "检查完成，正在整理结果。", { turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" }));
  changed("content", "session-2");
  await app.waitFor("text:检查完成，正在整理结果。");
  expect(app.accessibility("id:trace-step-stream-reasoning")?.expanded).toBe(false);

  messages.push(msg("stream-answer", 4, "assistant", "任务已完成。", { turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" }));
  changed("content", "session-2");
  await app.waitFor("text:任务已完成。");
  expect(app.texts()).toContain("检查完成，正在整理结果。");
  expect(app.accessibility("id:trace-step-stream-reasoning")?.expanded).toBe(false);
  expect(app.shows("id:trace-content-stream-reasoning")).toBe(false);

  model.messages.set("session-2", messages.map((message) => ({ ...message, turnFinishedAt: startedAt + 2_000, turnStatus: "completed" })));
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "completed" });
  model.overview.sessions.find((session) => session.id === "session-2")!.status = "completed";
  changed("workspace", "session-2");
  await app.waitFor("text:用时2秒");
  expect(app.shows("id:trace-content-stream-reasoning")).toBe(false);
  expect(app.accessibility("id:process-" + turnId)?.expanded).toBe(false);
  expect(app.texts()).not.toContain("检查完成，正在整理结果。");
  expect(app.texts().filter((text) => text === "任务已完成。")).toHaveLength(1);
  await app.press("id:process-" + turnId);
  await app.waitFor("text:检查完成，正在整理结果。");
  expect(app.texts().filter((text) => text === "任务已完成。")).toHaveLength(1);
});

test("reasoning collapses automatically when the next tool starts", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "请先思考再调用工具。");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");

  const turnId = model.turns.get("session-2")!.activeTurnId!;
  const startedAt = Date.now();
  const messages = model.messages.get("session-2")!;
  messages[messages.length - 1] = { ...messages[messages.length - 1]!, turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" };
  messages.push(msg("auto-reasoning", 2, "reasoning", "我需要先调用搜索工具。", { turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running" }));
  changed("content", "session-2");
  await app.waitFor("id:trace-content-auto-reasoning");
  expect(app.accessibility("id:trace-step-auto-reasoning")?.expanded).toBe(true);

  const toolInput = JSON.stringify({ query: "Oint 搜索" });
  const toolOutput = JSON.stringify({ query: "Oint 搜索", count: 1, results: [{ title: "示例结果", url: "https://example.com/result", snippet: "结果摘要", sources: ["bing"] }], warnings: [], note: "" });
  messages.push(msg("auto-tool", 3, "tool", toolOutput, { turnId, turnStartedAt: startedAt, turnFinishedAt: null, turnStatus: "running", toolName: "oint_search", toolStatus: "running", toolInput, toolInputBytes: toolInput.length }));
  changed("content", "session-2");
  await app.waitFor("id:trace-step-auto-tool");
  expect(app.accessibility("id:trace-step-auto-reasoning")?.expanded).toBe(false);
  expect(app.shows("id:trace-content-auto-reasoning")).toBe(false);
});

test("an expanded live tool stays visible as a second call arrives and its output streams", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.turnBehavior = "wait";
  await app.type("id:message-input", "run commands");
  await app.press("id:send-message");
  await app.waitFor("id:cancel-turn");
  const messages = model.messages.get("session-2")!;
  const turnId = model.turns.get("session-2")!.activeTurnId!;
  const toolInput = JSON.stringify({ command: "cargo check" });
  const call = { turnId, turnStartedAt: Date.now(), turnFinishedAt: null, turnStatus: "running", toolName: "Bash", toolStatus: "running", toolInput, toolInputBytes: toolInput.length };
  messages.push(msg("live-first", 2, "tool", "checking", call));
  changed("content", "session-2");
  await app.waitFor("id:trace-step-live-first");
  await app.press("id:trace-step-live-first");
  await app.waitFor("id:tool-command-live-first");
  messages.push(msg("live-second", 3, "tool", "starting", call));
  changed("content", "session-2");
  await app.waitFor("id:tool-group-live-first");
  expect(app.shows("id:tool-command-live-first")).toBe(true);
  expect(app.accessibility("id:tool-group-live-first")?.expanded).toBe(true);
  messages[2] = { ...messages[2]!, text: "finished", contentVersion: 2, toolStatus: "completed" };
  changed("content", "session-2");
  await app.waitFor("id:trace-step-live-second");
  expect(app.accessibility("id:trace-step-live-first")?.expanded).toBe(true);
  await app.press("id:trace-step-live-first");
  expect(app.accessibility("id:tool-group-live-first")?.expanded).toBe(true);
  await app.press("id:tool-group-live-first");
  expect(app.accessibility("id:tool-group-live-first")?.expanded).toBe(false);
});

test("built-in web search and fetch tools render dedicated result cards", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const searchInput = JSON.stringify({ query: "Oint 搜索", limit: 5 });
  const searchPayload = {
    query: "Oint 搜索", count: 2,
    results: [
      { title: "示例标题一", url: "https://example.com/page-a", snippet: "这是第一条结果的摘要。", sources: ["bing", "baidu"] },
      { title: "示例标题二", url: "https://example.org/page-b", snippet: "这是第二条结果的摘要。", sources: ["sogou"] },
    ],
    warnings: ["360: 请求过于频繁"],
    note: "测试说明",
  };
  const searchOutput = JSON.stringify({ content: [{ type: "text", text: JSON.stringify(searchPayload) }], isError: false });
  const fetchInput = JSON.stringify({ url: "https://example.com/article", maxChars: 4000 });
  const fetchPayload = { url: "https://example.com/article", title: "示例文章标题", characters: 36, content: "第一段正文内容。\n\n第二段正文内容。" };
  const fetchOutput = JSON.stringify([{ type: "text", text: JSON.stringify(fetchPayload) }]);
  model.messages.set("session-2", [
    msg("u1", 1, "user", "搜索并读取网页", { turnStatus: "failed" }),
    msg("s1", 2, "tool", searchOutput, { turnStatus: "failed", toolName: "mcp__oint__oint_search", toolStatus: "completed", toolInput: searchInput, toolInputBytes: searchInput.length }),
    msg("f1", 3, "tool", fetchOutput, { turnStatus: "failed", toolName: "oint / oint_fetch", toolStatus: "completed", toolInput: fetchInput, toolInputBytes: fetchInput.length }),
    msg("e1", 4, "error", "完成", { turnStatus: "failed" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-turn-1");
  await app.press("id:process-turn-1");
  await app.waitFor("id:tool-group-s1");
  await app.press("id:tool-group-s1");
  await app.waitFor("id:trace-step-s1");
  expect(app.accessibility("id:trace-step-s1")?.label).toBe("Oint 搜索");
  await app.press("id:trace-step-s1");
  await app.waitFor("id:tool-search-s1");
  expect(app.texts()).toContain("Oint 搜索");
  expect(app.texts()).toContain("示例标题一");
  expect(app.texts()).toContain("这是第一条结果的摘要。");
  expect(app.texts()).toContain("example.com/page-a");
  expect(app.texts()).toContain("Bing · 百度");
  expect(app.texts().some((text) => text.includes("部分来源不可用"))).toBe(true);

  expect(app.accessibility("id:trace-step-f1")?.label).toBe("https://example.com/article");
  await app.press("id:trace-step-f1");
  await app.waitFor("id:tool-fetch-f1");
  expect(app.texts()).toContain("https://example.com/article");
  expect(app.texts()).toContain("示例文章标题");
  expect(app.texts()).toContain("36 字符");
  expect(app.texts().some((text) => text.includes("第一段正文内容。"))).toBe(true);
  expect(app.texts().some((text) => text.includes("第二段正文内容。"))).toBe(true);
  expect(app.shows("id:tool-search-s1")).toBe(true);
  expect(app.shows("id:tool-fetch-f1")).toBe(true);
});

test("FinalProcess renders clean duration trigger without a left vertical border and groups consecutive tools", async () => {
  const editInput = JSON.stringify({ path: "src/app.ts", old_string: "const a = 1;", new_string: "const a = 2;\nconst b = 3;" });
  const readInput = JSON.stringify({ path: "README.md" });
  const { app, model } = await openApp();

  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("u1", 1, "user", "帮我重构一下样式"),
    msg("r1", 2, "reasoning", "先阅读文档并修改代码。"),
    msg("t1", 3, "tool", "README content", { toolName: "read_file", toolStatus: "completed", toolInput: readInput, toolInputBytes: readInput.length }),
    msg("t2", 4, "tool", "ok", { toolName: "edit_file", toolStatus: "completed", toolInput: editInput, toolInputBytes: editInput.length }),
    msg("blank", 5, "assistant", " "),
    msg("a1", 6, "assistant", "样式已按旧版复刻完成。"),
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

  // Completed reasoning remains collapsed inside the duration summary.
  await app.waitFor("id:trace-step-r1");
  expect(app.accessibility("id:trace-step-r1")?.expanded).toBe(false);
  expect(app.shows("id:trace-content-r1")).toBe(false);
  await app.press("id:trace-step-r1");
  await app.waitFor("id:trace-content-r1");
  const reasoningStyle = app.viewStyle("id:trace-content-r1");
  expect(reasoningStyle?.borderWidths?.[3]).toBe(1);
  expect(app.texts()).toContain("先阅读文档并修改代码。");
  await app.press("id:trace-step-r1");
  expect(app.accessibility("id:trace-step-r1")?.expanded).toBe(false);

  // Expanding the consecutive ToolGroup reveals both individual tools, including edit +/- counts.
  await app.press("id:tool-group-t1");
  await app.waitFor("id:trace-step-t2");
  expect(app.texts()).toContain("README.md");
  expect(app.texts()).toContain("src/app.ts");
  expect(app.texts()).toContain("+2");
  expect(app.texts()).toContain("−1");

  // Read-file cards route to the same project-file preview as diff cards.
  model.files.set("project-1:README.md", "# Project README\n\nThis file opened from the read card.");
  await app.press("id:trace-step-t1");
  await app.waitFor("id:tool-read-t1");
  await app.press("id:tool-read-t1-file");
  await app.waitFor("text:# Project README");

  // Expanding the edit tool shows the diff block.
  await app.press("id:trace-step-t2");
  await app.waitFor("id:tool-diff-t2-0");
  model.files.set("project-1:src/app.ts", "const updated = true;");
  await app.press("id:tool-diff-t2-0-file");
  await app.waitFor("text:const updated = true;");
});

test("completed turns fold intermediate assistant and error blocks above the final response", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const turnId = "completed-intermediate-output";
  model.messages.set("session-2", [
    msg("u1", 1, "user", "请执行检查。", { turnId }),
    msg("a1", 2, "assistant", "第一段阶段性回复。", { turnId }),
    msg("e1", 3, "error", "中间遇到一个可恢复错误。", { turnId }),
    msg("a2", 4, "assistant", "最终检查结果完整。", { turnId }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-" + turnId);
  expect(app.accessibility("id:process-" + turnId)?.expanded).toBe(false);
  expect(app.texts()).not.toContain("第一段阶段性回复。");
  expect(app.texts()).not.toContain("中间遇到一个可恢复错误。");
  expect(app.texts().filter((text) => text === "最终检查结果完整。")).toHaveLength(1);
  await app.press("id:process-" + turnId);
  await app.waitFor("text:第一段阶段性回复。");
  await app.waitFor("text:中间遇到一个可恢复错误。");
  expect(app.texts().filter((text) => text === "最终检查结果完整。")).toHaveLength(1);
});

test("finished turns fold intermediate output without requiring timestamps or a final answer", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("untimed-user", 1, "user", "检查没有耗时的记录。", { turnId: "untimed", turnStartedAt: null, turnFinishedAt: null }),
    msg("untimed-progress", 2, "assistant", "没有时间戳的阶段回复。", { turnId: "untimed", turnStartedAt: null, turnFinishedAt: null }),
    msg("untimed-answer", 3, "assistant", "没有时间戳的最终回复。", { turnId: "untimed", turnStartedAt: null, turnFinishedAt: null }),
    msg("cancelled-user", 4, "user", "检查取消的记录。", { turnId: "cancelled", turnStatus: "cancelled" }),
    msg("cancelled-progress", 5, "assistant", "取消前的阶段回复。", { turnId: "cancelled", turnStatus: "cancelled" }),
    msg("cancelled-tool", 6, "tool", "", { turnId: "cancelled", turnStatus: "cancelled", toolName: "shell", toolStatus: "cancelled" }),
    msg("interrupted-user", 7, "user", "检查中断的记录。", { turnId: "interrupted", turnStatus: "interrupted" }),
    msg("interrupted-progress", 8, "assistant", "中断前的阶段回复。", { turnId: "interrupted", turnStatus: "interrupted" }),
    msg("interrupted-tool", 9, "tool", "", { turnId: "interrupted", turnStatus: "interrupted", toolName: "shell", toolStatus: "error" }),
    msg("stopped-user", 10, "user", "检查停止的代理记录。", { turnId: "stopped", turnStatus: "stopped" }),
    msg("stopped-progress", 11, "assistant", "停止前的阶段回复。", { turnId: "stopped", turnStatus: "stopped" }),
    msg("stopped-tool", 12, "tool", "", { turnId: "stopped", turnStatus: "stopped", toolName: "shell", toolStatus: "stopped" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  for (const turnId of ["untimed", "cancelled", "interrupted", "stopped"]) {
    await app.waitFor("id:process-" + turnId);
    expect(app.accessibility("id:process-" + turnId)?.expanded).toBe(false);
    expect(app.shows("id:process-content-" + turnId)).toBe(false);
  }
  expect(app.texts()).not.toContain("没有时间戳的阶段回复。");
  expect(app.texts()).not.toContain("取消前的阶段回复。");
  expect(app.texts()).not.toContain("中断前的阶段回复。");
  expect(app.texts()).not.toContain("停止前的阶段回复。");
  expect(app.texts()).toContain("没有时间戳的最终回复。");
});

test("max_output_tokens shows a localized continuation hint without replacing the response or sending another turn", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const detail = "Response incomplete: max_output_tokens";
  model.messages.set("session-2", [
    msg("prompt", 1, "user", "请执行任务。", { turnStatus: "failed" }),
    msg("partial", 2, "assistant", "已完成第一步。", { turnStatus: "failed" }),
    msg("limit", 3, "error", detail, { turnStatus: "failed" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:output-limit-hint");
  expect(app.texts()).toContain("模型已达到单次输出上限。请发送“继续”，从已完成处接着做，不要重复执行。");
  expect(app.texts()).toContain(detail);
  await app.press("id:process-turn-1");
  await app.waitFor("text:已完成第一步。");
  expect(app.texts()).toContain(detail);
  expect(model.startRequests).toHaveLength(0);
});

test("max_output_tokens only flags the exact error marker, including errors in expanded process steps", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("prompt", 1, "user", "解释 max_output_tokens"),
    msg("limit", 2, "error", "Incomplete (max_output_tokens)"),
    msg("reply", 3, "assistant", "The setting is max_output_tokens."),
    msg("other", 4, "error", "Invalid max_output_tokens_config", { turnId: "second", turnStatus: "failed" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:message-other");
  expect(app.shows("id:output-limit-hint")).toBe(false);
  await app.press("id:process-turn-1");
  await app.waitFor("id:output-limit-hint");
  expect(app.texts()).toContain("Incomplete (max_output_tokens)");
  expect(model.startRequests).toHaveLength(0);
});

test("max_output_tokens shows the failed child result after a successful Codex wait call", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const detail = "Incomplete response returned, reason: max_output_tokens";
  const waitMessage = (id: string, sequence: number, status: string, result: string) => {
    const input = JSON.stringify({ type: "collabAgentToolCall", tool: "wait", receiverThreadIds: [id] });
    const output = JSON.stringify({ type: "collabAgentToolCall", tool: "wait", status: "completed", agentsStates: { [id]: { status, message: result } } });
    return msg(id, sequence, "tool", output, { backend: "codex", toolName: "wait", toolStatus: "completed", toolInput: input, toolInputBytes: new TextEncoder().encode(input).length });
  };
  model.messages.set("session-2", [
    msg("prompt", 1, "user", "Read both review results."),
    waitMessage("completed-wait", 2, "completed", "Successful review quoting " + detail),
    waitMessage("limited-wait", 3, "failed", "Partial review retained.\n" + detail),
    msg("reply", 4, "assistant", "Read the saved review results."),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.press("id:process-turn-1");
  await app.press("id:trace-step-completed-wait");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Successful review quoting")));
  expect(app.shows("id:output-limit-hint")).toBe(false);
  await app.press("id:trace-step-limited-wait");
  await app.waitFor("id:output-limit-hint");
  expect(app.texts().some((text) => text.includes("Partial review retained."))).toBe(true);
  expect(model.startRequests).toHaveLength(0);
});

test("failed turns show their final error once and keep errors absent from the conversation in the composer", async () => {
  const cmdInput = JSON.stringify({ command: "cargo check" });
  const detail = "fixture send failed";
  const { app, model, changed } = await openApp();

  await createProjectAndSession(app);
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "failed", error: detail });
  model.messages.set("session-2", [
    msg("u1", 1, "user", "检查编译", { turnStatus: "failed" }),
    msg("t1", 2, "tool", JSON.stringify({ stdout: "", stderr: "compile error", exit_code: 1 }), {
      turnStatus: "failed",
      toolName: "shell",
      toolStatus: "error",
      toolInput: cmdInput,
      toolInputBytes: cmdInput.length,
    }),
    msg("e1", 3, "error", detail, { turnStatus: "failed" }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:message-e1");

  expect(app.shows("id:process-turn-1")).toBe(true);
  expect(app.accessibility("id:process-turn-1")?.expanded).toBe(false);
  expect(app.shows("id:trace-step-t1")).toBe(false);
  expect(app.texts().filter((text) => text === detail)).toHaveLength(1);
  expect(app.texts("id:composer-input-surface").join("")).not.toContain(detail);
  // No redundant "处理未完成" header on error banners.
  expect(app.texts()).not.toContain("处理未完成");
  await app.press("id:process-turn-1");
  await app.waitFor("id:trace-step-t1");
  expect(app.accessibility("id:trace-step-t1")?.expanded).toBe(false);
  expect(app.texts()).toContain("退出码: 1");
  await app.press("id:trace-step-t1");
  await app.waitFor("id:trace-content-t1");
  expect(app.accessibility("id:trace-step-t1")?.expanded).toBe(true);

  const failureWithoutMessage = "连接关闭，失败详情未能保存。";
  model.turns.set("session-2", { activeTurnId: null, lastStatus: "interrupted", error: failureWithoutMessage });
  changed("workspace", "session-2");
  await app.waitFor("text:" + failureWithoutMessage);
  expect(app.texts("id:composer-input-surface").join("")).toContain(failureWithoutMessage);

  model.turns.set("session-2", { activeTurnId: null, lastStatus: "failed", error: detail });
  changed("workspace", "session-2");
  await app.waitUntil(() => !app.texts("id:composer-input-surface").join("").includes(failureWithoutMessage));
  expect(app.texts("id:composer-input-surface").join("")).not.toContain(detail);
  model.failNextStarts = 1;
  await app.type("id:message-input", "Retry with a new request");
  await app.press("id:send-message");
  await app.waitUntil(() => app.texts("id:composer-input-surface").join("").includes(detail));
  expect(app.value("id:message-input")).toBe("Retry with a new request");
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

test("tool image preview stays open through streaming and source removal, and copies image content", async () => {
  const imgInput = JSON.stringify({ file_path: "D:/external-folder/screenshot.png" });
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  model.messages.set("session-2", [
    msg("u1", 1, "user", "查看这张外部截图"),
    msg("t1", 2, "tool", "ok", {
      toolName: "view_image",
      toolStatus: "completed",
      toolInput: imgInput,
      toolInputBytes: imgInput.length,
    }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-turn-1");
  await app.press("id:process-turn-1");
  await app.press("id:trace-step-t1");
  await app.waitFor("id:tool-image-trigger");
  expect(model.imageReads).toBeGreaterThanOrEqual(1);
  const thumb = app.layout("id:tool-image-trigger");
  expect(thumb).not.toBeNull();
  expect(thumb!.width).toBeLessThanOrEqual(270);
  await app.press("id:tool-image-trigger");
  await app.waitFor("id:image-lightbox");
  expect(app.shows("id:image-lightbox-copy-image")).toBe(true);
  expect(app.shows("id:image-lightbox-open-external")).toBe(true);
  expect(app.layout("id:image-lightbox-edit")!.x).toBeLessThan(app.layout("id:image-lightbox-copy-image")!.x);
  for (const id of ["image-lightbox-edit", "image-lightbox-copy-image", "image-lightbox-open-external", "image-lightbox-close"]) {
    const button = app.layout(`id:${id}`)!;
    expect(button.width).toBe(36);
    expect(button.height).toBe(36);
    expect(button.y).toBeGreaterThanOrEqual(20);
    expect(app.viewStyle(`id:${id}`)?.cornerRadii?.every((radius) => radius >= 18)).toBe(true);
  }
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => model.clipboardImages.length === 1);
  expect(model.clipboardImages[0]).toBe(model.imageSource);
  expect(model.clipboardImages[0]!.startsWith("data:image/png;base64,")).toBe(true);
  await app.waitUntil(() => app.enabled("id:image-lightbox-copy-image"));
  model.clipboardImageError = "fixture clipboard unavailable";
  await app.press("id:image-lightbox-copy-image");
  await app.waitFor("id:image-lightbox-error");
  expect(app.texts("id:image-lightbox-error").join("")).toContain("fixture clipboard unavailable");
  model.clipboardImageError = "";

  // Stream another assistant/tool update, then remove the virtualized source entirely.
  const reads = model.messageRequests.length;
  model.messages.get("session-2")!.push(msg("a1", 3, "assistant", "继续输出", { turnStatus: "running" }));
  changed("workspace", "session-2");
  await app.waitUntil(() => model.messageRequests.length > reads);
  expect(app.shows("id:image-lightbox")).toBe(true);
  // Replace the tool snapshot without truncating append-only message history.
  // Its image card unmounts while the root-owned preview must remain usable.
  const messages = model.messages.get("session-2")!;
  messages[1] = { ...messages[1]!, toolName: "Bash", toolInput: '{"command":"pwd"}', toolInputBytes: 17, contentVersion: 2 };
  changed("workspace", "session-2");
  await app.waitFor("id:tool-image-trigger", { state: "gone" });
  expect(app.shows("id:image-lightbox")).toBe(true);
  expect(app.texts("id:image-lightbox").join("")).toContain("screenshot.png");
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => model.clipboardImages.length === 3);
  expect(model.clipboardImages[2]).toBe(model.imageSource);

  const sessionCount = model.overview.sessions.length;
  for (const key of ["Control+n", "Control+k", "Control+Shift+k", "Control+,"]) await app.keyboard.press(key);
  expect(model.overview.sessions.length).toBe(sessionCount);
  expect(app.shows("id:search-dialog")).toBe(false);
  expect(app.shows("id:settings-dialog")).toBe(false);
  await app.press("id:image-lightbox-zoom-in");
  await app.press("id:image-lightbox-reset");
  await app.press("id:image-lightbox-close");
  await app.waitUntil(() => !app.shows("id:image-lightbox"));
});

test("an in-flight image copy can finish after closing the preview without affecting a new preview", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  app.onPick(() => [{ name: "original.png", type: "image/png", data: new Uint8Array(Buffer.from(model.imageSource.split(",")[1]!, "base64")) }]);
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-image");
  await app.waitUntil(() => model.importedAttachments.length === 1);
  const trigger = `id:composer-attachments-preview-${model.importedAttachments[0]!.id}`;
  await app.press(trigger);
  let finish!: () => void;
  model.clipboardImageGate = new Promise<void>((resolve) => { finish = resolve; });
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => model.clipboardImages.length === 1);
  expect(app.enabled("id:image-lightbox-copy-image")).toBe(false);
  await app.press("id:image-lightbox-close");
  await app.press(trigger);
  expect(app.accessibility("id:image-lightbox-copy-image")?.label).toBe("复制图片");
  finish();
  model.clipboardImageGate = undefined;
  await app.press("id:image-lightbox-zoom-in");
  expect(app.shows("id:image-lightbox")).toBe(true);
  expect(app.enabled("id:image-lightbox-copy-image")).toBe(true);
  expect(app.accessibility("id:image-lightbox-copy-image")?.label).toBe("复制图片");
  await app.press("id:image-lightbox-copy-image");
  await app.waitUntil(() => model.clipboardImages.length === 2);
  expect(model.clipboardImages).toEqual([model.imageSource, model.imageSource]);
  await app.press("id:image-lightbox-close");
});

test("model picker immediately renders prewarmed CLI models, truncates long names to 20 chars, and keeps permission inside popup", async () => {
  const { app, changed } = await openApp((model) => {
    model.catalog.defaultBackend = "claude";
    const claude = model.catalog.backends.find((item) => item.id === "claude")!;
    Object.assign(claude, {
      available: true,
      status: "available",
      executablePath: "C:/fixture/claude.exe",
      defaultModel: "claude-opus-4-6-thinking-preview",
      defaultReasoningEffort: "high",
      models: [{
        id: "claude-opus-4-6-thinking-preview",
        label: "Claude Opus 4.6 Thinking",
        description: "Prewarmed model",
        aliases: [],
        reasoningEfforts: ["low", "medium", "high"],
        defaultReasoningEffort: "high",
      }],
    });
  });
  await createProjectAndSession(app);
  // Prewarmed label is truncated to 20 characters + ellipsis, with reasoning effort right beside it.
  expect(app.texts()).toContain("Claude Opus 4.6 Thin…");
  expect(app.texts()).toContain("High");
  // Mode picker and permission picker live directly on the composer bar, to the right of composer-attach.
  expect(app.shows("id:session-mode")).toBe(true);
  expect(app.shows("id:session-permission")).toBe(true);
  const attachLayout = app.layout("id:composer-attach")!;
  const modeLayout = app.layout("id:session-mode")!;
  const permissionLayout = app.layout("id:session-permission")!;
  const modelLayout = app.layout("id:session-model")!;
  expect(attachLayout.x).toBeLessThan(modeLayout.x);
  expect(modeLayout.x).toBeLessThan(permissionLayout.x);
  expect(permissionLayout.x).toBeLessThan(modelLayout.x);
  await app.press("id:session-model");
  await app.waitFor("id:model-picker-footer");
  expect(app.enabled("id:model-choice-claude-opus-4-6-thinking-preview")).toBe(true);
  changed("catalog");
  await app.waitFor("id:model-picker-footer");
  expect(app.shows("id:session-model")).toBe(true);
  expect(app.shows("id:session-permission")).toBe(true);
  await app.press("id:model-dismiss");
});

test("gateway discovery collapses separately from the real task card", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);
  const gateway = (id: string, sequence: number, input: unknown) => {
    const toolInput = JSON.stringify(input);
    return msg(id, sequence, "tool", "{}", {
      toolName: "mcp__oint__oint_tools", toolStatus: "completed", toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length,
    });
  };
  model.messages.set("session-2", [
    msg("user-plan", 1, "user", "记录工作进度"),
    gateway("catalog", 2, { op: "list" }),
    gateway("schema", 3, { op: "describe", group: "progress" }),
    gateway("write-plan", 4, { op: "call", tool: "oint_todo", input: { items: [{ id: "task", content: "验证清单", status: "in_progress" }] } }),
    msg("assistant-plan", 5, "assistant", "已记录"),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-turn-1");
  await app.press("id:process-turn-1");
  await app.waitFor("id:tool-group-catalog");
  expect(app.shows("id:trace-step-schema")).toBe(false);
  await app.press("id:trace-step-write-plan");
  await app.waitFor("id:tool-plan-write-plan");
  await app.press("id:tool-group-catalog");
  await app.waitFor("id:trace-step-schema");
  expect(app.texts()).toContain("oint_tools · describe · progress");
});

test("persistent clock, sleep, and checkpoint tools expand into structured cards instead of raw JSON", async () => {
  const { app, model } = await openApp();
  await createProjectAndSession(app);

  const clockOutput = JSON.stringify({
    status: "ok",
    currentTimeUtc: "2026-12-22T10:00:00Z",
    sessionElapsedSeconds: 120,
    turnElapsedSeconds: 30,
    budgetSeconds: 600,
    budgetRemainingSeconds: 480,
    budgetDeadlineUtc: "2026-12-22T10:08:00Z",
    compactionsObserved: 1,
  });
  const sleepInput = JSON.stringify({ seconds: 45, reason: "等待后台任务就绪" });
  const sleepOutput = JSON.stringify({
    status: "completed",
    wokenBy: null,
    requestedSeconds: 45,
    elapsedSeconds: 45,
    reason: "等待后台任务就绪",
    currentTimeUtc: "2026-12-22T10:00:45Z",
    budgetRemainingSeconds: 435,
  });
  const checkpointInput = JSON.stringify({
    action: "save",
    goal: "重构工具卡片展示",
    status: "in_progress",
    completed: ["实现时钟卡片", "实现休眠卡片"],
    nextSteps: ["补齐单元测试"],
    notes: "保持与 Diff 卡片风格一致",
  });
  const checkpointOutput = JSON.stringify({
    status: "ok",
    action: "save",
    checkpoint: {
      goal: "重构工具卡片展示",
      status: "in_progress",
      completed: ["实现时钟卡片", "实现休眠卡片"],
      nextSteps: ["补齐单元测试"],
      notes: "保持与 Diff 卡片风格一致",
      revision: 2,
      updatedAtUtc: "2026-12-22T10:01:00Z",
    },
  });

  model.messages.set("session-2", [
    msg("u1", 1, "user", "持续推进并记录进度"),
    msg("c1", 2, "tool", clockOutput, { toolName: "oint_clock", toolStatus: "completed", toolInput: "{}", toolInputBytes: 2 }),
    msg("s1", 3, "tool", sleepOutput, { toolName: "oint_sleep", toolStatus: "completed", toolInput: sleepInput, toolInputBytes: sleepInput.length }),
    msg("k1", 4, "tool", checkpointOutput, { toolName: "oint_checkpoint", toolStatus: "completed", toolInput: checkpointInput, toolInputBytes: checkpointInput.length }),
    msg("a1", 5, "assistant", "阶段工作已更新。"),
  ]);

  await app.press("id:navigation-project-session-session-2");
  await app.waitFor("id:process-turn-1");
  await app.press("id:process-turn-1");
  await app.waitFor("id:tool-group-c1");
  await app.press("id:tool-group-c1");

  await app.waitFor("id:trace-step-c1");
  await app.press("id:trace-step-c1");
  await app.waitFor("id:tool-clock-c1");
  expect(app.texts()).toContain("2026-12-22 10:00:00 UTC");
  expect(app.texts()).toContain("会话时长");

  await app.press("id:trace-step-s1");
  await app.waitFor("id:tool-sleep-s1");
  expect(app.texts()).toContain("等待后台任务就绪");
  expect(app.texts()).toContain("计划时长");

  await app.press("id:trace-step-k1");
  await app.waitFor("id:tool-checkpoint-k1");
  expect(app.texts()).toContain("重构工具卡片展示");
  expect(app.texts()).toContain("实现时钟卡片");
  expect(app.texts()).toContain("补齐单元测试");
  expect(app.texts()).toContain("保持与 Diff 卡片风格一致");
  expect(app.texts().some((text) => text.includes("\"sessionElapsedSeconds\""))).toBe(false);
});

test("long assistant output bodies above 256KiB automatically load and render completely without collapsing", async () => {
  const marker = "LONG_ASSISTANT_BODY_END_MARKER";
  const fullText = `${"这是一段用于验证完整正文展示的长文本内容。\n".repeat(5_200)}${marker}`;
  const fullBytes = new TextEncoder().encode(fullText);
  expect(fullBytes.length).toBeGreaterThan(256 * 1024);

  const preview = new TextDecoder().decode(fullBytes.slice(0, 16 * 1024));
  const workbench = fakeWorkbench();
  const reads: number[] = [];
  const app = await open("../App.tsx", {
    width: 1180, height: 780, platform: "windows", localeSettings: { languages: ["zh-CN"] }, modules: {
      ...workbench.modules,
      "oint-workbench": {
        ...workbench.modules["oint-workbench"],
        "Workbench.messageText": (id: string, offset: number) => {
          if (id !== "long-a1") return "";
          reads.push(offset);
          return new TextDecoder().decode(fullBytes.slice(offset, offset + 64 * 1024), { stream: true });
        },
      },
    },
  });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  workbench.model.messages.set("session-2", [
    msg("long-u1", 1, "user", "请输出完整长正文"),
    msg("long-a1", 2, "assistant", preview, { textBytes: fullBytes.length, textTruncated: true }),
  ]);
  await app.press("id:navigation-project-session-session-2");
  await app.waitUntil(() => app.texts().some((text) => text.includes(marker)));
  expect(app.shows("id:body-more-long-a1")).toBe(false);
  expect(app.texts()).not.toContain("展开更多正文");
  expect(reads.length).toBeGreaterThanOrEqual(4);
});

