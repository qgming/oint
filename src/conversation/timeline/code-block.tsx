import { Clipboard, cleanup, Scroll, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { FOCUS } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { ToolDiff } from "./tool-presentation";
import { ConversationFileText } from "./markdown-view";
import { Hint } from "../../design/hint";
import { t } from "../../i18n";

export function CopyButton(props: {
  value: string;
  label?: string;
  copiedLabel?: string;
  size?: "xs" | "sm";
  class?: string;
  testID?: string;
}) {
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { if (timer) clearTimeout(timer); });

  const onCopy = () => {
    if (!props.value) return;
    void Clipboard.writeText(props.value).then(() => {
      copied.set(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        copied.set(false);
      }, 2000);
    }).catch(() => {});
  };

  const buttonSize = props.size === "sm" ? "h-7 w-7 rounded-md" : "h-6 w-6 rounded-[5px]";
  const iconSize = props.size === "sm" ? 14 : 13;
  const label = () => copied() ? (props.copiedLabel ?? t("timeline.copied")) : (props.label ?? t("timeline.copy"));

  return (
    <Button
      testID={props.testID}
      class={`${buttonSize} shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${FOCUS} ${props.class ?? ""}`}
      accessibilityLabel={label()}
      tooltip={<Hint text={label()} />}
      onPress={onCopy}
    >
      <Icon name={copied() ? "check" : "copy"} size={iconSize} />
    </Button>
  );
}

/** Scrollable code body used inside compact tool cards. */
export function CodeBlockContent(props: {
  code: string;
  language?: string;
  maxHeightClass?: string;
  contentClass?: string;
  testID?: string;
}) {
  const document = () => ({
    blocks: [{
      type: "codeBlock" as const,
      language: props.language || "text",
      code: props.code,
      wrap: true,
    }],
  });

  return (
    <Scroll
      testID={props.testID}
      class={props.maxHeightClass ?? "max-h-64"}
      contentClass={props.contentClass ?? "px-2 py-1.5"}
    >
      <TextView
        document={document()}
        codeBlockLanguageLabel={false}
        classes={{
          root: "gap-0",
          codeBlock: "border-0 bg-transparent p-0",
          codeBlockCode: "font-mono text-xs leading-[18px] text-foreground",
        }}
        selectable
      />
    </Scroll>
  );
}

/** Compact code container replicating oint-old's CodeBlock (size="sm"). */
export function CodeBlock(props: {
  code: string;
  language?: string;
  title?: string;
  maxHeightClass?: string;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      class="group relative w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30"
    >
      {props.title ? (
        <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
          <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{props.title}</Text>
          <CopyButton value={props.code} class="-my-1 -mr-1" />
        </View>
      ) : (
        <View class="absolute top-1.5 right-1.5 z-10 rounded-[5px] border border-border/60 bg-background opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <CopyButton value={props.code} />
        </View>
      )}
      <CodeBlockContent
        code={props.code}
        language={props.language}
        maxHeightClass={props.maxHeightClass}
        contentClass="px-2 py-1.5"
      />
    </View>
  );
}

/** Diff viewer matching oint-old's DiffDetails (CodeBlock size="sm" + per-line diff highlight). */
export function DiffCodeBlock(props: { diff: ToolDiff; testID?: string }) {
  const patch = () => props.diff.lines.map((line) => {
    const sign = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
    return `${sign}${line.text}`;
  }).join("\n");

  return (
    <View
      testID={props.testID}
      class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30"
    >
      <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="edit" size={13} class="text-muted-foreground" />
        <ConversationFileText testID={props.testID + "-file"} path={props.diff.path} label={props.diff.path || t("timeline.detail.output")} />
        <View class="shrink-0 flex-row items-center gap-1.5">
          <Text class="text-[11px] font-medium tabular-nums text-[#157347] dark:text-[#3fb950]">+{props.diff.additions}</Text>
          <Text class="text-[11px] font-medium tabular-nums text-[#cf222e] dark:text-[#f85149]">−{props.diff.deletions}</Text>
        </View>
        <CopyButton value={patch()} class="-my-1 -mr-1" />
      </View>
      <Scroll class="max-h-96" contentClass="py-1">
        {props.diff.lines.map((line) => (
          <View
            class={
              "min-w-0 flex-row px-2 " +
              (line.kind === "added"
                ? "bg-[#157347]/12 dark:bg-[#3fb950]/16"
                : line.kind === "removed"
                  ? "bg-destructive/10"
                  : "")
            }
          >
            <Text
              class={
                "w-3.5 shrink-0 font-mono text-xs leading-[18px] " +
                (line.kind === "removed"
                  ? "text-[#cf222e] dark:text-[#f85149]"
                  : line.kind === "added"
                    ? "text-[#157347] dark:text-[#3fb950]"
                    : "text-muted-foreground/70")
              }
            >
              {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
            </Text>
            <Text class="min-w-0 flex-1 font-mono text-xs leading-[18px] text-foreground">{line.text || " "}</Text>
          </View>
        ))}
      </Scroll>
    </View>
  );
}
