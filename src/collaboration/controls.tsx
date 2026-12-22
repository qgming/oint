import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { OUTLINE_BUTTON } from "../design/controls";
import type { CollaborationView } from "./controller";
import type { CollaborationCopy } from "./copy";
export { StatusDot } from "../design/status-dot";

export function CollaborationNotice(props: { view: CollaborationView; text: CollaborationCopy }) {
  return <>
    {!!props.view.error() && <View class="shrink-0 gap-2 border-b border-border px-3 py-2"><Text role="alert" accessibilityLiveRegion="polite" class="text-xs leading-5 text-destructive">{props.view.error()}</Text><Button testID="collaboration-retry" class={`${OUTLINE_BUTTON} self-start`} disabled={props.view.loading() || props.view.busy()} onPress={() => { void props.view.refresh(); }}>{props.text.retry}</Button></View>}
    {!!props.view.notice() && <Text testID="collaboration-notice" accessibilityLiveRegion="polite" class="shrink-0 px-3 py-2 text-xs leading-5 text-muted-foreground">{props.view.notice()}</Text>}
    {props.view.loading() && !props.view.state() && <Text class="px-3 py-2 text-xs text-muted-foreground" accessibilityLiveRegion="polite">{props.text.loading}</Text>}
  </>;
}
