import * as SidebarPrimitive from "@animate-ui/react/primitives/sidebar";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sidebarTransition } from "@/renderer/lib/motion";
import type { UIStrings } from "./strings";

const storageKey = "oint.workbench.sidebarWidth";
const minWidth = 180;
const maxWidth = 480;
const minContentWidth = 420;
const mobileBreakpoint = 720;

function readWidth(): number | null {
  try {
    const saved = Number(localStorage.getItem(storageKey));
    return Number.isFinite(saved) && saved >= minWidth && saved <= maxWidth ? saved : null;
  } catch {
    return null;
  }
}

function widthLimit() {
  return Math.min(maxWidth, Math.max(minWidth, window.innerWidth - minContentWidth));
}

function clampWidth(width: number) {
  return Math.round(Math.min(widthLimit(), Math.max(minWidth, width)));
}

function panelWidth(preferred: number | null) {
  if (window.innerWidth < mobileBreakpoint) return 240;
  return preferred === null
    ? Math.min(240, Math.max(minWidth, window.innerWidth * 0.1875))
    : clampWidth(preferred);
}

type Drag = {
  pointerId: number;
  startX: number;
  startWidth: number;
  pendingWidth: number;
};

export function ResizableSidebar({
  open,
  onOpenChange,
  keyboardEnabled = true,
  text,
  children,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  keyboardEnabled?: boolean;
  text: UIStrings;
  children: ReactNode;
}) {
  const [initialPreference] = useState(readWidth);
  const frame = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const provider = useRef<HTMLDivElement>(null);
  const separator = useRef<HTMLDivElement>(null);
  const preference = useRef(initialPreference);
  const isOpen = useRef(open);
  const drag = useRef<Drag | null>(null);
  const pendingFrame = useRef<number | null>(null);

  const applyWidth = useCallback((preferred: number | null) => {
    const root = provider.current;
    if (!root) return;
    if (preferred === null) root.style.removeProperty("--wb-sidebar-width");
    else root.style.setProperty("--wb-sidebar-width", `${clampWidth(preferred)}px`);
    const nextWidth = panelWidth(preferred);
    if (frame.current) frame.current.style.width = isOpen.current ? `${nextWidth}px` : "0px";
    if (shell.current) {
      shell.current.style.width = `${nextWidth}px`;
      shell.current.style.left = isOpen.current ? "0px" : `${-nextWidth}px`;
    }
    separator.current?.setAttribute("aria-valuenow", String(nextWidth));
    separator.current?.setAttribute("aria-valuemax", String(widthLimit()));
  }, []);

  const persistWidth = useCallback(() => {
    try {
      if (preference.current === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(preference.current));
    } catch {
      // Width preferences are optional when local storage is unavailable.
    }
  }, []);

  const finishResize = useCallback(
    (commit: boolean) => {
      const current = drag.current;
      if (!current) return;
      drag.current = null;
      if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
      if (commit) {
        preference.current = current.pendingWidth;
        persistWidth();
      }
      applyWidth(preference.current);
      frame.current?.removeAttribute("data-resizing");
      document.documentElement.classList.remove("wb-resizing-sidebar");
      if (separator.current?.hasPointerCapture(current.pointerId))
        separator.current.releasePointerCapture(current.pointerId);
    },
    [applyWidth, persistWidth],
  );

  useLayoutEffect(() => {
    if (!open) finishResize(false);
    isOpen.current = open;
    applyWidth(preference.current);
  }, [applyWidth, finishResize, open]);

  useEffect(() => {
    // The workbench uses one open state at every viewport and disables its
    // shortcut while a modal is open. Handle it before the primitive's listener.
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "b") return;
      event.stopImmediatePropagation();
      if (!keyboardEnabled || event.altKey || event.shiftKey || event.repeat) return;
      if (
        (event.target as Element | null)?.closest?.(
          "input, textarea, select, [contenteditable='true']",
        )
      )
        return;
      event.preventDefault();
      onOpenChange?.(!isOpen.current);
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [keyboardEnabled, onOpenChange]);

  useEffect(() => {
    const cancel = () => finishResize(false);
    const resize = () => {
      cancel();
      applyWidth(preference.current);
    };
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("resize", resize);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => {
      cancel();
      window.removeEventListener("resize", resize);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", cancelOnEscape, true);
    };
  }, [applyWidth, finishResize]);

  function resetWidth() {
    finishResize(false);
    preference.current = null;
    applyWidth(null);
    persistWidth();
  }

  return (
    <SidebarPrimitive.Provider
      ref={provider}
      open={open}
      onOpenChange={onOpenChange}
      animateOnHover={false}
      className="wb-sidebar-provider"
    >
      <SidebarPrimitive.Gap
        ref={frame}
        className="wb-sidebar-frame"
        data-open={open}
        transition={sidebarTransition}
        style={{ width: open ? panelWidth(preference.current) : 0 }}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: A focusable ARIA window splitter resizes the adjacent panel. */}
        <div
          ref={separator}
          className="wb-sidebar-resizer"
          role="separator"
          tabIndex={0}
          aria-label={text.resizeSidebar}
          aria-description={text.resizeSidebarHint}
          aria-controls="workbench-sidebar"
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={widthLimit()}
          aria-valuenow={minWidth}
          hidden={!open}
          onDoubleClick={resetWidth}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 40 : 10;
            let width: number;
            if (event.key === "Home") width = minWidth;
            else if (event.key === "End") width = widthLimit();
            else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
              width = panelWidth(preference.current) + (event.key === "ArrowRight" ? step : -step);
            else return;
            event.preventDefault();
            finishResize(false);
            preference.current = clampWidth(width);
            applyWidth(preference.current);
            persistWidth();
          }}
          onPointerDown={(event) => {
            if (
              event.button !== 0 ||
              !event.isPrimary ||
              !open ||
              window.innerWidth < mobileBreakpoint
            )
              return;
            event.preventDefault();
            event.currentTarget.focus();
            const width = panelWidth(preference.current);
            applyWidth(width);
            drag.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startWidth: width,
              pendingWidth: width,
            };
            frame.current?.setAttribute("data-resizing", "");
            document.documentElement.classList.add("wb-resizing-sidebar");
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (!current || current.pointerId !== event.pointerId) return;
            current.pendingWidth = clampWidth(current.startWidth + event.clientX - current.startX);
            // Width values update at most once per frame, without layout reads
            // or React renders of the sidebar and conversation.
            if (pendingFrame.current === null)
              pendingFrame.current = requestAnimationFrame(() => {
                pendingFrame.current = null;
                if (drag.current) applyWidth(drag.current.pendingWidth);
              });
          }}
          onPointerUp={(event) => {
            const current = drag.current;
            if (!current || current.pointerId !== event.pointerId) return;
            current.pendingWidth = clampWidth(current.startWidth + event.clientX - current.startX);
            finishResize(true);
          }}
          onPointerCancel={() => finishResize(false)}
          onLostPointerCapture={() => finishResize(false)}
        />
      </SidebarPrimitive.Gap>
      <SidebarPrimitive.Container
        ref={shell}
        id="workbench-sidebar"
        className="wb-sidebar-shell"
        data-open={open}
        aria-hidden={!open}
        inert={!open}
        transition={sidebarTransition}
        style={{
          width: panelWidth(preference.current),
          left: open ? 0 : -panelWidth(preference.current),
        }}
      >
        {children}
      </SidebarPrimitive.Container>
    </SidebarPrimitive.Provider>
  );
}
