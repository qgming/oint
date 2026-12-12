import {
  Bot,
  Brain,
  CircleAlert,
  CircleDot,
  CircleMinus,
  CircleStop,
  FilePenLine,
  FilePlus2,
  FileText,
  Globe,
  Images,
  Link,
  ListTodo,
  LoaderCircle,
  NotebookPen,
  Plug,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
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
import type { WorkbenchMessage, WorkbenchSession } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { ConversationActivity } from "./ConversationNotice";
import {
  currentAssistant,
  finalAnswerStart,
  formatRunDuration,
  type RuntimePart,
  runtimeMessageContent,
} from "./conversation-runtime";
import { DelegationCard } from "./DelegationCard";
import { SubagentAvatar, SubagentAvatars } from "./SubagentAvatar";
import { isActive, nativeAgentStatusLabel, statusLabel, strings, type UIStrings } from "./strings";
import {
  DelegationTasksContext,
  delegatedToolTasks,
  nativeAgents,
  SubagentNavigationContext,
} from "./subagents";
import { ToolDetails } from "./ToolDetails";
import { isImageTool, type ToolSubjectKind, toolNativeStopped, toolSubject } from "./tool-details";

export const ToolImagePreviewContext = createContext<
  ((toolId: string) => Promise<string>) | undefined
>(undefined);
type ToolPart = Extract<RuntimePart, { type: "tool-call" }>;

const toolIcons: Record<ToolSubjectKind, typeof Terminal> = {
  terminal: Terminal,
  read: FileText,
  write: FilePlus2,
  edit: FilePenLine,
  search: Search,
  web: Globe,
  fetch: Link,
  plan: ListTodo,
  agent: Bot,
  image: Images,
  notebook: NotebookPen,
  mcp: Plug,
  tool: Wrench,
};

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
  const tool = message.tools?.find((item) => item.id === part.toolCallId);
  const subject = useMemo(
    () => toolSubject(part.toolName, part.argsText ?? "", part.result),
    [part.toolName, part.argsText, part.result],
  );
  const image = subject.kind === "image";
  const [expanded, setExpanded] = useState<boolean>();
  const completedImage = image && tool?.status === "completed";
  const current =
    !session || Boolean(session.activeTurnId && session.activeTurnId === message.turnId);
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
            : "";
  const StatusIcon = animatedRunning
    ? LoaderCircle
    : stopped
      ? CircleStop
      : failed
        ? CircleAlert
        : pending
          ? CircleDot
          : unconfirmed
            ? CircleMinus
            : undefined;
  const ToolIcon = toolIcons[subject.kind];
  const title = image
    ? part.toolName === "imageGeneration"
      ? text.imageGenerated
      : tool?.status === "running"
        ? text.imageViewing
        : text.imageViewed
    : subject.kind === "plan"
      ? text.plan
      : subject.kind === "agent" && !subject.title
        ? text.childAgent
        : subject.kind === "web" && !subject.title
          ? text.webSearch
          : subject.title || part.toolName;
  const loadImage = useMemo(
    () => (preview && tool?.status === "completed" ? () => preview(part.toolCallId) : undefined),
    [preview, part.toolCallId, tool?.status],
  );
  return (
    <TraceCollapsible
      open={expanded ?? completedImage}
      onOpenChange={setExpanded}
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
            <ToolIcon />
          </TraceIcon>
          <TraceTitle>{title}</TraceTitle>
          {subject.kind === "edit" &&
          subject.additions !== undefined &&
          subject.deletions !== undefined ? (
            <span className="flex shrink-0 items-center gap-1.5" data-tool-diff-count>
              <span className="wb-diff-count" data-kind="added">
                +{subject.additions}
              </span>
              <span className="wb-diff-count" data-kind="removed">
                −{subject.deletions}
              </span>
            </span>
          ) : (
            subject.kind !== "image" &&
            subject.detail && <TraceDescription>{subject.detail}</TraceDescription>
          )}
          {subject.exitCode !== undefined && subject.exitCode !== 0 && (
            <TraceDescription>{`${text.toolExitCode}: ${subject.exitCode}`}</TraceDescription>
          )}
          {StatusIcon && (
            <span
              className="flex size-4 shrink-0 items-center justify-center"
              data-tool-state={
                animatedRunning
                  ? "running"
                  : stopped
                    ? "stopped"
                    : failed
                      ? "error"
                      : pending
                        ? "pending"
                        : "unconfirmed"
              }
              title={label}
            >
              <StatusIcon className={animatedRunning ? "animate-spin" : undefined} />
              <span className="sr-only">{label}</span>
            </span>
          )}
        </TraceLine>
      </TraceCollapsibleTrigger>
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
        <Trace className="gap-3">{children}</Trace>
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
    ? (session?.turns?.find((turn) => turn.id === message.turnId)?.createdAt ??
      session?.messages.find((item) => item.role === "user" && item.turnId === message.turnId)
        ?.createdAt)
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
        <TraceCollapsibleContent className="ml-0 border-l-0 pl-0 text-foreground">
          <Trace className="gap-3">{children}</Trace>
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
  reportError,
  finalHistory = false,
}: {
  parts: RuntimePart[];
  offset?: number;
  message: WorkbenchMessage;
  session?: WorkbenchSession;
  text: UIStrings;
  reportError(error: unknown): void;
  finalHistory?: boolean;
}) {
  const nodes: ReactNode[] = [];
  const inspect = useContext(SubagentNavigationContext);
  const tasks = useContext(DelegationTasksContext);
  const native = useMemo(() => (session ? nativeAgents(session) : []), [session]);
  const agentsFor = (part: RuntimePart | undefined) => {
    const entries = new Map<string, ReactNode>();
    if (!inspect || !session || part?.type !== "tool-call") return entries;
    const tool = message.tools?.find((item) => item.id === part.toolCallId);
    if (!tool) return entries;
    for (const task of delegatedToolTasks(tool, tasks)) {
      const id = `child:${task.childSessionId}`;
      entries.set(
        id,
        <DelegationCard
          key={id}
          task={task}
          language={text === strings("zh-CN") ? "zh-CN" : "en-US"}
          onSelect={(sessionId) => inspect({ kind: "child", sessionId })}
        />,
      );
    }
    for (const entry of native.filter((entry) => entry.tools.some((item) => item.id === tool.id))) {
      const id = `native:${entry.id}`;
      entries.set(
        id,
        <div
          key={id}
          className="shrink-0"
          data-native-agent-id={entry.id}
          data-native-status={entry.status}
        >
          <SubagentAvatar
            title={entry.instruction || entry.title}
            description={
              entry.status === "unconfirmed"
                ? text.toolUnconfirmed
                : nativeAgentStatusLabel(entry.status, text)
            }
            icon={<AgentIcon backend={session.backend} size={18} />}
            status={entry.status}
            onClick={() => inspect({ kind: "native", sessionId: session.id, toolId: entry.id })}
          />
        </div>,
      );
    }
    return entries;
  };
  const agentParts = new Map(
    parts
      .filter((part) => part.type === "tool-call")
      .map((part) => [part.toolCallId, agentsFor(part)]),
  );
  const isAgentPart = (part: RuntimePart | undefined) =>
    part?.type === "tool-call" && Boolean(agentParts.get(part.toolCallId)?.size);
  const imageParts = useMemo(
    () =>
      new Set(
        parts
          .filter(
            (part) =>
              part.type === "tool-call" && isImageTool(part.toolName, part.argsText, part.result),
          )
          .map((part) => (part.type === "tool-call" ? part.toolCallId : "")),
      ),
    [parts],
  );
  const isImagePart = (part: RuntimePart | undefined) =>
    part?.type === "tool-call" && imageParts.has(part.toolCallId);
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
    } else if (part.type === "notice") {
      nodes.push(
        <ConversationActivity
          key={part.id}
          notice={part.notice}
          text={text}
          reportError={reportError}
        />,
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
    } else if (isAgentPart(part)) {
      const agents = new Map(agentParts.get(part.toolCallId));
      while (isAgentPart(parts[index + 1])) {
        const next = parts[++index];
        if (next?.type === "tool-call")
          for (const [id, node] of agentParts.get(next.toolCallId) ?? []) agents.set(id, node);
      }
      nodes.push(
        <SubagentAvatars key={key} label={text.subagents}>
          {[...agents.values()]}
        </SubagentAvatars>,
      );
    } else {
      const tools = [part];
      while (
        !isImagePart(part) &&
        parts[index + 1]?.type === "tool-call" &&
        !isAgentPart(parts[index + 1]) &&
        !isImagePart(parts[index + 1])
      ) {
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
  reportError = console.error,
}: {
  message: WorkbenchMessage;
  text: UIStrings;
  session?: WorkbenchSession;
  historyExtra?: ReactNode;
  reportError?(error: unknown): void;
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
            reportError={reportError}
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
        reportError={reportError}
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
