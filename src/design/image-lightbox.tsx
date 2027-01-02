import { cleanup, Clipboard, Image, OffscreenCanvas, Scroll, signal, Text, View, windowSize } from "nsh";
import { Button, Dialog } from "nsh/base";
import { drawingAttachmentTarget, openDrawingBoard } from "../conversation/drawing-board-state";
import { FOCUS } from "./controls";
import { Icon } from "./icons";
import { closeImageLightbox, imageLightboxOpen, previewImage, type ImageSize, type PreviewImage } from "./image-lightbox-state";
import { Hint } from "./hint";
import { resolveBlobImageSource } from "./image-urls";
import { dialogMotion, spinnerClass } from "./motion";
import { t } from "../i18n";

const ACTION = `h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 disabled:opacity-40 ${FOCUS}`;

export function ImageLightbox() {
  cleanup(closeImageLightbox);
  return (
    <Dialog
      testID="image-lightbox-dialog"
      backdropTestID="image-lightbox-backdrop"
      open={imageLightboxOpen()}
      onOpenChange={({ open }) => { if (!open) closeImageLightbox(); }}
      animation={dialogMotion()}
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={previewImage()?.label || t("design.imagePreview.label")}
      backdropStyle={{ backgroundColor: "rgba(0, 0, 0, 0.88)" }}
      class="h-full w-full items-center justify-center bg-transparent"
    >
      <Each of={previewImage() ? [previewImage()!] : []} key={(image) => image.id}>
        {(image) => <ImageLightboxContent image={image()} />}
      </Each>
    </Dialog>
  );
}

