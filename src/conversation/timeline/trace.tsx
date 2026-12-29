import { Text, View, type JSX } from "nsh";
import { Button, Collapsible } from "nsh/base";
import { FOCUS } from "../../design/controls";
import { Icon, type IconName } from "../../design/icons";
import { chevronStyle, COLLAPSIBLE_SPRING } from "../../design/motion";
import { Hint } from "../../design/hint";
import { t } from "../../i18n";

export type TraceLineStatus = "running" | "error" | "pending";

/** Vertical container for trace items matching oint-old `Trace`. */
export function Trace(props: { class?: string; testID?: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} class={`w-full min-w-0 gap-2 ${props.class ?? ""}`}>
      {props.children}
    </View>
  );
}

/** 16x16 trace icon wrapper matching oint-old `TraceIcon`. */
export function TraceIcon(props: { children: JSX.Element; class?: string }) {
  return (
    <View class={`h-4 w-4 shrink-0 items-center justify-center ${props.class ?? ""}`}>
      {props.children}
    </View>
  );
}

/** Single-line trace title (14px). */
export function TraceTitle(props: {
  children: string;
  running?: boolean;
  wrap?: boolean;
  class?: string;
}) {
  return (
    <Text
      class={
        `min-w-0 shrink text-sm leading-5 ${props.wrap ? "" : "truncate"} ` +
        (props.class ?? "")
      }
    >
      {props.children}
    </Text>
  );
}

/** Muted inline metadata beside a trace title (exit code, counts, etc.). */
export function TraceDescription(props: { children: string; class?: string }) {
  return (
    <Text class={`shrink-0 text-sm leading-5 text-muted-foreground/70 ${props.class ?? ""}`}>
      {props.children}
    </Text>
  );
}

/** Compact diff +/- badge matching oint-old `.wb-diff-count`. */
export function TraceDiffCounts(props: { additions: number; deletions: number }) {
  return (
    <View class="shrink-0 flex-row items-center gap-1.5">
      <Text class="text-[11px] font-medium text-[#157347] dark:text-[#3fb950]">+{props.additions}</Text>
      <Text class="text-[11px] font-medium text-[#cf222e] dark:text-[#f85149]">−{props.deletions}</Text>
    </View>
  );
}

