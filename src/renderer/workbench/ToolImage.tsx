import { Dialog } from "@base-ui/react/dialog";
import { Download, ImageOff, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { UIStrings } from "./strings";

type Size = { width: number; height: number };
type Position = { x: number; y: number };
const origin: Position = { x: 0, y: 0 };

function imageFilename(name: string, src: string) {
  const basename = name
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/[<>:"|?*]/g, "_");
  const filename =
    basename &&
    Array.from(basename)
      .map((character) => (character.charCodeAt(0) < 32 ? "_" : character))
      .join("");
  if (filename && /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(filename)) return filename;
  const extension = src.match(/^data:image\/([a-z]+);/i)?.[1] ?? "png";
  return `image.${extension === "jpeg" ? "jpg" : extension}`;
}

function ImageViewer({
  src,
  label,
  size,
  text,
}: {
  src: string;
  label: string;
  size: Size;
  text: UIStrings;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [bounds, setBounds] = useState<Size>({
    width: Math.max(1, window.innerWidth - 64),
    height: Math.max(1, window.innerHeight - 160),
  });
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState(origin);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<(Position & { id: number; pan: Position }) | null>(null);
  const fit = Math.min(1, bounds.width / size.width, bounds.height / size.height);
  const scale = zoom ?? fit;
  const min = Math.min(0.1, fit);
  const clampZoom = (value: number) => Math.max(min, Math.min(8, value));
  const limitPan = (position: Position): Position => {
    const x = Math.max(0, (size.width * scale - bounds.width) / 2);
    const y = Math.max(0, (size.height * scale - bounds.height) / 2);
    return {
      x: Math.max(-x, Math.min(x, position.x)),
      y: Math.max(-y, Math.min(y, position.y)),
    };
  };
  const visiblePan = limitPan(pan);
  const changeZoom = (value: number | null) => {
    setZoom(value === null ? null : clampZoom(value));
    setPan(origin);
  };

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width && height) setBounds({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom((current) => Math.max(min, Math.min(8, (current ?? fit) * factor)));
      setPan(origin);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [fit, min]);

  return (
    <Dialog.Portal>
      <Dialog.Backdrop className="wb-image-viewer-backdrop" />
      <Dialog.Popup
        className="wb-image-viewer"
        initialFocus={close}
        onKeyDown={(event) => {
          if (["+", "=", "-", "0", "1"].includes(event.key)) {
            event.preventDefault();
            changeZoom(
              event.key === "0"
                ? null
                : event.key === "1"
                  ? 1
                  : scale * (event.key === "-" ? 1 / 1.25 : 1.25),
            );
          }
        }}
      >
        <Dialog.Title className="sr-only">{`${text.viewAttachment}: ${label}`}</Dialog.Title>
        <div className="wb-image-viewer-actions">
          <a
            href={src}
            download={imageFilename(label, src)}
            aria-label={text.downloadImage}
            title={text.downloadImage}
            className="wb-image-viewer-button"
          >
            <Download />
          </a>
          <Dialog.Close
            ref={close}
            className="wb-image-viewer-button"
            aria-label={text.close}
            title={text.close}
          >
            <X />
          </Dialog.Close>
        </div>
        <div
          ref={viewport}
          className="wb-image-viewer-viewport"
          data-pannable={scale > fit}
          data-dragging={dragging}
          onPointerDown={(event) => {
            if (event.button !== 0 || scale <= fit) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              pan: visiblePan,
            };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            setPan(
              limitPan({
                x: start.pan.x + event.clientX - start.x,
                y: start.pan.y + event.clientY - start.y,
              }),
            );
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            drag.current = null;
            setDragging(false);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setDragging(false);
          }}
        >
          <img
            src={src}
            alt={label}
            draggable={false}
            style={{
              width: size.width,
              height: size.height,
              transform: `translate(${visiblePan.x}px, ${visiblePan.y}px) scale(${scale})`,
            }}
          />
        </div>
        <fieldset className="wb-image-viewer-zoom" aria-label={text.imageZoom}>
          <button
            type="button"
            className="wb-image-viewer-button"
            aria-label={text.zoomOut}
            title={text.zoomOut}
            disabled={scale <= min}
            onClick={() => changeZoom(scale / 1.25)}
          >
            <Minus />
          </button>
          <button
            type="button"
            className="wb-image-viewer-scale"
            aria-label={text.fitImage}
            title={text.fitImage}
            onClick={() => changeZoom(null)}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="wb-image-viewer-button"
            aria-label={text.zoomIn}
            title={text.zoomIn}
            disabled={scale >= 8}
            onClick={() => changeZoom(scale * 1.25)}
          >
            <Plus />
          </button>
        </fieldset>
      </Dialog.Popup>
    </Dialog.Portal>
  );
}

export function ToolImage({ src, name, text }: { src: string; name: string; text: UIStrings }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"processing" | "done" | "error">("processing");
  const [size, setSize] = useState<Size>({ width: 1, height: 1 });
  const label = name || text.output;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <div className="wb-tool-image" data-native-image data-state={state}>
        {state === "error" ? (
          <div className="wb-tool-image-error" title={label} role="status">
            <ImageOff />
            <span>{text.attachmentFailed}</span>
          </div>
        ) : (
          <Dialog.Trigger
            className="wb-tool-image-trigger"
            aria-label={`${text.viewAttachment}: ${label}`}
            title={`${text.viewAttachment}: ${label}`}
            disabled={state !== "done"}
          >
            <img
              src={src}
              alt={label}
              onLoad={(event) => {
                setSize({
                  width: event.currentTarget.naturalWidth || 1,
                  height: event.currentTarget.naturalHeight || 1,
                });
                setState("done");
              }}
              onError={() => {
                setState("error");
                setOpen(false);
              }}
            />
          </Dialog.Trigger>
        )}
        {state === "processing" && <span role="status">{text.loadingPreview}</span>}
      </div>
      {open && <ImageViewer src={src} label={label} size={size} text={text} />}
    </Dialog.Root>
  );
}
