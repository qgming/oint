import { Children, createContext, type ReactNode, useContext } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/renderer/components/ui/tooltip";

const CompactAvatarsContext = createContext(false);

export function SubagentStatusDot({ status }: { status: string }) {
  const state = ["failed", "errored", "error", "notFound"].includes(status)
    ? "failed"
    : status === "completed"
      ? "completed"
      : ["cancelled", "stopped", "shutdown"].includes(status)
        ? "cancelled"
        : [
              "running",
              "queued",
              "pendingInit",
              "waiting-child",
              "waiting-approval",
              "stopping",
            ].includes(status)
          ? "running"
          : "unconfirmed";
  return <span aria-hidden="true" className="wb-subagent-status" data-state={state} />;
}

/** A conversation entry opens its agent in the inspector; details live there. */
export function SubagentAvatar({
  title,
  description,
  icon,
  status,
  onClick,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  status: string;
  onClick(): void;
}) {
  const compact = useContext(CompactAvatarsContext);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="unstyled"
            size="unstyled"
            className="wb-subagent-button"
            data-subagent-avatar=""
            data-compact={compact}
            aria-label={`${title} · ${description}`}
            aria-controls="workbench-inspector"
            onClick={onClick}
          />
        }
      >
        <span className="wb-subagent-avatar">
          {icon}
          <SubagentStatusDot status={status} />
        </span>
        {!compact && (
          <span className="wb-subagent-instruction" aria-hidden="true">
            {title}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent role="tooltip" className="flex-col items-start gap-1">
        <span className="whitespace-pre-wrap break-words">{title}</span>
        <span className="opacity-75">{description}</span>
      </TooltipContent>
    </Tooltip>
  );
}

export function SubagentAvatars({ children, label }: { children: ReactNode; label: string }) {
  const compact = Children.toArray(children).length > 3;
  return (
    <CompactAvatarsContext value={compact}>
      <fieldset aria-label={label} className="wb-subagent-avatars" data-compact={compact}>
        {children}
      </fieldset>
    </CompactAvatarsContext>
  );
}
