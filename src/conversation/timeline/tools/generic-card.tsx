import { Text, View } from "nsh";
import { Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { CodeBlockContent, CopyButton } from "../code-block";
import { lineCount } from "./shared";

export function GenericToolCard(props: {
  kind: string;
  showInput: boolean;
  showOutput: boolean;
  formattedInput: string;
  paramRows: { key: string; value: string }[] | null;
  outputHeaderLabel: string;
  outputText: string;
  outputLanguage: string;
}) {
  const rawOutputLines = () => (props.outputText ? lineCount(props.outputText) : 0);

  return (
    <View class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      {props.showInput && (
        <>
          <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
            <Icon name={props.kind === "mcp" ? "plug" : "wrench"} size={13} class="text-muted-foreground" />
            <Text class="min-w-0 flex-1 text-xs font-medium text-foreground">
              {props.paramRows ? t("timeline.detail.parameters") : t("timeline.detail.input")}
            </Text>
            <CopyButton value={props.formattedInput} class="-my-1 -mr-1" />
          </View>
          {props.paramRows ? (
            <View class="min-w-0 gap-1 px-2.5 py-2">
              {props.paramRows.map((row) => (
                <View class="min-w-0 flex-row items-baseline gap-2">
                  <Text class="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{row.key}</Text>
                  <Text class="min-w-0 flex-1 font-mono text-xs leading-[18px] text-foreground">{row.value}</Text>
                </View>
              ))}
            </View>
          ) : (
            <CodeBlockContent code={props.formattedInput} language="json" contentClass="px-2 py-1.5" maxHeightClass="max-h-64" />
          )}
        </>
      )}
      {props.showOutput && (
        <>
          <View class={`flex-row items-center gap-2 px-2.5 ${props.showInput ? "border-t border-border/60 bg-muted/20 py-1" : "border-b border-border/50 py-1.5"}`}>
            <Text class={`min-w-0 flex-1 truncate font-medium ${props.showInput ? "text-[11px] text-muted-foreground" : "text-xs text-foreground"}`}>
              {props.outputHeaderLabel}
            </Text>
            {rawOutputLines() > 1 && (
              <Text class="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                {t("timeline.detail.linesCount", { count: rawOutputLines() })}
              </Text>
            )}
            <CopyButton value={props.outputText} class="-my-1 -mr-1" />
          </View>
          <CodeBlockContent code={props.outputText} language={props.outputLanguage} contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
        </>
      )}
    </View>
  );
}
