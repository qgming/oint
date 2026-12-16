import { reduceMotion, type LayoutAnimationAnimation, type ViewRef, type ViewStyle } from "nsh";

/** Sidebar expand/collapse timing matching oint-old (`sidebarTransition`: 200ms easeInOutQuart). */
export const SIDEBAR_DURATION_MS = 200;

export const SIDEBAR_LAYOUT_ANIMATION: LayoutAnimationAnimation = {
  type: "bezier",
  duration: SIDEBAR_DURATION_MS,
  bezier: [0.77, 0, 0.175, 1],
};

/** Snappy critically-damped reveal spring (~160-180ms settle, zero overshoot) for Collapsible. */
export const COLLAPSIBLE_SPRING = {
  stiffness: 460,
  damping: 43,
  mass: 1,
} as const;

/** Rotating chevron style matching oint-old (`collapsibleTransition`: 160ms easeOutCubic). */
export function chevronStyle(open: boolean): ViewStyle {
  if (reduceMotion()) return { rotate: open ? "90deg" : "0deg" };
  return {
    rotate: open ? "90deg" : "0deg",
    transitionProperty: "transform",
    transitionDuration: 160,
    transitionTimingFunction: "cubic-bezier(0.215, 0.61, 0.355, 1)",
  };
}

/** Floating scroll-to-bottom button transition matching oint-old `MessageScrollerButton`. */
export function scrollerButtonStyle(visible: boolean): ViewStyle {
  const base: ViewStyle = {
    opacity: visible ? 1 : 0,
    scale: visible ? 1 : 0.95,
    translate: [0, visible ? 0 : 12],
    pointerEvents: visible ? "auto" : "none",
  };
  if (reduceMotion()) return base;
  return {
    ...base,
    transitionProperty: "opacity, transform",
    transitionDuration: visible ? 200 : 280,
    transitionTimingFunction: visible
      ? "cubic-bezier(0.23, 1, 0.32, 1)"
      : "cubic-bezier(0.7, 0, 0.84, 0)",
  };
}

/** Triggers a targeted native layout animation unless the user prefers reduced motion. */
export function animateFrame(node: ViewRef | null | undefined, animation: LayoutAnimationAnimation = SIDEBAR_LAYOUT_ANIMATION): void {
  if (!node || reduceMotion()) return;
  node.animateLayout(animation);
}