/** Non-interactive trace row matching oint-old `TraceLine`. */
export function TraceLine(props: {
  status?: TraceLineStatus;
  class?: string;
  testID?: string;
  live?: boolean;
  children: JSX.Element;
}) {
  const tone = () => props.status === "error"
    ? "text-destructive"
    : props.status === "pending"
      ? "text-muted-foreground opacity-60"
      : "text-muted-foreground";

  return (
    <View
      testID={props.testID}
      accessibilityLiveRegion={props.live ? "polite" : undefined}
      class={`max-w-full min-w-0 flex-row items-center gap-2 self-start ${tone()} ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

/**
 * Collapsible trace item replicating oint-old's `TraceCollapsible` + `TraceCollapsibleTrigger` + `TraceCollapsibleContent`:
 * - Trigger hugs content, 14px muted-foreground turning foreground on hover (no gray pill hover box)
 * - Rotating ChevronRight immediately after line content (160ms easeOutCubic)
 * - Smooth native height reveal via NSH `Collapsible` with `reveal` + `COLLAPSIBLE_SPRING`
 * - `borderless` omits the left vertical line and indent (used by `FinalProcess` duration summary!)
 */
export function TraceCollapsible(props: {
  open: boolean;
  onToggle(): void;
  testID?: string;
  contentTestID?: string;
  accessibilityLabel: string;
  accessibilityDescription?: string;
  status?: TraceLineStatus;
  borderless?: boolean;
  inline?: boolean;
  contentClass?: string;
  trigger: JSX.Element;
  trailing?: JSX.Element;
  children: JSX.Element;
}) {
  const triggerTone = () => props.status === "error"
    ? "text-destructive"
    : props.status === "pending"
      ? "text-muted-foreground opacity-60 hover:text-foreground"
      : "text-muted-foreground hover:text-foreground";

  const contentWrapClass = () => props.inline ? "min-w-0" : props.borderless
    ? `mt-2 mb-1 ml-0 min-w-0 pl-0 text-foreground ${props.contentClass ?? ""}`
    : `mt-2 mb-1 ml-[7px] min-w-0 border-l border-border pr-1 pl-4 text-muted-foreground ${props.contentClass ?? ""}`;

  return (
    <Collapsible
      open={props.inline || props.open}
      reveal={!props.inline}
      revealSpring={COLLAPSIBLE_SPRING}
      class="w-full min-w-0"
      content={<View testID={props.contentTestID} class={contentWrapClass()}>{props.children}</View>}
    >
      <If when={!props.inline}>
        <View class="min-w-0 flex-row items-center gap-1">
          <Button
            testID={props.testID}
            accessibilityLabel={props.accessibilityLabel}
            accessibilityDescription={props.accessibilityDescription}
            accessibilityState={{ expanded: props.open }}
            class={`group max-w-full min-w-0 shrink flex-row items-center gap-1 rounded-md text-left transition-colors ${triggerTone()} ${FOCUS}`}
            onPress={props.onToggle}
          >
            <View class="min-w-0 shrink flex-row items-center gap-2">
              {props.trigger}
            </View>
            <View class="h-4 w-4 shrink-0 items-center justify-center" style={chevronStyle(props.open)}>
              <Icon name="chevronRight" size={15} />
            </View>
          </Button>
          {props.trailing}
        </View>
      </If>
    </Collapsible>
  );
}

/**
 * Clean subagent dispatch / reply trace row matching oint-old's `SubagentTrace`:
 * - Standard TraceCollapsible trigger with agent/message icon + title + chevron
 * - Optional compact ArrowUpRight ghost icon button right beside the trigger to inspect execution
 * - Content reveals only the markdown body cleanly under the vertical guide line
 */
export function SubagentTrace(props: {
  open: boolean;
  onToggle(): void;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  title: string;
  icon: JSX.Element;
  status?: TraceLineStatus;
  inspectLabel?: string;
  onInspect?(): void;
  children?: JSX.Element;
}) {
  return (
    <TraceCollapsible
      open={props.open}
      onToggle={props.onToggle}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityDescription={props.accessibilityDescription}
      status={props.status}
      trigger={
        <>
          <TraceIcon>{props.icon}</TraceIcon>
          <TraceTitle running={props.status === "running"}>{props.title}</TraceTitle>
        </>
      }
      trailing={
        props.onInspect ? (
          <Button
            class={`h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${FOCUS}`}
            accessibilityLabel={props.inspectLabel ?? t("timeline.viewExecution", { title: props.title })}
            tooltip={<Hint text={props.inspectLabel ?? t("timeline.viewExecution", { title: props.title })} />}
            onPress={props.onInspect}
          >
            <Icon name="arrowUpRight" size={14} />
          </Button>
        ) : undefined
      }
    >
      {props.children}
    </TraceCollapsible>
  );
}

/** Subtle horizontal turn divider matching oint-old's `.wb-notice`. */
export function ConversationDivider(props: {
  icon: IconName;
  label: string;
  tone?: "default" | "warning" | "error";
  testID?: string;
}) {
  const textTone = () => props.tone === "error"
    ? "text-destructive"
    : props.tone === "warning"
      ? "text-[#b2802d] dark:text-[#d4ad67]"
      : "text-muted-foreground";
  const ruleTone = () => props.tone === "error"
    ? "bg-destructive/30"
    : props.tone === "warning"
      ? "bg-[#b2802d]/30 dark:bg-[#d4ad67]/30"
      : "bg-border";

  return (
    <View testID={props.testID} class="my-1 w-full min-w-0 flex-row items-center gap-3">
      <View class={`h-px min-w-4 flex-1 ${ruleTone()}`} />
      <View class={`min-w-0 shrink flex-row items-center gap-1.5 ${textTone()}`}>
        <Icon name={props.icon} size={14} class="opacity-80" />
        <Text class="min-w-0 shrink text-xs leading-5">{props.label}</Text>
      </View>
      <View class={`h-px min-w-4 flex-1 ${ruleTone()}`} />
    </View>
  );
}
