import { cleanup, signal, View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup, type ResizeHandleState } from "nsh/base";
import { createDrawerMotion } from "./motion";
import { t } from "../i18n";

export interface DrawerAnimator {
  mounted(): boolean;
  visible(): boolean;
  prepare(nextOpen: boolean): void;
  style(): import("nsh").ViewStyle;
}

/** Keep each drawer's contents mounted after its first use, including inactive board tabs. */
export function createDrawerAnimator(open: () => boolean, side: "left" | "right" = "left", width: () => number = () => 240): DrawerAnimator {
  const retained = signal(open());
  const motion = createDrawerMotion(side, open, width);
  return {
    mounted: () => retained() || open(),
    visible: motion.visible,
    style: motion.style,
    prepare(nextOpen) {
      if (nextOpen || open()) retained.set(true);
      motion.prepare(nextOpen);
    },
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

interface PanelTracker {
  baseSize: number;
  lastCommittedSize: number | null;
  lastState: ResizeHandleState;
  dragPending: boolean;
  dragClearTimer?: ReturnType<typeof setTimeout>;
}

function createPanelTracker(initialSize: number): PanelTracker {
  return {
    baseSize: initialSize,
    lastCommittedSize: null,
    lastState: "idle",
    dragPending: false,
  };
}

/** Native panels own sizing; edge shells move without changing conversation layout. */
export function AnimatedWorkbenchPanels(props: AnimatedWorkbenchPanelsProps) {
  const height = signal(0);
  const trackers: Record<"sidebar" | "inspector", PanelTracker> = {
    sidebar: createPanelTracker(props.sidebarSize),
    inspector: createPanelTracker(props.inspectorSize),
  };
  let lastKeyStepAt = 0;

  cleanup(() => {
    for (const tracker of Object.values(trackers)) {
      if (tracker.dragClearTimer) clearTimeout(tracker.dragClearTimer);
    }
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
      tracker.lastCommittedSize = null;
      if (side === "sidebar") props.onSidebarReset();
      else props.onInspectorReset();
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
      lastKeyStepAt = 0;
      tracker.dragPending = false;
      if (tracker.dragClearTimer) {
        clearTimeout(tracker.dragClearTimer);
        tracker.dragClearTimer = undefined;
      }
    } else if (state === "dragging") {
      tracker.dragPending = true;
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
    }
    tracker.lastState = state;
  };

  const sidebar = props.sidebarAnimator;
  // The board and inspector share one physical shell, even when their open states differ.
  const inspector = props.inspectorAnimator;

  return (
    <View class="min-h-0 flex-1" onKeyDown={({ key }) => {
      if (key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End") {
        lastKeyStepAt = Date.now();
      }
    }}>
      <ResizablePanelGroup testID="workbench-panels" axis="horizontal" class="min-h-0 flex-1 overflow-hidden"
        onLayout={({ bounds }) => height.set(bounds.size.height)}
        handleClass="bg-transparent group-hover:bg-muted-foreground/50 group-active:bg-primary group-focus-visible:bg-muted-foreground"
        handleAccessibilityLabel={t("design.resizeSidebar")}
        renderHandle={({ index, state }) => {
          // NSH reuses handle zero when the left drawer disappears. Its visible
          // boundary can change without a pointer state change or a new render.
          const side = () => sidebar.visible() && index === 0 ? "sidebar" : "inspector";
          trackHandleState(side(), state);
          return (
            <View
              testID={`workbench-resize-${side()}`}
              focusable={false}
              class="relative -left-[4px] w-[9px]"
              style={{ height: height(), pointerEvents: "none" }}
            />
          );
        }}>
        <ResizablePanel fixed visible={sidebar.visible()} size={panelSizeProp("sidebar", props.sidebarSize)}
          minSize={props.sidebarOpen ? props.sidebarMin : 0} maxSize={props.sidebarOpen ? props.sidebarMax : 0}
          onResize={({ size }) => handlePanelResize("sidebar", size)}
          class={props.sidebarOpen ? "relative h-full shrink-0 overflow-visible bg-sidebar" : "relative z-20 h-full shrink-0 overflow-visible bg-sidebar"}
          accessibilityElementsHidden={!props.sidebarOpen} importantForAccessibility={props.sidebarOpen ? "auto" : "no-hide-descendants"}>
          <View style={sidebar.style()} class="absolute top-0 bottom-0 left-0 shrink-0 border-r border-border bg-sidebar">
            <View style={{ display: sidebar.visible() ? undefined : "none" }} class="min-h-0 flex-1">
              {props.sidebarAnimator.mounted() && props.sidebar}
            </View>
          </View>
        </ResizablePanel>

        <ResizablePanel minSize={360} class="relative min-h-0 min-w-0 flex-1">
          {props.children}
        </ResizablePanel>

        <ResizablePanel fixed visible={inspector.visible()} size={panelSizeProp("inspector", props.inspectorSize)}
          minSize={props.inspectorOpen ? props.inspectorMin : 0} maxSize={props.inspectorOpen ? props.inspectorMax : 0}
          onResize={({ size }) => handlePanelResize("inspector", size)}
          class={props.inspectorOpen ? "relative h-full shrink-0 overflow-visible bg-background" : "relative z-20 h-full shrink-0 overflow-visible bg-background"}
          accessibilityElementsHidden={!props.inspectorOpen} importantForAccessibility={props.inspectorOpen ? "auto" : "no-hide-descendants"}>
          <View style={inspector.style()} class="absolute top-0 right-0 bottom-0 shrink-0 border-l border-border bg-background">
            <View style={{ display: inspector.visible() ? undefined : "none" }} class="min-h-0 flex-1">
              {props.inspectorAnimator.mounted() && props.inspector}
            </View>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
