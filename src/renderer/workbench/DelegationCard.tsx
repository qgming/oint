import { ChevronRight, Square } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/renderer/components/ui/trace";
import { BACKEND_LABELS, type DelegationTask } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { isActive, statusLabel, type UIStrings } from "./strings";
import { SubagentNavigationContext } from "./subagents";

function taskTraceStatus(status: DelegationTask["status"]) {
  if (status === "failed") return "error";
  if (status === "running" || status === "stopping") return "running";
  if (status === "queued" || status === "waiting-approval") return "pending";
  return undefined;
}

export function DelegationCard({
  task,
  finalHistory = false,
  language,
  text,
  onSelect,
  onStop,
}: {
  task: DelegationTask;
  finalHistory?: boolean;
  language: string;
  text: UIStrings;
  onSelect: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const inspect = useContext(SubagentNavigationContext);
  const [open, setOpen] = useState(!finalHistory && task.status === "failed");
  const previousTask = useRef({ id: task.id, status: task.status, finalHistory });
  useEffect(() => {
    if (previousTask.current.id !== task.id || (finalHistory && !previousTask.current.finalHistory))
      setOpen(!finalHistory && task.status === "failed");
    else if (!finalHistory && previousTask.current.status !== "failed" && task.status === "failed")
      setOpen(true);
    previousTask.current = { id: task.id, status: task.status, finalHistory };
  }, [task.id, task.status, finalHistory]);
  const active = isActive(task.status);
  const status = statusLabel(task.status, language);
  return (
    <Trace
      data-task-id={task.id}
      data-child-session-id={task.childSessionId}
      data-native-status={task.status}
    >
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <TraceCollapsibleTrigger>
            <TraceLine status={taskTraceStatus(task.status)}>
              <TraceIcon>
                <AgentIcon backend={task.backend} size={16} />
              </TraceIcon>
              <TraceTitle>{task.task}</TraceTitle>
              <TraceDescription>
                {BACKEND_LABELS[task.backend]} · {status}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                inspect
                  ? inspect({ kind: "child", sessionId: task.childSessionId })
                  : onSelect(task.childSessionId)
              }
            >
              {inspect ? text.viewExecution : text.openChild}
              <ChevronRight aria-hidden />
            </Button>
            {active && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => onStop(task.childSessionId)}
                disabled={task.status === "stopping"}
              >
                <Square aria-hidden />
                {text.stopChild}
              </Button>
            )}
          </div>
        </div>
        <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
          <div>
            <p className="text-xs text-muted-foreground">{text.delegation}</p>
            <p className="whitespace-pre-wrap">{task.task}</p>
          </div>
          {task.result && (
            <div>
              <p className="text-xs text-muted-foreground">{text.result}</p>
              <Markdown isAnimating={false}>{task.result}</Markdown>
            </div>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
