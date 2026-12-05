import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MotionProvider } from "@/renderer/lib/motion";
import { ResizableSidebar } from "./ResizableSidebar";
import { strings } from "./strings";

const storageKey = "oint.workbench.sidebarWidth";
const text = strings("en-US");
const originalWidth = window.innerWidth;

function sidebar(open = true) {
  return (
    <MotionProvider>
      <ResizableSidebar open={open} text={text}>
        <aside className="wb-sidebar">Projects</aside>
      </ResizableSidebar>
    </MotionProvider>
  );
}

function viewport(width: number) {
  window.innerWidth = width;
  fireEvent(window, new Event("resize"));
}

function setupDrag() {
  const divider = screen.getByRole("separator", { name: text.resizeSidebar });
  const frame = divider.parentElement!;
  const widthRoot = frame.parentElement!;
  const captured = new Set<number>();
  Object.assign(divider, {
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  });
  const pointer = (type: string, x: number, properties = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: x, button: 0, pointerId: 1, isPrimary: true, ...properties });
    fireEvent(divider, event);
  };
  return { divider, frame, widthRoot, pointer };
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.innerWidth = originalWidth;
});

describe("resizable sidebar", () => {
  it("restores a saved width and supports keyboard limits, persistence and reset", () => {
    localStorage.setItem(storageKey, "300");
    render(sidebar());
    const { divider, widthRoot } = setupDrag();
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("300px");
    expect(divider.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(localStorage.getItem(storageKey)).toBe("310");
    fireEvent.keyDown(divider, { key: "ArrowLeft", shiftKey: true });
    expect(localStorage.getItem(storageKey)).toBe("270");
    fireEvent.keyDown(divider, { key: "End" });
    expect(localStorage.getItem(storageKey)).toBe("480");
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider.getAttribute("aria-valuenow")).toBe("480");
    fireEvent.keyDown(divider, { key: "Home" });
    fireEvent.keyDown(divider, { key: "ArrowLeft" });
    expect(localStorage.getItem(storageKey)).toBe("180");
    fireEvent.doubleClick(divider);
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("");
  });

  it("coalesces pointer moves and commits the final position even before the next frame", () => {
    render(sidebar());
    const { divider, widthRoot, pointer } = setupDrag();
    const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    pointer("pointerdown", 240);
    expect(divider.setPointerCapture).toHaveBeenCalledWith(1);
    expect(document.activeElement).toBe(divider);
    pointer("pointermove", 280);
    pointer("pointermove", 320);
    expect(callbacks).toHaveLength(1);
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("240px");
    act(() => callbacks[0]!(performance.now()));
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("320px");
    expect(localStorage.getItem(storageKey)).toBeNull();
    pointer("pointermove", 380);
    pointer("pointerup", 400);
    expect(localStorage.getItem(storageKey)).toBe("400");
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("400px");
    expect(divider.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(document.documentElement.classList.contains("wb-resizing-sidebar")).toBe(false);
    expect(measure).not.toHaveBeenCalled();
  });

  it("clamps widths to leave usable content space without losing the saved desktop preference", () => {
    localStorage.setItem(storageKey, "480");
    render(sidebar());
    const { divider, widthRoot } = setupDrag();
    viewport(800);
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("380px");
    expect(divider.getAttribute("aria-valuemax")).toBe("380");
    expect(localStorage.getItem(storageKey)).toBe("480");
    viewport(640);
    expect(divider.getAttribute("aria-valuenow")).toBe("240");
    viewport(1280);
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("480px");
  });

  it("cancels dragging on Escape, capture loss and blur, preserving the previous width", () => {
    localStorage.setItem(storageKey, "300");
    render(sidebar());
    const { frame, widthRoot, pointer } = setupDrag();
    for (const reason of ["escape", "lostpointercapture", "pointercancel", "blur"]) {
      pointer("pointerdown", 300);
      pointer("pointermove", 420);
      if (reason === "escape") fireEvent.keyDown(window, { key: "Escape" });
      else if (reason === "blur") fireEvent(window, new Event("blur"));
      else pointer(reason, 420);
      expect(frame.hasAttribute("data-resizing")).toBe(false);
      expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("300px");
      expect(localStorage.getItem(storageKey)).toBe("300");
      expect(document.documentElement.classList.contains("wb-resizing-sidebar")).toBe(false);
    }
  });

  it("stops dragging on collapse or unmount and makes a closed divider inaccessible", () => {
    const view = render(sidebar());
    const { divider, pointer } = setupDrag();
    pointer("pointerdown", 240);
    pointer("pointermove", 350);
    view.rerender(sidebar(false));
    expect(screen.queryByRole("separator", { name: text.resizeSidebar })).toBeNull();
    expect(divider.hidden).toBe(true);
    expect(document.documentElement.classList.contains("wb-resizing-sidebar")).toBe(false);
    expect(localStorage.getItem(storageKey)).toBeNull();
    view.rerender(sidebar());
    pointer("pointerdown", 240);
    view.unmount();
    expect(document.documentElement.classList.contains("wb-resizing-sidebar")).toBe(false);
  });

  it("ignores invalid preferences and secondary, non-primary and mobile pointer input", () => {
    localStorage.setItem(storageKey, "NaN");
    render(sidebar());
    const { divider, frame, widthRoot, pointer } = setupDrag();
    expect(widthRoot.style.getPropertyValue("--wb-sidebar-width")).toBe("");
    pointer("pointerdown", 240, { button: 2 });
    pointer("pointerdown", 240, { isPrimary: false });
    viewport(640);
    pointer("pointerdown", 240);
    expect(divider.setPointerCapture).not.toHaveBeenCalled();
    expect(frame.hasAttribute("data-resizing")).toBe(false);
  });

  it("keeps content mounted at full width with synchronized transitions through rapid toggles", () => {
    localStorage.setItem(storageKey, "300");
    const view = render(sidebar());
    const { frame } = setupDrag();
    const shell = document.getElementById("workbench-sidebar")!;
    const content = screen.getByText("Projects");
    expect(frame.style.width).toBe("300px");
    view.rerender(sidebar(false));
    expect(shell.hasAttribute("inert")).toBe(true);
    expect(shell.getAttribute("aria-hidden")).toBe("true");
    expect(frame.style.width).toBe("0px");
    expect(shell.style.left).toBe("-300px");
    expect(frame.style.transitionDuration).toBe(shell.style.transitionDuration);
    expect(frame.style.transitionDuration).toBe("200ms");
    expect(frame.style.transitionTimingFunction).toBe(shell.style.transitionTimingFunction);
    view.rerender(sidebar());
    expect(shell.hasAttribute("inert")).toBe(false);
    expect(shell.style.width).toBe("300px");
    expect(screen.getByText("Projects")).toBe(content);
    expect(frame.style.width).toBe("300px");
    view.rerender(sidebar(false));
    view.rerender(sidebar());
    view.rerender(sidebar(false));
    expect(frame.style.width).toBe("0px");
    expect(shell.style.width).toBe("300px");
    expect(shell.style.left).toBe("-300px");
  });

  it("restores a closed sidebar without an entrance animation and preserves its scroll position", async () => {
    localStorage.setItem(storageKey, "360");
    const view = render(sidebar(false));
    const frame = view.container.querySelector<HTMLElement>(".wb-sidebar-frame")!;
    const shell = document.getElementById("workbench-sidebar")!;
    expect(frame.style.width).toBe("0px");
    expect(shell.style.width).toBe("360px");
    expect(shell.style.left).toBe("-360px");
    shell.scrollTop = 87;
    view.rerender(sidebar());
    await waitFor(() => expect(frame.style.width).toBe("360px"));
    expect(shell.scrollTop).toBe(87);
  });

  it("disables both official sidebar transitions when reduced motion changes", async () => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const listeners = new Set<() => void>();
    let reducedMotion = false;
    vi.spyOn(window, "matchMedia").mockReturnValue({
      ...media,
      get matches() {
        return reducedMotion;
      },
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.add(listener as () => void),
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) =>
        listeners.delete(listener as () => void),
    });
    const view = render(sidebar());
    const { frame } = setupDrag();
    const shell = document.getElementById("workbench-sidebar")!;
    view.rerender(sidebar(false));
    expect(frame.style.transitionDuration).toBe("200ms");
    act(() => {
      reducedMotion = true;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(frame.style.width).toBe("0px"));
    expect(frame.style.transitionDuration).toBe("0ms");
    expect(shell.style.transitionDuration).toBe("0ms");
    view.rerender(sidebar());
    await waitFor(() => expect(frame.style.width).toBe("240px"));
    expect(shell.style.width).toBe("240px");
  });
});
