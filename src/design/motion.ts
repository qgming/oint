import { Animated, cleanup, createAnimatedValue, Easing, effect, reduceMotion, signal, Storage, type ViewStyle } from "nsh";
import { MOTION_PREFERENCE, parseMotionPreference, resolvesReducedMotion, UI_PREFERENCE_PREFIX, type MotionPreference } from "../preferences";

const motionPreference = signal<MotionPreference>("off");
export const appMotionPreference = () => motionPreference();
export const motionReduced = () => {
  const preference = motionPreference();
  return resolvesReducedMotion(preference, preference === "system" && reduceMotion());
};
export const motionClass = (value: string) => motionReduced() ? "" : value;
export const spinnerClass = () => motionClass("animate-spin");
export const interactionMotion = () => motionClass("transition-colors duration-[150ms] ease-out");
export const dialogMotion = () => motionReduced() ? "none" : "fade";

export function createPopupMotion(open: () => boolean) {
  const reduced = () => motionReduced();
  return {
    popupClass: () => reduced() ? "" : "transition-[opacity,transform] duration-[180ms] ease-out",
    popupStartingClass: () => open() && !reduced() ? "opacity-0 scale-[0.98]" : undefined,
    popupEndingClass: () => !reduced() ? "opacity-0 scale-[0.98] duration-[140ms] ease-in" : undefined,
  };
}

let preferenceRevision = 0;
export function setMotionPreference(preference: MotionPreference) {
  preferenceRevision += 1;
  motionPreference.set(preference);
}

export function observeMotionPreference() {
  const key = UI_PREFERENCE_PREFIX + MOTION_PREFERENCE;
  let listening = true;
  const stop = Storage.on("change", (change) => {
    if (change.key === key || change.key == null) setMotionPreference(parseMotionPreference(change.value));
  });
  const revision = preferenceRevision;
  void Storage.getItem(key).then((value) => {
    if (listening && revision === preferenceRevision) setMotionPreference(parseMotionPreference(value));
  }).catch(() => {});
  cleanup(() => { listening = false; stop(); });
}

/** Sidebar expand/collapse timing: 160ms smooth deceleration with zero overshoot. */
export const SIDEBAR_DURATION_MS = 160;
export const SIDEBAR_BEZIER = [0.22, 1, 0.36, 1] as const;

/** Snappy critically-damped reveal spring (~140–160ms settle, zero overshoot). */
export const COLLAPSIBLE_SPRING = { stiffness: 560, damping: 47, mass: 1 } as const;
export const INSTANT_COLLAPSIBLE_SPRING = { stiffness: 100_000_000, damping: 20_000, mass: 1 } as const;
export const collapsibleSpring = () => motionReduced() ? INSTANT_COLLAPSIBLE_SPRING : COLLAPSIBLE_SPRING;

/** One native progress value drives opacity and translation; event-driven so no UI effect writes. */
export function createDrawerMotion(side: "left" | "right", open: () => boolean, width: () => number) {
  const present = signal(open());
  const target = signal(open());
  const hidden = createAnimatedValue(open() ? 0 : 1);
  const opacity = hidden.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] });
  let generation = 0;
  let animation: ReturnType<typeof Animated.timing> | undefined;

  const stop = () => {
    const current = ++generation;
    const previous = animation;
    animation = undefined;
    previous?.stop();
    return current;
  };
  const settle = (nextOpen: boolean) => {
    hidden.set(nextOpen ? 0 : 1);
    present.set(nextOpen);
  };
  cleanup(stop);
  effect(() => {
    if (motionReduced()) queueMicrotask(() => {
      if (!motionReduced() || !animation) return;
      stop();
      settle(target());
    });
  });

  const prepare = (nextOpen: boolean) => {
    const current = stop();
    target.set(nextOpen);
    if (nextOpen) present.set(true);
    const toValue = nextOpen ? 0 : 1;
    if (motionReduced()) {
      settle(nextOpen);
      return;
    }
    const next = Animated.timing(hidden, {
      toValue,
      duration: SIDEBAR_DURATION_MS,
      easing: Easing.bezier(...SIDEBAR_BEZIER),
    });
    animation = next;
    void next.start(({ finished }) => {
      if (current !== generation) return;
      animation = undefined;
      if (finished && !nextOpen) present.set(false);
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
  if (motionReduced()) return { rotate: open ? "90deg" : "0deg" };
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
  if (motionReduced()) return base;
  return {
    ...base,
    transitionProperty: "opacity, transform",
    transitionDuration: visible ? 200 : 280,
    transitionTimingFunction: visible ? "cubic-bezier(0.23, 1, 0.32, 1)" : "cubic-bezier(0.7, 0, 0.84, 0)",
  };
}
