import { cleanup, PanResponder, reduceMotion, signal, View, type JSX, type ViewRef } from "nsh";
import { animateFrame, drawerShellStyle, SIDEBAR_DURATION_MS, SIDEBAR_LAYOUT_ANIMATION } from "./motion";

export interface DrawerAnimator {
  bind(node: ViewRef | null): void;
  mounted(): boolean;
  prepare(nextOpen: boolean): void;
}

/** Coordinates native layout animation + GPU-accelerated directional slide + exit retention for a collapsible side drawer. */
export function createDrawerAnimator(open: () => boolean): DrawerAnimator {
  let frame: ViewRef | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closing = signal(false);

  cleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const prepare = (nextOpen: boolean) => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (open() === nextOpen) return;
    animateFrame(frame, SIDEBAR_LAYOUT_ANIMATION);
    if (nextOpen || reduceMotion()) {
      closing.set(false);
    } else {
      closing.set(true);
      timer = setTimeout(() => {
        timer = undefined;
        closing.set(false);
      }, SIDEBAR_DURATION_MS + 30);
    }
  };

  return {
    bind: (node) => { frame = node; },
    mounted: () => open() || closing(),
    prepare,
  };
}

interface ResizeHandleProps {
  side: "left" | "right";
  label: string;
  min: number;
  max: number;
  value: number;
  onChange(size: number, commit: boolean): void;
  onReset(): void;
}

function ResizeHandle(props: ResizeHandleProps) {
  const dragging = signal(false);
  let startWidth = 0;
  let lastWidth = 0;
  let lastTapAt = 0;

  const clamp = (width: number) => Math.round(Math.min(props.max, Math.max(props.min, width)));

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      const now = Date.now();
      if (now - lastTapAt <= 320) {
        lastTapAt = 0;
        dragging.set(false);
        props.onReset();
        return;
      }
      lastTapAt = now;
      startWidth = props.value;
      lastWidth = props.value;
      dragging.set(true);
    },
    onPanResponderMove: (_event, gesture) => {
      if (!dragging()) return;
      const delta = props.side === "left" ? gesture.dx : -gesture.dx;
      const next = clamp(startWidth + delta);
      if (next !== lastWidth) {
        lastWidth = next;
        props.onChange(next, false);
      }
    },
    onPanResponderRelease: () => {
      if (!dragging()) return;
      dragging.set(false);
      props.onChange(lastWidth, true);
    },
    onPanResponderTerminate: () => {
      if (!dragging()) return;
      dragging.set(false);
      props.onChange(startWidth, false);
    },
  });

  return (
    <View
      role="adjustable"
      focusable
      accessibilityLabel={props.label}
      accessibilityHint="拖动或按左右方向键调整宽度，双击恢复默认宽度"
      accessibilityValue={{ min: props.min, max: props.max, now: Math.round(props.value) }}
      class={`group absolute top-0 bottom-0 z-20 w-[9px] items-center justify-center focus-visible:outline-none ${props.side === "left" ? "-left-[4px]" : "-right-[4px]"}`}
      style={{ cursor: "col-resize" }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && dragging()) {
          dragging.set(false);
          props.onChange(startWidth, false);
          return;
        }
        const step = event.modifiers.shift ? 40 : 10;
        let next: number | null = null;
        if (event.key === "Home") next = props.min;
        else if (event.key === "End") next = props.max;
        else if (event.key === "ArrowLeft") next = props.value + (props.side === "left" ? -step : step);
        else if (event.key === "ArrowRight") next = props.value + (props.side === "left" ? step : -step);
        if (next !== null) props.onChange(clamp(next), true);
      }}
      {...responder.panHandlers}
    >
      <View
        class={`h-full w-px transition-colors ${dragging() ? "bg-primary" : "bg-transparent group-hover:bg-muted-foreground/50 group-focus-visible:bg-muted-foreground"}`}
      />
    </View>
  );
}

export interface AnimatedWorkbenchPanelsProps {
  sidebarOpen: boolean;
  sidebarSize: number;
  sidebarMin: number;
  sidebarMax: number;
  sidebarAnimator: DrawerAnimator;
  onSidebarResize(size: number, commit: boolean): void;
  onSidebarReset(): void;
  sidebar: JSX.Element;

  inspectorOpen: boolean;
  inspectorSize: number;
  inspectorMin: number;
  inspectorMax: number;
  inspectorAnimator: DrawerAnimator;
  onInspectorResize(size: number, commit: boolean): void;
  onInspectorReset(): void;
  inspector: JSX.Element;

  children: JSX.Element;
}

/**
 * Three-column workbench layout with directional GPU-accelerated edge slide:
 * - Outer clip frames animate width natively via `animateLayout` (220ms cubic-bezier(0.22, 1, 0.36, 1))
 * - Inner fixed-width drawer shells glide directly from/to their respective left/right window edges
 *   using native `transform` (`translateX`) + subtle opacity ramp on the same curve — no squishing or popping
 * - Instant drag resizing with double-click reset and keyboard support
 */
export function AnimatedWorkbenchPanels(props: AnimatedWorkbenchPanelsProps) {
  return (
    <View testID="workbench-panels" class="min-h-0 flex-1 flex-row overflow-hidden">
      <View
        ref={props.sidebarAnimator.bind}
        style={{ width: props.sidebarOpen ? props.sidebarSize : 0 }}
        class="relative h-full shrink-0 overflow-hidden bg-sidebar"
        accessibilityElementsHidden={!props.sidebarOpen}
        importantForAccessibility={props.sidebarOpen ? "auto" : "no-hide-descendants"}
      >
        <View
          style={drawerShellStyle("left", props.sidebarOpen, props.sidebarSize)}
          class="absolute top-0 bottom-0 left-0 shrink-0 border-r border-border bg-sidebar"
        >
          <View class="min-h-0 flex-1">
            {props.sidebarAnimator.mounted() && props.sidebar}
          </View>
        </View>
      </View>

      <View class="relative min-h-0 min-w-0 flex-1">
        {props.children}
        {props.sidebarOpen && (
          <ResizeHandle
            side="left"
            label="调整项目栏宽度"
            min={props.sidebarMin}
            max={props.sidebarMax}
            value={props.sidebarSize}
            onChange={props.onSidebarResize}
            onReset={props.onSidebarReset}
          />
        )}
        {props.inspectorOpen && (
          <ResizeHandle
            side="right"
            label="调整右侧栏宽度"
            min={props.inspectorMin}
            max={props.inspectorMax}
            value={props.inspectorSize}
            onChange={props.onInspectorResize}
            onReset={props.onInspectorReset}
          />
        )}
      </View>

      <View
        ref={props.inspectorAnimator.bind}
        style={{ width: props.inspectorOpen ? props.inspectorSize : 0 }}
        class="relative h-full shrink-0 overflow-hidden bg-background"
        accessibilityElementsHidden={!props.inspectorOpen}
        importantForAccessibility={props.inspectorOpen ? "auto" : "no-hide-descendants"}
      >
        <View
          style={drawerShellStyle("right", props.inspectorOpen, props.inspectorSize)}
          class="absolute top-0 right-0 bottom-0 shrink-0 border-l border-border bg-background"
        >
          <View class="min-h-0 flex-1">
            {props.inspectorAnimator.mounted() && props.inspector}
          </View>
        </View>
      </View>
    </View>
  );
}
