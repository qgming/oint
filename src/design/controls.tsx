import { Button } from "nsh/base";
import { Icon, type IconName } from "./icons";
import { Hint } from "./hint";
import { StatusDot } from "./status-dot";
import { interactionMotion } from "./motion";

export const FOCUS = "focus-visible:ring-1 focus-visible:ring-ring/60";
const TEXT_BUTTON = "min-h-8 flex-row items-center justify-center gap-2 rounded-md px-3 text-xs disabled:opacity-40 " + FOCUS;
export const ICON_BUTTON = "h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:opacity-40";
export const QUIET_BUTTON = TEXT_BUTTON + " hover:bg-hover";
export const OUTLINE_BUTTON = QUIET_BUTTON + " border border-border";
export const PRIMARY_BUTTON = "min-h-8 items-center justify-center rounded-md bg-primary-fill px-3 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-40 " + FOCUS;
export const DANGER_BUTTON = TEXT_BUTTON + " bg-destructive text-destructive-foreground hover:opacity-90";
export const CARD_BUTTON = "min-h-12 flex-row items-center gap-3 rounded-xl bg-card px-4 text-left hover:bg-hover disabled:opacity-40 " + FOCUS;
export const FIELD = "h-9 min-w-0 rounded-md border border-input bg-composer px-3 text-sm disabled:opacity-40 " + FOCUS;
export const INPUT_FIELD = "h-9 min-w-0 rounded-md border border-input bg-composer px-3 text-sm disabled:opacity-40";
export const MENU = "min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg";
export const MENU_ITEM = "min-h-8 flex-row items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover disabled:opacity-40";

export const ROW = "min-h-8 flex-row items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover focus-visible:bg-hover disabled:opacity-50";

interface IconButtonProps {
  testID?: string;
  icon: IconName;
  label: string;
  onPress(): void;
  tooltip?: string;
  status?: string;
  accessibilityDescription?: string;
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  size?: number;
}

export function IconButton(props: IconButtonProps) {
  return <Button testID={props.testID || undefined} class={`${ICON_BUTTON} selected:bg-accent selected:text-accent-foreground ${interactionMotion()}`}
    selected={props.selected} expanded={props.expanded} disabled={props.disabled}
    accessibilityLabel={props.label} accessibilityDescription={props.accessibilityDescription}
    tooltip={<Hint text={props.tooltip ?? props.label} />} onPress={props.onPress}>
    <Icon name={props.icon} size={props.size ?? 16} />
    {props.status && <StatusDot testID={props.testID && props.testID + "-notice"} class="absolute right-0.5 top-0.5" status={props.status} />}
  </Button>;
}
