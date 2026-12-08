import { ArrowUpToLine, Clock3, FileText, LoaderCircle, Pencil, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/renderer/components/ui/tooltip";
import type { QueuedMessage, WorkbenchApi } from "@/shared/workbench";
import type { UIStrings } from "./strings";

export function QueuedMessages({
  messages,
  sessionId,
  api,
  text,
  disabled,
  sendDisabled,
  onEdit,
  reportError,
}: {
  messages: QueuedMessage[];
  sessionId: string;
  api: WorkbenchApi;
  text: UIStrings;
  disabled: boolean;
  sendDisabled: boolean;
  onEdit(message: QueuedMessage): void;
  reportError(error: unknown): void;
}) {
  const [pending, setPending] = useState<string>();
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const busy = useRef(false);
  async function perform(id: string, action: "now" | "next" | "edit" | "delete") {
    if (busy.current || disabled) return;
    if ((action === "now" || action === "next") && sendDisabled) return;
    busy.current = true;
    setPending(id);
    try {
      if (action === "edit" || action === "delete") {
        const message = await api.removeQueuedMessage(sessionId, id);
        setRemoved((previous) => new Set([...previous, id]));
        if (action === "edit" && message) onEdit(message);
      } else await api.sendQueuedMessage(sessionId, id, action);
    } catch (error) {
      reportError(error);
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }
  const visible = messages.filter((message) => !removed.has(message.id));
  if (!visible.length) return null;
  return (
    <ol className="wb-queued-messages" aria-label={text.queuedMessages}>
      {visible.map((message) => (
        <li key={message.id} className="wb-queued-message" data-queued-message-id={message.id}>
          <div className="wb-queued-message-copy">
            {message.text && <p title={message.text}>{message.text}</p>}
            {message.attachments.length > 0 && (
              <span>
                <FileText size={12} />
                {message.attachments.map((item) => item.name).join(" · ")}
              </span>
            )}
          </div>
          <div className="wb-queued-message-actions">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={text.editQueuedMessage}
                    disabled={disabled || Boolean(pending)}
                  />
                }
                onClick={() => void perform(message.id, "edit")}
              >
                <Pencil />
              </TooltipTrigger>
              <TooltipContent>{text.editQueuedMessage}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={text.sendNow}
                    disabled={disabled || sendDisabled || Boolean(pending)}
                  />
                }
                onClick={() => void perform(message.id, "now")}
              >
                {pending === message.id ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <ArrowUpToLine />
                )}
              </TooltipTrigger>
              <TooltipContent>{text.sendNow}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={text.sendQueued}
                    disabled={disabled || sendDisabled || Boolean(pending)}
                  />
                }
                onClick={() => void perform(message.id, "next")}
              >
                <Clock3 />
              </TooltipTrigger>
              <TooltipContent>{text.sendQueued}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={text.deleteQueuedMessage}
                    disabled={disabled || Boolean(pending)}
                  />
                }
                onClick={() => void perform(message.id, "delete")}
              >
                <Trash2 />
              </TooltipTrigger>
              <TooltipContent>{text.deleteQueuedMessage}</TooltipContent>
            </Tooltip>
          </div>
        </li>
      ))}
    </ol>
  );
}
