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
import { CheckpointCard, ClockCard, CompactionCard, SleepCard } from "./persistent-cards";
import { presentTool, safeUrl, type ToolDiff, type ToolFetch, type ToolPlan, type ToolReadMeta, type ToolSearchFile, type ToolSearchResult } from "./tool-presentation";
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

function lineCount(value: string): number {
  if (!value) return 0;
  return value.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

function flatParams(input: unknown): { key: string; value: string }[] | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length || entries.length > 8) return null;
  const rows: { key: string; value: string }[] = [];
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      if (value.includes("\n") || value.length > 180) return null;
      rows.push({ key, value });
    } else if (typeof value === "number" || typeof value === "boolean") {
      rows.push({ key, value: String(value) });
    } else {
      return null;
    }
  }
  return rows.length ? rows : null;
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
    releaseImage();
    queueMicrotask(() => {
      if (id !== request) return;
      image.set("");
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
  const percent = () => props.steps.length ? Math.round((completed() / props.steps.length) * 100) : 0;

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
        contentClass="gap-2"
      >
        <View class="min-w-0 gap-2 rounded-lg border border-input bg-card/60 px-2.5 py-2 dark:bg-input/30">
          <View class="h-1 w-full overflow-hidden rounded-full bg-muted/80">
            <View class="h-full rounded-full bg-[#157347] dark:bg-[#3fb950]" style={{ width: `${percent()}%` }} />
          </View>
          {!!props.explanation && <Text class="text-xs leading-5 text-muted-foreground">{props.explanation}</Text>}
          <View class="gap-1.5">
            {props.steps.map((step) => {
              const stepStatus = step.status === "in_progress"
                ? (props.streaming ? "running" : "pending")
                : step.status === "pending"
                  ? "pending"
                  : undefined;
              const icon = step.status === "completed" ? "completed" : step.status === "in_progress" ? "circleDot" : "circle";
              const iconTone = step.status === "completed"
                ? "text-[#157347] dark:text-[#3fb950]"
                : step.status === "in_progress"
                  ? "text-primary"
                  : "text-muted-foreground/70";
              return (
                <TraceLine status={stepStatus}>
                  <TraceIcon><Icon name={icon} size={14} class={iconTone} /></TraceIcon>
                  <TraceTitle wrap running={stepStatus === "running"}>{step.text}</TraceTitle>
                </TraceLine>
              );
            })}
          </View>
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
    <View testID={`tool-search-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="webSearch" size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs leading-5 font-medium text-foreground">
          {props.queries.join(" · ") || t("timeline.detail.search")}
        </Text>
        {props.results.length > 0 && (
          <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 font-medium tabular-nums text-muted-foreground">
            {t("timeline.detail.resultsCount", { count: props.results.length })}
          </Text>
        )}
      </View>
      {props.warnings.length > 0 && (
        <View class="min-w-0 flex-row items-start gap-1.5 border-b border-border/40 bg-[#b2802d]/10 px-2.5 py-1.5">
          <Icon name="warning" size={12} class="mt-0.5 text-[#b2802d] dark:text-[#d4ad67]" />
          <Text class="min-w-0 flex-1 text-[11px] leading-4 text-[#b2802d] dark:text-[#d4ad67]">
            {t("timeline.detail.warnings", { warnings: props.warnings.join(t("timeline.detail.warningSeparator")) })}
          </Text>
        </View>
      )}
      {props.results.length > 0 ? (
        <Scroll class="max-h-80" contentClass="gap-1 p-1.5">
          {props.results.map((result, position) => (
            <View class="min-w-0 gap-1 rounded-md border border-transparent px-2 py-1.5 transition-colors hover:border-border/50 hover:bg-accent/50">
              <View class="min-w-0 flex-row items-center gap-1.5">
                <Text class="h-4 min-w-4 shrink-0 rounded bg-muted px-1 text-center text-[10px] leading-4 font-medium tabular-nums text-muted-foreground">
                  {position + 1}
                </Text>
                <Button
                  class={`group min-w-0 flex-1 flex-row items-center gap-1.5 rounded text-left ${FOCUS}`}
                  accessibilityLabel={t("timeline.detail.open", { title: result.title || domainOf(result.url) })}
                  tooltip={<Hint text={result.url} />}
                  onPress={() => props.onOpenUrl(result.url)}
                >
                  <Text class="min-w-0 flex-1 truncate text-xs leading-5 font-medium text-foreground group-hover:text-primary">
                    {result.title || domainOf(result.url)}
                  </Text>
                  <Icon name="arrowUpRight" size={12} class="text-muted-foreground/70 group-hover:text-primary" />
                </Button>
              </View>
              <View class="min-w-0 flex-row flex-wrap items-center gap-1.5 pl-[22px]">
                <Text class="min-w-0 max-w-full truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
                  {displayUrl(result.url)}
                </Text>
                {!!result.sources?.length && (
                  <Text class="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-primary/90">
                    {result.sources.map(sourceLabel).join(" · ")}
                  </Text>
                )}
              </View>
              {!!result.snippet && (
                <View class="min-w-0 pl-[22px]">
                  <Text class="line-clamp-3 text-xs leading-[18px] text-muted-foreground">{result.snippet}</Text>
                </View>
              )}
            </View>
          ))}
        </Scroll>
      ) : (
        <View class="min-w-0 flex-row items-center gap-2 px-2.5 py-2.5">
          {props.loading && <Icon name="loader" size={13} class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          <Text class={`min-w-0 flex-1 text-xs leading-5 ${props.errorText ? "text-destructive" : "text-muted-foreground"}`}>
            {props.errorText || (props.loading ? t("timeline.detail.searching") : props.deferred ? t("timeline.detail.resultsDeferred") : t("timeline.detail.noResults"))}
          </Text>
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
    <View testID={`tool-fetch-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-start gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="webFetch" size={14} class="mt-0.5 text-primary" />
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="min-w-0 flex-row items-center gap-1.5">
            {props.fetch.title ? (
              <Text class="min-w-0 flex-1 truncate text-xs leading-5 font-medium text-foreground">{props.fetch.title}</Text>
            ) : props.fetch.url ? (
              <Button
                class={`group min-w-0 flex-1 flex-row items-center gap-1 rounded text-left ${FOCUS}`}
                accessibilityLabel={t("timeline.detail.openPage", { url: props.fetch.url })}
                tooltip={<Hint text={props.fetch.url} />}
                onPress={() => { if (target()) props.onOpenUrl(props.fetch.url); }}
              >
                <Text class="min-w-0 flex-1 truncate font-mono text-xs leading-5 text-foreground group-hover:text-primary">{props.fetch.url}</Text>
                <Icon name="arrowUpRight" size={12} class="text-muted-foreground/70 group-hover:text-primary" />
              </Button>
            ) : (
              <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{t("timeline.detail.noUrl")}</Text>
            )}
            {props.fetch.characters > 0 && (
              <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                {t("timeline.detail.characters", { count: props.fetch.characters.toLocaleString(locale()) })}
              </Text>
            )}
            {!!content() && <CopyButton value={props.fetch.content} class="-my-1 -mr-1" />}
          </View>
          {!!props.fetch.title && !!props.fetch.url && (
            <Button
              class={`group max-w-full min-w-0 self-start flex-row items-center gap-1 rounded text-left ${FOCUS}`}
              accessibilityLabel={t("timeline.detail.openPage", { url: props.fetch.url })}
              tooltip={<Hint text={props.fetch.url} />}
              onPress={() => { if (target()) props.onOpenUrl(props.fetch.url); }}
            >
              <Text class="min-w-0 truncate font-mono text-[11px] leading-4 text-muted-foreground group-hover:text-primary">{props.fetch.url}</Text>
              <Icon name="arrowUpRight" size={11} class="text-muted-foreground/70 group-hover:text-primary" />
            </Button>
          )}
        </View>
      </View>
      {props.errorText ? (
        <View class="min-w-0 flex-row items-start gap-2 px-2.5 py-2">
          <Icon name="circleAlert" size={14} class="mt-0.5 text-destructive" />
          <Text role="alert" class="min-w-0 flex-1 text-xs leading-5 text-destructive">{props.errorText}</Text>
        </View>
      ) : content() ? (
        <Scroll class="max-h-80" contentClass="px-2.5 py-2">
          <TextView markdown={props.fetch.content} links="open" selectable class="text-xs leading-[19px] text-foreground" />
        </Scroll>
      ) : (
        <View class="min-w-0 flex-row items-center gap-2 px-2.5 py-2">
          {props.loading && <Icon name="loader" size={13} class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          <Text class="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
            {props.loading ? t("timeline.detail.readingPage") : props.fetch.deferred ? t("timeline.detail.pageDeferred") : t("timeline.detail.noContent")}
          </Text>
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
    <View testID={`tool-search-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="search" size={14} class="text-muted-foreground" />
        <Text class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground">
          {props.queries.join(" · ") || props.page || t("timeline.tool.search")}
        </Text>
        {props.files.length > 0 && (
          <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {t("timeline.detail.fileMatchesCount", { count: props.files.length })}
          </Text>
        )}
      </View>

      <View class="min-w-0 gap-2 p-2">
        {!!props.page && (
          <Button
            class={`self-start rounded text-left font-mono text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground ${FOCUS}`}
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
                  <TraceIcon><Icon name="globe" size={15} /></TraceIcon>
                  <TraceTitle>{t("timeline.detail.sources")}</TraceTitle>
                  <TraceDescription>{String(props.results.length)}</TraceDescription>
                </>
              }
            >
              <Trace class="gap-2">
                {props.results.map((result) => {
                  const domain = domainOf(result.url);
                  return (
                    <View class="min-w-0 gap-0.5">
                      <Button
                        class={`max-w-full min-w-0 self-start flex-row items-center gap-1.5 rounded text-left text-muted-foreground transition-colors hover:text-foreground ${FOCUS}`}
                        onPress={() => props.onOpenUrl(result.url)}
                      >
                        <TraceIcon><Icon name="globe" size={14} /></TraceIcon>
                        <TraceTitle>{result.title || domain || result.url}</TraceTitle>
                        <TraceIcon class="-ml-0.5"><Icon name="arrowUpRight" size={13} /></TraceIcon>
                      </Button>
                      {!!domain && <Text class="text-[11px] text-muted-foreground">{domain}</Text>}
                      {!!result.snippet && <Text class="text-xs leading-5 text-muted-foreground">{result.snippet}</Text>}
                    </View>
                  );
                })}
              </Trace>
            </TraceCollapsible>
          </Trace>
        )}

        {props.files.length > 0 ? (
          <Scroll class="max-h-72" contentClass="gap-1">
            {props.files.map((file) => (
              <View class="min-w-0 gap-0.5 rounded-md bg-muted/30 px-2 py-1">
                <View class="flex-row items-center gap-1.5">
                  <Icon name="fileText" size={13} class="text-muted-foreground" />
                  <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{file.path}</Text>
                </View>
                {!!file.snippet && (
                  <Text class="pl-[18px] font-mono text-[11px] leading-[17px] text-muted-foreground">{file.snippet}</Text>
                )}
              </View>
            ))}
          </Scroll>
        ) : !props.results.length && !props.page ? (
          <Text class={`text-xs leading-5 ${props.errorText ? "text-destructive" : "text-muted-foreground"}`}>
            {props.errorText || (props.loading ? t("timeline.detail.searching") : t("timeline.detail.noResults"))}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ReadFileCard(props: { id: string; meta?: ToolReadMeta; title: string; outputText: string; language: string }) {
  const path = () => props.meta?.path || props.title || t("timeline.tool.read");
  const rangeLabel = () => {
    const offset = props.meta?.offset;
    const limit = props.meta?.limit;
    if (offset !== undefined && limit !== undefined) return `L${offset}–${offset + Math.max(0, limit - 1)}`;
    if (offset !== undefined) return `L${offset}+`;
    if (limit !== undefined) return `1–${limit}`;
    return "";
  };
  const lines = () => lineCount(props.outputText);

  return (
    <View testID={`tool-read-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="fileText" size={13} class="text-muted-foreground" />
        <Text class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground">{path()}</Text>
        {!!rangeLabel() && (
          <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">{rangeLabel()}</Text>
        )}
        {lines() > 0 && (
          <Text class="shrink-0 rounded-full bg-muted/70 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {t("timeline.detail.linesCount", { count: lines() })}
          </Text>
        )}
        {!!props.outputText && <CopyButton value={props.outputText} class="-my-1 -mr-1" />}
      </View>
      {!!props.outputText && (
        <CodeBlockContent code={props.outputText} language={props.language} contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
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
  const paramRows = computed(() => flatParams(detail().input));
  const special = () => Boolean(
    detail().kind === "compaction" ||
    detail().clock ||
    detail().sleep ||
    detail().checkpoint ||
    (detail().kind === "read" && (!!detail().readMeta || !!detail().outputText)) ||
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
  const shellOutputLines = () => detail().shell?.output ? lineCount(detail().shell!.output) : 0;
  const rawOutputLines = () => detail().outputText ? lineCount(detail().outputText) : 0;

  return (
    <View class="min-w-0 gap-2">
      {detail().shell && (
        <View testID={`tool-command-${props.message.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
            <Icon name="terminal" size={13} class="text-muted-foreground" />
            <Text class="shrink-0 text-xs font-medium text-foreground">{t("timeline.detail.fullCommand")}</Text>
            {!!detail().shell!.cwd && (
              <View class="min-w-0 flex-1 flex-row items-center gap-1">
                <Icon name="folderOpen" size={12} class="shrink-0 text-muted-foreground/80" />
                <Text class="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{detail().shell!.cwd}</Text>
              </View>
            )}
            {!detail().shell!.cwd && <View class="min-w-0 flex-1" />}
            {detail().shell!.exitCode !== undefined && (
              <Text
                class={
                  "shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-3.5 font-medium " +
                  (detail().shell!.exitCode === 0
                    ? "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]"
                    : "bg-destructive/12 text-destructive")
                }
              >
                {t("timeline.detail.exitCodePill", { code: detail().shell!.exitCode! })}
              </Text>
            )}
            <CopyButton value={detail().shell!.command} class="-my-1 -mr-1" />
          </View>
          <CodeBlockContent code={detail().shell!.command} language="bash" contentClass="px-2 py-1.5" maxHeightClass="max-h-40" />
          {!!detail().shell!.output && (
            <>
              <View class="flex-row items-center gap-2 border-t border-border/60 bg-muted/20 px-2.5 py-1">
                <Text class="min-w-0 flex-1 text-[11px] font-medium text-muted-foreground">{t("timeline.detail.output")}</Text>
                {shellOutputLines() > 1 && (
                  <Text class="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                    {t("timeline.detail.linesCount", { count: shellOutputLines() })}
                  </Text>
                )}
                <CopyButton value={detail().shell!.output} class="-my-1 -mr-1" />
              </View>
              <CodeBlockContent code={detail().shell!.output} language="text" contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
            </>
          )}
        </View>
      )}

      {detail().clock && (
        <ClockCard id={props.message.id} clock={detail().clock!} />
      )}

      {detail().sleep && (
        <SleepCard id={props.message.id} sleep={detail().sleep!} errorText={detail().status === "error" ? detail().outputText : ""} />
      )}

      {detail().checkpoint && (
        <CheckpointCard id={props.message.id} checkpoint={detail().checkpoint!} errorText={detail().status === "error" ? detail().outputText : ""} />
      )}

      {detail().kind === "read" && (!!detail().readMeta || !!detail().outputText) && (
        <ReadFileCard
          id={props.message.id}
          meta={detail().readMeta}
          title={detail().title}
          outputText={detail().outputText}
          language={outputLanguage(input.text())}
        />
      )}

      {!!detail().plan?.length && (
        <PlanDetails id={props.message.id} steps={detail().plan!} explanation={detail().planExplanation} streaming={props.streaming} />
      )}

      {detail().kind === "compaction" && !!detail().outputText && (
        <CompactionCard id={props.message.id} text={detail().outputText} />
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

      {!!detail().agent && (!!detail().agent!.task || !!detail().agent!.result) && (
        <View testID={`tool-agent-${props.message.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
            <Icon name="inspectorAgents" size={14} class="text-primary" />
            <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {detail().agent!.name ? `@${detail().agent!.name}` : t("timeline.agent.fallback")}
            </Text>
            {!!detail().agent!.status && (
              <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 text-muted-foreground">
                {detail().agent!.status}
              </Text>
            )}
          </View>
          <View class="min-w-0 gap-2 px-2.5 py-2">
            {!!detail().agent!.task && (
              <View class="min-w-0 gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentTask")}</Text>
                <MarkdownView markdown={detail().agent!.task} muted />
              </View>
            )}
            {!!detail().agent!.result && (
              <View class={`min-w-0 gap-1 ${detail().agent!.task ? "border-t border-border/50 pt-2" : ""}`}>
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentReply")}</Text>
                <MarkdownView markdown={detail().agent!.result} muted />
              </View>
            )}
          </View>
        </View>
      )}

      {(showRawInput() || showRawOutput()) && (
        <View class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          {showRawInput() && (
            <>
              <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
                <Icon name={detail().kind === "mcp" ? "plug" : "wrench"} size={13} class="text-muted-foreground" />
                <Text class="min-w-0 flex-1 text-xs font-medium text-foreground">
                  {paramRows() ? t("timeline.detail.parameters") : t("timeline.detail.input")}
                </Text>
                <CopyButton value={formattedInput()} class="-my-1 -mr-1" />
              </View>
              {paramRows() ? (
                <View class="min-w-0 gap-1 px-2.5 py-2">
                  {paramRows()!.map((row) => (
                    <View class="min-w-0 flex-row items-baseline gap-2">
                      <Text class="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{row.key}</Text>
                      <Text class="min-w-0 flex-1 font-mono text-xs leading-[18px] text-foreground">{row.value}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <CodeBlockContent code={formattedInput()} language="json" contentClass="px-2 py-1.5" maxHeightClass="max-h-64" />
              )}
            </>
          )}
          {showRawOutput() && (
            <>
              <View class={`flex-row items-center gap-2 px-2.5 ${showRawInput() ? "border-t border-border/60 bg-muted/20 py-1" : "border-b border-border/50 py-1.5"}`}>
                <Text class={`min-w-0 flex-1 truncate font-medium ${showRawInput() ? "text-[11px] text-muted-foreground" : "text-xs text-foreground"}`}>
                  {outputHeaderLabel()}
                </Text>
                {rawOutputLines() > 1 && (
                  <Text class="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                    {t("timeline.detail.linesCount", { count: rawOutputLines() })}
                  </Text>
                )}
                <CopyButton value={detail().outputText} class="-my-1 -mr-1" />
              </View>
              <CodeBlockContent code={detail().outputText} language={outputLanguage(input.text())} contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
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
