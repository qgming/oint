import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { OUTLINE_BUTTON } from "../design/controls";
import type { CollaborationView } from "./controller";
import { collaborationStatus, type CollaborationCopy } from "./copy";

export function StatusDot(props: { status: string; size?: number }) {
  const color = () => ["failed", "error", "errored"].includes(props.status) ? "bg-destructive"
    : ["waiting", "awaitingApproval", "waiting-approval"].includes(props.status) ? "bg-amber-500"
    : ["running", "queued", "dispatching", "starting", "in_progress"].includes(props.status) ? "bg-blue-500"
    : props.status === "completed" || props.status === "active" || props.status === "idle" ? "bg-emerald-500" : "bg-muted-foreground/60";
  return <View accessible={false} class={`shrink-0 rounded-full ${color()}`} style={{ width: props.size ?? 6, height: props.size ?? 6 }} />;
}

export function StatusLabel(props: { status: string; text: CollaborationCopy }) {
  return <View class="shrink-0 flex-row items-center gap-1.5"><StatusDot status={props.status} /><Text class="text-[11px] text-muted-foreground">{collaborationStatus(props.status, props.text)}</Text></View>;
}

export function CollaborationNotice(props: { view: CollaborationView; text: CollaborationCopy }) {
  return <>
    {!!props.view.error() && <View class="shrink-0 gap-2 border-b border-border px-3 py-2"><Text role="alert" accessibilityLiveRegion="polite" class="text-xs leading-5 text-destructive">{props.view.error()}</Text><Button testID="collaboration-retry" class={`${OUTLINE_BUTTON} self-start`} disabled={props.view.loading() || props.view.busy()} onPress={() => { void props.view.refresh(); }}>{props.text.retry}</Button></View>}
    {!!props.view.notice() && <Text testID="collaboration-notice" accessibilityLiveRegion="polite" class="shrink-0 px-3 py-2 text-xs leading-5 text-muted-foreground">{props.view.notice()}</Text>}
    {props.view.loading() && !props.view.state() && <Text class="px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">{props.text.loading}</Text>}
  </>;
}
