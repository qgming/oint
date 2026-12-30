import { mount, Scroll, signal, View } from "nsh";
import { Button } from "nsh/base";
import type { CollaborationState, TeamLetter } from "../../src/collaboration/types";
import type { ConversationMessage, ConversationRow } from "../../src/conversation/conversation-rows";
import { TraceRow } from "../../src/conversation/timeline/trace-row";
import type { Message } from "../../src/workbench";
import { longToolMessage } from "./long-tool-data";

type TraceRowSample = "collaboration" | "classification" | "process" | "recycled" | "native" | "output-limit" | "retry";

const outputLimitError = "Incomplete response returned, reason: max_output_tokens";

function message(id: string, sequence: number, role: string, text: string, overrides: Partial<Message> = {}): Message {
  return {
    id, sequence, role, text, createdAt: sequence * 1_000,
    turnId: "trace-turn", turnStartedAt: null, turnFinishedAt: null,
    backend: "pi", turnStatus: "running", toolName: "", toolStatus: "",
    toolInput: "", toolInputBytes: 0, contentVersion: 1,
    textBytes: new TextEncoder().encode(text).length, textTruncated: false,
    ...overrides,
  };
}

function collaboration(name = "pending reviewer", backend = "pi", status = "running"): CollaborationState {
  return {
    root: "trace-session",
    agents: [{ id: "trace-worker", parent: "trace-session", name, backend, model: "", member: false, stopped: false, cwd: "", status, role: "worker", group: "", lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0 }],
    tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [],
  };
}

function delegation(id = "reactive-delegation", task = "Inspect reactive trace details.", toolStatus = "running", result = ""): ConversationMessage {
  const input = JSON.stringify({ task, childSessionId: "trace-worker" });
  return {
    ...message(id, 1, "tool", result, { toolName: "spawn_agent", toolStatus, toolInput: input, toolInputBytes: input.length }),
    collaborationKind: "delegation", collaborationAgentId: "trace-worker",
  };
}

function nativeCollaboration(id = "native-reviewer", updatedAt = 2_000): CollaborationState {
  return {
    ...collaboration(), agents: [], nativeAgents: [{
      id, owner: "trace-session", backend: "codex", model: "", parentId: "", parentToolId: "native-tool-event", name: id,
      instruction: "", status: "running", startedAt: 1_000, updatedAt, truncated: false,
    }],
  };
}

const outputLimitTasks: CollaborationState["tasks"] = ["completed", "failed"].map((status) => ({
  taskId: status + "-receipt", parent: "trace-session", childSessionId: "trace-worker", requestId: status, turn: status,
  status, task: outputLimitError, result: status + " receipt result.\n\n[执行状态] " + outputLimitError,
  createdAt: 1_000, finishedAt: 2_000, notify: false, prompt: "", fingerprint: "", freshContext: false, restart: false,
}));

const outputLimitMailbox: TeamLetter[] = outputLimitTasks.map((task) => ({
  id: task.taskId, from: task.childSessionId, to: task.parent, kind: "receipt", createdAt: 3_000, delivered: true, turn: "receipt-turn", error: "",
  text: "[Oint 子智能体结果 / internal completion]\n这不是用户消息。\n任务 " + task.taskId + " · " + task.status + "\n" + task.task + "\n" + task.result,
}));

function receipt(letter: TeamLetter): ConversationMessage {
  const input = JSON.stringify({ task: "子智能体任务完成", childSessionId: letter.from });
  return {
    ...message("collaboration-" + letter.id, 1, "tool", letter.text.split("\n").slice(3).join("\n"), {
      toolName: "oint_delegate.received", toolStatus: "completed", toolInput: input, toolInputBytes: new TextEncoder().encode(input).length,
    }),
    collaborationKind: "received", collaborationAgentId: letter.from,
  };
}

function nativeTool(id = "native-reviewer", fields: Record<string, string> = {}, output: Record<string, string> = {}): ConversationMessage {
  const input = JSON.stringify({ type: "subAgentActivity", kind: "started", childSessionId: id, ...fields });
  const text = Object.keys(output).length ? JSON.stringify({ type: "subAgentActivity", kind: "completed", childSessionId: id, ...output }) : "";
  return message("native-tool-event", 1, "tool", text, { backend: "codex", toolName: "spawn_agent", toolStatus: "running", toolInput: input, toolInputBytes: input.length, textBytes: new TextEncoder().encode(text).length });
}

function completedRow(turn: string): ConversationRow {
  const process = [message(`${turn}-reasoning`, 1, "reasoning", `Reasoning for ${turn}.`, { turnId: turn, turnStatus: "completed" })];
  return {
    key: `response-${turn}`,
    message: message(`${turn}-answer`, 2, "assistant", `${turn} completed reply.`, { turnId: turn, turnStatus: "completed", turnStartedAt: 1_000, turnFinishedAt: 5_000 }),
    process, timeline: process, active: false,
  };
}

