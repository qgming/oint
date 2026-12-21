import { cleanup, computed, Image, effect, openUrl, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS, QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import { ImageLightbox } from "../../design/image-lightbox";
import type { CollaborationState } from "../../collaboration/types";
import { openLocalImage, readLocalImage, type Message } from "../../workbench";
import { useMessageBody } from "./message-body";
import { CodeBlock, DiffCodeBlock } from "./code-block";
import { MarkdownView } from "./markdown-view";
import { presentTool, safeUrl, type ToolDiff, type ToolPlan, type ToolSearchFile, type ToolSearchResult } from "./tool-presentation";
import { Trace, TraceCollapsible, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "./trace";
import { Hint } from "../../design/hint";

const detailExpansion = new Map<string, ReturnType<typeof signal<boolean>>>();

function detailOpen(id: string) {
  let state = detailExpansion.get(id);
  if (!state) {
    state = signal(false);
    detailExpansion.set(id, state);
  }
  return state;
}

function outputLanguage(input: unknown): string {
  try {
    const fields = typeof input === "string" ? JSON.parse(input) as Record<string, unknown> : input as Record<string, unknown>;
    const path = [fields.file_path, fields.filePath, fields.path].find((value): value is string => typeof value === "string");
    const extension = path?.split(/[?#]/, 1)[0]?.split(".").pop()?.toLowerCase();
    const languages: Record<string, string> = {
      c: "c", cc: "cpp", cpp: "cpp", cs: "csharp", css: "css", go: "go", h: "c", hpp: "cpp",
      html: "html", java: "java", js: "javascript", jsx: "jsx", json: "json", kt: "kotlin",
      md: "markdown", mjs: "javascript", py: "python", rb: "ruby", rs: "rust", sh: "bash",
      sql: "sql", toml: "toml", ts: "typescript", tsx: "tsx", txt: "text", vue: "html",
      xml: "xml", yaml: "yaml", yml: "yaml",
    };
    return extension ? languages[extension] ?? "text" : "text";
  } catch {
    return "text";
  }
}

/**
 * Tool image thumbnail + full-screen lightbox matching oint-old's ToolImage:
 * - Compact thumbnail (max 260×180, rounded-[10px], muted surface, zoom-in cursor)
 * - Supports inline data URLs, project-relative paths, AND local absolute paths outside the project
 * - Clicking opens the full-screen zoomable ImageLightbox
 */
function ToolImageCard(props: { src?: string; path?: string; projectId: string; projectPath: string }) {
  const image = signal("");
  const error = signal("");
  const loading = signal(false);
  const lightboxOpen = signal(false);
  const natural = signal<{ width: number; height: number } | null>(null);
  let request = 0;
  let imageLease: { source: string; release(): void } | undefined;
  const releaseImage = () => { imageLease?.release(); imageLease = undefined; };

  cleanup(() => { request += 1; releaseImage(); });

  effect(() => {
    const current = props.src;
    const targetPath = props.path;
    const projectId = props.projectId;
    const id = ++request;
    image.set("");
    releaseImage();
    queueMicrotask(() => {
      if (id !== request) return;
      natural.set(null);
      if (current) {
        image.set(current);
        error.set("");
        loading.set(false);
        return;
      }
      if (!targetPath) {
        image.set("");
        error.set("");
        loading.set(false);
        return;
      }
      image.set("");
      error.set("");
      loading.set(true);
      readLocalImage(projectId, targetPath)
        .then((preview) => {
          if (id !== request) { preview.release(); return; }
          imageLease = preview;
          image.set(preview.source);
          loading.set(false);
        })
        .catch((reason) => {
          if (id !== request) return;
          error.set(reason instanceof Error ? reason.message : "读取图片失败");
          loading.set(false);
        });
    });
  });

  const label = () => props.path?.split(/[\\/]/).at(-1) || "工具结果图片";
  const thumbSize = () => {
    const size = natural();
    if (!size || size.width <= 0 || size.height <= 0) {
      return { width: 220, height: 148 };
    }
    const scale = Math.min(1, 260 / size.width, 180 / size.height);
    return {
      width: Math.max(44, Math.round(size.width * scale)),
      height: Math.max(44, Math.round(size.height * scale)),
    };
  };

  return (
    <View class="self-start">
      {image() ? (
        <>
          <Button
            testID="tool-image-trigger"
            class={`overflow-hidden rounded-[10px] border border-border bg-muted hover:border-muted-foreground ${FOCUS}`}
            style={{ cursor: "zoom-in" }}
            accessibilityLabel={`查看原图：${label()}`}
            tooltip={<Hint text={`点击全屏查看 · ${props.path || label()}`} />}
            onPress={() => lightboxOpen.set(true)}
          >
            <Image
              src={image()}
              accessibilityLabel={label()}
              style={{ width: thumbSize().width, height: thumbSize().height, objectFit: "contain" }}
              onLoad={({ size }) => natural.set(size)}
              onError={() => { error.set("无法解码此图片"); image.set(""); releaseImage(); }}
            />
          </Button>
          <ImageLightbox
            open={lightboxOpen()}
            src={image()}
            label={label()}
            filePath={props.path}
            onOpenExternal={props.path ? () => { void openLocalImage(props.projectId, props.path!).catch(() => {}); } : undefined}
            onClose={() => lightboxOpen.set(false)}
          />
        </>
      ) : error() ? (
        <View class="flex-row items-center gap-2 rounded-[10px] border border-border bg-muted/40 px-3 py-2.5" tooltip={<Hint text={props.path || label()} />}>
          <Icon name="imageOff" size={16} class="shrink-0 text-muted-foreground" />
          <Text class="text-xs text-muted-foreground">{error()}</Text>
        </View>
      ) : (
        <View class="flex-row items-center gap-2 rounded-[10px] border border-border bg-muted/30 px-3 py-2.5">
          {loading() && <Icon name="loader" size={14} class="animate-spin text-muted-foreground" />}
          <Text class="text-xs text-muted-foreground">正在加载图片…</Text>
        </View>
      )}
    </View>
  );
}

function PlanDetails(props: { id: string; steps: ToolPlan; explanation: string; streaming: boolean }) {
  const open = detailOpen(`plan-${props.id}`);
  const completed = () => props.steps.filter((step) => step.status === "completed").length;
  const active = () => props.steps.some((step) => step.status === "in_progress");

  return (
    <Trace testID={`tool-plan-${props.id}`}>
      <TraceCollapsible
        testID={`tool-plan-toggle-${props.id}`}
        open={open() ?? false}
        onToggle={() => open.set(!open())}
        accessibilityLabel="计划"
        status={active() ? (props.streaming ? "running" : "pending") : undefined}
        trigger={
          <>
            <TraceIcon><Icon name="route" size={16} /></TraceIcon>
            <TraceTitle running={active() && props.streaming}>计划</TraceTitle>
            <TraceDescription>{`${completed()}/${props.steps.length}`}</TraceDescription>
          </>
        }
        contentClass="gap-2.5"
      >
        {!!props.explanation && <Text class="text-sm leading-6 text-muted-foreground">{props.explanation}</Text>}
        <View class="gap-2">
          {props.steps.map((step) => {
            const stepStatus = step.status === "in_progress"
              ? (props.streaming ? "running" : "pending")
              : step.status === "pending"
                ? "pending"
                : undefined;
            const icon = step.status === "completed" ? "completed" : step.status === "in_progress" ? "circleDot" : "circle";
            return (
              <TraceLine status={stepStatus}>
                <TraceIcon><Icon name={icon} size={15} /></TraceIcon>
                <TraceTitle wrap running={stepStatus === "running"}>{step.text}</TraceTitle>
              </TraceLine>
            );
          })}
        </View>
      </TraceCollapsible>
    </Trace>
  );
}

function SearchDetails(props: {
  id: string;
  queries: string[];
  page?: string;
  results: ToolSearchResult[];
  files: ToolSearchFile[];
  onOpenUrl(url: string): void;
}) {
  const sourcesOpen = detailOpen(`sources-${props.id}`);
  const domainOf = (url: string) => {
    try { return new URL(url).hostname; } catch { return ""; }
  };

  return (
    <View testID={`tool-search-${props.id}`} class="min-w-0 gap-2.5">
      {props.queries.length > 0 && (
        <Text class="text-sm leading-6 text-foreground">{props.queries.join("\n")}</Text>
      )}
      {!!props.page && (
        <Button
          class={`self-start rounded-md text-left text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground ${FOCUS}`}
          onPress={() => props.onOpenUrl(props.page!)}
        >
          <Text class="max-w-full truncate">{props.page}</Text>
        </Button>
      )}
      {props.results.length > 0 && (
        <Trace>
          <TraceCollapsible
            open={sourcesOpen() ?? false}
            onToggle={() => sourcesOpen.set(!sourcesOpen())}
            accessibilityLabel={`来源 ${props.results.length}`}
            trigger={
              <>
                <TraceIcon><Icon name="globe" size={16} /></TraceIcon>
                <TraceTitle>来源</TraceTitle>
                <TraceDescription>{String(props.results.length)}</TraceDescription>
              </>
            }
          >
            <Trace class="gap-2.5">
              {props.results.map((result) => {
                const domain = domainOf(result.url);
                return (
                  <View class="min-w-0 gap-0.5">
                    <Button
                      class={`max-w-full min-w-0 self-start flex-row items-center gap-2 rounded-md text-left text-muted-foreground transition-colors hover:text-foreground ${FOCUS}`}
                      onPress={() => props.onOpenUrl(result.url)}
                    >
                      <TraceIcon><Icon name="globe" size={15} /></TraceIcon>
                      <TraceTitle>{result.title || domain || result.url}</TraceTitle>
                      <TraceIcon class="-ml-1"><Icon name="arrowUpRight" size={14} /></TraceIcon>
                    </Button>
                    {!!domain && <Text class="text-xs text-muted-foreground">{domain}</Text>}
                    {!!result.snippet && <Text class="text-sm leading-6 text-muted-foreground">{result.snippet}</Text>}
                  </View>
                );
              })}
            </Trace>
          </TraceCollapsible>
        </Trace>
      )}
      {props.files.length > 0 && (
        <View class="gap-2">
          {props.files.map((file) => (
            <View class="min-w-0 gap-0.5">
              <View class="flex-row items-center gap-2 text-muted-foreground">
                <TraceIcon><Icon name="fileText" size={15} /></TraceIcon>
                <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{file.path}</Text>
              </View>
              {!!file.snippet && <Text class="pl-6 font-mono text-xs leading-5 text-muted-foreground">{file.snippet}</Text>}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function ToolDetails(props: {
  message: Message;
  streaming: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const input = useMessageBody(() => props.message, true);
  const output = useMessageBody(() => props.message, false, () => props.streaming);
  const presentation = computed(() => presentTool({ ...props.message, toolInput: input.text(), text: output.text() }));
  const detail = () => presentation();
  const openReference = (url: string) => { const target = safeUrl(url); if (target) void openUrl(target); };
  const imageItems = () => detail().images.length ? detail().images : detail().imagePath ? [{ source: "", name: detail().imagePath! }] : [];
  const formattedInput = computed(() => {
    const raw = input.text();
    if (!raw) return "";
    if (typeof detail().input === "string") return raw;
    try { return JSON.stringify(detail().input, null, 2) ?? raw; } catch { return raw; }
  });
  const special = () => Boolean(
    detail().kind === "compaction" ||
    detail().shell ||
    detail().diffs.length ||
    detail().plan?.length ||
    detail().queries.length ||
    detail().results.length ||
    detail().files.length ||
    detail().page ||
    imageItems().length ||
    detail().agent,
  );
  const showRawInput = () => !special() && !!formattedInput() && (detail().kind === "tool" || detail().kind === "mcp" || detail().status === "error");
  const showOutputHeader = () => detail().kind === "tool" || detail().kind === "mcp";
  const showRawOutput = () => !special() && !!detail().outputText;

  return (
    <View class="min-w-0 gap-3">
      {detail().shell && (
        <View testID={`tool-command-${props.message.id}`} class="min-w-0 gap-2.5">
          <View class="min-w-0 gap-1.5">
            {!!detail().shell!.cwd && <View class="min-w-0 flex-row items-center gap-1.5 px-0.5"><Icon name="folderOpen" size={13} class="shrink-0 text-muted-foreground" /><Text class="min-w-0 flex-1 font-mono text-xs text-muted-foreground">{detail().shell!.cwd}</Text></View>}
            <CodeBlock code={detail().shell!.command} language="bash" title="完整命令" />
          </View>
          {!!detail().shell!.output && <CodeBlock code={detail().shell!.output} language="text" title="输出" />}
        </View>
      )}

      {!!detail().plan?.length && (
        <PlanDetails id={props.message.id} steps={detail().plan!} explanation={detail().planExplanation} streaming={props.streaming} />
      )}

      {detail().kind === "compaction" && !!detail().outputText && (
        <MarkdownView markdown={detail().outputText} muted />
      )}

      {(detail().queries.length > 0 || detail().results.length > 0 || detail().files.length > 0 || !!detail().page) && (
        <SearchDetails
          id={props.message.id}
          queries={detail().queries}
          page={detail().page}
          results={detail().results}
          files={detail().files}
          onOpenUrl={openReference}
        />
      )}

      {detail().diffs.map((diff: ToolDiff, index: number) => (
        <DiffCodeBlock testID={`tool-diff-${props.message.id}-${index}`} diff={diff} />
      ))}

      {imageItems().length > 0 && (
        <View class="flex-row flex-wrap items-start gap-2">
          {imageItems().map((image, index) => (
            <View testID={`tool-image-${props.message.id}-${index}`}>
              <ToolImageCard src={image.source || undefined} path={image.name || detail().imagePath} projectId={props.projectId ?? ""} projectPath={props.projectPath ?? ""} />
            </View>
          ))}
        </View>
      )}

      {!!detail().agent && (
        <View class="min-w-0 gap-2.5">
          {!!detail().agent!.task && <MarkdownView markdown={detail().agent!.task} muted />}
          {!!detail().agent!.result && <MarkdownView markdown={detail().agent!.result} muted />}
        </View>
      )}

      {showRawInput() && (
        <View class="min-w-0 gap-1.5">
          <CodeBlock code={formattedInput()} language="json" title="输入" />
        </View>
      )}

      {showRawOutput() && (
        <View class="min-w-0 gap-1.5">
          <CodeBlock
            code={detail().outputText}
            language={outputLanguage(input.text())}
            title={showOutputHeader() ? "输出" : undefined}
          />
        </View>
      )}

      {input.remaining() && (!props.message.id.startsWith("nsh-native:") || !!input.error()) && (
        <Button testID={`tool-input-more-${props.message.id}`} class={QUIET_BUTTON + " self-start text-primary"} disabled={input.reading()} onPress={() => { void input.loadMore(); }}>
          {input.reading() ? "读取中…" : input.error() ? "重试读取输入" : "展开更多输入"}
        </Button>
      )}
      {!!input.error() && <Text class="text-xs text-destructive">{input.error()}</Text>}
      {output.remaining() && (!props.message.id.startsWith("nsh-native:") || !!output.error()) && (
        <Button testID={`tool-output-more-${props.message.id}`} class={QUIET_BUTTON + " self-start text-primary"} disabled={output.reading()} onPress={() => { void output.loadMore(); }}>
          {output.reading() ? "读取中…" : output.error() ? "重试读取输出" : "展开更多输出"}
        </Button>
      )}
      {!!output.error() && <Text class="text-xs text-destructive">{output.error()}</Text>}
    </View>
  );
}
