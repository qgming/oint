// From the repository root: nsh test scripts/bench/tests/conversation-append.test.ts --offline
import { expect, test } from "nsh/test";
import { conversationRows, createConversationRows } from "../../../src/conversation/conversation-rows";
import type { Message } from "../../../src/workbench";

function step(sequence: number, role: string): Message {
  return {
    id: `step-${sequence}`, sequence, role, createdAt: sequence, turnId: "active", turnStartedAt: 1,
    turnFinishedAt: null, backend: "fixture", turnStatus: "running", toolName: "read_file",
    toolStatus: "completed", toolInput: "", toolInputBytes: 0, contentVersion: 0,
    text: "ok", textBytes: 2, textTruncated: false,
  };
}

for (const count of [64, 512, 2048]) {
  test(`append ${count} same-turn events to a cached 256-event conversation`, () => {
    const prefix = Array.from({ length: 256 }, (_, i) => step(i + 1, i === 255 ? "assistant" : "tool"));
    const batch = Array.from({ length: count }, (_, i) => step(i + 257, i === count - 1 ? "assistant" : "tool"));
    const full = prefix.concat(batch);
    const expected = conversationRows(full, "active");
    const samples: number[] = [];
    for (let trial = 0; trial < 12; trial++) {
      const build = createConversationRows();
      const saved = build(prefix, "active");
      const start = performance.now();
      const rows = build(full, "active");
      const elapsed = performance.now() - start;
      if (trial > 0) samples.push(elapsed);
      expect(saved[0]!.process.length).toBe(255);
      expect(rows[0]!.process.length).toBe(full.length - 1);
      if (!trial) expect(rows).toEqual(expected);
    }
    samples.sort((a, b) => a - b);
    console.log(`append=${count} median_us=${(samples[5]! * 1000).toFixed(1)} samples=${samples.length}`);
  });
}
