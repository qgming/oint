import { ArrowUpToLine, Clock3, FileText, LoaderCircle } from "lucide-react";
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
  reportError,
}: {
  messages: QueuedMessage[];
  sessionId: string;
  api: WorkbenchApi;
  text: UIStrings;
  disabled: boolean;
  reportError(error: unknown): void;
}) {
  const [pending, setPending] = useState<string>();
  const busy = useRef(false);
  async function send(id: string, action: "now" | "next") {
    if (busy.current || disabled) return;
    busy.current = true;
    setPending(id);
    try {
      await api.sendQueuedMessage(sessionId, id, action);
    } catch (error) {
      reportError(error);
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }
  if (!messages.length) return null;
  return (
    <ol className="wb-queued-messages" aria-label={text.queuedMessages}>
      {messages.map((message) => (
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
                    aria-label={text.sendNow}
                    disabled={disabled || Boolean(pending)}
                  />
                }
                onClick={() => void send(message.id, "now")}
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
                    disabled={disabled || Boolean(pending)}
                  />
                }
                onClick={() => void send(message.id, "next")}
              >
                <Clock3 />
              </TooltipTrigger>
              <TooltipContent>{text.sendQueued}</TooltipContent>
            </Tooltip>
          </div>
        </li>
      ))}
    </ol>
  );
}
