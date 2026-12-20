import { NATIVE_TRANSCRIPT_MESSAGE_PREFIX, type Message } from "../../workbench";

export interface NativeMessage {
  id: string;
  source: string;
  role: string;
  createdAt: number;
  text: string;
  toolName: string;
  toolStatus: string;
  toolInput: string;
  version: number;
}

export interface NativeAgent {
  id: string;
  owner: string;
  backend: string;
  model: string;
  parentId: string;
  parentToolId: string;
  name: string;
  instruction: string;
  status: string;
  startedAt: number;
  updatedAt: number;
  truncated: boolean;
  messages?: NativeMessage[];
}

export function nativeSelection(agent: NativeAgent): string {
  return JSON.stringify(["native", agent.owner, agent.backend, agent.id]);
}

export function nativeMessages(agent: NativeAgent): Message[] {
  const size = (text: string) => new TextEncoder().encode(text).length;
  const legacy = agent.messages ?? [];
  const rows = agent.instruction && !legacy.some((message) => message.role === "user") ? [{ id: "instruction", role: "user", createdAt: agent.startedAt, text: agent.instruction, toolName: "", toolStatus: "", toolInput: "", version: 0 }, ...legacy] : legacy;
  let turnId = nativeSelection(agent);
  return rows.map((message, index) => {
    if (message.role === "user") turnId = `${nativeSelection(agent)}:instruction:${message.id}`;
    return {
      id: "native-" + message.id, sequence: index + 1, role: message.role, createdAt: message.createdAt,
      turnId, turnStartedAt: null, turnFinishedAt: null,
      backend: agent.backend, turnStatus: agent.status,
      toolName: message.toolName, toolStatus: message.toolStatus, toolInput: message.toolInput,
      toolInputBytes: size(message.toolInput), contentVersion: message.version,
      text: message.text, textBytes: size(message.text), textTruncated: false,
    };
  });
}

export function nativeTranscriptMessageId(agent: NativeAgent, messageId: string) {
  return NATIVE_TRANSCRIPT_MESSAGE_PREFIX + encodeURIComponent(JSON.stringify([agent.owner, agent.backend, agent.id, messageId]));
}

export function nativeInstructionMessages(agent: NativeAgent, messages: Message[], completeHistory: boolean): Message[] {
  return completeHistory && !messages.some((message) => message.role === "user")
    ? nativeMessages(agent).filter((message) => message.role === "user") : [];
}

export function isNativeAgent(value: unknown): value is NativeAgent {
  if (typeof value !== "object" || value === null) return false;
  const agent = value as Record<string, unknown>;
  return ["id", "owner", "backend", "model", "parentId", "parentToolId", "name", "instruction", "status"].every((field) => typeof agent[field] === "string")
    && ["startedAt", "updatedAt"].every((field) => typeof agent[field] === "number" && Number.isFinite(agent[field]))
    && typeof agent.truncated === "boolean" && (agent.messages == null || Array.isArray(agent.messages) && agent.messages.every((value) => {
      if (typeof value !== "object" || value === null) return false;
      const message = value as Record<string, unknown>;
      return ["id", "source", "role", "text", "toolName", "toolStatus", "toolInput"].every((field) => typeof message[field] === "string")
        && ["createdAt", "version"].every((field) => typeof message[field] === "number" && Number.isFinite(message[field]));
    }));
}
