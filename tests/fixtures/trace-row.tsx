import { mount, Scroll, signal, View } from "nsh";
import { Button } from "nsh/base";
import type { CollaborationState } from "../../src/collaboration/types";
import type { ConversationMessage, ConversationRow } from "../../src/conversation/conversation-rows";
import { TraceRow } from "../../src/conversation/timeline/trace-row";
import type { Message } from "../../src/workbench";
import { longToolMessage } from "./long-tool-data";

type TraceRowSample = "collaboration" | "classification" | "process" | "recycled";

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
    agents: [{ id: "trace-worker", parent: "trace-session", name, backend, model: "", member: false, stopped: false, cwd: "", status }],
    tasks: [], mailbox: [], board: [], receipts: [],
  };
}

function delegation(id = "reactive-delegation"): ConversationMessage {
  const input = JSON.stringify({ task: "Inspect reactive trace details.", childSessionId: "trace-worker" });
  return {
    ...message(id, 1, "tool", "", { toolName: "spawn_agent", toolStatus: "running", toolInput: input, toolInputBytes: input.length }),
    collaborationKind: "delegation", collaborationAgentId: "trace-worker",
  };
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
    : sample === "classification" ? [message("classified-tool", 1, "tool", "Initial tool result.", { toolName: "lookup_metadata", toolStatus: "completed" })]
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
  const advance = () => {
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
    if (sample() === "classification") {
      row.update((current) => {
        const process = [delegation("classified-tool")];
        return { ...current, process, timeline: process };
      });
      return;
    }
    row.update((current) => {
      const process = [...current.process, message("trace-new-output", 2, "assistant", "Another streamed block.")];
      return { ...current, process, timeline: process };
    });
  };
  return <View class="h-full w-full gap-3 bg-background p-4">
    <View class="flex-row gap-2">
      {(["collaboration", "classification", "process", "recycled"] as TraceRowSample[]).map((choice) => <Button testID={`trace-select-${choice}`} onPress={() => { sample.set(choice); state.set(collaboration()); row.set(sampleRow(choice)); }}>{choice}</Button>)}
      <Button testID="trace-advance" onPress={advance}>Advance</Button>
    </View>
    <Scroll class="min-h-0 flex-1" contentClass="gap-3">
      <TraceRow row={row()} collaboration={state()} embedded onInspectAgent={() => {}} />
    </Scroll>
  </View>;
});
