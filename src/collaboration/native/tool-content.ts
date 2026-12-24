import { messageText, nativeTranscriptPage, type Message } from "../../workbench";
import { nativeTranscriptMessageId, type NativeAgent } from "./types";
import { t } from "../../i18n";

export type NativeToolAction = "dispatch" | "sent" | "received";

export interface NativeToolMessage {
  id: string;
  sequence: number;
  source: string;
  role: string;
  createdAt: number;
  text: string;
  textBytes: number;
  textTruncated: boolean;
}

type ToolEvent = Pick<Message, "id" | "createdAt" | "toolInput" | "text">
  & Partial<Pick<Message, "toolCallId" | "toolCompletedAt" | "toolMeta">>;

export interface NativeToolContentSource {
  page(owner: string, backend: string, agent: string, before?: number): Promise<{ items: readonly NativeToolMessage[]; nextBefore?: number | null }>;
  text(message: string, offset: number): Promise<string>;
}

const nativeSource: NativeToolContentSource = { page: nativeTranscriptPage, text: messageText };

function record(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function eventSources(message: ToolEvent) {
  const explicit = new Set<string>();
  if (typeof message.toolCallId === "string" && message.toolCallId) explicit.add(message.toolCallId);
  const meta = message.toolMeta ? record(message.toolMeta) : undefined;
  for (const value of [meta, record(message.toolInput), record(message.text)]) {
    for (const key of ["id", "callId", "call_id", "toolCallId", "requestId", "request_id", "taskId", "task_id"]) {
      const source = value?.[key];
      if (typeof source === "string" && source) explicit.add(source);
    }
  }
  return { explicit, all: new Set([message.id, ...explicit].filter(Boolean)) };
}

function isActivityRecord(value: Record<string, unknown> | undefined): boolean {
  return value?.type === "subAgentActivity" || value?.type === "collabAgentToolCall";
}

function isActivityMetadata(text: string, truncated = false): boolean {
  const value = record(text);
  if (value) return isActivityRecord(value);
  if (!truncated || !/^\s*\{/.test(text)) return false;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let boundary = -1;
  for (let index = 0; index < text.length; index += 1) {
    const token = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (token === "\\") escaped = true;
      else if (token === '"') quoted = false;
      continue;
    }
    if (token === '"') quoted = true;
    else if (token === "{" || token === "[") depth += 1;
    else if (token === "}" || token === "]") {
      depth -= 1;
      if (depth === 0) return false;
    } else if (token === "," && depth === 1) boundary = index;
  }
  const complete = depth === 1 && !quoted ? record(text + "}") : undefined;
  const prefix = complete ?? (boundary < 0 ? undefined : record(text.slice(0, boundary) + "}"));
  return isActivityRecord(prefix);
}

function isInitialDispatch(toolMessage: ToolEvent, action: NativeToolAction): boolean {
  return action === "dispatch" && [record(toolMessage.toolInput), record(toolMessage.text)]
    .some((value) => value?.type === "subAgentActivity" && value.kind === "started");
}

function eventTime(toolMessage: ToolEvent, action: NativeToolAction): number | undefined {
  let completed = false;
  let completionTime: number | undefined;
  if (action === "received") {
    const persistedCompleted = toolMessage.toolCompletedAt;
    if (typeof persistedCompleted === "number" && Number.isSafeInteger(persistedCompleted) && persistedCompleted > 0) {
      completionTime = persistedCompleted;
    }
    for (const value of [record(toolMessage.text), record(toolMessage.toolInput)]) {
      if (value?.type === "subAgentActivity" && value.kind === "completed") completed = true;
      const completedAt = value?.completedAtMs;
      if (typeof completedAt === "number" && Number.isSafeInteger(completedAt) && completedAt > 0) {
        completionTime = Math.max(completionTime ?? completedAt, completedAt);
      }
    }
  }
  return completionTime ?? (completed ? undefined : toolMessage.createdAt);
}

export function selectNativeToolMessage(messages: readonly NativeToolMessage[], action: NativeToolAction, toolMessage: ToolEvent, sourceOnly = false): NativeToolMessage | undefined {
  const role = action === "received" ? "assistant" : "user";
  const roleMessages = messages.filter((message) => message.role === role
    && !!message.text.trim() && !isActivityMetadata(message.text, message.textTruncated));
  const timestamp = eventTime(toolMessage, action);
  const eligible = timestamp == null ? [] : roleMessages.filter((message) => message.createdAt <= timestamp);
  const sources = eventSources(toolMessage);
  const matchingSources = sourceOnly && sources.explicit.size > 0 ? sources.explicit : sources.all;
  const newest = (candidates: readonly NativeToolMessage[]) => candidates.reduce<NativeToolMessage | undefined>((selected, message) =>
    !selected || message.sequence > selected.sequence ? message : selected, undefined);
  const matched = newest(roleMessages.filter((message) => matchingSources.has(message.source) || matchingSources.has(message.source.replace(/:(?:result|notification)$/, ""))));
  if (matched) return matched;
  if (sourceOnly || action === "sent" && sources.explicit.size > 0) return undefined;
  if (isInitialDispatch(toolMessage, action)) return roleMessages.reduce<NativeToolMessage | undefined>((selected, message) =>
    !selected || message.sequence < selected.sequence ? message : selected, undefined);
  return newest(eligible);
}

async function readBody(agent: NativeAgent, message: NativeToolMessage, source: NativeToolContentSource): Promise<string> {
  let body = message.text;
  const encoder = new TextEncoder();
  let offset = encoder.encode(body).length;
  const id = nativeTranscriptMessageId(agent, message.id);
  while (offset < message.textBytes) {
    const chunk = await source.text(id, offset);
    if (!chunk) throw new Error(t("conversation.collaboration.nativeBodyMissing"));
    body += chunk;
    offset += encoder.encode(chunk).length;
  }
  return isActivityMetadata(body) ? "" : body;
}

async function readCandidate(agent: NativeAgent, messages: readonly NativeToolMessage[], action: NativeToolAction, toolMessage: ToolEvent, sourceOnly: boolean, excluded: Set<string>, source: NativeToolContentSource) {
  while (true) {
    const selected = selectNativeToolMessage(messages.filter((message) => !excluded.has(message.id)), action, toolMessage, sourceOnly);
    if (!selected) return undefined;
    const body = await readBody(agent, selected, source);
    if (body.trim()) return { message: selected, body };
    excluded.add(selected.id);
  }
}

export async function readNativeToolContent(agent: NativeAgent, action: NativeToolAction, toolMessage: ToolEvent, source: NativeToolContentSource = nativeSource): Promise<string> {
  let before: number | undefined;
  let fallback: { message: NativeToolMessage; body: string } | undefined;
  const initialDispatch = isInitialDispatch(toolMessage, action);
  const seekSource = eventSources(toolMessage).explicit.size > 0 || initialDispatch;
  const cursors = new Set<number>();
  const excluded = new Set<string>();
  while (true) {
    const page = await source.page(agent.owner, agent.backend, agent.id, before);
    const selected = await readCandidate(agent, page.items, action, toolMessage, seekSource, excluded, source);
    if (selected) return selected.body;
    if (seekSource && action !== "sent" && (!fallback || initialDispatch)) {
      const candidate = await readCandidate(agent, page.items, action, toolMessage, false, excluded, source);
      if (candidate && (!fallback || initialDispatch && candidate.message.sequence < fallback.message.sequence)) fallback = candidate;
    }
    if (page.nextBefore == null) return fallback?.body ?? "";
    if (cursors.has(page.nextBefore) || before != null && page.nextBefore >= before) throw new Error(t("conversation.collaboration.nativePageNoProgress"));
    cursors.add(page.nextBefore);
    before = page.nextBefore;
  }
}
