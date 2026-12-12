import type { ConversationMessage } from "@/shared/conversation-messages";
import type {
  MessageNotice,
  SessionProcessStatus,
  WorkbenchMessage,
  WorkbenchSession,
} from "@/shared/workbench";
import { toolNativeStopped } from "./tool-details";

export type RuntimePart =
  | {
      type: "text";
      text: string;
      id?: string;
      providerMetadata?: { oint: { phase?: string; sourceId?: string } };
    }
  | { type: "reasoning"; text: string; id?: string }
  | { type: "notice"; id: string; notice: MessageNotice }
  | {
      type: "tool-call";
      toolCallId: string;
      toolName: string;
      argsText: string;
      result?: string;
      isError?: boolean;
      isPreliminary?: boolean;
    };
type RuntimeContent = RuntimePart[];

/** Preserve native order while omitting empty content and missing tool references. */
export function runtimeMessageContent(message: WorkbenchMessage): RuntimeContent {
  const toolPart = (id: string): RuntimeContent => {
    const tool = message.tools?.find((item) => item.id === id);
    return tool
      ? [
          {
            type: "tool-call",
            toolCallId: tool.id,
            toolName: tool.name,
            argsText: tool.input,
            ...(tool.status !== "running" || tool.output
              ? {
                  result: tool.output,
                  isError: tool.status === "error" && !toolNativeStopped(tool.output),
                  isPreliminary: tool.status === "running",
                }
              : {}),
          },
        ]
      : [];
  };
  if (message.role !== "assistant") return [{ type: "text", text: message.text }];
  const sources = new Map<string, number>();
  const content: RuntimeContent = message.parts?.length
    ? message.parts.flatMap((part, index): RuntimeContent => {
        if (part.type === "user-message") return [];
        if (part.type === "tool") return toolPart(part.toolId);
        if (part.type === "notice") return [part];
        if (part.type === "reasoning") return [{ ...part, id: `reasoning-${index}` }];
        const occurrence = sources.get(part.sourceId ?? "") ?? 0;
        sources.set(part.sourceId ?? "", occurrence + 1);
        return [
          {
            type: "text",
            text: part.text,
            id: part.sourceId ? `${part.sourceId}:${occurrence}` : `text-${index}`,
            ...(part.phase || part.sourceId
              ? {
                  providerMetadata: {
                    oint: {
                      ...(part.phase ? { phase: part.phase } : {}),
                      ...(part.sourceId ? { sourceId: part.sourceId } : {}),
                    },
                  },
                }
              : {}),
          },
        ];
      })
    : [
        ...(message.reasoning ? [{ type: "reasoning" as const, text: message.reasoning }] : []),
        ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
        ...(message.tools ?? []).flatMap((tool) => toolPart(tool.id)),
      ];
  return content.filter((part) =>
    part.type === "text" || part.type === "reasoning" ? Boolean(part.text.trim()) : true,
  );
}

/** Only an explicit native commentary phase is process text. */
export function isCommentaryPart(part: RuntimePart): boolean {
  return part.type === "text" && part.providerMetadata?.oint?.phase === "commentary";
}

/** A final answer is explicit, or the trailing answer after a successful native turn. */
export function finalAnswerStart(message: ConversationMessage | undefined): number | undefined {
  if (message?.continues) return undefined;
  if (message?.role !== "assistant" || (message.outcome && message.outcome !== "completed"))
    return undefined;
  const parts = runtimeMessageContent(message);
  let start = parts.length;
  while (start > 0) {
    const part = parts[start - 1];
    if (part?.type !== "text" || isCommentaryPart(part)) break;
    start--;
  }
  if (start === parts.length) return undefined;
  const explicit = parts.findIndex(
    (part, index) =>
      index >= start &&
      part.type === "text" &&
      part.providerMetadata?.oint?.phase === "final_answer",
  );
  if (explicit >= 0) return explicit;
  if (message.outcome !== "completed") return undefined;
  // Claude and Pi preserve assistant-message boundaries without claiming a
  // final phase. Only after success can the last message be the final answer.
  const tail = parts.at(-1);
  const source = tail?.type === "text" ? tail.providerMetadata?.oint?.sourceId : undefined;
  if (typeof source === "string" && source) {
    while (start < parts.length - 1) {
      const part = parts[start];
      if (part?.type === "text" && part.providerMetadata?.oint?.sourceId === source) break;
      start++;
    }
  }
  return start;
}

/** Copy the final answer body; fall back to all visible text when no final answer is defined. */
export function messageCopyText(message: WorkbenchMessage): string {
  const parts = runtimeMessageContent(message);
  const start = finalAnswerStart(message);
  return (
    (start === undefined ? parts : parts.slice(start))
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n") || message.text
  );
}

export function formatRunDuration(milliseconds: number, language: "zh-CN" | "en-US"): string {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return language === "zh-CN"
    ? `用时${days ? `${days}天` : ""}${days || hours ? `${hours}小时` : ""}${minutes || hours || days ? `${minutes}分` : ""}${seconds}秒`
    : `Took ${days ? `${days}d ` : ""}${days || hours ? `${hours}h ` : ""}${minutes || hours || days ? `${minutes}m ` : ""}${seconds}s`;
}

export function processOwnsRunStatus(
  message: WorkbenchMessage | undefined,
  processStatus?: SessionProcessStatus,
): boolean {
  if (message?.outcome) return false;
  const parts = message ? runtimeMessageContent(message) : [];
  if (processStatus)
    return parts.some(
      (part) =>
        part.type === "notice" &&
        part.notice.status === "running" &&
        ((processStatus.phase === "compacting" && part.notice.kind === "compaction") ||
          (processStatus.phase === "retrying" && part.notice.kind === "retry")),
    );
  if (parts.at(-1)?.type === "reasoning") return true;
  // Parallel tools can finish out of order. The trailing group owns the
  // activity indicator only while at least one real native call is pending.
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    if (part?.type !== "tool-call") break;
    if (
      !part.isError &&
      !toolNativeStopped(part.result) &&
      message?.tools?.some((tool) => tool.id === part.toolCallId && tool.status === "running")
    )
      return true;
  }
  return false;
}

export function currentAssistant(session: WorkbenchSession): WorkbenchMessage | undefined {
  if (!session.activeTurnId) return undefined;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index];
    if (message?.role === "assistant" && message.turnId === session.activeTurnId) return message;
  }
  return undefined;
}
