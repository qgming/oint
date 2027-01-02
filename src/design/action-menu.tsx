import { signal, Text, type JSX } from "nsh";
import { ContextMenu, Menu, MenuItem } from "nsh/base";
import { MENU, MENU_ITEM } from "./controls";
import { Icon, type IconName } from "./icons";
import { Hint } from "./hint";
import { createPopupMotion, interactionMotion } from "./motion";

export interface MenuAction {
  testID?: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  destructive?: boolean;
  tooltip?: string;
  onSelect(): void;
}

export type MenuItemPresentation = {
  label: string;
  icon?: IconName;
  destructive?: boolean;
  checked?: boolean;
  radio?: boolean;
  trailing?: JSX.Element;
};

export function ActionMenuItem(props: {
  testID?: string;
  disabled?: boolean;
  tooltip?: string;
  presentation: MenuItemPresentation;
  onSelect(): void;
}) {
  return <MenuItem testID={props.testID}
    class={`${MENU_ITEM} ${interactionMotion()} ${props.presentation.destructive ? "text-destructive" : ""}`}
    role={props.presentation.radio ? "menuitemradio" : undefined}
    checked={props.presentation.radio ? props.presentation.checked : undefined}
    disabled={props.disabled} tooltip={<Hint text={props.tooltip} />} onSelect={props.onSelect}>
    {props.presentation.icon && <Icon name={props.presentation.icon} size={15} />}
    <Text class="min-w-0 flex-1">{props.presentation.label}</Text>
    {props.presentation.trailing}
  </MenuItem>;
}

export function ActionMenu(props: {
  trigger?: JSX.Element;
  contextTrigger?(buttonMenu?: JSX.Element): JSX.Element;
  items: readonly MenuAction[];
  placement?: "top" | "bottom";
  align?: "start" | "end";
  open?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  const mode = signal<"button" | "context" | null>(null);
  const controlled = props.open !== undefined;
  const opened = (source: "button" | "context") => controlled ? !!props.open && (mode() == null || mode() === source) : mode() === source;
  const changeOpen = (source: "button" | "context", open: boolean) => {
    if (open) { mode.set(source); props.onOpenChange?.(true); }
    else if (mode() === source || source === "button" && props.open) { mode.set(null); props.onOpenChange?.(false); }
  };
  const items = () => props.items.map((item) => <ActionMenuItem testID={item.testID} disabled={item.disabled} tooltip={item.tooltip}
    presentation={item} onSelect={item.onSelect} />);
  const buttonMotion = createPopupMotion(() => opened("button"));
  const contextMotion = createPopupMotion(() => opened("context"));
  const buttonMenu = props.trigger ? <Menu open={opened("button")} onOpenChange={({ open }) => changeOpen("button", open)}
    presentation="popover" placement={props.placement ?? "bottom"} align={props.align ?? "end"} offset={6} popupClass={MENU + " " + buttonMotion.popupClass()}
    {...(buttonMotion.popupStartingClass() ? { popupStartingClass: buttonMotion.popupStartingClass() } : {})}
    {...(buttonMotion.popupEndingClass() ? { popupEndingClass: buttonMotion.popupEndingClass() } : {})} trigger={props.trigger}>
    {items()}
  </Menu> : undefined;
  return props.contextTrigger ? <ContextMenu open={opened("context")} onOpenChange={({ open }) => changeOpen("context", open)}
    presentation="popover" offset={6} closeOnPressOutside popupClass={MENU + " " + contextMotion.popupClass()}
    {...(contextMotion.popupStartingClass() ? { popupStartingClass: contextMotion.popupStartingClass() } : {})}
    {...(contextMotion.popupEndingClass() ? { popupEndingClass: contextMotion.popupEndingClass() } : {})} trigger={props.contextTrigger(buttonMenu)}>
    {items()}
  </ContextMenu> : buttonMenu ?? null;
}
