import { AnimateUIProvider } from "@animate-ui/react/provider";
import { MotionConfig, type Transition } from "motion/react";
import { createContext, type ReactNode, useContext, useSyncExternalStore } from "react";

export const sidebarOverlayTransition: Transition = {
  type: "tween",
  duration: 0.12,
  ease: "easeOut",
};
export const sidebarTransition: Transition = {
  type: "tween",
  duration: 0.2,
  ease: [0.77, 0, 0.175, 1],
};
export const collapsibleTransition: Transition = {
  type: "tween",
  duration: 0.16,
  ease: [0.215, 0.61, 0.355, 1],
};
export const instantTransition: Transition = { type: "tween", duration: 0, delay: 0 };

const ReducedMotionContext = createContext(false);
export function useMotionPreference() {
  return useContext(ReducedMotionContext);
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia(reducedMotionQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function prefersReducedMotion() {
  return window.matchMedia(reducedMotionQuery).matches;
}

export function MotionProvider({ children }: { children: ReactNode }) {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion);
  return (
    <ReducedMotionContext value={reducedMotion}>
      <AnimateUIProvider reducedMotion={reducedMotion ? "always" : "never"}>
        <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>{children}</MotionConfig>
      </AnimateUIProvider>
    </ReducedMotionContext>
  );
}
