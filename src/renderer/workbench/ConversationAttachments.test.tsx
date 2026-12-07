import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Attachment } from "@/shared/workbench";
import { AttachmentPreviews } from "./attachment-previews";
import { NativeAttachments } from "./ConversationAttachments";
import { strings } from "./strings";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("loads historical thumbnails only near the viewport and releases offscreen images", async () => {
  const observers = new Map<Element, (visible: boolean) => void>();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        observers.set(target, (visible) => {
          this.callback(
            [{ target, isIntersecting: visible } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        });
      }
      disconnect() {
        disconnect();
      }
    },
  );
  const attachments: Attachment[] = Array.from({ length: 100 }, (_, index) => ({
    id: `image-${index}`,
    path: `D:\\attachments\\${index}.png`,
    name: `${index}.png`,
    mimeType: "image/png",
    size: 20 * 1024 * 1024,
  }));
  const pending: Array<(source: string) => void> = [];
  const attachmentPreview = vi.fn(() => new Promise<string>((resolve) => pending.push(resolve)));
  const onView = vi.fn();
  const view = render(
    <div data-slot="message-scroller-viewport">
      <NativeAttachments
        attachments={attachments}
        previews={new AttachmentPreviews({ attachmentPreview })}
        text={strings("en-US")}
        onView={onView}
      />
    </div>,
  );
  expect(observers.size).toBe(100);
  expect(attachmentPreview).not.toHaveBeenCalled();
  const entries = [...observers];
  act(() => {
    for (const [, visible] of entries.slice(0, 6)) visible(true);
  });
  expect(attachmentPreview).toHaveBeenCalledTimes(2);
  act(() => {
    entries[0]?.[1](false);
    for (const [, visible] of entries.slice(2, 6)) visible(false);
  });
  await act(async () => {
    pending[0]?.("data:image/png;base64,abandoned");
    pending[1]?.("data:image/png;base64,visible");
  });
  expect(attachmentPreview).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("img", { name: "0.png" })).toBeNull();
  expect(screen.getByRole("img", { name: "1.png" }).getAttribute("src")).toBe(
    "data:image/png;base64,visible",
  );
  act(() => entries[2]?.[1](true));
  expect(attachmentPreview).toHaveBeenLastCalledWith(attachments[2]?.path, true);
  await act(async () => pending[2]?.("data:image/png;base64,next"));
  expect(screen.getByRole("img", { name: "2.png" })).toBeTruthy();
  act(() => entries[1]?.[1](false));
  await waitFor(() => expect(screen.queryByRole("img", { name: "1.png" })).toBeNull());
  fireEvent.click(
    screen.getByRole("button", { name: `${strings("en-US").viewAttachment}: 2.png` }),
  );
  expect(onView).toHaveBeenCalledExactlyOnceWith(attachments[2]);
  view.unmount();
  expect(disconnect).toHaveBeenCalledTimes(100);
});
