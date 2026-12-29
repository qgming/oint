import { Scroll, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { FOCUS } from "../../../design/controls";
import { Hint } from "../../../design/hint";
import { Icon } from "../../../design/icons";
import { locale, t } from "../../../i18n";
import { CodeBlockContent, CopyButton } from "../code-block";
import { ConversationFileText } from "../markdown-view";
import { safeUrl, type ToolCodeIndexPresentation, type ToolFetch, type ToolSearchFile, type ToolSearchResult } from "../tool-presentation";
import { Trace, TraceCollapsible, TraceDescription, TraceIcon, TraceTitle } from "../trace";
import { detailOpen, lineCount } from "./shared";

function sourceLabel(id: string) {
  const labels: Record<string, string> = {
    bing: "Bing",
    baidu: t("timeline.detail.sourceBaidu"),
    sogou: t("timeline.detail.sourceSogou"),
    "360": "360",
    anysearch: "AnySearch",
    tavily: "Tavily",
    ddg: "DuckDuckGo",
    wiki: "Wikipedia",
  };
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

export function SearchCard(props: {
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

export function FetchCard(props: {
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

export function SearchDetails(props: {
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
                  <ConversationFileText path={file.path} label={file.path} />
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

export function CodeIndexCard(props: { id: string; codeIndex: ToolCodeIndexPresentation }) {
  const lines = () => lineCount(props.codeIndex.output);
  return (
    <View testID={`tool-code-index-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="inspectorIndex" size={14} class="text-primary" />
        <Text class="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 font-medium text-primary">
          {props.codeIndex.action}
        </Text>
        {!!props.codeIndex.target && (
          <Text class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground">
            {props.codeIndex.target}
          </Text>
        )}
        {!props.codeIndex.target && <View class="min-w-0 flex-1" />}
        {lines() > 1 && (
          <Text class="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {t("timeline.detail.linesCount", { count: lines() })}
          </Text>
        )}
        {!!props.codeIndex.output && <CopyButton value={props.codeIndex.output} class="-my-1 -mr-1" />}
      </View>
      {!!props.codeIndex.output && (
        <CodeBlockContent code={props.codeIndex.output} language="text" contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
      )}
    </View>
  );
}
