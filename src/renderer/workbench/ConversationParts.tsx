import {
  Brain,
  Check,
  CircleAlert,
  CircleMinus,
  LoaderCircle,
  Terminal,
  Wrench,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/renderer/components/ui/trace";
import type { WorkbenchMessage, WorkbenchSession } from "@/shared/workbench";
import {
  currentAssistant,
  finalAnswerStart,
  formatRunDuration,
  type RuntimePart,
  runtimeMessageContent,
} from "./conversation-runtime";
import { isActive, statusLabel, strings, type UIStrings } from "./strings";
import { isSubagentTool, SubagentNavigationContext } from "./subagents";
import { ToolDetails } from "./ToolDetails";
import { toolNativeStopped } from "./tool-details";

export const ToolImagePreviewContext = createContext<
  ((toolId: string) => Promise<string>) | undefined
>(undefined);
type ToolPart = Extract<RuntimePart, { type: "tool-call" }>;

function NativeTool({
  part,
  message,
  session,
  text,
  finalHistory,
}: {
  part: ToolPart;
  message: WorkbenchMessage;
  session?: WorkbenchSession;
  text: UIStrings;
  finalHistory: boolean;
}) {
  const preview = useContext(ToolImagePreviewContext);
  const inspect = useContext(SubagentNavigationContext);
  const tool = message.tools?.find((item) => item.id === part.toolCallId);
  const current = !session || currentAssistant(session)?.id === message.id;
  const stopped =
    toolNativeStopped(part.result) ||
    (tool?.status === "running" && message.outcome === "cancelled");
  const failed = !stopped && tool?.status === "error";
  const outstanding = Boolean(
    !stopped &&
      tool?.status === "running" &&
      current &&
      !message.outcome &&
      (!session || isActive(session.status)),
  );
  const animatedRunning =
    outstanding &&
    !finalHistory &&
    (!session || (session.status === "running" && !session.processStatus));
  const unconfirmed = tool?.status === "running" && !outstanding && !stopped;
  const pending = outstanding && !animatedRunning;
  const label = animatedRunning
    ? text.toolRunning
    : stopped
      ? text.processInterrupted
      : failed
        ? text.processFailed
        : pending
          ? text.working
          : unconfirmed
            ? text.toolUnconfirmed
            : text.planCompleted;
  const Icon = animatedRunning
    ? LoaderCircle
    : stopped || unconfirmed || pending
      ? CircleMinus
      : failed
        ? CircleAlert
        : Check;
  const loadImage = useMemo(
    () => (preview && tool?.status === "completed" ? () => preview(part.toolCallId) : undefined),
    [preview, part.toolCallId, tool?.status],
  );
  return (
    <TraceCollapsible
      data-native-tool-id={part.toolCallId}
      data-native-tool-name={part.toolName}
      data-part-type="tool"
      data-activity-status={animatedRunning ? "running" : pending ? "pending" : undefined}
      data-native-status={
        outstanding
          ? "running"
          : stopped
            ? "cancelled"
            : failed
              ? "error"
              : unconfirmed
                ? "unconfirmed"
                : "completed"
      }
    >
      <TraceCollapsibleTrigger>
        <TraceLine
          status={animatedRunning ? "running" : failed ? "error" : pending ? "pending" : undefined}
        >
          <TraceIcon>
            <Icon className={animatedRunning ? "animate-spin" : undefined} />
          </TraceIcon>
          <TraceTitle>
            {label} · <b>{part.toolName}</b>
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      {tool && session && inspect && isSubagentTool(tool) && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => inspect({ kind: "native", sessionId: session.id, toolId: tool.id })}
        >
          {text.viewExecution}
        </Button>
      )}
      <TraceCollapsibleContent>
        <ToolDetails
          toolName={part.toolName}
          argsText={part.argsText}
          result={part.result}
          text={text}
          running={outstanding}
          busy={animatedRunning}
          loadImage={loadImage}
        />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function ReasoningRow({
  children,
  running,
  text,
}: {
  children: string;
  running: boolean;
  text: UIStrings;
}) {
  const [open, setOpen] = useState<boolean>();
  return (
    <TraceCollapsible data-part-type="reasoning" open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>
            <Brain />
          </TraceIcon>
          <TraceTitle>{running ? text.thinking : text.reasoning}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Markdown isAnimating={running}>{children}</Markdown>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function ToolGroup({
  children,
  count,
  running,
  text,
}: {
  children: ReactNode;
  count: number;
  running: boolean;
  text: UIStrings;
}) {
  return (
    <TraceCollapsible data-part-type="tool-group" data-tool-group="" data-tool-count={count}>
      <TraceCollapsibleTrigger>
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>{running ? <LoaderCircle className="animate-spin" /> : <Wrench />}</TraceIcon>
          <TraceTitle>
            {count} {count === 1 ? text.toolCountOne : text.toolCount}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>{children}</Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function FinalProcess({
  message,
  session,
  children,
  text,
}: {
  message: WorkbenchMessage;
  session?: WorkbenchSession;
  children: ReactNode;
  text: UIStrings;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const running = Boolean(
    session && isActive(session.status) && currentAssistant(session)?.id === message.id,
  );
  const startedAt = message.turnId
    ? session?.messages.find((item) => item.role === "user" && item.turnId === message.turnId)
        ?.createdAt
    : undefined;
  useEffect(() => {
    if (!running || message.completedAt !== undefined || startedAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, message.completedAt, startedAt]);
  const endedAt = message.completedAt ?? (running ? now : undefined);
  const title =
    startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt
      ? formatRunDuration(endedAt - startedAt, text === strings("zh-CN") ? "zh-CN" : "en-US")
      : text.workProcess;
  return (
    <Trace data-part-type="final-process" data-final-process="">
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="ml-0 border-l-0 pl-0">
          <Trace>{children}</Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function Parts({
  parts,
  offset = 0,
  message,
  session,
  text,
  finalHistory = false,
}: {
  parts: RuntimePart[];
  offset?: number;
  message: WorkbenchMessage;
  session?: WorkbenchSession;
  text: UIStrings;
  finalHistory?: boolean;
}) {
  const nodes: ReactNode[] = [];
  const current = Boolean(
    !message.outcome &&
      session &&
      isActive(session.status) &&
      currentAssistant(session)?.id === message.id,
  );
  const busy = current && session?.status === "running" && !session.processStatus;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part) continue;
    const key = `${message.id}:${offset + index}`;
    if (part.type === "text") {
      nodes.push(
        <Markdown key={part.id ?? key} isAnimating={busy && !finalHistory}>
          {part.text}
        </Markdown>,
      );
    } else if (part.type === "reasoning") {
      const reasoning = [part.text];
      while (parts[index + 1]?.type === "reasoning") {
        const next = parts[++index];
        if (next?.type === "reasoning") reasoning.push(next.text);
      }
      const running = busy && !finalHistory && index === parts.length - 1;
      nodes.push(
        <Trace key={key}>
          <ReasoningRow running={running} text={text}>
            {reasoning.join("\n\n")}
          </ReasoningRow>
        </Trace>,
      );
    } else {
      const tools = [part];
      while (parts[index + 1]?.type === "tool-call") {
        const next = parts[++index];
        if (next?.type === "tool-call") tools.push(next);
      }
      const children = tools.map((tool) => (
        <NativeTool
          key={tool.toolCallId}
          part={tool}
          message={message}
          session={session}
          text={text}
          finalHistory={finalHistory}
        />
      ));
      const running =
        !finalHistory &&
        busy &&
        tools.some((item) =>
          message.tools?.some((tool) => tool.id === item.toolCallId && tool.status === "running"),
        );
      nodes.push(
        <Trace key={key}>
          {tools.length > 1 ? (
            <ToolGroup count={tools.length} running={running} text={text}>
              {children}
            </ToolGroup>
          ) : (
            children
          )}
        </Trace>,
      );
    }
  }
  return <>{nodes}</>;
}

export function MessageContent({
  message,
  text,
  session,
  historyExtra,
}: {
  message: WorkbenchMessage;
  text: UIStrings;
  session?: WorkbenchSession;
  historyExtra?: ReactNode;
}) {
  const parts = runtimeMessageContent(message);
  const finalStart = finalAnswerStart(message);
  return (
    <>
      {finalStart !== undefined && (finalStart > 0 || historyExtra) && (
        <FinalProcess message={message} session={session} text={text}>
          <Parts
            parts={parts.slice(0, finalStart)}
            message={message}
            session={session}
            text={text}
            finalHistory
          />
          {historyExtra}
        </FinalProcess>
      )}
      <Parts
        parts={finalStart === undefined ? parts : parts.slice(finalStart)}
        offset={finalStart ?? 0}
        message={message}
        session={session}
        text={text}
      />
    </>
  );
}

export function ConversationRunStatus({
  session,
  text,
}: {
  session: WorkbenchSession;
  text: UIStrings;
}) {
  if (!isActive(session.status)) return null;
  const tail = currentAssistant(session);
  const responding = tail && runtimeMessageContent(tail).at(-1)?.type === "text";
  const phase = session.processStatus?.phase;
  const label =
    session.status !== "running"
      ? statusLabel(session.status, text === strings("zh-CN") ? "zh-CN" : "en-US")
      : phase === "compacting"
        ? text.compacting
        : phase === "retrying"
          ? text.retrying
          : phase === "requesting"
            ? text.requesting
            : responding
              ? text.responding
              : text.thinking;
  return (
    <Trace role="status" data-part-type="run-status">
      <TraceLine status={session.status === "running" ? "running" : "pending"}>
        <TraceIcon>
          {session.status === "running" ? <LoaderCircle className="animate-spin" /> : <Terminal />}
        </TraceIcon>
        <TraceTitle>{label}</TraceTitle>
      </TraceLine>
    </Trace>
  );
}
