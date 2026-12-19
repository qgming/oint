import { Text, type JSX } from "nsh";
import { Menu, MenuItem } from "nsh/base";
import { MENU, MENU_ITEM } from "./controls";
import { Icon, type IconName } from "./icons";
import { Hint } from "./hint";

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
    class={MENU_ITEM + (props.presentation.destructive ? " text-destructive" : "")}
    role={props.presentation.radio ? "menuitemradio" : undefined}
    checked={props.presentation.radio ? props.presentation.checked : undefined}
    disabled={props.disabled} tooltip={<Hint text={props.tooltip} />} onSelect={props.onSelect}>
    {props.presentation.icon && <Icon name={props.presentation.icon} size={15} />}
    <Text class="min-w-0 flex-1">{props.presentation.label}</Text>
    {props.presentation.trailing}
  </MenuItem>;
}

export function ActionMenu(props: {
  trigger: JSX.Element;
  items: readonly MenuAction[];
  open?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  return <Menu open={props.open} onOpenChange={({ open }) => props.onOpenChange?.(open)}
    presentation="popover" placement="bottom" align="end" offset={6} popupClass={MENU} trigger={props.trigger}>
    {props.items.map((item) => <ActionMenuItem testID={item.testID} disabled={item.disabled} tooltip={item.tooltip}
      presentation={item} onSelect={item.onSelect} />)}
  </Menu>;
}
