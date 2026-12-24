import { cleanup, reduceMotion, signal, View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup, type ResizeHandleState } from "nsh/base";
import { drawerShellStyle, SIDEBAR_DURATION_MS } from "./motion";
import { t } from "../i18n";

export interface DrawerAnimator {
  mounted(): boolean;
  visible(): boolean;
  prepare(nextOpen: boolean): void;
}

/** Slides drawer content while releasing layout width immediately on close. */
export function createDrawerAnimator(open: () => boolean): DrawerAnimator {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const retained = signal(open());
  const closing = signal(false);

  cleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const prepare = (nextOpen: boolean) => {
    if (nextOpen || open()) retained.set(true);
    if (open() === nextOpen) return;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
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
    mounted: () => retained(),
    visible: () => open() || closing(),
    prepare,
  };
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

const DOUBLE_CLICK_MS = 400;

interface PanelTracker {
  baseSize: number;
  lastCommittedSize: number | null;
  lastState: ResizeHandleState;
  pressedWithoutDrag: boolean;
  dragPending: boolean;
  dragClearTimer?: ReturnType<typeof setTimeout>;
  lastClickAt: number;
  lastResetAt: number;
}

function createPanelTracker(initialSize: number): PanelTracker {
  return {
    baseSize: initialSize,
    lastCommittedSize: null,
    lastState: "idle",
    pressedWithoutDrag: false,
    dragPending: false,
    lastClickAt: 0,
    lastResetAt: 0,
  };
}

/**
 * Three-column workbench layout with directional GPU-accelerated edge slide:
 * - Outer frames release layout width immediately; session content never participates in width animation
 * - Inner fixed-width drawer shells glide from/to their respective edges using native `transform`
 *   and opacity transitions without squishing or relaying out conversation content
 * - Instant drag resizing with double-click reset and keyboard support
 */
export function AnimatedWorkbenchPanels(props: AnimatedWorkbenchPanelsProps) {
  const height = signal(0);
  const trackers: Record<"sidebar" | "inspector", PanelTracker> = {
    sidebar: createPanelTracker(props.sidebarSize),
    inspector: createPanelTracker(props.inspectorSize),
  };
  let lastKeyStepAt = 0;

  cleanup(() => {
    if (trackers.sidebar.dragClearTimer) clearTimeout(trackers.sidebar.dragClearTimer);
    if (trackers.inspector.dragClearTimer) clearTimeout(trackers.inspector.dragClearTimer);
  });

  const panelSizeProp = (side: "sidebar" | "inspector", size: number) => {
    const tracker = trackers[side];
    if (tracker.lastCommittedSize !== null && Math.round(size) === tracker.lastCommittedSize) {
      return tracker.baseSize;
    }
    tracker.baseSize = size;
    tracker.lastCommittedSize = null;
    return size;
  };

  const triggerReset = (side: "sidebar" | "inspector") => {
    const tracker = trackers[side];
    const now = Date.now();
    if (now - tracker.lastResetAt < 250) return;
    tracker.lastResetAt = now;
    tracker.lastClickAt = 0;
    tracker.dragPending = false;
    tracker.lastCommittedSize = null;
    if (side === "sidebar") {
      if (props.sidebarOpen) props.onSidebarReset();
    } else if (props.inspectorOpen) {
      props.onInspectorReset();
    }
  };

  const handlePanelResize = (side: "sidebar" | "inspector", size: number) => {
    const open = side === "sidebar" ? props.sidebarOpen : props.inspectorOpen;
    if (!open) return;
    const tracker = trackers[side];
    const rounded = Math.round(size);
    const fromDrag = tracker.dragPending || tracker.lastState === "dragging";
    tracker.dragPending = false;
    if (tracker.dragClearTimer) {
      clearTimeout(tracker.dragClearTimer);
      tracker.dragClearTimer = undefined;
    }
    const fromKey = Date.now() - lastKeyStepAt < 100;
    if (!fromDrag && !fromKey && rounded === Math.round(tracker.baseSize)) {
      triggerReset(side);
      return;
    }
    tracker.lastCommittedSize = rounded;
    if (side === "sidebar") props.onSidebarResize(size, true);
    else props.onInspectorResize(size, true);
  };

  const trackHandleState = (side: "sidebar" | "inspector", state: ResizeHandleState) => {
    const tracker = trackers[side];
    if (state === tracker.lastState) return;
    if (state === "pressed") {
      tracker.pressedWithoutDrag = true;
      tracker.dragPending = false;
      if (tracker.dragClearTimer) {
        clearTimeout(tracker.dragClearTimer);
        tracker.dragClearTimer = undefined;
      }
    } else if (state === "dragging") {
      tracker.pressedWithoutDrag = false;
      tracker.dragPending = true;
      tracker.lastClickAt = 0;
      if (tracker.dragClearTimer) {
        clearTimeout(tracker.dragClearTimer);
        tracker.dragClearTimer = undefined;
      }
    } else {
      if (tracker.lastState === "dragging") {
        if (tracker.dragClearTimer) clearTimeout(tracker.dragClearTimer);
        tracker.dragClearTimer = setTimeout(() => {
          tracker.dragClearTimer = undefined;
          tracker.dragPending = false;
        }, 60);
      }
      if (tracker.pressedWithoutDrag) {
        tracker.pressedWithoutDrag = false;
        const now = Date.now();
        if (now - tracker.lastClickAt <= DOUBLE_CLICK_MS) {
          tracker.lastClickAt = 0;
          queueMicrotask(() => triggerReset(side));
        } else {
          tracker.lastClickAt = now;
        }
      }
    }
    tracker.lastState = state;
  };

  return (
    <View
      class="min-h-0 flex-1"
      onKeyDown={({ key }) => {
        if (key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End") {
          lastKeyStepAt = Date.now();
        }
      }}
    >
      <ResizablePanelGroup testID="workbench-panels" axis="horizontal" class="min-h-0 flex-1 overflow-hidden"
        onLayout={({ bounds }) => height.set(bounds.size.height)}
        handleClass="bg-transparent group-hover:bg-muted-foreground/50 group-active:bg-primary group-focus-visible:bg-muted-foreground"
        handleAccessibilityLabel={t("design.resizeSidebar")}
        renderHandle={({ index, state }) => {
          const side: "sidebar" | "inspector" = props.sidebarAnimator.visible() && index === 0 ? "sidebar" : "inspector";
          trackHandleState(side, state);
          return (
            <View
              testID={`workbench-resize-${side}`}
              focusable={false}
              class="relative -left-[4px] w-[9px]"
              style={{ height: height(), pointerEvents: "none" }}
            />
          );
        }}>
        <ResizablePanel fixed visible={props.sidebarAnimator.visible()} size={panelSizeProp("sidebar", props.sidebarSize)}
          minSize={props.sidebarOpen ? props.sidebarMin : 0} maxSize={props.sidebarOpen ? props.sidebarMax : 0}
          onResize={({ size }) => handlePanelResize("sidebar", size)}
          class={props.sidebarOpen ? "relative h-full shrink-0 overflow-visible bg-sidebar" : "relative z-20 h-full shrink-0 overflow-visible bg-sidebar"}
          accessibilityElementsHidden={!props.sidebarOpen} importantForAccessibility={props.sidebarOpen ? "auto" : "no-hide-descendants"}>
          <View
            style={{ ...drawerShellStyle("left", props.sidebarOpen, props.sidebarSize), width: props.sidebarOpen ? "100%" : props.sidebarSize }}
            class="absolute top-0 bottom-0 left-0 shrink-0 border-r border-border bg-sidebar"
          >
            <View style={{ display: props.sidebarAnimator.visible() ? undefined : "none" }} class="min-h-0 flex-1">
              {props.sidebarAnimator.mounted() && props.sidebar}
            </View>
          </View>
        </ResizablePanel>

        <ResizablePanel minSize={360} class="relative min-h-0 min-w-0 flex-1">
          {props.children}
        </ResizablePanel>

        <ResizablePanel fixed visible={props.inspectorAnimator.visible()} size={panelSizeProp("inspector", props.inspectorSize)}
          minSize={props.inspectorOpen ? props.inspectorMin : 0} maxSize={props.inspectorOpen ? props.inspectorMax : 0}
          onResize={({ size }) => handlePanelResize("inspector", size)}
          class={props.inspectorOpen ? "relative h-full shrink-0 overflow-visible bg-background" : "relative z-20 h-full shrink-0 overflow-visible bg-background"}
          accessibilityElementsHidden={!props.inspectorOpen} importantForAccessibility={props.inspectorOpen ? "auto" : "no-hide-descendants"}>
          <View
            style={{ ...drawerShellStyle("right", props.inspectorOpen, props.inspectorSize), width: props.inspectorOpen ? "100%" : props.inspectorSize }}
            class="absolute top-0 right-0 bottom-0 shrink-0 border-l border-border bg-background"
          >
            <View style={{ display: props.inspectorAnimator.visible() ? undefined : "none" }} class="min-h-0 flex-1">
              {props.inspectorAnimator.mounted() && props.inspector}
            </View>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
