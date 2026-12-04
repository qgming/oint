import type { BackendId, BackendInfo } from "@/shared/workbench";
import type { BackendAdapter } from "../backend";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { PiAdapter } from "./pi";

export function createBackend(id: BackendId, info: BackendInfo): BackendAdapter {
  switch (id) {
    case "claude":
      return new ClaudeAdapter(info);
    case "codex":
      return new CodexAdapter(info);
    case "pi":
      return new PiAdapter(info);
  }
}
