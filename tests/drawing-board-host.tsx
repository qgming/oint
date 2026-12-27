import { cleanup, Clipboard, mount, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { DrawingBoard } from "../src/conversation/drawing-board";
import { openDrawingBoard, registerDrawingAttachmentTarget } from "../src/conversation/drawing-board-state";
import { ImageLightbox } from "../src/design/image-lightbox";
import { openImageLightbox } from "../src/design/image-lightbox-state";
import { createImageUrlCache } from "../src/design/image-urls";
import { TEST_IMAGE_SOURCE } from "./fixtures/image";

function DrawingBoardHostFixture() {
  const result = signal("");
  const png = signal("");
  const clipboard = signal("");
  const cache = createImageUrlCache<Blob>({
    maxBytes: 1024 * 1024, maxEntries: 1, sizeOf: (blob) => blob.size,
    createUrl: (blob) => URL.createObjectURL(blob), revokeUrl: (url) => URL.revokeObjectURL(url),
  });
  const previewBlob = async () => {
    const lease = await cache.acquire("original", async () => new Blob([Buffer.from(TEST_IMAGE_SOURCE.split(",")[1]!, "base64")], { type: "image/png" }), false);
    openImageLightbox({ src: lease.source, label: "blob-original.png", size: { width: 320, height: 200 }, lease });
    lease.release();
  };
  const addAttachment = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    png.set(`data:${file.type};base64,${Buffer.from(bytes).toString("base64")}`);
    result.set(`${file.type}:${file.size}:${Array.from(bytes.slice(0, 8)).join(",")}`);
    return true;
  };
  cleanup(registerDrawingAttachmentTarget({ sessionId: "native-image-test", label: "Image test", add: addAttachment }));
  const readClipboard = async () => {
    try {
      const image = await Clipboard.readImage();
      clipboard.set(image ? `${image.size.width}x${image.size.height}` : "No clipboard image");
    } catch (reason) {
      clipboard.set(String(reason));
    }
  };

  return (
    <Window id="main" title="Drawing board test">
      <View class="h-full w-full items-center justify-center gap-2 bg-background text-foreground">
        <Button testID="open-drawing-board" onPress={() => openDrawingBoard(addAttachment)}><Text>Open drawing board</Text></Button>
        <Button testID="open-image-preview" onPress={() => openImageLightbox({ src: TEST_IMAGE_SOURCE, label: "original.png", size: { width: 320, height: 200 } })}><Text>Preview original image</Text></Button>
        <Button testID="open-blob-image-preview" onPress={() => { void previewBlob(); }}><Text>Preview blob image</Text></Button>
        <Button testID="open-export-preview" disabled={!png()} onPress={() => openImageLightbox({ src: png(), label: "export.png" })}><Text>Preview exported image</Text></Button>
        <Button testID="read-clipboard-image" onPress={() => { void readClipboard(); }}><Text>Read clipboard image</Text></Button>
        <Text testID="drawing-result">{result()}</Text>
        <Text testID="clipboard-result">{clipboard()}</Text>
        <Input testID="drawing-png-data" value={png()} class="h-8 w-64" accessibilityLabel="Exported PNG data" />
        <ImageLightbox />
        <DrawingBoard />
      </View>
    </Window>
  );
}

mount(() => <DrawingBoardHostFixture />);
