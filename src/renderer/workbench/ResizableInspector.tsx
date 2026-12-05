import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { UIStrings } from "./strings";

const storageKey = "oint.workbench.inspectorWidth";
const minWidth = 320;
const maxWidth = 760;

function readWidth() {
  try {
    const width = Number(localStorage.getItem(storageKey));
    return Number.isFinite(width) && width >= minWidth && width <= maxWidth ? width : null;
  } catch {
    return null;
  }
}

type Drag = { pointerId: number; startX: number; startWidth: number; pendingWidth: number };

export function ResizableInspector({
  open,
  text,
  children,
}: {
  open: boolean;
  text: UIStrings;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const separator = useRef<HTMLDivElement>(null);
  const preference = useRef<number | null | undefined>(undefined);
  if (preference.current === undefined) preference.current = readWidth();
  const limits = useRef({ min: minWidth, max: maxWidth, default: 440 });
  const drag = useRef<Drag | null>(null);
  const pendingFrame = useRef<number | null>(null);

  const clamp = useCallback(
    (width: number) =>
      Math.round(Math.min(limits.current.max, Math.max(limits.current.min, width))),
    [],
  );
  const apply = useCallback(
    (width: number | null) => {
      const next = clamp(width ?? limits.current.default);
      // Both the panel and the status anchor follow this width without rerendering conversations.
      frame.current?.parentElement?.style.setProperty("--wb-inspector-width", `${next}px`);
      separator.current?.setAttribute("aria-valuenow", String(next));
    },
    [clamp],
  );
  const persist = useCallback(() => {
    try {
      if (preference.current === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(preference.current));
    } catch {
      // Layout preferences are optional.
    }
  }, []);
  const finish = useCallback(
    (commit: boolean) => {
      const current = drag.current;
      if (!current) return;
      drag.current = null;
      if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
      if (commit) {
        preference.current = current.pendingWidth;
        persist();
      }
      apply(preference.current ?? null);
      frame.current?.removeAttribute("data-resizing");
      document.documentElement.classList.remove("wb-resizing-inspector");
      if (separator.current?.hasPointerCapture(current.pointerId))
        separator.current.releasePointerCapture(current.pointerId);
    },
    [apply, persist],
  );

  useLayoutEffect(() => {
    const root = frame.current?.parentElement;
    if (!root) return;
    const measure = () => {
      finish(false);
      const available = root.clientWidth || window.innerWidth;
      const desktop = window.innerWidth >= 1100;
      const min = Math.min(minWidth, available);
      limits.current = {
        min,
        max: Math.min(maxWidth, Math.max(min, available - (desktop ? 360 : 64))),
        default: desktop ? Math.min(480, Math.max(360, window.innerWidth * 0.33)) : 440,
      };
      separator.current?.setAttribute("aria-valuemin", String(min));
      separator.current?.setAttribute("aria-valuemax", String(limits.current.max));
      apply(preference.current ?? null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      finish(false);
      root.style.removeProperty("--wb-inspector-width");
    };
  }, [apply, finish]);

  useLayoutEffect(() => {
    if (!open) finish(false);
  }, [open, finish]);

  useEffect(() => {
    const cancel = () => finish(false);
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => {
      cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", cancelOnEscape, true);
    };
  }, [finish]);

  return (
    <div className="wb-inspector-frame" ref={frame} data-open={open}>
      {/* biome-ignore lint/a11y/useSemanticElements: A focusable ARIA window splitter resizes the adjacent panel. */}
      <div
        className="wb-inspector-resizer"
        ref={separator}
        role="separator"
        tabIndex={0}
        hidden={!open}
        aria-label={text.resizeInspector}
        aria-description={text.resizeSidebarHint}
        aria-controls="workbench-inspector"
        aria-orientation="vertical"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={440}
        onDoubleClick={() => {
          finish(false);
          preference.current = null;
          apply(null);
          persist();
        }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 40 : 10;
          let width = clamp(preference.current ?? limits.current.default);
          if (event.key === "Home") width = limits.current.min;
          else if (event.key === "End") width = limits.current.max;
          else if (event.key === "ArrowLeft") width += step;
          else if (event.key === "ArrowRight") width -= step;
          else return;
          event.preventDefault();
          finish(false);
          preference.current = clamp(width);
          apply(preference.current);
          persist();
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || !open) return;
          event.preventDefault();
          event.currentTarget.focus();
          const width = clamp(preference.current ?? limits.current.default);
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: width,
            pendingWidth: width,
          };
          frame.current?.setAttribute("data-resizing", "");
          document.documentElement.classList.add("wb-resizing-inspector");
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          current.pendingWidth = clamp(current.startWidth + current.startX - event.clientX);
          if (pendingFrame.current === null)
            pendingFrame.current = requestAnimationFrame(() => {
              pendingFrame.current = null;
              if (drag.current) apply(drag.current.pendingWidth);
            });
        }}
        onPointerUp={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          current.pendingWidth = clamp(current.startWidth + current.startX - event.clientX);
          finish(true);
        }}
        onPointerCancel={() => finish(false)}
        onLostPointerCapture={() => finish(false)}
      />
      {children}
    </div>
  );
}
