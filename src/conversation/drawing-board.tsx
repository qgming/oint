import { Canvas, cleanup, Image, OffscreenCanvas, signal, Text, View, type CanvasRenderingContext2D, type GestureResponderEvent, type TouchPoint } from "nsh";
import { Button, Dialog } from "nsh/base";
import { FOCUS, PRIMARY_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon, type IconName } from "../design/icons";
import { resolveBlobImageSource } from "../design/image-urls";
import { dialogMotion, spinnerClass } from "../design/motion";
import { t, type TranslationKey } from "../i18n";
import { addDrawingBoardAttachment, closeDrawingBoard, drawingBoardOpen, drawingBoardSession, type DrawingSession } from "./drawing-board-state";

type Tool = "brush" | "highlighter" | "eraser";
type Point = { x: number; y: number };
type Stroke = { points: Point[]; tool: Tool; color: string; width: number };
type BoardSize = { width: number; height: number };

const COLORS = ["#263244", "#1677d2", "#d94b50", "#e59a27", "#24916d"];
const WIDTHS = [2, 4, 7];
const TOOL_ITEMS: { id: Tool; icon: IconName; label: TranslationKey }[] = [
  { id: "brush", icon: "brush", label: "conversation.composer.drawingBrush" },
  { id: "highlighter", icon: "highlighter", label: "conversation.composer.drawingHighlighter" },
  { id: "eraser", icon: "eraser", label: "conversation.composer.drawingEraser" },
];

// Replay marks onto transparency first. Erasing only affects previous marks;
// the original image (or white paper) is composited behind them afterwards.
function drawBoard(cx: CanvasRenderingContext2D, strokes: Stroke[], logical: BoardSize, image?: string) {
  if (logical.width <= 0 || logical.height <= 0) return;
  cx.clearRect(0, 0, cx.canvas.width, cx.canvas.height);
  cx.save();
  cx.scale(cx.canvas.width / logical.width, cx.canvas.height / logical.height);
  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    cx.save();
    cx.lineCap = "round";
    cx.lineJoin = "round";
    cx.lineWidth = stroke.tool === "brush" ? stroke.width : stroke.width * 5;
    cx.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
    cx.strokeStyle = stroke.color;
    cx.globalAlpha = stroke.tool === "highlighter" ? 0.32 : 1;
    cx.beginPath();
    stroke.points.forEach((point, index) => index === 0 ? cx.moveTo(point.x, point.y) : cx.lineTo(point.x, point.y));
    if (stroke.points.length === 1) cx.lineTo(stroke.points[0]!.x + 0.1, stroke.points[0]!.y + 0.1);
    cx.stroke();
    cx.restore();
  }
  cx.globalCompositeOperation = "destination-over";
  cx.globalAlpha = 1;
  if (image) cx.drawImage(image, 0, 0, logical.width, logical.height);
  else {
    cx.fillStyle = "#ffffff";
    cx.fillRect(0, 0, logical.width, logical.height);
  }
  cx.restore();
}

