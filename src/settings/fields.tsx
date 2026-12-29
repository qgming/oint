import { Text, View, type JSX } from "nsh";
import { FOCUS } from "../design/controls";

export const TOGGLE = `shrink-0 rounded-full disabled:opacity-40 ${FOCUS}`;
export const TOGGLE_TRACK = "h-5 w-9 justify-center rounded-full bg-muted-foreground/40 checked:bg-primary-fill";
export const TOGGLE_THUMB = "ml-0.5 h-4 w-4 rounded-full bg-background checked:translate-x-4 checked:bg-primary-foreground";

export function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function SettingRow(props: { label: string; description?: string; children: JSX.Element }) {
  return <View class="flex-row flex-wrap items-start justify-between gap-x-4 gap-y-3 py-3">
    <View class="min-w-32 flex-1 gap-1"><Text class="text-[13px]">{props.label}</Text>{props.description && <Text class="text-xs leading-5 text-muted-foreground">{props.description}</Text>}</View>
    {props.children}
  </View>;
}
