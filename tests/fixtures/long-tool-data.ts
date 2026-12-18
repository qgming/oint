import type { Message } from "../../src/workbench";

export type LongToolSample = "shell" | "plan" | "native";

export const longToolMarkers = {
  shell: "Complete shell output is readable after loading every chunk.",
  plan: "Complete extended plan input is readable.",
  native: "Complete native shell output is readable after retrying.",
};

export const longToolIds = {
  shell: "long-shell",
  plan: "long-plan",
  native: "nsh-native:" + encodeURIComponent(JSON.stringify(["session-2", "claude", "native-worker", "native-long-shell"])),
};

export const longToolContents = {
  shell: {
    text: JSON.stringify({ padding: " ".repeat(300 * 1024), output: longToolMarkers.shell }),
    input: JSON.stringify({ cmd: "printf shell-result" }),
  },
  plan: {
    text: JSON.stringify({ plan: [{ step: "Preview plan step", status: "completed" }] }),
    input: JSON.stringify({ padding: " ".repeat(300 * 1024), plan: [{ step: "Preview plan step", status: "completed" }], explanation: longToolMarkers.plan }),
  },
  native: {
    text: JSON.stringify({ padding: "中文".repeat(50 * 1024), output: longToolMarkers.native }),
    input: JSON.stringify({ cmd: "printf native-shell-result" }),
  },
};

export function longToolMessage(sample: LongToolSample): Message {
  const content = longToolContents[sample];
  const textBytes = new TextEncoder().encode(content.text);
  const inputBytes = new TextEncoder().encode(content.input);
  return {
    id: longToolIds[sample], sequence: 1, role: "tool", createdAt: 1_000,
    turnId: "long-tool-turn", turnStartedAt: 1_000, turnFinishedAt: 2_000, backend: "fixture", turnStatus: "completed",
    toolName: sample === "plan" ? "update_plan" : "exec_command", toolStatus: "completed",
    toolInput: new TextDecoder().decode(inputBytes.slice(0, 16 * 1024), { stream: true }),
    toolInputBytes: inputBytes.length, contentVersion: 1,
    text: new TextDecoder().decode(textBytes.slice(0, 16 * 1024), { stream: true }),
    textBytes: textBytes.length, textTruncated: textBytes.length > 16 * 1024,
  };
}
