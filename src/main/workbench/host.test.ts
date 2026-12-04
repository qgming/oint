import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendId, BackendInfo, WorkbenchSession } from "@/shared/workbench";
import type { BackendAdapter, BackendHooks, BackendRunInput, BackendRunResult } from "./backend";
import { createWorkbenchHost, type WorkbenchHost } from "./host";
import { WorkbenchStore } from "./store";

type Script = (input: BackendRunInput, hooks: BackendHooks) => Promise<BackendRunResult>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (check()) resolve();
      else if (Date.now() - started > 3000) reject(new Error("Condition not reached"));
      else setTimeout(poll, 5);
    };
    poll();
  });
}

const infos: BackendInfo[] = (["claude", "codex", "pi"] as const).map((id) => ({
  id,
  label: id,
  path: `${id}.exe`,
  version: "test",
  available: true,
  capabilities: { images: true, resume: true, delegation: true },
}));

const temporary: string[] = [];
const hosts: WorkbenchHost[] = [];

async function fixture(
  script: Script,
  lifecycle: {
    abort?: (input: BackendRunInput | undefined) => Promise<void>;
    dispose?: (input: BackendRunInput | undefined) => Promise<void>;
  } = {},
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-host-"));
  temporary.push(directory);
  const calls: BackendRunInput[] = [];
  const aborted: string[] = [];
  const host = await createWorkbenchHost({
    dataDir: path.join(directory, "state"),
    factory: (): BackendAdapter => {
      let activeSession = "";
      let activeInput: BackendRunInput | undefined;
      return {
        run(input, hooks) {
          activeSession = input.sessionId;
          activeInput = input;
          calls.push(input);
          return script(input, hooks);
        },
        async abort() {
          aborted.push(activeSession);
          await lifecycle.abort?.(activeInput);
        },
        async dispose() {
          await lifecycle.dispose?.(activeInput);
        },
      };
    },
  });
  hosts.push(host);
  host.setBackends(infos);
  const project = await host.addProject(directory);
  const session = async (backend: BackendId = "claude") =>
    host.createSession({ projectId: project.id, backend });
  return { directory, host, calls, aborted, project, session };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of hosts.splice(0)) await host.dispose();
  for (const directory of temporary.splice(0)) {
    // Each target is a fresh mkdtemp fixture owned by this test.
    if (!path.basename(directory).startsWith("oint-host-"))
      throw new Error("Unexpected fixture path");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("WorkbenchHost", () => {
  it("persists next-turn configuration and keeps streaming parts in native order", async () => {
    const { host, session, calls, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "reasoning", text: "Think first" });
      hooks.event({ type: "text", text: "Before" });
      hooks.event({ type: "tool", id: "tool", name: "read", input: "a.ts", status: "running" });
      hooks.event({
        type: "tool",
        id: "tool",
        name: "read",
        output: "contents",
        status: "completed",
      });
      hooks.event({ type: "text", text: "After" });
      hooks.event({
        type: "usage",
        usage: { contextTokens: 600, contextWindow: 10000, inputTokens: Number.NaN },
      });
      return { text: "BeforeAfter" };
    });
    const current = await session();
    const config = { model: "native-model", reasoningEffort: "high", permissionMode: "plan" };
    await host.configureSession(current.id, config);
    await host.send({ sessionId: current.id, text: "Go" });
    await host.waitForIdle();
    expect(calls[0]).toMatchObject(config);
    const saved = (await new WorkbenchStore(path.join(directory, "state")).load()).sessions[0]!;
    expect(saved.contextUsage).toEqual({ contextTokens: 600, contextWindow: 10000 });
    expect(saved.messages[1]).toMatchObject({
      outcome: "completed",
      text: "BeforeAfter",
      parts: [
        { type: "reasoning", text: "Think first" },
        { type: "text", text: "Before" },
        { type: "tool", toolId: "tool" },
        { type: "text", text: "After" },
      ],
    });
    await host.configureSession(current.id, { model: "", reasoningEffort: "", permissionMode: "" });
    expect(host.snapshot().sessions[0]?.contextUsage).toBeUndefined();
  });

  it("rejects configuration changes while a turn is running", async () => {
    const done = deferred<BackendRunResult>();
    const { host, session } = await fixture(() => done.promise);
    const current = await session();
    await host.send({ sessionId: current.id, text: "Go" });
    await expect(
      host.configureSession(current.id, {
        model: "different",
        reasoningEffort: "",
        permissionMode: "",
      }),
    ).rejects.toThrow("任务结束");
    done.resolve({ text: "Done" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.model).toBe(current.model);
  });
  it.each(["claude", "codex", "pi"] as const)(
    "passes only images natively to %s while preserving file references in prompt and history",
    async (backend) => {
      const { host, session, directory, calls } = await fixture(async () => ({ text: "received" }));
      const current = await session(backend);
      const attachments = [
        {
          id: "text",
          name: "notes.txt",
          path: path.join(directory, "notes.txt"),
          mimeType: "text/plain",
          size: 12,
        },
        {
          id: "image",
          name: "screen.png",
          path: path.join(directory, "screen.png"),
          mimeType: "image/png",
          size: 20,
        },
      ];
      await host.send({ sessionId: current.id, text: "Inspect these files", attachments });
      await host.waitForIdle();
      expect(calls[0]?.attachments).toEqual([attachments[1]]);
      expect(calls[0]?.prompt).toContain(JSON.stringify(attachments[0]!.path));
      expect(calls[0]?.prompt).toContain("notes.txt");
      const message = host.snapshot().sessions[0]?.messages[0];
      expect(message?.attachments).toEqual(attachments);
      expect(message?.text).toBe("Inspect these files");
    },
  );

  it("runs a real adapter contract and persists native identity without appending final text twice", async () => {
    const { host, session, directory } = await fixture(async (_input, hooks) => {
      hooks.event({ type: "native-session", id: "native-a", file: "C:/sessions/a.jsonl" });
      hooks.event({ type: "text", text: "Hello" });
      hooks.event({ type: "text", text: " world" });
      hooks.event({ type: "tool", id: "t1", name: "read", input: "file.ts", status: "running" });
      hooks.event({ type: "tool", id: "t1", name: "read", output: "data", status: "completed" });
      return { text: "Hello world" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "Explain code" });
    await host.waitForIdle();
    const saved = host.snapshot().sessions[0]!;
    expect(saved.status).toBe("idle");
    expect(saved.nativeSessionId).toBe("native-a");
    expect(saved.messages.filter((message) => message.role === "assistant")).toHaveLength(1);
    expect(saved.messages[1]?.text).toBe("Hello world");
    expect(saved.messages[1]?.tools).toEqual([
      { id: "t1", name: "read", input: "file.ts", output: "data", status: "completed" },
    ]);
    const disk = JSON.parse(
      await readFile(path.join(directory, "state/workbench-v1.json"), "utf8"),
    );
    expect(disk.sessions[0].nativeSessionId).toBe("native-a");
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      backend: "claude",
      executable: "claude.exe",
      transport: "claude-agent-sdk",
      createdVersion: "test",
      lastVersion: "test",
    });
  });

  it("refuses to resume a native session through a different CLI installation", async () => {
    const { host, session, calls } = await fixture(async () => ({
      text: "done",
      nativeSessionId: "native-original",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    host.setBackends(
      infos.map((info) => (info.id === "claude" ? { ...info, path: "other-claude.exe" } : info)),
    );
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.error).toContain("CLI 路径已改变");
    expect(host.snapshot().sessions[0]?.nativeSessionId).toBe("native-original");
    host.setBackends(infos);
    await host.send({ sessionId: current.id, text: "restored path" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.nativeSessionId).toBe("native-original");
  });

  it("allows an in-place CLI version upgrade while recording both versions", async () => {
    const { host, session, directory, calls } = await fixture(async () => ({
      text: "done",
      nativeSessionId: "native-original",
    }));
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    host.setBackends(infos.map((info) => ({ ...info, version: "upgraded" })));
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    const disk = JSON.parse(
      await readFile(path.join(directory, "state/workbench-v1.json"), "utf8"),
    );
    expect(disk.sessions[0].nativeConnection).toMatchObject({
      createdVersion: "test",
      lastVersion: "upgraded",
    });
  });

  it("serializes independent sessions sharing a directory", async () => {
    const first = deferred<void>();
    let entered = 0;
    const { host, session } = await fixture(async () => {
      entered++;
      if (entered === 1) await first.promise;
      return { text: "done" };
    });
    const a = await session();
    const b = await session("codex");
    await host.send({ sessionId: a.id, text: "first" });
    await until(() => entered === 1);
    await host.send({ sessionId: b.id, text: "second" });
    expect(host.snapshot().sessions.find((item) => item.id === b.id)?.status).toBe("queued");
    expect(entered).toBe(1);
    first.resolve();
    await host.waitForIdle();
    expect(entered).toBe(2);
  });

  it("executes sessions in different project directories independently", async () => {
    const gate = deferred<void>();
    const { host, session, directory, calls } = await fixture(async () => {
      await gate.promise;
      return { text: "done" };
    });
    const otherDirectory = path.join(directory, "other-project");
    await mkdir(otherDirectory);
    const otherProject = await host.addProject(otherDirectory);
    const first = await session();
    const second = await host.createSession({ projectId: otherProject.id, backend: "codex" });
    await host.send({ sessionId: first.id, text: "one" });
    await host.send({ sessionId: second.id, text: "two" });
    await until(() => calls.length === 2);
    expect(host.snapshot().sessions.map((item) => item.status)).toEqual(["running", "running"]);
    gate.resolve();
    await host.waitForIdle();
  });

  it("cancels a queued turn without starting its backend", async () => {
    const gate = deferred<void>();
    const { host, session, calls } = await fixture(async () => {
      await gate.promise;
      return { text: "done" };
    });
    const a = await session();
    const b = await session("codex");
    await host.send({ sessionId: a.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: b.id, text: "second" });
    await host.stop(b.id);
    expect(calls).toHaveLength(1);
    expect(host.snapshot().sessions.find((item) => item.id === b.id)?.status).toBe("idle");
    gate.resolve();
    await host.waitForIdle();
  });

  it.each([
    ["claude", "codex"],
    ["claude", "pi"],
    ["codex", "claude"],
    ["codex", "pi"],
    ["pi", "claude"],
    ["pi", "codex"],
  ] as const)(
    "delegates %s → %s and returns results through the parent hook",
    async (parent, target) => {
      const { host, session, calls } = await fixture(async (input, hooks) => {
        if (input.allowDelegation) {
          const result = await hooks.delegate({
            backend: target,
            task: "Review file",
            context: "Only the relevant context",
            requestId: "tool-1",
          });
          return { text: `Parent received: ${result.text}` };
        }
        expect(input.prompt).toContain("Only the relevant context");
        return { text: "Child result", nativeSessionId: `native-${target}` };
      });
      const current = await session(parent);
      await host.send({ sessionId: current.id, text: "Delegate review" });
      await host.waitForIdle();
      expect(calls).toHaveLength(2);
      expect(calls[1]?.allowDelegation).toBe(false);
      expect(calls[0]?.cwd).toBe(calls[1]?.cwd);
      const state = host.snapshot();
      expect(state.tasks[0]?.status).toBe("completed");
      expect(state.sessions.find((item) => item.id === current.id)?.messages.at(-1)?.text).toBe(
        "Parent received: Child result",
      );
      expect(
        state.sessions.find((item) => item.parentSessionId === current.id)?.nativeSessionId,
      ).toBe(`native-${target}`);
    },
  );

  it("deduplicates concurrent delivery of one native tool call", async () => {
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "once" };
      const task = { backend: "codex" as const, task: "Review", requestId: "native-call-1" };
      const [one, two] = await Promise.all([hooks.delegate(task), hooks.delegate(task)]);
      expect(one.taskId).toBe(two.taskId);
      const afterCompletion = await hooks.delegate(task);
      expect(afterCompletion.taskId).toBe(one.taskId);
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(1);
  });

  it("retains a completed child's deduplication record until the parent turn ends", async () => {
    const parentGate = deferred<void>();
    let childId = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "once" };
      const task = { backend: "codex" as const, task: "review", requestId: "native-call" };
      childId = (await hooks.delegate(task)).childSessionId;
      await parentGate.promise;
      await hooks.delegate(task);
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => !!childId);
    await expect(host.deleteSession(childId)).rejects.toThrow("父会话仍在执行");
    parentGate.resolve();
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
    await host.deleteSession(childId);
    expect(host.snapshot().sessions).toHaveLength(1);
  });

  it("rejects overlapping child tasks and mutation of an existing native request", async () => {
    const childGate = deferred<void>();
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) {
        await childGate.promise;
        return { text: "done" };
      }
      const first = hooks.delegate({ backend: "codex", task: "review", requestId: "same" });
      await expect(
        hooks.delegate({ backend: "pi", task: "second", requestId: "other" }),
      ).rejects.toThrow("已有子任务");
      await expect(
        hooks.delegate({ backend: "codex", task: "changed", requestId: "same" }),
      ).rejects.toThrow("不能改变任务内容");
      childGate.resolve();
      await first;
      return { text: "done" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
    expect(host.snapshot().sessions[0]?.status).toBe("idle");
  });

  it("returns a child failure to its live parent", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) throw new Error("child unavailable");
      const result = await hooks.delegate({ backend: "codex", task: "review" });
      return { text: `${result.status}: ${result.text}` };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks[0]?.status).toBe("failed");
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("failed: child unavailable");
    expect(host.snapshot().sessions[0]?.status).toBe("idle");
  });

  it("reuses a child conversation with a new task and its native identity", async () => {
    let childId = "";
    const { host, session, calls } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation)
        return {
          text: input.nativeSessionId ? "continued" : "first",
          nativeSessionId: "native-child",
        };
      const result = await hooks.delegate({
        backend: "codex",
        task: "Review",
        childSessionId: childId || undefined,
        requestId: "tool-1",
      });
      childId = result.childSessionId;
      return { text: result.text };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "first" });
    await host.waitForIdle();
    await host.send({ sessionId: current.id, text: "continue" });
    await host.waitForIdle();
    expect(host.snapshot().sessions).toHaveLength(2);
    expect(host.snapshot().tasks).toHaveLength(2);
    expect(calls[3]?.nativeSessionId).toBe("native-child");
  });

  it("rejects grandchildren in the host even when the adapter exposes a hook", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        const result = await hooks.delegate({ backend: "codex", task: "review" });
        expect(result.status).toBe("completed");
        return { text: result.text };
      }
      await expect(hooks.delegate({ backend: "pi", task: "grandchild" })).rejects.toThrow(
        "子代理不能再次派遣",
      );
      return { text: "rejected" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
  });

  it.each([
    ["claude", "plan"],
    ["codex", "read-only"],
  ] as const)(
    "prevents %s %s mode from gaining write access through delegation",
    async (backend, permissionMode) => {
      const { host, project, calls } = await fixture(async (input, hooks) => {
        expect(input.allowDelegation).toBe(false);
        await expect(hooks.delegate({ backend: "pi", task: "modify files" })).rejects.toThrow(
          "计划或只读模式",
        );
        return { text: "restricted" };
      });
      const current = await host.createSession({ projectId: project.id, backend, permissionMode });
      await host.send({ sessionId: current.id, text: "delegate" });
      await host.waitForIdle();
      expect(calls).toHaveLength(1);
      expect(host.snapshot().tasks).toHaveLength(0);
      expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("restricted");
    },
  );

  it("cancels a child independently and lets its parent handle the result", async () => {
    const { host, session } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        const result = await hooks.delegate({ backend: "codex", task: "wait" });
        return { text: `Child ${result.status}` };
      }
      await new Promise<void>((_resolve, reject) =>
        hooks.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      return { text: "unreachable" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => host.snapshot().tasks[0]?.status === "running");
    await host.stop(host.snapshot().tasks[0]!.childSessionId);
    await host.waitForIdle();
    const state = host.snapshot();
    expect(state.tasks[0]?.status).toBe("cancelled");
    expect(state.sessions.find((item) => item.id === current.id)?.messages.at(-1)?.text).toBe(
      "Child cancelled",
    );
  });

  it("cancels the whole chain and ignores events after a parent has been cancelled", async () => {
    let parentHooks: BackendHooks | undefined;
    const { host, session, aborted } = await fixture(async (input, hooks) => {
      if (input.allowDelegation) {
        parentHooks = hooks;
        await hooks.delegate({ backend: "codex", task: "wait" });
        hooks.event({ type: "text", text: "late text" });
        return { text: "late final text" };
      }
      await new Promise<void>((_resolve, reject) =>
        hooks.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      return { text: "" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await until(() => host.snapshot().tasks[0]?.status === "running");
    await host.stop(current.id);
    await host.waitForIdle();
    parentHooks?.event({ type: "text", text: "later still" });
    expect(aborted).toHaveLength(2);
    expect(host.snapshot().tasks[0]?.status).toBe("cancelled");
    expect(
      host
        .snapshot()
        .sessions.find((item) => item.id === current.id)
        ?.messages.some((message) => message.text.includes("late")),
    ).toBe(false);
  });

  it("holds the directory until both turn completion and abort confirmation", async () => {
    const stopGate = deferred<void>();
    const { host, session, calls, aborted } = await fixture(
      async (input, hooks) => {
        if (input.prompt === "first") {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      },
      {
        abort: async () => {
          await stopGate.promise;
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    const stopping = host.stop(first.id);
    await until(() => aborted.length === 1);
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe("stopping");
    expect(host.snapshot().sessions.find((item) => item.id === second.id)?.status).toBe("queued");
    expect(calls).toHaveLength(1);
    stopGate.resolve();
    await stopping;
    await host.waitForIdle();
    expect(calls).toHaveLength(2);
  });

  it("blocks queued and future execution when process cleanup is unconfirmed", async () => {
    const gate = deferred<void>();
    let unconfirmed = true;
    const { host, session, calls } = await fixture(
      async () => {
        await gate.promise;
        return { text: "done" };
      },
      {
        dispose: async (input) => {
          if (unconfirmed && input?.prompt === "first") throw new Error("process still alive");
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    gate.resolve();
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe(
      "interrupted",
    );
    expect(host.snapshot().sessions.find((item) => item.id === second.id)?.error).toContain(
      "停止尚未确认",
    );
    await host.send({ sessionId: second.id, text: "try again" });
    await host.waitForIdle();
    expect(calls).toHaveLength(1);
    await expect(host.dispose()).rejects.toThrow("process still alive");
    unconfirmed = false;
    await host.dispose();
  });

  it("retains an interrupted outcome after a failed abort confirmation", async () => {
    const { host, session, calls } = await fixture(
      async (input, hooks) => {
        if (input.prompt === "first") {
          await new Promise<void>((resolve) =>
            hooks.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return { text: "done" };
      },
      {
        abort: async () => {
          throw new Error("no exit confirmation");
        },
      },
    );
    const first = await session();
    const second = await session("codex");
    await host.send({ sessionId: first.id, text: "first" });
    await until(() => calls.length === 1);
    await host.send({ sessionId: second.id, text: "second" });
    await expect(host.stop(first.id)).rejects.toThrow("停止尚未确认");
    await host.waitForIdle();
    expect(host.snapshot().sessions.find((item) => item.id === first.id)?.status).toBe(
      "interrupted",
    );
    expect(calls).toHaveLength(1);
  });

  it("interrupts the parent when its child's process cleanup is unconfirmed", async () => {
    let parentSignal: AbortSignal | undefined;
    let unconfirmed = true;
    const { host, session } = await fixture(
      async (input, hooks) => {
        if (!input.allowDelegation) return { text: "child result" };
        parentSignal = hooks.signal;
        await hooks.delegate({ backend: "codex", task: "review" });
        return { text: "parent must not continue" };
      },
      {
        dispose: async (input) => {
          if (unconfirmed && input && !input.allowDelegation) throw new Error("child alive");
        },
      },
    );
    const current = await session();
    await host.send({ sessionId: current.id, text: "delegate" });
    await host.waitForIdle();
    expect(parentSignal?.aborted).toBe(true);
    expect(host.snapshot().tasks[0]?.status).toBe("interrupted");
    expect(host.snapshot().sessions.find((item) => item.id === current.id)?.status).toBe(
      "interrupted",
    );
    expect(
      host
        .snapshot()
        .sessions.find((item) => item.id === current.id)
        ?.messages.some((message) => message.text === "parent must not continue"),
    ).toBe(false);
    unconfirmed = false;
  });

  it("routes approval to the correct turn and invalidates it on cancellation", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [
          { id: "allow", label: "允许" },
          { id: "deny", label: "拒绝" },
        ],
      });
      return { text: "approved" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const request = host.snapshot().approvals[0]!;
    expect(request.sessionId).toBe(current.id);
    await host.stop(current.id);
    await host.waitForIdle();
    await expect(host.respondApproval(request.id, { choice: "allow" })).rejects.toThrow("失效");
    expect(host.snapshot().approvals).toHaveLength(0);
  });

  it("validates approval choices and returns a valid native answer", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      const answer = await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [
          { id: "allow", label: "允许" },
          { id: "deny", label: "拒绝" },
        ],
      });
      return { text: `choice:${answer.choice}` };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const request = host.snapshot().approvals[0]!;
    await expect(host.respondApproval(request.id, { choice: "forged" })).rejects.toThrow("无效");
    expect(host.snapshot().approvals).toHaveLength(1);
    await host.respondApproval(request.id, { choice: "deny" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("choice:deny");
    expect(host.snapshot().approvals).toHaveLength(0);
  });

  it("stays in waiting-approval while another native request remains pending", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      const request = {
        title: "Run",
        description: "command",
        kind: "permission" as const,
        choices: [{ id: "allow", label: "允许" }],
      };
      await Promise.all([hooks.approve(request), hooks.approve(request)]);
      return { text: "both answered" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 2);
    await host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" });
    expect(host.snapshot().sessions[0]?.status).toBe("waiting-approval");
    await host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" });
    await host.waitForIdle();
    expect(host.snapshot().sessions[0]?.messages.at(-1)?.text).toBe("both answered");
  });

  it("rejects an approval and halts the run when its state cannot be saved", async () => {
    const { host, session } = await fixture(async (_input, hooks) => {
      await hooks.approve({
        title: "Run",
        description: "command",
        kind: "permission",
        choices: [{ id: "allow", label: "允许" }],
      });
      return { text: "should never run" };
    });
    const current = await session();
    await host.send({ sessionId: current.id, text: "run" });
    await until(() => host.snapshot().approvals.length === 1);
    const save = vi
      .spyOn(WorkbenchStore.prototype, "save")
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(
      host.respondApproval(host.snapshot().approvals[0]!.id, { choice: "allow" }),
    ).rejects.toThrow("disk full");
    save.mockRestore();
    await host.waitForIdle();
    expect(host.hasActiveRuns()).toBe(false);
    expect(
      host.snapshot().sessions[0]?.messages.some((message) => message.text === "should never run"),
    ).toBe(false);
    await expect(host.send({ sessionId: current.id, text: "again" })).rejects.toThrow("无法保存");
  });

  it("resumes persisted interrupted records without automatically starting execution", async () => {
    const { host, session, directory, calls } = await fixture(async () => ({ text: "unused" }));
    const current = await session();
    await host.dispose();
    const statePath = path.join(directory, "state/workbench-v1.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.sessions[0].status = "running";
    state.sessions[0].activeTurnId = "old-turn";
    state.sessions[0].nativeSessionId = "old-native";
    await writeFile(statePath, JSON.stringify(state), "utf8");
    const resumed = await createWorkbenchHost({
      dataDir: path.join(directory, "state"),
      factory: () => {
        throw new Error("Must not automatically execute");
      },
    });
    hosts.push(resumed);
    expect(resumed.snapshot().sessions.find((item) => item.id === current.id)?.status).toBe(
      "interrupted",
    );
    expect(resumed.snapshot().sessions[0]?.nativeSessionId).toBe("old-native");
    expect(resumed.snapshot().sessions[0]?.activeTurnId).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("preserves and rejects a corrupt state file instead of silently resetting", async () => {
    const { host, directory } = await fixture(async () => ({ text: "unused" }));
    await host.dispose();
    const statePath = path.join(directory, "state/workbench-v1.json");
    const corrupt = '{"version":1,"sessions":broken}';
    await writeFile(statePath, corrupt, "utf8");
    await expect(
      createWorkbenchHost({
        dataDir: path.join(directory, "state"),
        factory: () => {
          throw new Error("unused");
        },
      }),
    ).rejects.toThrow("无法读取工作台数据");
    expect(await readFile(statePath, "utf8")).toBe(corrupt);
  });

  it("rejects an unrelated parent attempting to continue another parent's child", async () => {
    let child: WorkbenchSession | undefined;
    let firstParent = "";
    const { host, session } = await fixture(async (input, hooks) => {
      if (!input.allowDelegation) return { text: "done" };
      if (input.sessionId === firstParent)
        return { text: (await hooks.delegate({ backend: "codex", task: "first" })).text };
      await expect(
        hooks.delegate({ backend: "codex", task: "steal", childSessionId: child!.id }),
      ).rejects.toThrow("只能继续当前父会话");
      return { text: "rejected" };
    });
    const first = await session();
    firstParent = first.id;
    await host.send({ sessionId: first.id, text: "first" });
    await host.waitForIdle();
    child = host.snapshot().sessions.find((item) => item.parentSessionId === first.id);
    const second = await session("pi");
    await host.send({ sessionId: second.id, text: "steal" });
    await host.waitForIdle();
    expect(host.snapshot().tasks).toHaveLength(1);
  });
});