function sampleRow(sample: TraceRowSample): ConversationRow {
  if (sample === "recycled") return completedRow("recycled-first");
  const process: ConversationMessage[] = sample === "collaboration" ? [delegation()]
    : sample === "output-limit" ? [
      delegation("successful-dispatch", `Investigate: ${outputLimitError}`, "completed", `Reviewed the reported failure.\n\n[执行状态] ${outputLimitError}`),
      delegation("limited-dispatch"),
      ...outputLimitMailbox.map(receipt),
    ]
    : sample === "classification" ? [message("classified-tool", 1, "tool", "Initial tool result.", { toolName: "lookup_metadata", toolStatus: "completed" })]
    : sample === "retry" ? [
      message("before-retry-tool", 1, "tool", "Earlier tool completed.", { toolName: "lookup_metadata", toolStatus: "completed" }),
      message("retry-attempt-1", 2, "tool", "First retry failed: connection reset.", { toolName: "connection_retry", toolStatus: "error", toolInput: JSON.stringify({ attempt: 1, maxAttempts: 5, delaySeconds: 1 }) }),
      message("retry-attempt-2", 3, "tool", "Temporary error: upstream permission denied; retry remains scheduled.", { toolName: "connection_retry", toolStatus: "pending", toolInput: JSON.stringify({ attempt: 2, maxAttempts: 5, delaySeconds: 2 }) }),
    ]
    : sample === "native" ? [nativeTool()]
    : [{ ...longToolMessage("native"), toolStatus: "error" }];
  return {
    key: `response-${sample}`,
    message: message(`${sample}-answer`, 3, "assistant", "Reply in progress."),
    process, timeline: process, active: true,
  };
}

mount(() => {
  const sample = signal<TraceRowSample>("collaboration");
  const row = signal(sampleRow("collaboration"));
  const state = signal(collaboration());
  const replaceNativeTool = (tool: ConversationMessage) => row.update((current) => ({ ...current, process: [tool], timeline: [tool] }));
  const advance = () => {
    if (sample() === "retry") {
      row.update((current) => {
        const process = current.process.map((step) => {
          if (step.id !== "retry-attempt-2") return step;
          const status = step.toolStatus === "pending" ? "running" : "completed";
          const text = status === "running" ? "Resuming existing Agent session." : "Agent connection restored.";
          return { ...step, toolStatus: status, text, textBytes: text.length, contentVersion: step.contentVersion + 1 };
        });
        return { ...current, process, timeline: process };
      });
      return;
    }
    if (sample() === "native") {
      state.update((current) => ({ ...current, nativeAgents: current.nativeAgents?.map((agent) => ({ ...agent, updatedAt: agent.updatedAt + 1 })) }));
      return;
    }
    if (sample() === "recycled") {
      row.set(completedRow(row().message.turnId === "recycled-first" ? "recycled-second" : "recycled-first"));
      return;
    }
    if (sample() === "collaboration") {
      state.set(collaboration("verified reviewer", "claude", "completed"));
      row.update((current) => {
        const process = current.process.map((step) => ({ ...step, toolStatus: "completed" }));
        return { ...current, process, timeline: process };
      });
      return;
    }
    if (sample() === "output-limit") {
      const result = `Partial verification retained.\n\n[执行状态] ${outputLimitError}`;
      row.update((current) => {
        const process = current.process.map((step) => step.id === "limited-dispatch"
          ? { ...step, toolStatus: "failed", text: result, textBytes: new TextEncoder().encode(result).length }
          : step);
        return { ...current, process, timeline: process };
      });
      return;
    }
    if (sample() === "classification") {
      row.update((current) => {
        const process = [delegation("classified-tool")];
        return { ...current, process, timeline: process };
      });
      return;
    }
    row.update((current) => {
      const updated = current.process.map((step) => step.role === "tool" ? { ...step, contentVersion: step.contentVersion + 1 } : step);
      const process = [...updated, message("trace-new-output", 2, "assistant", "Another streamed block.")];
      return { ...current, process, timeline: process };
    });
  };
  return <View class="h-full w-full gap-3 bg-background p-4">
    <View class="flex-row gap-2">
      {(["collaboration", "classification", "process", "recycled", "native", "output-limit", "retry"] as TraceRowSample[]).map((choice) => <Button testID={`trace-select-${choice}`} onPress={() => { sample.set(choice); state.set(choice === "native" ? nativeCollaboration() : choice === "output-limit" ? { ...collaboration(), tasks: outputLimitTasks, mailbox: outputLimitMailbox } : collaboration()); row.set(sampleRow(choice)); }}>{choice}</Button>)}
      <Button testID="trace-advance" onPress={advance}>Advance</Button>
      {sample() === "native" && <Button testID="trace-native-switch" onPress={() => { state.set(nativeCollaboration("second-native-reviewer")); replaceNativeTool(nativeTool("second-native-reviewer")); }}>Switch</Button>}
      {sample() === "native" && <Button testID="trace-native-inline" onPress={() => replaceNativeTool(nativeTool(state().nativeAgents![0]!.id, { prompt: "Inline event task takes priority." }))}>Inline task</Button>}
      {sample() === "native" && <Button testID="trace-native-inline-result" onPress={() => replaceNativeTool(nativeTool(state().nativeAgents![0]!.id, {}, { result: "Inline event result takes priority." }))}>Inline result</Button>}
    </View>
    <Scroll class="min-h-0 flex-1" contentClass="gap-3">
      <TraceRow row={row()} collaboration={state()} embedded onInspectAgent={() => {}} />
    </Scroll>
  </View>;
});
