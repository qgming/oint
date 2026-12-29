import { computed, openUrl, Text, View } from "nsh";
import { Button } from "nsh/base";
import { QUIET_BUTTON } from "../../design/controls";
import type { CollaborationState } from "../../collaboration/types";
import { t } from "../../i18n";
import type { Message } from "../../workbench";
import { useMessageBody } from "./message-body";
import { presentTool, safeUrl, toolWithBody } from "./tool-presentation";
import { DiffCards, ImageGallery, ReadFileCard } from "./tools/file-cards";
import { GenericToolCard } from "./tools/generic-card";
import { KanbanCard } from "./tools/kanban-card";
import { CheckpointCard, ClockCard, CompactionCard, SleepCard } from "./tools/persistent-cards";
import { PlanDetails } from "./tools/plan-card";
import { CodeIndexCard, FetchCard, SearchDetails } from "./tools/search-cards";
import { flatParams, outputLanguage } from "./tools/shared";
import { ShellCard } from "./tools/shell-card";
import { AgentSummaryCard, CapabilitiesCard, DelegateListCard } from "./tools/subagent-cards";
import { BoardPostCard, BoardReadCard, SwarmCard } from "./tools/swarm-cards";

export function ToolDetails(props: {
  message: Message;
  streaming: boolean;
  open?: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  const input = useMessageBody(() => props.message, true);
  const autoLoadOutput = () => {
    if (props.streaming) return true;
    if (!props.open) return false;
    const base = presentTool(props.message);
    return base.kind === "compaction"
      || base.kind === "capabilities"
      || base.kind === "swarm"
      || base.kind === "kanban"
      || Boolean(base.board)
      || Boolean(base.delegateList);
  };
  const output = useMessageBody(() => props.message, false, autoLoadOutput);
  const detail = computed(() => presentTool(toolWithBody(props.message, input.text(), output.text(), output.remaining())));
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
    detail().capabilities ||
    detail().delegateList ||
    (detail().swarm && detail().kind === "swarm") ||
    detail().board ||
    detail().kanban ||
    detail().codeIndex ||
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
  const errorText = () => detail().status === "error" ? detail().outputText : "";

  return (
    <View class="min-w-0 gap-2">
      <If when={detail().shell}>{(value) => <ShellCard id={props.message.id} shell={value()} />}</If>
      <If when={detail().clock}>{(value) => <ClockCard id={props.message.id} clock={value()} />}</If>
      <If when={detail().sleep}>{(value) => <SleepCard id={props.message.id} sleep={value()} errorText={errorText()} />}</If>
      <If when={detail().checkpoint}>{(value) => <CheckpointCard id={props.message.id} checkpoint={value()} errorText={errorText()} />}</If>
      <If when={detail().capabilities}>{(value) => <CapabilitiesCard id={props.message.id} capabilities={value()} />}</If>
      <If when={detail().delegateList}>{(value) => <DelegateListCard id={props.message.id} list={value()} onInspectAgent={props.onInspectAgent} />}</If>
      {detail().swarm && detail().kind === "swarm" && (
        <SwarmCard id={props.message.id} swarm={detail().swarm!} errorText={errorText()} onInspectAgent={props.onInspectAgent} />
      )}
      {detail().board && (
        detail().board!.mode === "post"
          ? <BoardPostCard id={props.message.id} board={detail().board!} errorText={errorText()} />
          : <BoardReadCard id={props.message.id} board={detail().board!} errorText={errorText()} />
      )}
      <If when={detail().kanban}>{(value) => <KanbanCard id={props.message.id} kanban={value()} errorText={errorText()} />}</If>
      <If when={detail().codeIndex}>{(value) => <CodeIndexCard id={props.message.id} codeIndex={value()} />}</If>
      {detail().kind === "read" && (!!detail().readMeta || !!detail().outputText) && (
        <ReadFileCard id={props.message.id} meta={detail().readMeta} title={detail().title} outputText={detail().outputText} language={outputLanguage(input.text())} />
      )}
      {!!detail().plan?.length && (
        <PlanDetails id={props.message.id} steps={detail().plan!} explanation={detail().planExplanation} streaming={props.streaming} />
      )}
      {detail().kind === "compaction" && (
        <CompactionCard id={props.message.id} text={detail().outputText} status={detail().status} loading={output.reading()} meta={detail().compaction} />
      )}
      {!detail().codeIndex && (detail().queries.length > 0 || detail().results.length > 0 || detail().files.length > 0 || !!detail().page) && (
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
          errorText={errorText()}
          onOpenUrl={openReference}
        />
      )}
      {detail().fetch && (
        <FetchCard id={props.message.id} fetch={detail().fetch!} loading={detail().status === "running" || detail().status === "pending"} errorText={errorText()} onOpenUrl={openReference} />
      )}
      {detail().diffs.length > 0 && <DiffCards id={props.message.id} diffs={detail().diffs} />}
      {imageItems().length > 0 && (
        <ImageGallery id={props.message.id} images={imageItems()} fallbackPath={detail().imagePath} projectId={props.projectId ?? ""} projectPath={props.projectPath ?? ""} />
      )}
      {!!detail().agent && !detail().delegateList && !detail().board && (!!detail().agent!.task || !!detail().agent!.result) && (
        <AgentSummaryCard id={props.message.id} agent={detail().agent!} />
      )}
      {(showRawInput() || showRawOutput()) && (
        <GenericToolCard
          kind={detail().kind}
          showInput={showRawInput()}
          showOutput={showRawOutput()}
          formattedInput={formattedInput()}
          paramRows={paramRows()}
          outputHeaderLabel={outputHeaderLabel()}
          outputText={detail().outputText}
          outputLanguage={outputLanguage(input.text())}
        />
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
