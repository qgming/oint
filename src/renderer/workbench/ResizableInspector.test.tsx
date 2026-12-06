import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResizableInspector } from "./ResizableInspector";
import { strings } from "./strings";

const text = strings("en-US");
const storageKey = "oint.workbench.inspectorWidth";
const originalWidth = window.innerWidth;

function inspector(open = true) {
  return (
    <main>
      <ResizableInspector open={open} text={text}>
        <aside id="workbench-inspector">Content</aside>
      </ResizableInspector>
    </main>
  );
}

function splitter() {
  const divider = screen.getByRole("separator", { name: text.resizeInspector });
  const frame = divider.parentElement!;
  const root = frame.parentElement!;
  const captured = new Set<number>();
  Object.assign(divider, {
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  });
  const pointer = (type: string, x: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: x, button: 0, pointerId: 1, isPrimary: true });
    fireEvent(divider, event);
  };
  return { divider, frame, root, pointer };
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.innerWidth = originalWidth;
});

describe("resizable right sidebar", () => {
  it("restores width, moves its left divider with arrow keys and resets the preference", () => {
    localStorage.setItem(storageKey, "500");
    render(inspector());
    const { divider, root } = splitter();
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("500px");
    fireEvent.keyDown(divider, { key: "ArrowLeft" });
    expect(localStorage.getItem(storageKey)).toBe("510");
    fireEvent.keyDown(divider, { key: "ArrowRight", shiftKey: true });
    expect(localStorage.getItem(storageKey)).toBe("470");
    fireEvent.keyDown(divider, { key: "Home" });
    expect(localStorage.getItem(storageKey)).toBe("320");
    fireEvent.keyDown(divider, { key: "End" });
    expect(localStorage.getItem(storageKey)).toBe("760");
    fireEvent.doubleClick(divider);
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("475px");
  });

  it("commits leftward dragging even before the queued animation frame runs", () => {
    localStorage.setItem(storageKey, "400");
    render(inspector());
    const { divider, root, pointer } = splitter();
    const request = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    pointer("pointerdown", 1000);
    pointer("pointermove", 960);
    pointer("pointermove", 900);
    expect(request).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(storageKey)).toBe("400");
    pointer("pointerup", 880);
    expect(localStorage.getItem(storageKey)).toBe("520");
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("520px");
    expect(divider.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(document.documentElement.classList.contains("wb-resizing-inspector")).toBe(false);
  });

  it("cancels uncommitted dragging on Escape, pointer loss and blur", () => {
    localStorage.setItem(storageKey, "480");
    render(inspector());
    const { frame, root, pointer } = splitter();
    for (const reason of ["escape", "lostpointercapture", "pointercancel", "blur"]) {
      pointer("pointerdown", 1000);
      pointer("pointermove", 800);
      if (reason === "escape") fireEvent.keyDown(window, { key: "Escape" });
      else if (reason === "blur") fireEvent(window, new Event("blur"));
      else pointer(reason, 800);
      expect(frame.hasAttribute("data-resizing")).toBe(false);
      expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("480px");
      expect(localStorage.getItem(storageKey)).toBe("480");
    }
  });

  it("fits the available workspace and retains a larger preferred width for later", () => {
    localStorage.setItem(storageKey, "700");
    render(inspector());
    const { root, divider } = splitter();
    vi.spyOn(root, "clientWidth", "get").mockReturnValue(900);
    fireEvent(window, new Event("resize"));
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("540px");
    expect(divider.getAttribute("aria-valuemax")).toBe("540");
    expect(localStorage.getItem(storageKey)).toBe("700");
    window.innerWidth = 390;
    vi.spyOn(root, "clientWidth", "get").mockReturnValue(390);
    fireEvent(window, new Event("resize"));
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("320px");
    window.innerWidth = 1440;
    vi.spyOn(root, "clientWidth", "get").mockReturnValue(1200);
    fireEvent(window, new Event("resize"));
    expect(root.style.getPropertyValue("--wb-inspector-width")).toBe("700px");
  });

  it("cancels dragging on collapse and unmount without leaving global resize state", () => {
    const view = render(inspector());
    const { pointer } = splitter();
    pointer("pointerdown", 1000);
    pointer("pointermove", 800);
    view.rerender(inspector(false));
    expect(screen.queryByRole("separator")).toBeNull();
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(document.documentElement.classList.contains("wb-resizing-inspector")).toBe(false);
    view.rerender(inspector());
    pointer("pointerdown", 1000);
    view.unmount();
    expect(document.documentElement.classList.contains("wb-resizing-inspector")).toBe(false);
  });
});
