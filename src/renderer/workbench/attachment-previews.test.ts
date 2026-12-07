import { describe, expect, it, vi } from "vitest";
import { AttachmentPreviews } from "./attachment-previews";

describe("attachment thumbnail requests", () => {
  it("shares the concurrency limit across conversations and unfinished session switches", async () => {
    const pending: Array<(source: string) => void> = [];
    const attachmentPreview = vi.fn(() => new Promise<string>((resolve) => pending.push(resolve)));
    const api = { attachmentPreview };
    const previous = new AttachmentPreviews(api);
    const first = previous.request("first.png");
    const second = previous.request("second.png");
    first.release();
    second.release();
    const current = new AttachmentPreviews(api);
    const third = current.request("third.png");
    expect(attachmentPreview).toHaveBeenCalledTimes(2);
    pending[0]?.("unused-thumbnail");
    await first.promise;
    await Promise.resolve();
    expect(attachmentPreview).toHaveBeenCalledTimes(3);
    expect(attachmentPreview).toHaveBeenLastCalledWith("third.png", true);
    pending[1]?.("unused-thumbnail");
    pending[2]?.("third-thumbnail");
    await Promise.all([second.promise, third.promise]);
    third.release();
  });

  it("bounds concurrent requests, shares active work and drops queued offscreen images", async () => {
    const pending: Array<(source: string) => void> = [];
    const attachmentPreview = vi.fn(() => new Promise<string>((resolve) => pending.push(resolve)));
    const previews = new AttachmentPreviews({ attachmentPreview });
    const first = previews.request("first.png");
    const same = previews.request("first.png");
    const second = previews.request("second.png");
    const third = previews.request("third.png");
    const offscreen = previews.request("offscreen.png");
    offscreen.release();
    expect(await offscreen.promise).toBeUndefined();
    expect(attachmentPreview).toHaveBeenCalledTimes(2);
    expect(same.promise).toBe(first.promise);
    pending[0]?.("first-thumbnail");
    expect(await first.promise).toBe("first-thumbnail");
    await Promise.resolve();
    expect(attachmentPreview).toHaveBeenCalledTimes(3);
    expect(attachmentPreview.mock.calls).toEqual([
      ["first.png", true],
      ["second.png", true],
      ["third.png", true],
    ]);
    pending[1]?.("second-thumbnail");
    pending[2]?.("third-thumbnail");
    await Promise.all([second.promise, third.promise]);
    expect(await previews.request("first.png").promise).toBe("first-thumbnail");
    expect(attachmentPreview).toHaveBeenCalledTimes(3);
    first.release();
    same.release();
    second.release();
    third.release();
  });

  it("evicts by both entry count and retained bytes while keeping recent thumbnails", async () => {
    const attachmentPreview = vi.fn(async () => "small-thumbnail");
    const previews = new AttachmentPreviews({ attachmentPreview });
    for (let index = 0; index < 130; index++) {
      const request = previews.request(`${index}.png`);
      await request.promise;
      request.release();
    }
    await previews.request("129.png").promise;
    expect(attachmentPreview).toHaveBeenCalledTimes(130);
    await previews.request("0.png").promise;
    expect(attachmentPreview).toHaveBeenCalledTimes(131);

    attachmentPreview.mockResolvedValue("x".repeat(2_200_000));
    await previews.request("large-a.png").promise;
    await previews.request("large-b.png").promise;
    const calls = attachmentPreview.mock.calls.length;
    await previews.request("large-b.png").promise;
    expect(attachmentPreview).toHaveBeenCalledTimes(calls);
    await previews.request("large-a.png").promise;
    expect(attachmentPreview).toHaveBeenCalledTimes(calls + 1);
  });

  it("does not retain failures or abandoned results and allows a later retry", async () => {
    let resolve!: (source: string) => void;
    const attachmentPreview = vi
      .fn<(...args: unknown[]) => Promise<string>>()
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockRejectedValueOnce(new Error("unreadable"))
      .mockResolvedValue("thumbnail");
    const previews = new AttachmentPreviews({ attachmentPreview });
    const abandoned = previews.request("a.png");
    abandoned.release();
    resolve("unused-thumbnail");
    await abandoned.promise;
    expect(await previews.request("a.png").promise).toBeUndefined();
    await Promise.resolve();
    expect(await previews.request("a.png").promise).toBe("thumbnail");
    expect(attachmentPreview).toHaveBeenCalledTimes(3);
  });
});
