import { Animated, createAnimatedValue, Easing, reduceMotion, signal, type ViewStyle } from "nsh";

/** Sidebar expand/collapse timing: 160ms smooth deceleration with zero overshoot. */
export const SIDEBAR_DURATION_MS = 160;
export const SIDEBAR_BEZIER = [0.22, 1, 0.36, 1] as const;

/** Snappy critically-damped reveal spring (~140–160ms settle, zero overshoot). */
export const COLLAPSIBLE_SPRING = { stiffness: 560, damping: 47, mass: 1 } as const;

/** One native progress value drives opacity and translation; event-driven so no UI effect writes. */
export function createDrawerMotion(side: "left" | "right", open: () => boolean, width: () => number) {
  const present = signal(open());
  const target = signal(open());
  const hidden = createAnimatedValue(open() ? 0 : 1);
  const opacity = hidden.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] });
  let generation = 0;
  let animation: ReturnType<typeof Animated.timing> | undefined;

  const prepare = (nextOpen: boolean) => {
    const current = ++generation;
    animation?.stop();
    animation = undefined;
    target.set(nextOpen);
    if (nextOpen) present.set(true);
    const toValue = nextOpen ? 0 : 1;
    if (reduceMotion()) {
      hidden.set(toValue);
      present.set(nextOpen);
      return;
    }
    const next = Animated.timing(hidden, {
      toValue,
      duration: SIDEBAR_DURATION_MS,
      easing: Easing.bezier(...SIDEBAR_BEZIER),
    });
    animation = next;
    void next.start(({ finished }) => {
      if (current !== generation || !finished || nextOpen) return;
      present.set(false);
      animation = undefined;
    });
  };

  return {
    prepare,
    visible: () => open() || present(),
    style: (): ViewStyle => ({
      width: target() ? "100%" : width(),
      opacity,
      translate: [hidden.mul(side === "left" ? -width() : width()), 0],
      pointerEvents: target() ? "auto" : "none",
    }),
  };
}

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
    transitionTimingFunction: visible ? "cubic-bezier(0.23, 1, 0.32, 1)" : "cubic-bezier(0.7, 0, 0.84, 0)",
  };
}
