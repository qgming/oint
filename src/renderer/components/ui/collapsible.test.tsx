import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MotionProvider } from "@/renderer/lib/motion";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function disclosure({
  open,
  keepMounted = true,
  children = "Panel action",
}: {
  open?: boolean;
  keepMounted?: boolean;
  children?: string;
} = {}) {
  return (
    <MotionProvider>
      <Collapsible open={open}>
        <CollapsibleTrigger>Details</CollapsibleTrigger>
        <CollapsibleContent id="details" keepMounted={keepMounted}>
          <button type="button">{children}</button>
        </CollapsibleContent>
      </Collapsible>
    </MotionProvider>
  );
}

describe("Animate UI collapsible", () => {
  it("connects trigger and panel IDs and respects disabled and cancelled changes", () => {
    const changed = vi.fn((_open, details) => details.cancel());
    const view = render(
      <Collapsible onOpenChange={changed}>
        <CollapsibleTrigger>Details</CollapsibleTrigger>
        <CollapsibleContent id="details" keepMounted>
          Content
        </CollapsibleContent>
      </Collapsible>,
    );
    const trigger = screen.getByRole("button", { name: "Details" });
    expect(trigger.getAttribute("aria-controls")).toBe("details");
    fireEvent.click(trigger);
    expect(changed).toHaveBeenCalledOnce();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("details")!.hidden).toBe(true);
    view.rerender(
      <Collapsible disabled onOpenChange={changed}>
        <CollapsibleTrigger>Details</CollapsibleTrigger>
      </Collapsible>,
    );
    fireEvent.click(trigger);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("settles expanded content to intrinsic height and preserves it while text grows", async () => {
    const view = render(disclosure({ open: true }));
    const panel = document.getElementById("details")!;
    await waitFor(() => expect(panel.style.height).toBe("auto"));
    view.rerender(disclosure({ open: true, children: "Streaming content grows" }));
    expect(panel.style.height).toBe("auto");
    expect(screen.getByRole("button", { name: "Streaming content grows" }).parentElement).toBe(
      panel,
    );
  });

  it("disables closing content immediately, restores focus and preserves kept DOM", async () => {
    const view = render(disclosure({ open: true }));
    const panel = document.getElementById("details")!;
    const action = screen.getByRole("button", { name: "Panel action" });
    action.focus();
    view.rerender(disclosure({ open: false }));
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Details" }));
    expect(screen.queryByRole("button", { name: "Panel action" })).toBeNull();
    await waitFor(() => expect(panel.hidden).toBe(true));
    view.rerender(disclosure({ open: true }));
    expect(screen.getByRole("button", { name: "Panel action" })).toBe(action);
    await waitFor(() => expect(panel.style.height).toBe("auto"));
  });

  it("settles rapid alternating requests to the last state without remounting kept content", async () => {
    const view = render(disclosure());
    const panel = document.getElementById("details")!;
    const content = panel.firstElementChild;
    const trigger = screen.getByRole("button", { name: "Details" });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    await waitFor(() => expect(panel.style.height).toBe("auto"));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(panel.firstElementChild).toBe(content);
    expect(panel.hasAttribute("inert")).toBe(false);
    view.rerender(disclosure({ open: false }));
    await waitFor(() => expect(panel.hidden).toBe(true));
    expect(panel.style.height).toBe("0px");
  });

  it("retains departing content only until the height animation finishes", async () => {
    const view = render(disclosure({ open: true, keepMounted: false }));
    view.rerender(disclosure({ open: false, keepMounted: false }));
    expect(document.getElementById("details")).not.toBeNull();
    await waitFor(() => expect(document.getElementById("details")).toBeNull());
  });

  it("keeps content accessible when the system motion preference changes", async () => {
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
    const view = render(disclosure({ open: true }));
    const panel = document.getElementById("details")!;
    view.rerender(disclosure({ open: false }));
    act(() => {
      reducedMotion = true;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(panel.hidden).toBe(true));
    view.rerender(disclosure({ open: true }));
    await waitFor(() => expect(panel.style.height).toBe("auto"));
    expect(panel.hidden).toBe(false);
  });
});
