import type {
  AttachmentAdapter,
  CompleteAttachment,
  Attachment as RuntimeAttachment,
  ThreadMessageLike,
} from "@assistant-ui/react";
import type {
  Attachment,
  WorkbenchApi,
  WorkbenchMessage,
  WorkbenchSession,
} from "@/shared/workbench";
import { isActive } from "./strings";

export function toRuntimeAttachment(attachment: Attachment): CompleteAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    type: attachment.mimeType.startsWith("image/") ? "image" : "file",
    contentType: attachment.mimeType,
    status: { type: "complete" },
    content: [{ type: "data", name: "oint-attachment", data: attachment }],
  };
}

export function nativeAttachment(
  attachment: Pick<RuntimeAttachment, "content">,
): Attachment | undefined {
  const part = attachment.content?.find(
    (part) => part.type === "data" && part.name === "oint-attachment",
  );
  return part?.type === "data" ? (part.data as Attachment) : undefined;
}

export function createAttachmentAdapter(
  api: WorkbenchApi,
  reportError: (error: unknown) => void,
  onImported?: (attachment: Attachment, file: File) => void,
): AttachmentAdapter {
  return {
    accept: "*",
    async *add({ file }) {
      const pending = {
        id: crypto.randomUUID(),
        name: file.name,
        file,
        contentType: file.type,
        type: file.type.startsWith("image/") ? "image" : "file",
      };
      yield { ...pending, status: { type: "running", reason: "uploading", progress: 0 } };
      try {
        if (file.size > 20 * 1024 * 1024)
          throw new Error("附件不能超过 20 MB。 / Attachments must be under 20 MB.");
        const path = api.filePath(file);
        const imported = path
          ? (await api.importAttachments([path]))[0]
          : await api.importAttachmentData(
              file.name || "image.png",
              new Uint8Array(await file.arrayBuffer()),
            );
        if (!imported) throw new Error("附件导入失败。 / Attachment import failed.");
        onImported?.(imported, file);
        yield {
          ...pending,
          content: toRuntimeAttachment(imported).content,
          status: { type: "requires-action", reason: "composer-send" },
        };
      } catch (error) {
        reportError(error);
        yield {
          ...pending,
          status: { type: "incomplete", reason: "error", message: String(error) },
        };
      }
    },
    async send(attachment) {
      if (!nativeAttachment(attachment))
        throw new Error("附件尚未导入。 / Attachment not imported.");
      return { ...attachment, status: { type: "complete" }, content: attachment.content ?? [] };
    },
    async remove() {
      /* Imported files can be referenced by a sent message or another draft. */
    },
  };
}

export function toRuntimeMessage(
  message: WorkbenchMessage,
  session: WorkbenchSession,
): ThreadMessageLike {
  const toolPart = (id: string) => {
    const tool = message.tools?.find((item) => item.id === id);
    return tool
      ? [
          {
            type: "tool-call" as const,
            toolCallId: tool.id,
            toolName: tool.name,
            argsText: tool.input,
            ...(tool.status !== "running" || tool.output
              ? {
                  result: tool.output,
                  isError: tool.status === "error",
                  isPreliminary: tool.status === "running",
                }
              : {}),
          },
        ]
      : [];
  };
  const content: Exclude<ThreadMessageLike["content"], string> =
    message.role === "assistant"
      ? message.parts?.length
        ? message.parts.flatMap(
            (part): Exclude<ThreadMessageLike["content"], string> =>
              part.type === "tool" ? toolPart(part.toolId) : [part],
          )
        : [
            ...(message.reasoning ? [{ type: "reasoning" as const, text: message.reasoning }] : []),
            ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
            ...(message.tools ?? []).flatMap((tool) => toolPart(tool.id)),
          ]
      : [{ type: "text", text: message.text }];
  const current = Boolean(message.turnId && message.turnId === session.activeTurnId);
  return {
    id: message.id,
    role: message.role,
    createdAt: new Date(message.createdAt),
    content,
    ...(message.role === "assistant"
      ? {
          status:
            current && isActive(session.status)
              ? { type: "running" as const }
              : message.outcome && message.outcome !== "completed"
                ? { type: "incomplete" as const, reason: message.outcome }
                : { type: "complete" as const, reason: "stop" as const },
        }
      : {}),
    attachments: message.attachments?.map(toRuntimeAttachment),
    metadata: { custom: { native: message }, ...(message.turnId ? { runId: message.turnId } : {}) },
  };
}