function ImageLightboxContent(props: { image: PreviewImage }) {
  const image = props.image;
  const scale = signal(1);
  const natural = signal<ImageSize | null>(image.size ?? null);
  const loaded = signal(!!image.size);
  const copying = signal(false);
  const copied = signal(false);
  const error = signal("");
  let active = true;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { active = false; if (copiedTimer) clearTimeout(copiedTimer); });
  if (!image.size) {
    const lease = image.lease?.retain();
    void Image.getSize(image.src).then((size) => {
      if (active && size.width > 0 && size.height > 0) { natural.set(size); loaded.set(true); }
    }).catch(() => {
      if (active && !loaded()) error.set(t("design.imagePreview.loadFailed"));
    }).finally(() => lease?.release());
  }
  const zoomIn = () => scale.set(Math.min(8, Number((scale() * 1.25).toFixed(3))));
  const zoomOut = () => scale.set(Math.max(0.1, Number((scale() / 1.25).toFixed(3))));
  const reset = () => scale.set(1);
  const viewportWidth = () => Math.max(240, windowSize().width - 80);
  const viewportHeight = () => Math.max(200, windowSize().height - 160);
  const fitScale = () => {
    const size = natural();
    return size ? Math.min(1, viewportWidth() / size.width, viewportHeight() / size.height) : 1;
  };
  const fitSize = () => {
    const size = natural();
    return {
      width: Math.max(32, Math.round((size?.width ?? viewportWidth() * 0.8) * fitScale() * scale())),
      height: Math.max(32, Math.round((size?.height ?? viewportHeight() * 0.8) * fitScale() * scale())),
    };
  };
  const copyImage = async () => {
    if (copying()) return;
    const lease = image.lease?.retain();
    copying.set(true);
    copied.set(false);
    if (copiedTimer) clearTimeout(copiedTimer);
    error.set("");
    try {
      let source = await resolveBlobImageSource(image.src);
      if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(source)) {
        const size = natural();
        if (!size) throw new Error(t("design.imagePreview.waitForImage"));
        await Image.prefetch(source);
        const canvas = new OffscreenCanvas(size.width, size.height);
        canvas.getContext("2d").drawImage(source, 0, 0, size.width, size.height);
        const blob = await canvas.convertToBlob({ type: "image/png", scale: 1 });
        source = "data:image/png;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
      }
      await Clipboard.writeImage(source);
      if (!active) return;
      copied.set(true);
      copiedTimer = setTimeout(() => { if (active) copied.set(false); }, 2000);
    } catch (reason) {
      if (active) error.set(t("design.imagePreview.copyFailed", { reason: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      lease?.release();
      if (active) copying.set(false);
    }
  };
  const editImage = () => {
    const target = drawingAttachmentTarget();
    if (!target || !loaded()) return;
    openDrawingBoard(target.add, { ...image, size: natural() ?? undefined }, target.label);
    closeImageLightbox();
  };

  return (
    <View testID="image-lightbox" class="relative h-full w-full flex-col" onKeyDown={(event) => {
      if (event.key === "Escape") closeImageLightbox();
      else if (event.key === "+" || event.key === "=") zoomIn();
      else if (event.key === "-") zoomOut();
      else if (event.key === "0") reset();
    }}>
      <View class="mt-2 h-14 shrink-0 flex-row items-center justify-between gap-3 px-5 pt-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
          <Text class="min-w-0 shrink truncate text-sm font-medium text-white/90" tooltip={<Hint text={image.filePath || image.label} />}>{image.label}</Text>
          {!!natural() && <Text class="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/70">{Math.round(natural()!.width)} × {Math.round(natural()!.height)}</Text>}
        </View>
        <View class="shrink-0 flex-row items-center gap-2">
          <Button testID="image-lightbox-edit" class={ACTION} disabled={!drawingAttachmentTarget() || !loaded() || copying()}
            accessibilityLabel={t("design.imagePreview.edit")} tooltip={<Hint text={t(drawingAttachmentTarget() ? "design.imagePreview.edit" : "design.imagePreview.selectConversation")} />} onPress={editImage}>
            <Icon name="pencil" size={16} />
          </Button>
          <Button testID="image-lightbox-copy-image" class={ACTION} disabled={copying()}
            accessibilityLabel={t(copied() ? "design.imagePreview.copied" : "design.imagePreview.copyImage")}
            tooltip={<Hint text={t(copied() ? "design.imagePreview.copied" : "design.imagePreview.copyImage")} />} onPress={() => { void copyImage(); }}>
            <Icon name={copying() ? "loader" : copied() ? "check" : "copy"} size={16} class={copying() ? spinnerClass() : ""} />
          </Button>
          {image.onOpenExternal && <Button testID="image-lightbox-open-external" class={ACTION} accessibilityLabel={t("design.imagePreview.openExternal")}
            tooltip={<Hint text={t("design.imagePreview.openExternal")} />} onPress={image.onOpenExternal}><Icon name="external" size={16} /></Button>}
          <Button testID="image-lightbox-close" class={ACTION} accessibilityLabel={t("design.imagePreview.close")}
            tooltip={<Hint text={t("design.imagePreview.closeKey")} />} onPress={closeImageLightbox}><Icon name="close" size={18} /></Button>
        </View>
      </View>
      {!!error() && <Text testID="image-lightbox-error" role="alert" class="shrink-0 px-5 pt-2 text-xs text-red-300">{error()}</Text>}
      <Scroll class="min-h-0 flex-1" contentClass="grow items-center justify-center p-6" onWheel={(event) => {
        if (event.delta.y < 0) zoomIn(); else if (event.delta.y > 0) zoomOut();
      }}>
        <Image testID="image-lightbox-img" src={image.src} accessibilityLabel={image.label}
          style={{ width: fitSize().width, height: fitSize().height, objectFit: "contain" }} class="rounded-md"
          onLoad={({ size }) => { if (size.width > 0 && size.height > 0) { natural.set(size); loaded.set(true); } }}
          onError={() => { loaded.set(false); error.set(t("design.imagePreview.loadFailed")); }} />
      </Scroll>
      <View class="mb-2 h-16 shrink-0 flex-row items-center justify-center pb-2">
        <View class="flex-row items-center gap-1 rounded-full border border-white/15 bg-black/70 px-2 py-1">
          <Button testID="image-lightbox-zoom-out" class={`h-8 w-8 items-center justify-center rounded-full text-white hover:bg-white/15 disabled:opacity-40 ${FOCUS}`}
            accessibilityLabel={t("design.imagePreview.zoomOut")} tooltip={<Hint text={t("design.imagePreview.zoomOutKey")} />} disabled={scale() <= 0.15} onPress={zoomOut}><Icon name="minus" size={15} /></Button>
          <Button testID="image-lightbox-reset" class={`h-8 min-w-14 items-center justify-center rounded-full px-2 text-xs font-medium text-white hover:bg-white/15 ${FOCUS}`}
            accessibilityLabel={t("design.imagePreview.fit")} tooltip={<Hint text={t("design.imagePreview.fitKey")} />} onPress={reset}><Text class="text-xs text-white">{Math.round(fitScale() * scale() * 100)}%</Text></Button>
          <Button testID="image-lightbox-zoom-in" class={`h-8 w-8 items-center justify-center rounded-full text-white hover:bg-white/15 disabled:opacity-40 ${FOCUS}`}
            accessibilityLabel={t("design.imagePreview.zoomIn")} tooltip={<Hint text={t("design.imagePreview.zoomInKey")} />} disabled={scale() >= 8} onPress={zoomIn}><Icon name="plus" size={15} /></Button>
        </View>
      </View>
    </View>
  );
}
