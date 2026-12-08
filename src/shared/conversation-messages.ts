import type { MessagePart, WorkbenchMessage, WorkbenchSession } from "./workbench";

export interface ConversationMessage extends WorkbenchMessage {
  /** This slice precedes a live input; only the last slice can be the final answer. */
  continues?: boolean;
}

/** Expand accepted live inputs at their persisted positions in the assistant stream. */
export function conversationMessages(
  session: Pick<WorkbenchSession, "messages">,
): ConversationMessage[] {
  const byId = new Map(session.messages.map((message) => [message.id, message]));
  const inserted = new Set<string>();
  for (const message of session.messages)
    if (message.role === "assistant")
      for (const part of message.parts ?? [])
        if (part.type === "user-message" && byId.get(part.messageId)?.role === "user")
          inserted.add(part.messageId);
  if (!inserted.size) return session.messages;
  const emitted = new Set<string>();
  return session.messages.flatMap((message): ConversationMessage[] => {
    if (inserted.has(message.id)) return [];
    if (
      message.role !== "assistant" ||
      !message.parts?.some((part) => part.type === "user-message")
    )
      return [message];
    const rows: ConversationMessage[] = [];
    let parts: MessagePart[] = [];
    let segmentId = message.id;
    const flush = (last: boolean) => {
      if (!parts.length && !last) return;
      const toolIds = new Set(parts.flatMap((part) => (part.type === "tool" ? [part.toolId] : [])));
      rows.push({
        ...message,
        id: last ? message.id : `${message.id}:before:${segmentId}`,
        parts,
        text: parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
        reasoning: parts.flatMap((part) => (part.type === "reasoning" ? [part.text] : [])).join(""),
        tools: message.tools?.filter((tool) => toolIds.has(tool.id)),
        ...(!last ? { continues: true } : {}),
      });
      parts = [];
    };
    for (const part of message.parts) {
      if (part.type !== "user-message") {
        parts.push(part);
        continue;
      }
      const input = byId.get(part.messageId);
      if (input?.role !== "user" || emitted.has(input.id)) continue;
      flush(false);
      rows.push(input);
      emitted.add(input.id);
      segmentId = input.id;
    }
    flush(true);
    return rows;
  });
}
