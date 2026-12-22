import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { TraceRow } from "../../src/conversation/timeline/trace-row";
import type { ConversationRow } from "../../src/conversation/conversation-rows";
import type { Message } from "../../src/workbench";

function tool(id: string, name: string, status: string, text = ""): Message {
  return {
    id, sequence: 1, role: "tool", createdAt: 1_000,
    turnId: "compaction-turn", turnStartedAt: 1_000, turnFinishedAt: null,
    backend: "claude", turnStatus: "running", toolName: name, toolStatus: status,
    toolInput: "{}", toolInputBytes: 2, contentVersion: 1, text,
    textBytes: new TextEncoder().encode(text).length, textTruncated: false,
  };
}

mount(() => {
  const completed = signal(false);
  const row = (): ConversationRow => {
    const compaction = tool("compaction-card", "context_compaction", completed() ? "completed" : "running", completed() ? "## 压缩结果\n保留用户目标和当前实现约束。" : "");
    const steps = [tool("compaction-before", "Read", "completed"), compaction, tool("compaction-after", "Read", "completed")].map((step) => completed()
      ? { ...step, turnStatus: "completed", turnFinishedAt: 1_500 }
      : step);
    return {
      key: "compaction-response", message: { ...compaction, ...(completed() ? { turnStatus: "completed", turnFinishedAt: 1_500 } : {}), id: "compaction-response", role: "assistant", toolName: "", toolInput: "", text: "", textBytes: 0 },
      process: steps, timeline: steps, active: !completed(),
    };
  };
  return <View class="h-full w-full gap-4 bg-background p-4"><Button testID="complete-compaction" onPress={() => completed.set(true)}>完成压缩</Button><TraceRow row={row()} embedded /></View>;
});
