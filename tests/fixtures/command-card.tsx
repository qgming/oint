import { mount, View } from "nsh";
import { TraceRow } from "../../src/conversation/timeline/trace-row";
import type { ConversationRow } from "../../src/conversation/conversation-rows";
import type { Message } from "../../src/workbench";

const command = '"C:/Program Files/PowerShell/7/pwsh.exe" -NoLogo -NoProfile -Command "git status --short"';
const toolInput = JSON.stringify({ command, cwd: "C:/fixture/project" });
const text = JSON.stringify({ aggregatedOutput: " M README.md", exitCode: 0 });
const tool: Message = {
  id: "command-card", sequence: 1, role: "tool", createdAt: 1_000,
  turnId: "command-turn", turnStartedAt: 1_000, turnFinishedAt: null,
  backend: "codex", turnStatus: "running", toolName: "shell", toolStatus: "completed",
  toolInput, toolInputBytes: new TextEncoder().encode(toolInput).length,
  contentVersion: 1, text, textBytes: new TextEncoder().encode(text).length, textTruncated: false,
};
const row: ConversationRow = {
  key: "command-response", message: { ...tool, id: "command-response", role: "assistant", toolName: "", toolInput: "", text: "", textBytes: 0 },
  process: [tool], timeline: [tool], active: true,
};

mount(() => <View class="h-full w-full bg-background p-4"><TraceRow row={row} embedded /></View>);
