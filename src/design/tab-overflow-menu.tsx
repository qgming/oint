import { Scroll, signal, Text, View, type JSX, type ViewRef } from "nsh";
import { Button, Menu, MenuItem } from "nsh/base";
import { FOCUS, ICON_BUTTON, MENU } from "./controls";
import { Hint } from "./hint";
import { Icon } from "./icons";

export const TAB_SELECTED = "bg-accent text-accent-foreground";
export const TAB_UNSELECTED = "text-muted-foreground hover:bg-hover hover:text-foreground focus-within:bg-hover focus-within:text-foreground";

const OVERFLOW_TOLERANCE = 1;

export function computeTabOverflow(
  currentlyOverflowing: boolean,
  viewportWidth: number,
  contentWidth: number,
  buttonFootprint: number,
  viewportHasButton: boolean,
): boolean {
  if (viewportWidth <= 0 || contentWidth <= 0) return false;
  const availableWithoutButton = viewportWidth + (viewportHasButton ? buttonFootprint : 0);
  return currentlyOverflowing
    ? contentWidth > availableWithoutButton - OVERFLOW_TOLERANCE
    : contentWidth > availableWithoutButton + OVERFLOW_TOLERANCE;
}

export interface TabOverflowController {
  overflowing(): boolean;
  onViewportLayout(width: number): void;
  onContentLayout(width: number): void;
  clearContent(): void;
}

/**
 * Tracks whether a horizontal tab strip overflows its available space with
 * hysteresis matching the overflow trigger button's layout footprint.
 */
export function createTabOverflow(options: { buttonFootprint: number; reservedWidth?: number }): TabOverflowController {
  const reserved = options.reservedWidth ?? 0;
  const overflowing = signal(false);
  let viewportWidth = 0;
  let contentWidth = 0;
  let viewportHasButton = false;

  const update = () => {
    const next = computeTabOverflow(
      overflowing(),
      viewportWidth,
      contentWidth,
      options.buttonFootprint,
      viewportHasButton,
    );
    if (next !== overflowing()) overflowing.set(next);
  };

  return {
    overflowing: () => overflowing(),
    onViewportLayout(width: number) {
      viewportWidth = Math.max(0, width - reserved);
      viewportHasButton = overflowing();
      update();
    },
    onContentLayout(width: number) {
      contentWidth = Math.max(0, width);
      update();
    },
    clearContent() {
      contentWidth = 0;
      if (overflowing()) overflowing.set(false);
    },
  };
}

/**
 * Safely scrolls tab elements into view inside a horizontal `<Scroll>`,
 * deferring until the target tab has been laid out so native `reveal` never
 * runs against unlaid-out or hidden views.
 */
export function createTabReveal(canReveal: () => boolean = () => true) {
  const nodes = new Map<string, ViewRef>();
  const laidOut = new Set<string>();
  let pending: { id: string; horizontal: "nearest" | "center"; animated: boolean } | null = null;
  let preferredAlign: "nearest" | "center" = "nearest";
  let revealCount = 0;

  const flush = (id: string) => {
    if (!pending || pending.id !== id || !canReveal()) return;
    const node = nodes.get(id);
    if (!node || !laidOut.has(id)) return;
    const { horizontal, animated } = pending;
    pending = null;
    node.reveal({ horizontal, animated });
  };

  return {
    register(id: string, node: ViewRef) {
      nodes.set(id, node);
      flush(id);
    },
    unregister(id: string) {
      nodes.delete(id);
      laidOut.delete(id);
      if (pending?.id === id) pending = null;
    },
    onTabLayout(id: string, width: number) {
      if (width > 0) {
        laidOut.add(id);
        flush(id);
      } else {
        laidOut.delete(id);
      }
    },
    reveal(id: string, horizontal: "nearest" | "center" = "nearest", animated = true) {
      revealCount += 1;
      if (canReveal() && laidOut.has(id)) {
        pending = null;
        nodes.get(id)?.reveal({ horizontal, animated });
      } else {
        pending = { id, horizontal, animated };
      }
    },
    select(id: string, activate: () => void, horizontal: "nearest" | "center" = "center") {
      preferredAlign = horizontal;
      const before = revealCount;
      activate();
      if (revealCount === before) {
        preferredAlign = "nearest";
        this.reveal(id, horizontal, true);
      }
    },
    revealActive(id: string | null | undefined) {
      if (!id) return;
      const align = preferredAlign;
      preferredAlign = "nearest";
      this.reveal(id, align, true);
    },
  };
}

export interface TabOverflowItem {
  id: string;
  testID?: string;
  title: string;
  tooltip?: string;
  active: boolean;
}

export function TabOverflowMenu<T extends TabOverflowItem>(props: {
  testID?: string;
  itemTestID?(id: string): string;
  label: string;
  items: readonly T[];
  renderIcon(item: T): JSX.Element;
  onSelect(id: string): void;
}) {
  const open = signal(false);
  return (
    <Menu
      open={open()}
      onOpenChange={({ open: next }) => open.set(next)}
      presentation="popover"
      placement="bottom"
      align="end"
      offset={6}
      margin={8}
      popupClass={`${MENU} min-w-[180px] max-w-[260px]`}
      trigger={
        <Button
          testID={props.testID}
          expanded={open()}
          class={`${ICON_BUTTON} ${open() ? TAB_SELECTED : ""}`}
          accessibilityLabel={props.label}
          tooltip={<Hint text={props.label} />}
        >
          <Icon name="chevronDown" size={15} />
        </Button>
      }
    >
      <Scroll class="min-h-0 max-h-[320px]" contentClass="flex-col">
        <Each of={props.items} key={(item) => item.id}>
          {(item) => (
            <MenuItem
              testID={item().testID ?? props.itemTestID?.(item().id)}
              role="menuitemradio"
              checked={item().active}
              accessibilityLabel={item().title}
              tooltip={<Hint text={item().tooltip ?? item().title} />}
              class={`min-h-7 flex-row items-center gap-2 rounded-md px-2 py-1 text-left text-xs ${FOCUS} ${item().active ? TAB_SELECTED : "text-popover-foreground hover:bg-hover focus-visible:bg-hover"}`}
              onSelect={() => props.onSelect(item().id)}
            >
              {props.renderIcon(item())}
              <Text class={`min-w-0 flex-1 truncate text-xs ${item().active ? "font-medium" : ""}`}>
                {item().title}
              </Text>
              <View class="w-4 shrink-0 items-center justify-center">
                {item().active && <Icon name="check" size={14} />}
              </View>
            </MenuItem>
          )}
        </Each>
      </Scroll>
    </Menu>
  );
}
