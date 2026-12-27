import { effect } from "nsh";
import { addDrawingBoardAttachment, drawingBoardSession } from "../../src/conversation/drawing-board-state";
import { TEST_IMAGE_SOURCE } from "./image";
import "../../App";

// Only replace PNG rasterization, which is verified by the native pixel suite.
// Supply its result to the real board session, preserving its captured import callback.
effect(() => {
  const board = drawingBoardSession();
  if (!board) return;
  queueMicrotask(() => {
    const bytes = new Uint8Array(Buffer.from(TEST_IMAGE_SOURCE.split(",")[1]!, "base64"));
    void addDrawingBoardAttachment(new File([bytes], "managed-drawing.png", { type: "image/png" }), board);
  });
});
