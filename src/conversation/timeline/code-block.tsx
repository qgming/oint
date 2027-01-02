import { announce, Clipboard, cleanup, computed, linkedSignal, Scroll, Text, View, type ClipboardWrite } from "nsh";
import { Button, TextView } from "nsh/base";
import { FOCUS } from "../../design/controls";
import { motionClass } from "../../design/motion";
import { Icon } from "../../design/icons";
import type { ToolDiff } from "./tool-presentation";
import { ConversationFileText } from "./markdown-view";
import { Hint } from "../../design/hint";
import { t } from "../../i18n";

export function CopyButton(props: {
  value: string;
  itemKey?: string;
  label?: string;
  copiedLabel?: string;
  size?: "xs" | "sm";
  class?: string;
  testID?: string;
}) {
  const target = computed(() => ({ key: props.itemKey ?? props.testID, value: props.value }), {
    equals: (previous, next) => previous.key === next.key && previous.value === next.value,
  });
  const feedback = linkedSignal<ClipboardWrite | "rejected" | "pending" | null>(() => { target(); return null; });
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    generation += 1;
    if (timer !== undefined) clearTimeout(timer);
  });

  const buttonSize = props.size === "sm" ? "h-7 w-7 rounded-md" : "h-6 w-6 rounded-[5px]";
  const iconSize = props.size === "sm" ? 14 : 13;
  const label = () => {
    switch (feedback()) {
      case "written": return props.copiedLabel ?? t("timeline.copied");
      case "pending": return t("timeline.copying");
      case "requested": return t("timeline.copyRequested");
      case "failed": return t("timeline.copyFailed");
      case "rejected": return t("timeline.copyUnavailable");
      default: return props.label ?? t("timeline.copy");
    }
  };
  const failed = () => feedback() === "failed" || feedback() === "rejected";
  const onCopy = async () => {
    const snapshot = target();
    if (!snapshot.value) return;
    const current = ++generation;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    feedback.set("pending");
    let result: ClipboardWrite | "rejected";
    try { result = await Clipboard.writeText(snapshot.value); }
    catch { result = "rejected"; }
    if (current !== generation || target() !== snapshot) return;
    feedback.set(result);
    announce(label());
    timer = setTimeout(() => {
      if (current !== generation || target() !== snapshot) return;
      timer = undefined;
      feedback.set(null);
    }, 2000);
  };

  return (
    <Button
      testID={props.testID}
      class={`${buttonSize} shrink-0 items-center justify-center text-muted-foreground hover:bg-hover hover:text-foreground ${FOCUS} ${motionClass("transition-colors")} ${props.class ?? ""}`}
      accessibilityLabel={label()}
      accessibilityState={{ busy: feedback() === "pending" }}
      tooltip={<Hint text={label()} />}
      onPress={() => { void onCopy(); }}
    >
      <Icon name={feedback() === "written" ? "check" : feedback() === "pending" ? "loader" : feedback() === "requested" ? "details" : failed() ? "circleAlert" : "copy"} size={iconSize}
        class={(failed() ? "text-destructive " : "") + (feedback() === "pending" ? motionClass("animate-spin") : "")} />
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
      class="group relative w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card"
    >
      {props.title ? (
        <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
          <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{props.title}</Text>
          <CopyButton value={props.code} class="-my-1 -mr-1" />
        </View>
      ) : (
        <View class={`absolute top-1.5 right-1.5 z-10 rounded-[5px] border border-border/60 bg-background pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 ${motionClass("transition-opacity")}`}>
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
      class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card"
    >
      <View class="flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="edit" size={13} class="text-muted-foreground" />
        <ConversationFileText testID={props.testID + "-file"} path={props.diff.path} label={props.diff.path || t("timeline.detail.output")} />
        <View class="shrink-0 flex-row items-center gap-1.5">
          <Text class="text-[11px] font-medium tabular-nums text-success">+{props.diff.additions}</Text>
          <Text class="text-[11px] font-medium tabular-nums text-[#cf222e] dark:text-[#f85149]">−{props.diff.deletions}</Text>
        </View>
        <CopyButton value={patch()} itemKey={props.testID} class="-my-1 -mr-1" />
      </View>
      <Scroll class="max-h-96" contentClass="py-1">
        {props.diff.lines.map((line) => (
          <View
            class={
              "min-w-0 flex-row px-2 " +
              (line.kind === "added"
                ? "bg-success/12"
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
                    ? "text-success"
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
