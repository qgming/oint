import { describe, expect, it } from "vitest";
import { toolOutput } from "./tool-output";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=";

describe("native tool output", () => {
  it("keeps text-only results byte-for-byte and does not expose unrelated native details", () => {
    const content = [{ type: "text", text: "  line one\nline two  " }];
    expect(toolOutput(content, "  line one\nline two  ", { privateMetadata: "unused" })).toBe(
      "  line one\nline two  ",
    );
    expect(toolOutput("literal output", "literal output")).toBe("literal output");
  });

  it("retains actual inline image blocks and text without copying unrelated fields", () => {
    const content = [
      { type: "text", text: "screenshot" },
      { type: "image", mimeType: "image/png", data: PNG, unused: "not needed" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
    ];
    expect(JSON.parse(toolOutput(content, "screenshot", { unused: "not needed" }))).toEqual({
      content: [content[0], { type: "image", mimeType: "image/png", data: PNG }, content[2]],
    });
  });

  it("retains the actual Pi diff without manufacturing a before or after version", () => {
    const diff = "-1 old\n+1 new";
    expect(
      JSON.parse(
        toolOutput([{ type: "text", text: "edited file" }], "edited file", {
          diff,
          firstChangedLine: 1,
          unused: "not needed",
        }),
      ),
    ).toEqual({ content: [{ type: "text", text: "edited file" }], details: { diff } });
  });

  it.each([
    { type: "image", source: { type: "url", url: "https://example.com/image.png" } },
    { type: "image", mimeType: "image/svg+xml", data: "PHN2Zy8+" },
    { type: "image", mimeType: "image/png", data: "file:///private/image.png" },
    { type: "image", mimeType: "image/png", data: "bad base64!" },
  ])("does not promote unsupported image data into structured output: %j", (image) => {
    expect(toolOutput([{ type: "text", text: "still visible" }, image], "still visible")).toBe(
      "still visible",
    );
  });
});
