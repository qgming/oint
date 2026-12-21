import { cleanup, computed, Image, effect, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { FOCUS, QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import { ImageLightbox } from "../../design/image-lightbox";
import type { CollaborationState } from "../../collaboration/types";
import { openLocalImage, readLocalImage, type Message } from "../../workbench";
import { useMessageBody } from "./message-body";
import { CodeBlockContent, CopyButton, DiffCodeBlock } from "./code-block";
import { MarkdownView } from "./markdown-view";
import { presentTool, safeUrl, type ToolDiff, type ToolFetch, type ToolPlan, type ToolSearchFile, type ToolSearchResult } from "./tool-presentation";
import { Trace, TraceCollapsible, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "./trace";
import { Hint } from "../../design/hint";
import { locale, t } from "../../i18n";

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
          error.set(reason instanceof Error ? reason.message : t("timeline.detail.imageReadFailed"));
          loading.set(false);
        });
    });
  });

  const label = () => props.path?.split(/[\\/]/).at(-1) || t("timeline.detail.toolImage");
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
            accessibilityLabel={t("timeline.detail.viewImage", { label: label() })}
            tooltip={<Hint text={t("timeline.detail.imageHint", { path: props.path || label() })} />}
            onPress={() => lightboxOpen.set(true)}
          >
            <Image
              src={image()}
              accessibilityLabel={label()}
              style={{ width: thumbSize().width, height: thumbSize().height, objectFit: "contain" }}
              onLoad={({ size }) => natural.set(size)}
              onError={() => { error.set(t("timeline.detail.imageDecodeFailed")); image.set(""); releaseImage(); }}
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
          <Text class="text-xs text-muted-foreground">{t("timeline.detail.imageLoading")}</Text>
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
        accessibilityLabel={t("timeline.detail.plan")}
        status={active() ? (props.streaming ? "running" : "pending") : undefined}
        trigger={
          <>
            <TraceIcon><Icon name="route" size={16} /></TraceIcon>
            <TraceTitle running={active() && props.streaming}>{t("timeline.detail.plan")}</TraceTitle>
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

function sourceLabel(id: string) {
  const labels: Record<string, string> = { bing: "Bing", baidu: t("timeline.detail.sourceBaidu"), sogou: t("timeline.detail.sourceSogou"), "360": "360", anysearch: "AnySearch", tavily: "Tavily", ddg: "DuckDuckGo", wiki: "Wikipedia" };
  return labels[id] ?? id;
}

function displayUrl(url: string) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.hostname}${path}${parsed.search}`.slice(0, 300);
  } catch {
    return url.slice(0, 300);
  }
}

function SearchCard(props: {
  id: string;
  queries: string[];
  results: ToolSearchResult[];
  warnings: string[];
  loading: boolean;
  deferred?: boolean;
  errorText: string;
  onOpenUrl(url: string): void;
}) {
  const domainOf = (url: string) => {
    try { return new URL(url).hostname; } catch { return ""; }
  };
  return (
    <View testID={`tool-search-${props.id}`} class="min-w-0 overflow-hidden rounded-xl border border-border bg-card/70 dark:bg-input/20">
      <View class="min-w-0 flex-row items-center gap-2 px-3 pt-2.5 pb-2">
        <Icon name="webSearch" size={16} class="text-muted-foreground" />
        <Text class="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-foreground">{props.queries.join(" · ") || t("timeline.detail.search")}</Text>
        {props.results.length > 0 && <Text class="min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-center text-[11px] leading-5 font-medium text-muted-foreground">{props.results.length}</Text>}
      </View>
      {props.warnings.length > 0 && <Text class="min-w-0 px-3 pb-2 -mt-1 text-[11px] leading-4 text-[#b2802d] dark:text-[#d4ad67]">{t("timeline.detail.warnings", { warnings: props.warnings.join(t("timeline.detail.warningSeparator")) })}</Text>}
      {props.results.length > 0 ? (
        <View class="min-w-0 gap-1 px-1.5 pb-1.5">
          {props.results.map((result, position) => (
            <View class="min-w-0 gap-0.5 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-accent/60">
              <View class="min-w-0 flex-row items-center gap-1.5">
                <Text class="w-4 shrink-0 text-right text-[11px] leading-5 text-muted-foreground/70">{position + 1}</Text>
                <Button
                  class={`group min-w-0 flex-1 flex-row items-center gap-1.5 rounded-md text-left ${FOCUS}`}
                  accessibilityLabel={t("timeline.detail.open", { title: result.title || domainOf(result.url) })}
                  tooltip={<Hint text={result.url} />}
                  onPress={() => props.onOpenUrl(result.url)}
                >
                  <Text class="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-foreground group-hover:text-primary">{result.title || domainOf(result.url)}</Text>
                  {!!result.sources?.length && <Text class="shrink-0 text-[10px] leading-4 text-muted-foreground/75">{result.sources.map(sourceLabel).join(" · ")}</Text>}
                  <Text class="min-w-0 max-w-[35%] shrink-0 truncate text-[11px] leading-4 text-muted-foreground">{displayUrl(result.url)}</Text>
                </Button>
              </View>
              {!!result.snippet && <View class="min-w-0 pl-[22px]"><Text class="line-clamp-3 text-xs leading-5 text-muted-foreground">{result.snippet}</Text></View>}
            </View>
          ))}
        </View>
      ) : (
        <View class="min-w-0 flex-row items-center gap-2 px-3 py-3">
          {props.loading && <Icon name="loader" size={14} class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          <Text class={`min-w-0 flex-1 text-xs leading-5 ${props.errorText ? "text-destructive" : "text-muted-foreground"}`}>{props.errorText || (props.loading ? t("timeline.detail.searching") : props.deferred ? t("timeline.detail.resultsDeferred") : t("timeline.detail.noResults"))}</Text>
        </View>
      )}
    </View>
  );
}

function FetchCard(props: {
  id: string;
  fetch: ToolFetch;
  loading: boolean;
  errorText: string;
  onOpenUrl(url: string): void;
}) {
  const target = () => safeUrl(props.fetch.url);
  const content = () => props.fetch.content.trim();
  return (
    <View testID={`tool-fetch-${props.id}`} class="min-w-0 overflow-hidden rounded-xl border border-border bg-card/70 dark:bg-input/20">
      <View class="min-w-0 flex-row items-start gap-2 px-3 py-2.5">
        <Icon name="webFetch" size={16} class="mt-0.5 text-muted-foreground" />
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="min-w-0 flex-row items-center gap-1.5">
            {props.fetch.url ? (
              <Button
                class={`group min-w-0 flex-1 flex-row items-center gap-1 rounded-md text-left ${FOCUS}`}
                accessibilityLabel={t("timeline.detail.openPage", { url: props.fetch.url })}
                tooltip={<Hint text={props.fetch.url} />}
                onPress={() => { if (target()) props.onOpenUrl(props.fetch.url); }}
              >
                <Text class="min-w-0 flex-1 truncate font-mono text-xs leading-5 text-foreground group-hover:text-primary">{props.fetch.url}</Text>
              </Button>
            ) : <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{t("timeline.detail.noUrl")}</Text>}
            {props.fetch.characters > 0 && <Text class="shrink-0 text-[10px] leading-4 text-muted-foreground/75">{t("timeline.detail.characters", { count: props.fetch.characters.toLocaleString(locale()) })}</Text>}
            {!!content() && <CopyButton value={props.fetch.content} size="sm" class="-my-1 -mr-1" />}
          </View>
          {!!props.fetch.title && <Text class="min-w-0 truncate text-[11px] leading-4 text-muted-foreground">{props.fetch.title}</Text>}
        </View>
      </View>
      {props.errorText ? (
        <View class="min-w-0 flex-row items-start gap-2 border-t border-border/60 px-3 py-2.5">
          <Icon name="circleAlert" size={14} class="mt-0.5 text-destructive" />
          <Text role="alert" class="min-w-0 flex-1 text-xs leading-5 text-destructive">{props.errorText}</Text>
        </View>
      ) : content() ? (
        <View class="border-t border-border/60">
          <Scroll class="max-h-80" contentClass="px-3 py-2.5">
            <TextView markdown={props.fetch.content} links="open" selectable class="text-[13px] leading-6 text-foreground" />
          </Scroll>
        </View>
      ) : (
        <View class="min-w-0 flex-row items-center gap-2 border-t border-border/60 px-3 py-2.5">
          {props.loading && <Icon name="loader" size={14} class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          <Text class="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{props.loading ? t("timeline.detail.readingPage") : props.fetch.deferred ? t("timeline.detail.pageDeferred") : t("timeline.detail.noContent")}</Text>
        </View>
      )}
    </View>
  );
}

function SearchDetails(props: {
  id: string;
  web: boolean;
  queries: string[];
  page?: string;
  results: ToolSearchResult[];
  files: ToolSearchFile[];
  warnings: string[];
  loading: boolean;
  deferred?: boolean;
  errorText: string;
  onOpenUrl(url: string): void;
}) {
  const sourcesOpen = detailOpen(`sources-${props.id}`);
  const domainOf = (url: string) => {
    try { return new URL(url).hostname; } catch { return ""; }
  };

  if (props.web) {
    return <SearchCard id={props.id} queries={props.queries} results={props.results} warnings={props.warnings} loading={props.loading} deferred={props.deferred} errorText={props.errorText} onOpenUrl={props.onOpenUrl} />;
  }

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
            accessibilityLabel={t("timeline.detail.sourcesCount", { count: props.results.length })}
            trigger={
              <>
                <TraceIcon><Icon name="globe" size={16} /></TraceIcon>
                <TraceTitle>{t("timeline.detail.sources")}</TraceTitle>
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
    detail().fetch ||
    imageItems().length ||
    detail().agent,
  );
  const showRawInput = () => !special() && !!formattedInput() && (detail().kind === "tool" || detail().kind === "mcp" || detail().status === "error");
  const showOutputHeader = () => detail().kind === "tool" || detail().kind === "mcp";
  const showRawOutput = () => !special() && !!detail().outputText;
  const outputHeaderLabel = () => showOutputHeader() ? t("timeline.detail.output") : (detail().title || t("timeline.detail.output"));

  return (
    <View class="min-w-0 gap-2">
      {detail().shell && (
        <View testID={`tool-command-${props.message.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          <View class="flex-row items-center gap-2 px-2.5 pt-2 pb-1.5">
            <Text class="shrink-0 text-xs font-medium text-foreground">{t("timeline.detail.fullCommand")}</Text>
            {!!detail().shell!.cwd && (
              <View class="min-w-0 flex-1 flex-row items-center gap-1">
                <Icon name="folderOpen" size={12} class="shrink-0 text-muted-foreground" />
                <Text class="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{detail().shell!.cwd}</Text>
              </View>
            )}
            {!detail().shell!.cwd && <View class="min-w-0 flex-1" />}
            <CopyButton value={detail().shell!.command} class="-my-1 -mr-1" />
          </View>
          <CodeBlockContent code={detail().shell!.command} language="bash" contentClass="px-2.5 pb-2.5" maxHeightClass="max-h-48" />
          {!!detail().shell!.output && (
            <>
              <View class="h-px bg-border/70" />
              <View class="flex-row items-center gap-2 px-2.5 pt-2 pb-1.5">
                <Text class="min-w-0 flex-1 text-xs font-medium text-foreground">{t("timeline.detail.output")}</Text>
                <CopyButton value={detail().shell!.output} class="-my-1 -mr-1" />
              </View>
              <CodeBlockContent code={detail().shell!.output} language="text" contentClass="px-2.5 pb-2.5" maxHeightClass="max-h-72" />
            </>
          )}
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
          web={detail().kind === "web"}
          queries={detail().queries}
          page={detail().page}
          results={detail().results}
          files={detail().files}
          warnings={detail().warnings}
          loading={detail().status === "running" || detail().status === "pending"}
          deferred={detail().deferred}
          errorText={detail().status === "error" ? detail().outputText : ""}
          onOpenUrl={openReference}
        />
      )}

      {detail().fetch && (
        <FetchCard
          id={props.message.id}
          fetch={detail().fetch!}
          loading={detail().status === "running" || detail().status === "pending"}
          errorText={detail().status === "error" ? detail().outputText : ""}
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
        <View class="min-w-0 gap-2">
          {!!detail().agent!.task && <MarkdownView markdown={detail().agent!.task} muted />}
          {!!detail().agent!.result && <MarkdownView markdown={detail().agent!.result} muted />}
        </View>
      )}

      {(showRawInput() || showRawOutput()) && (
        <View class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          {showRawInput() && (
            <>
              <View class="flex-row items-center gap-2 px-2.5 pt-2 pb-1.5">
                <Text class="min-w-0 flex-1 text-xs font-medium text-foreground">{t("timeline.detail.input")}</Text>
                <CopyButton value={formattedInput()} class="-my-1 -mr-1" />
              </View>
              <CodeBlockContent code={formattedInput()} language="json" contentClass="px-2.5 pb-2.5" maxHeightClass="max-h-64" />
            </>
          )}
          {showRawInput() && showRawOutput() && <View class="h-px bg-border/70" />}
          {showRawOutput() && (
            <>
              <View class="flex-row items-center gap-2 px-2.5 pt-2 pb-1.5">
                <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{outputHeaderLabel()}</Text>
                <CopyButton value={detail().outputText} class="-my-1 -mr-1" />
              </View>
              <CodeBlockContent code={detail().outputText} language={outputLanguage(input.text())} contentClass="px-2.5 pb-2.5" maxHeightClass="max-h-72" />
            </>
          )}
        </View>
      )}

      {input.remaining() && (!props.message.id.startsWith("nsh-native:") || !!input.error()) && (
        <Button testID={`tool-input-more-${props.message.id}`} class={QUIET_BUTTON + " self-start text-primary"} disabled={input.reading()} onPress={() => { void input.loadMore(); }}>
          {input.reading() ? t("timeline.reading") : input.error() ? t("timeline.detail.retryInput") : t("timeline.detail.expandInput")}
        </Button>
      )}
      {!!input.error() && <Text class="text-xs text-destructive">{input.error()}</Text>}
      {output.remaining() && (!props.message.id.startsWith("nsh-native:") || !!output.error()) && (
        <Button testID={`tool-output-more-${props.message.id}`} class={QUIET_BUTTON + " self-start text-primary"} disabled={output.reading()} onPress={() => { void output.loadMore(); }}>
          {output.reading() ? t("timeline.reading") : output.error() ? t("timeline.detail.retryOutput") : t("timeline.detail.expandOutput")}
        </Button>
      )}
      {!!output.error() && <Text class="text-xs text-destructive">{output.error()}</Text>}
    </View>
  );
}
