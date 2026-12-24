import { Text, View } from "nsh";
import { Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { CodeBlockContent, CopyButton } from "../code-block";
import { lineCount } from "./shared";

export function ShellCard(props: {
  id: string;
  shell: { command: string; cwd: string; output: string; exitCode?: number };
}) {
  const outputLines = () => (props.shell.output ? lineCount(props.shell.output) : 0);

  return (
    <View testID={`tool-command-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="terminal" size={13} class="text-muted-foreground" />
        <Text class="shrink-0 text-xs font-medium text-foreground">{t("timeline.detail.fullCommand")}</Text>
        {!!props.shell.cwd && (
          <View class="min-w-0 flex-1 flex-row items-center gap-1">
            <Icon name="folderOpen" size={12} class="shrink-0 text-muted-foreground/80" />
            <Text class="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{props.shell.cwd}</Text>
          </View>
        )}
        {!props.shell.cwd && <View class="min-w-0 flex-1" />}
        {props.shell.exitCode !== undefined && (
          <Text
            class={
              "shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-3.5 font-medium " +
              (props.shell.exitCode === 0
                ? "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]"
                : "bg-destructive/12 text-destructive")
            }
          >
            {t("timeline.detail.exitCodePill", { code: props.shell.exitCode })}
          </Text>
        )}
        <CopyButton value={props.shell.command} class="-my-1 -mr-1" />
      </View>
      <CodeBlockContent code={props.shell.command} language="bash" contentClass="px-2 py-1.5" maxHeightClass="max-h-40" />
      {!!props.shell.output && (
        <>
          <View class="flex-row items-center gap-2 border-t border-border/60 bg-muted/20 px-2.5 py-1">
            <Text class="min-w-0 flex-1 text-[11px] font-medium text-muted-foreground">{t("timeline.detail.output")}</Text>
            {outputLines() > 1 && (
              <Text class="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                {t("timeline.detail.linesCount", { count: outputLines() })}
              </Text>
            )}
            <CopyButton value={props.shell.output} class="-my-1 -mr-1" />
          </View>
          <CodeBlockContent code={props.shell.output} language="text" contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
        </>
      )}
    </View>
  );
}
