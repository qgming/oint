import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { TraceRow } from "../../src/conversation/timeline/trace-row";
import type { ConversationRow } from "../../src/conversation/conversation-rows";
import type { Message } from "../../src/workbench";

function tool(id: string, name: string, status: string, text = "", overrides: Partial<Message> = {}): Message {
  return {
    id, sequence: 1, role: "tool", createdAt: 1_000,
    turnId: "compaction-turn", turnStartedAt: 1_000, turnFinishedAt: null,
    backend: "claude", turnStatus: "running", toolName: name, toolStatus: status,
    toolInput: "{}", toolInputBytes: 2, contentVersion: 1, text,
    textBytes: new TextEncoder().encode(text).length, textTruncated: false, ...overrides,
  };
}

mount(() => {
  const mode = signal<"running" | "completed" | "empty" | "truncated">("running");
  const row = (): ConversationRow => {
    const current = mode();
    const done = current !== "running";
    const text = current === "completed"
      ? "## 压缩结果\n保留用户目标和当前实现约束。"
      : current === "truncated"
        ? "## 大型压缩摘要\n前半段预览…"
        : "";
    const meta = current === "empty" || current === "truncated"
      ? JSON.stringify({
        kind: "compaction",
        compactionId: "cmp-ui",
        trigger: "auto",
        tokensBefore: 128_000,
        tokensAfter: 32_000,
        hasSummary: current === "truncated",
      })
      : "";
    const compaction = tool(
      "compaction-card",
      "context_compaction",
      done ? "completed" : "running",
      text,
      {
        toolMeta: meta,
        ...(current === "truncated" ? { textTruncated: true, textBytes: new TextEncoder().encode("## 大型压缩摘要\n前半段预览…\n\n完整尾部约束：保留所有不变量。").length } : {}),
      },
    );
    const steps = [tool("compaction-before", "Read", "completed"), compaction, tool("compaction-after", "Read", "completed")].map((step) => done
      ? { ...step, turnStatus: "completed", turnFinishedAt: 1_500 }
      : step);
    return {
      key: "compaction-response", message: { ...compaction, ...(done ? { turnStatus: "completed", turnFinishedAt: 1_500 } : {}), id: "compaction-response", role: "assistant", toolName: "", toolInput: "", text: "", textBytes: 0 },
      process: steps, timeline: steps, active: !done,
    };
  };
  return (
    <View class="h-full w-full gap-4 bg-background p-4">
      <View class="flex-row gap-2">
        <Button testID="complete-compaction" onPress={() => mode.set("completed")}>完成压缩</Button>
        <Button testID="complete-compaction-empty" onPress={() => mode.set("empty")}>无摘要完成</Button>
        <Button testID="complete-compaction-truncated" onPress={() => mode.set("truncated")}>超长摘要完成</Button>
      </View>
      <TraceRow row={row()} embedded />
    </View>
  );
});
