import {
  ArrowUpRightIcon,
  BotIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleStopIcon,
  CircleXIcon,
  CodeIcon,
  GlobeIcon,
  ImageOffIcon,
  RouteIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/renderer/components/ui/attachment";
import { Badge } from "@/renderer/components/ui/badge";
import { Button } from "@/renderer/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/renderer/components/ui/code-block";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/renderer/components/ui/dialog";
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
import { nativeAgentStatusLabel, type UIStrings } from "./strings";
import {
  inlineRaster,
  parseToolValue,
  recordedImagePath,
  type ToolDiff,
  type ToolNativeTask,
  type ToolPlan,
  type ToolSearch,
  toolDiffs,
  toolImages,
  toolNativeTask,
  toolPlan,
  toolResultBody,
  toolSearch,
  toolShell,
  toolSubagent,
  toolText,
} from "./tool-details";

type NativeSubagent = NonNullable<ReturnType<typeof toolSubagent>>;

function nativeTraceStatus(status: string, running = false, busy = running) {
  if (["failed", "errored", "notFound"].includes(status)) return "error";
  if (status === "pendingInit") return "pending";
  if (status === "running" || (!status && running)) return busy ? "running" : "pending";
  return undefined;
}

function NativeStatusIcon({ status }: { status: string }) {
  if (status === "completed") return <CircleCheckIcon />;
  if (["failed", "errored", "notFound"].includes(status)) return <CircleXIcon />;
  if (["stopped", "interrupted", "shutdown"].includes(status)) return <CircleStopIcon />;
  return <BotIcon />;
}

function NativeTaskDetails({
  task,
  subagent,
  running,
  busy,
  text,
}: {
  task: ToolNativeTask;
  subagent: NativeSubagent | null;
  running: boolean;
  busy: boolean;
  text: UIStrings;
}) {
  return (
    <section aria-label={text.workProcess}>
      <Trace data-native-task-id={task.id} data-native-status={task.status || undefined}>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine status={nativeTraceStatus(task.status, running, busy)}>
              <TraceIcon>
                <NativeStatusIcon status={task.status} />
              </TraceIcon>
              <TraceTitle>{task.description || subagent?.description || task.id}</TraceTitle>
              {task.status && (
                <TraceDescription>{nativeAgentStatusLabel(task.status, text)}</TraceDescription>
              )}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
            {(subagent?.type || subagent?.model || task.lastTool) && (
              <div className="flex flex-wrap gap-1.5">
                {subagent?.type && <Badge variant="outline">{subagent.type}</Badge>}
                {subagent?.model && <Badge variant="secondary">{subagent.model}</Badge>}
                {task.lastTool && <Badge variant="outline">{task.lastTool}</Badge>}
              </div>
            )}
            {subagent?.prompt && <p className="whitespace-pre-wrap">{subagent.prompt}</p>}
            {task.summary && <p className="whitespace-pre-wrap">{task.summary}</p>}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </section>
  );
}

function NativeSubagentDetails({
  value,
  running,
  busy,
  text,
}: {
  value: NativeSubagent;
  running: boolean;
  busy: boolean;
  text: UIStrings;
}) {
  return (
    <section aria-label={text.childAgent}>
      <Trace>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine
              status={
                value.agents.length === 0 && running ? (busy ? "running" : "pending") : undefined
              }
            >
              <TraceIcon>
                <BotIcon />
              </TraceIcon>
              <TraceTitle>{value.description || text.childAgent}</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
            {(value.type || value.model) && (
              <div className="flex flex-wrap gap-1.5">
                {value.type && <Badge variant="outline">{value.type}</Badge>}
                {value.model && <Badge variant="secondary">{value.model}</Badge>}
              </div>
            )}
            {value.prompt && <p className="whitespace-pre-wrap">{value.prompt}</p>}
            {value.agents.length > 0 && (
              <Trace>
                {value.agents.map((agent) => (
                  <TraceCollapsible
                    key={agent.id}
                    data-native-agent-id={agent.id}
                    data-native-status={agent.status || undefined}
                    defaultOpen
                  >
                    <TraceCollapsibleTrigger>
                      <TraceLine status={nativeTraceStatus(agent.status, false, busy)}>
                        <TraceIcon>
                          <NativeStatusIcon status={agent.status} />
                        </TraceIcon>
                        <TraceTitle>{agent.id}</TraceTitle>
                        {agent.status && (
                          <TraceDescription>
                            {nativeAgentStatusLabel(agent.status, text)}
                          </TraceDescription>
                        )}
                      </TraceLine>
                    </TraceCollapsibleTrigger>
                    <TraceCollapsibleContent keepMounted>
                      {agent.message && <Markdown isAnimating={false}>{agent.message}</Markdown>}
                    </TraceCollapsibleContent>
                  </TraceCollapsible>
                ))}
              </Trace>
            )}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </section>
  );
}

function PlanDetails({ value, busy, text }: { value: ToolPlan; busy: boolean; text: UIStrings }) {
  const completed = value.steps.filter((step) => step.status === "completed").length;
  return (
    <section aria-label={text.plan}>
      <Trace>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine
              status={
                value.steps.some((step) => step.status === "in_progress")
                  ? busy
                    ? "running"
                    : "pending"
                  : undefined
              }
            >
              <TraceIcon>
                <RouteIcon />
              </TraceIcon>
              <TraceTitle>{text.plan}</TraceTitle>
              <TraceDescription>
                {completed}/{value.steps.length}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
            {value.explanation && <p>{value.explanation}</p>}
            <ol className="flex flex-col gap-2">
              {value.steps.map((step, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: native plans may contain identical steps, preserving their supplied order.
                <li key={index} data-native-step-status={step.status}>
                  <TraceLine
                    status={
                      step.status === "in_progress"
                        ? busy
                          ? "running"
                          : "pending"
                        : step.status === "pending"
                          ? "pending"
                          : undefined
                    }
                  >
                    <TraceIcon>
                      {step.status === "completed" ? (
                        <CircleCheckIcon />
                      ) : step.status === "in_progress" ? (
                        <CircleDotIcon />
                      ) : (
                        <CircleIcon />
                      )}
                    </TraceIcon>
                    <TraceTitle className="whitespace-normal">{step.text}</TraceTitle>
                    <span className="sr-only">
                      {step.status === "completed"
                        ? text.planCompleted
                        : step.status === "in_progress"
                          ? text.planInProgress
                          : text.planPending}
                    </span>
                  </TraceLine>
                </li>
              ))}
            </ol>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </section>
  );
}

function SearchDetails({
  value,
  busy,
  text,
}: {
  value: ToolSearch;
  busy: boolean;
  text: UIStrings;
}) {
  const label =
    value.action === "openPage"
      ? text.openPage
      : value.action === "findInPage"
        ? text.findInPage
        : text.webSearch;
  return (
    <section aria-label={label} className="flex flex-col gap-3">
      <Trace>
        <TraceLine status={busy ? "running" : undefined}>
          <TraceIcon>
            <GlobeIcon />
          </TraceIcon>
          <TraceTitle>{label}</TraceTitle>
        </TraceLine>
      </Trace>
      {value.queries.length > 0 && (
        <p className="whitespace-pre-wrap text-sm">{value.queries.join("\n")}</p>
      )}
      {value.page && (
        <a href={value.page} target="_blank" rel="noopener noreferrer" className="break-all">
          {value.page}
        </a>
      )}
      {value.pattern && <p>{value.pattern}</p>}
      {value.sources.length > 0 && (
        <Trace>
          <TraceCollapsible defaultOpen>
            <TraceCollapsibleTrigger>
              <TraceLine>
                <TraceIcon>
                  <GlobeIcon />
                </TraceIcon>
                <TraceTitle>{text.searchSources}</TraceTitle>
                <TraceDescription>{value.sources.length}</TraceDescription>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent keepMounted>
              <Trace>
                {value.sources.map((source) => (
                  <div key={source.url}>
                    <a href={source.url} target="_blank" rel="noopener noreferrer">
                      <TraceLine>
                        <TraceIcon>
                          <GlobeIcon />
                        </TraceIcon>
                        <TraceTitle>{source.title || source.domain || source.url}</TraceTitle>
                        <TraceIcon>
                          <ArrowUpRightIcon />
                        </TraceIcon>
                      </TraceLine>
                    </a>
                    {source.domain && (
                      <p className="text-xs text-muted-foreground">{source.domain}</p>
                    )}
                    {source.snippet && <p className="text-sm">{source.snippet}</p>}
                  </div>
                ))}
              </Trace>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      )}
    </section>
  );
}

function DiffDetails({ value, text }: { value: ToolDiff; text: UIStrings }) {
  const patch = value.lines
    .map((line) => {
      const sign = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
      return `${sign}${line.number ? `${line.number} ` : ""}${line.text}`;
    })
    .join("\n");
  return (
    <CodeBlock size="sm" data-native-diff={value.filename}>
      <CodeBlockHeader>
        <CodeBlockTitle>{value.filename || text.output}</CodeBlockTitle>
        <span className="text-xs tabular-nums">+{value.additions}</span>
        <span className="text-xs tabular-nums">−{value.deletions}</span>
        <CodeBlockActions>
          <CodeBlockCopyButton value={patch} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-96">
        {value.lines.map((line, index) => (
          <CodeBlockLine
            // biome-ignore lint/suspicious/noArrayIndexKey: native diff line order is authoritative and may contain duplicates.
            key={index}
            variant={line.kind === "context" ? "default" : line.kind}
          >
            {line.number && <span className="mr-3 text-muted-foreground">{line.number}</span>}
            {line.text}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function ShellDetails({
  value,
  running,
  busy,
  text,
}: {
  value: NonNullable<ReturnType<typeof toolShell>>;
  running: boolean;
  busy: boolean;
  text: UIStrings;
}) {
  const [open, setOpen] = useState<boolean | undefined>();
  return (
    <Trace data-native-shell data-native-exit-code={value.exitCode}>
      <TraceCollapsible open={open ?? (running && Boolean(value.output))} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine
            status={running ? (busy ? "running" : "pending") : value.exitCode ? "error" : undefined}
          >
            <TraceIcon>
              <TerminalIcon />
            </TraceIcon>
            <TraceTitle>{value.command || text.output}</TraceTitle>
            {!running && value.exitCode !== undefined && (
              <TraceDescription>{`${text.toolExitCode}: ${value.exitCode}`}</TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
          {value.cwd && <p className="font-mono text-xs break-all">{value.cwd}</p>}
          {!running && value.exitCode === undefined && <p>{text.toolExitUnknown}</p>}
          {value.output && (
            <CodeBlock size="sm">
              <CodeBlockActions>
                <CodeBlockCopyButton value={value.output} />
              </CodeBlockActions>
              <CodeBlockContent wrap className="max-h-64">
                {value.output}
              </CodeBlockContent>
            </CodeBlock>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function ToolImage({ src, name, text }: { src: string; name: string; text: UIStrings }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"processing" | "done" | "error">("processing");
  const label = name || text.output;
  const previewLabel = `${text.viewAttachment}: ${label}`;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Attachment data-native-image orientation="vertical" className="w-48" state={state}>
        <AttachmentMedia variant="image">
          {state === "error" ? (
            <ImageOffIcon />
          ) : (
            <img
              src={src}
              alt={label}
              onLoad={() => setState("done")}
              onError={() => {
                setState("error");
                setOpen(false);
              }}
            />
          )}
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle>{label}</AttachmentTitle>
          {state !== "done" && (
            <AttachmentDescription role="status">
              {state === "error" ? text.attachmentFailed : text.importingAttachment}
            </AttachmentDescription>
          )}
        </AttachmentContent>
        {state !== "error" && (
          <DialogTrigger
            render={<AttachmentTrigger />}
            aria-label={previewLabel}
            disabled={state !== "done"}
          />
        )}
      </Attachment>
      <DialogContent showCloseButton={false} className="w-fit sm:max-w-[calc(100vw-2rem)]">
        <DialogTitle className="sr-only">{previewLabel}</DialogTitle>
        <img src={src} alt={label} className="max-h-[80vh] max-w-full object-contain" />
        <DialogClose
          aria-label={text.close}
          render={<Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" />}
        >
          <XIcon />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

function RecordedToolImage({
  name,
  loadImage,
  text,
}: {
  name: string;
  loadImage: () => Promise<string>;
  text: UIStrings;
}) {
  const [state, setState] = useState<{ src?: string; error?: boolean }>({});
  useEffect(() => {
    let active = true;
    setState({});
    void loadImage().then(
      (value) => {
        if (active) {
          const src = inlineRaster(value);
          setState(src ? { src } : { error: true });
        }
      },
      () => {
        if (active) setState({ error: true });
      },
    );
    return () => {
      active = false;
    };
  }, [loadImage]);
  if (state.src) return <ToolImage key={state.src} src={state.src} name={name} text={text} />;
  return (
    <Attachment data-native-image state={state.error ? "error" : "processing"}>
      <AttachmentContent>
        <AttachmentTitle>{name}</AttachmentTitle>
        <AttachmentDescription role="status">
          {state.error ? text.attachmentFailed : text.importingAttachment}
        </AttachmentDescription>
      </AttachmentContent>
    </Attachment>
  );
}

function RawToolValue({ value, label }: { value: unknown; label: string }) {
  const content = toolText(value);
  if (!content) return null;
  return (
    <CodeBlock size="sm" aria-label={label}>
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={content} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-64">
        {content}
      </CodeBlockContent>
    </CodeBlock>
  );
}

export function ToolDetails({
  toolName,
  argsText,
  result,
  text,
  running,
  busy = running,
  loadImage,
}: {
  toolName: string;
  argsText: string;
  result: unknown;
  text: UIStrings;
  running: boolean;
  busy?: boolean;
  loadImage?: () => Promise<string>;
}) {
  const parsed = useMemo(() => {
    const args = parseToolValue(argsText);
    const output = parseToolValue(result);
    return {
      diffs: toolDiffs(toolName, args, output),
      images: toolImages(output),
      shell: toolShell(toolName, args, output),
      subagent: toolSubagent(toolName, args, output),
      nativeTask: toolNativeTask(output),
      plan: toolPlan(toolName, args, output),
      search: toolSearch(toolName, args, output),
      path: recordedImagePath(toolName, args),
      output,
    };
  }, [argsText, result, toolName]);
  const original = toolText(result);
  const body = toolResultBody(parsed.output);
  const special = Boolean(
    parsed.diffs.length ||
      parsed.images.length ||
      parsed.shell ||
      parsed.subagent ||
      parsed.nativeTask ||
      parsed.plan ||
      parsed.search ||
      (parsed.path && loadImage),
  );
  const visibleBody =
    special &&
    !parsed.shell &&
    body &&
    (typeof parsed.output === "string" || body !== toolText(parsed.output))
      ? body
      : "";
  const displayedOutput = parsed.shell?.output ?? visibleBody;
  const rawResult = original && original !== displayedOutput ? result : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {parsed.plan && <PlanDetails value={parsed.plan} busy={busy} text={text} />}
      {parsed.search && <SearchDetails value={parsed.search} busy={busy} text={text} />}
      {parsed.diffs.map((value, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one tool may contain several stateless edits to the same file.
        <DiffDetails key={`${index}-${value.filename}`} value={value} text={text} />
      ))}
      {parsed.shell && (
        <ShellDetails value={parsed.shell} running={running} busy={busy} text={text} />
      )}
      {parsed.nativeTask && (
        <NativeTaskDetails
          task={parsed.nativeTask}
          subagent={parsed.subagent}
          running={running}
          busy={busy}
          text={text}
        />
      )}
      {parsed.subagent && (!parsed.nativeTask || parsed.subagent.agents.length > 0) && (
        <NativeSubagentDetails value={parsed.subagent} running={running} busy={busy} text={text} />
      )}
      {parsed.images.map((image, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: native output order is stable; identical images may appear twice.
        <ToolImage key={`${index}-${image.src}`} {...image} text={text} />
      ))}
      {!running && parsed.path && loadImage && (
        <RecordedToolImage name={parsed.path} loadImage={loadImage} text={text} />
      )}
      {visibleBody && <RawToolValue value={visibleBody} label={text.output} />}
      {special ? (
        (argsText || rawResult !== undefined) && (
          <Trace data-native-raw>
            <TraceCollapsible>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <CodeIcon />
                  </TraceIcon>
                  <TraceTitle>
                    {[argsText && text.input, rawResult !== undefined && text.output]
                      .filter(Boolean)
                      .join(" / ")}
                  </TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
                <RawToolValue value={argsText} label={text.input} />
                <RawToolValue value={rawResult} label={text.output} />
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        )
      ) : (
        <>
          <RawToolValue value={argsText} label={text.input} />
          <RawToolValue value={result} label={text.output} />
        </>
      )}
    </div>
  );
}