function fitBoard(logical: BoardSize, viewport: BoardSize) {
  if (logical.width <= 0 || logical.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(viewport.width / logical.width, viewport.height / logical.height);
  return { width: Math.max(1, Math.floor(logical.width * scale)), height: Math.max(1, Math.floor(logical.height * scale)) };
}

export function DrawingBoard() {
  const exporting = signal(false);
  const close = () => { if (!exporting()) closeDrawingBoard(); };
  cleanup(closeDrawingBoard);
  return (
    <Dialog testID="drawing-board-dialog" backdropTestID="drawing-board-backdrop" open={drawingBoardOpen()}
      accessibilityLabel={t(drawingBoardSession()?.image ? "conversation.composer.drawingEditTitle" : "conversation.composer.drawingTitle")}
      animation={dialogMotion()} closeOnEscape={!exporting()} closeOnBackdropPress={false}
      onOpenChange={({ open }) => { if (!open) close(); }} backdropStyle={{ backgroundColor: "rgba(8, 12, 18, 0.84)" }}
      class="h-full w-full items-center justify-center bg-background text-foreground">
      <Each of={drawingBoardSession() ? [drawingBoardSession()!] : []} key={(session) => session.id}>
        {(session) => <DrawingBoardContent session={session()} exporting={exporting()} onExportingChange={exporting.set} onClose={close} />}
      </Each>
    </Dialog>
  );
}

function DrawingBoardContent(props: { session: DrawingSession; exporting: boolean; onExportingChange(value: boolean): void; onClose(): void }) {
  const session = props.session;
  const image = session.image;
  const strokes = signal<Stroke[]>([]);
  const tool = signal<Tool>("brush");
  const color = signal(COLORS[0]!);
  const width = signal(WIDTHS[1]!);
  const viewport = signal<BoardSize>({ width: 0, height: 0 });
  const logical = signal<BoardSize>(image?.size ?? { width: 0, height: 0 });
  const canvasSize = signal<BoardSize>({ width: 0, height: 0 });
  const background = signal<string | undefined>(undefined);
  const loading = signal(!!image);
  const error = signal("");
  const drawing = signal(false);
  const fitted = () => fitBoard(logical(), viewport());
  const hasDrawing = () => strokes().length > 0;
  let pointer: number | undefined;
  let active = true;
  cleanup(() => { active = false; });
  if (image) {
    const lease = image.lease?.retain();
    void (async () => {
      try {
        const source = await resolveBlobImageSource(image.src);
        const size = image.size ?? await Image.getSize(source);
        await Image.prefetch(source);
        if (active) { logical.set(size); background.set(source); loading.set(false); }
      } catch (reason) {
        if (active) { loading.set(false); error.set(t("conversation.composer.drawingImageFailed", { reason: reason instanceof Error ? reason.message : String(reason) })); }
      } finally {
        lease?.release();
      }
    })();
  }
  const imageUnavailable = () => !!image && !background();

  const toLogical = (point: { locationX: number; locationY: number }) => {
    const size = logical();
    const view = canvasSize();
    return {
      x: Math.max(0, Math.min(size.width, point.locationX * size.width / Math.max(1, view.width))),
      y: Math.max(0, Math.min(size.height, point.locationY * size.height / Math.max(1, view.height))),
    };
  };
  const beginStroke = (event: GestureResponderEvent) => {
    if (props.exporting || loading() || imageUnavailable() || pointer !== undefined || logical().width <= 0) return false;
    pointer = event.identifier;
    drawing.set(true);
    error.set("");
    const factor = logical().width / Math.max(1, canvasSize().width);
    strokes.update((current) => [...current, { points: [toLogical(event)], tool: tool(), color: color(), width: width() * factor }]);
    return true;
  };
  const appendPoint = (touch: TouchPoint) => {
    const points = [...touch.coalesced, touch].map(toLogical);
    strokes.update((current) => {
      const previous = current[current.length - 1];
      return previous ? [...current.slice(0, -1), { ...previous, points: [...previous.points, ...points] }] : current;
    });
  };
  const moveStroke = (event: GestureResponderEvent) => {
    if (props.exporting || pointer === undefined) return;
    const touch = event.changedTouches.find((point) => point.identifier === pointer);
    if (touch) appendPoint(touch);
  };
  const endTouches = (event: GestureResponderEvent) => {
    const touch = event.changedTouches.find((point) => point.identifier === pointer);
    if (!touch) return;
    if (!props.exporting) appendPoint(touch);
    pointer = undefined;
    drawing.set(false);
  };
  const release = (event: GestureResponderEvent) => { endTouches(event); pointer = undefined; drawing.set(false); };
  const undo = () => strokes.update((current) => current.slice(0, -1));
  const clear = () => { strokes.set([]); error.set(""); };

  const exportPng = async () => {
    const size = logical();
    if (props.exporting || drawing() || loading() || imageUnavailable() || (!hasDrawing() && !image) || size.width <= 0 || size.height <= 0) return;
    const lease = image?.lease?.retain();
    props.onExportingChange(true);
    error.set("");
    try {
      const scale = image
        ? Math.min(1, 8192 / Math.max(size.width, size.height), Math.sqrt(32_000_000 / (size.width * size.height)))
        : Math.min(3, 2400 / Math.max(size.width, size.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)));
      drawBoard(canvas.getContext("2d"), strokes(), size, background());
      const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
      const file = new File([blob], `${image ? "annotated" : "drawing"}-${Date.now()}.png`, { type: "image/png" });
      if (!await addDrawingBoardAttachment(file, session) && active) error.set(t("conversation.composer.drawingAddFailed"));
    } catch (reason) {
      if (active) error.set(t("conversation.composer.drawingExportFailed", { reason: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      lease?.release();
      props.onExportingChange(false);
    }
  };

  return (
    <View testID="drawing-board" class="relative h-full w-full flex-col">
      <View class="mt-2 min-h-14 shrink-0 flex-row items-center justify-between gap-3 px-5 pt-2">
        <View class="min-w-0 flex-1 gap-0.5">
          <Text role="header" class="truncate text-sm font-semibold">{t(image ? "conversation.composer.drawingEditTitle" : "conversation.composer.drawingTitle")}{image ? ` · ${image.label}` : ""}</Text>
        </View>
        <Button testID="drawing-board-close" class={`h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground hover:bg-accent disabled:opacity-35 ${FOCUS}`}
          disabled={props.exporting} accessibilityLabel={t("common.close")} onPress={props.onClose}><Icon name="close" size={17} /></Button>
      </View>

      <View class="min-h-0 flex-1 items-center px-4 py-3">
        <View testID="drawing-viewport" class="relative min-h-0 w-full max-w-[1500px] flex-1 items-center justify-center" onLayout={({ bounds }) => {
          const size = { width: bounds.size.width, height: bounds.size.height };
          viewport.set(size);
          // Paper coordinates never change after the first layout. Resizing only fits the view.
          if (!image && logical().width <= 0 && size.width > 0 && size.height > 0) logical.set(size);
        }}>
          {loading() && <Text class="text-xs text-muted-foreground">{t("conversation.composer.drawingLoading")}</Text>}
          <Canvas testID="drawing-board-canvas" class="shrink-0 rounded-lg bg-white"
            style={{ width: fitted().width, height: fitted().height }}
            onLayout={({ bounds }) => canvasSize.set({ width: bounds.size.width, height: bounds.size.height })}
            onStartShouldSetResponder={() => !props.exporting && !loading() && !imageUnavailable()}
            onResponderGrant={beginStroke} onResponderMove={moveStroke} onResponderEnd={endTouches} onResponderRelease={release}
            onResponderTerminate={() => { pointer = undefined; drawing.set(false); }} onResponderTerminationRequest={() => false}
            draw={(cx) => drawBoard(cx, strokes(), logical(), background())} />
        </View>
      </View>

      {!!error() && <Text testID="drawing-error" role="alert" class="shrink-0 px-4 pb-2 text-xs text-destructive">{error()}</Text>}
      <View testID="drawing-toolbar" class="shrink-0 flex-row flex-wrap items-center justify-center gap-2 border-t border-border bg-card px-4 py-3">
        <View class="flex-row items-center gap-1 rounded-lg border border-border bg-background p-1">
          {TOOL_ITEMS.map((item) => (
            <Button testID={`drawing-tool-${item.id}`}
              class={`h-9 w-9 items-center justify-center rounded-md disabled:opacity-35 ${tool() === item.id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground"} ${FOCUS}`}
              disabled={props.exporting} selected={tool() === item.id} accessibilityLabel={t(item.label)} tooltip={<Hint text={t(item.label)} />} onPress={() => tool.set(item.id)}>
              <Icon name={item.icon} size={16} />
            </Button>
          ))}
        </View>
        <View class="flex-row items-center gap-1 rounded-lg border border-border bg-background p-1">
          {COLORS.map((swatch) => (
            <Button testID={`drawing-color-${swatch.slice(1)}`}
              class={`h-8 w-8 items-center justify-center rounded-md disabled:opacity-35 ${FOCUS}`} selected={color() === swatch} disabled={props.exporting}
              accessibilityLabel={t("conversation.composer.drawingColor", { color: swatch })} onPress={() => color.set(swatch)}>
              <View class={`h-4 w-4 rounded-full border ${color() === swatch ? "border-foreground" : "border-black/10"}`} style={{ backgroundColor: swatch }} />
            </Button>
          ))}
        </View>
        <View class="flex-row items-center gap-1 rounded-lg border border-border bg-background p-1">
          {WIDTHS.map((size) => (
            <Button testID={`drawing-width-${size}`} class={`h-8 min-w-9 items-center justify-center rounded-md px-2 disabled:opacity-35 ${width() === size ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent"} ${FOCUS}`}
              disabled={props.exporting} selected={width() === size} accessibilityLabel={t("conversation.composer.drawingWidth", { width: size })} onPress={() => width.set(size)}>
              <View class="rounded-full bg-current" style={{ width: Math.max(4, size + 1), height: Math.max(4, size + 1) }} />
            </Button>
          ))}
        </View>
        <View class="flex-row items-center gap-1">
          <Button testID="drawing-undo" class={`h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-35 ${FOCUS}`}
            disabled={props.exporting || drawing() || !hasDrawing()} accessibilityLabel={t("conversation.composer.drawingUndo")} tooltip={<Hint text={t("conversation.composer.drawingUndo")} />} onPress={undo}><Icon name="rotateCcw" size={16} /></Button>
          <Button testID="drawing-clear" class={`h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-35 ${FOCUS}`}
            disabled={props.exporting || drawing() || !hasDrawing()} accessibilityLabel={t("conversation.composer.drawingClear")} tooltip={<Hint text={t("conversation.composer.drawingClear")} />} onPress={clear}><Icon name="trash" size={15} /></Button>
        </View>
        <Button testID="drawing-add-attachment" class={PRIMARY_BUTTON + " h-9 min-h-9 flex-row gap-2 rounded-lg px-4"} disabled={props.exporting || drawing() || loading() || imageUnavailable() || (!hasDrawing() && !image) || logical().width <= 0 || logical().height <= 0} onPress={() => { void exportPng(); }}>
          <Icon name={props.exporting ? "loader" : "image"} size={15} class={props.exporting ? spinnerClass() : ""} />
          <Text>{t(props.exporting ? "conversation.composer.drawingAdding" : "conversation.composer.drawingAdd")}</Text>
        </Button>
      </View>
    </View>
  );
}
