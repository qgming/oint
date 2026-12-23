import { cleanup, effect, Image, Scroll, signal, Text, View, windowSize } from "nsh";
import { Button, Dialog } from "nsh/base";
import { CopyButton } from "../conversation/timeline/code-block";
import { FOCUS } from "../design/controls";
import { Icon } from "../design/icons";
import { setImageLightboxOpen } from "./image-lightbox-state";
import { Hint } from "./hint";
import { t } from "../i18n";

export interface ImageLightboxProps {
  open: boolean;
  src: string;
  label: string;
  filePath?: string;
  onOpenExternal?(): void;
  onClose(): void;
}

export function ImageLightbox(props: ImageLightboxProps) {
  const lightboxId = Symbol("image-lightbox");
  let lastOpen = false;
  const scale = signal(1);
  const natural = signal<{ width: number; height: number } | null>(null);
  const zoomIn = () => scale.set(Math.min(8, Number((scale() * 1.25).toFixed(3))));
  const zoomOut = () => scale.set(Math.max(0.1, Number((scale() / 1.25).toFixed(3))));
  const reset = () => scale.set(1);

  const viewportWidth = () => Math.max(240, windowSize().width - 80);
  const viewportHeight = () => Math.max(200, windowSize().height - 160);
  const fitSize = () => {
    const size = natural();
    const maxW = viewportWidth();
    const maxH = viewportHeight();
    if (!size || size.width <= 0 || size.height <= 0) {
      return { width: Math.round(maxW * 0.8 * scale()), height: Math.round(maxH * 0.8 * scale()) };
    }
    const fit = Math.min(1, maxW / size.width, maxH / size.height);
    const activeScale = fit * scale();
    return {
      width: Math.max(32, Math.round(size.width * activeScale)),
      height: Math.max(32, Math.round(size.height * activeScale)),
    };
  };
  const displayPercent = () => {
    const size = natural();
    if (!size || size.width <= 0 || size.height <= 0) return Math.round(scale() * 100);
    const fit = Math.min(1, viewportWidth() / size.width, viewportHeight() / size.height);
    return Math.round(fit * scale() * 100);
  };
  const dimensionsLabel = () => {
    const size = natural();
    if (!size || size.width <= 0 || size.height <= 0) return "";
    return `${Math.round(size.width)} × ${Math.round(size.height)}`;
  };

  cleanup(() => {
    scale.set(1);
    if (lastOpen) {
      lastOpen = false;
      queueMicrotask(() => setImageLightboxOpen(lightboxId, false));
    }
  });
  effect(() => {
    const open = props.open;
    if (open === lastOpen) return;
    lastOpen = open;
    queueMicrotask(() => setImageLightboxOpen(lightboxId, open));
  });

  return (
    <Dialog
      testID="image-lightbox-dialog"
      backdropTestID="image-lightbox-backdrop"
      open={props.open}
      onOpenChange={({ open }) => {
        if (!open) {
          scale.set(1);
          props.onClose();
        }
      }}
      animation="fade"
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={props.label || t("design.imagePreview.label")}
      backdropStyle={{ backgroundColor: "rgba(0, 0, 0, 0.88)" }}
      class="h-full w-full items-center justify-center bg-transparent"
    >
      <View
        testID="image-lightbox"
        class="relative h-full w-full flex-col"
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onClose();
          else if (event.key === "+" || event.key === "=") zoomIn();
          else if (event.key === "-") zoomOut();
          else if (event.key === "0") reset();
        }}
      >
        <View class="h-14 shrink-0 flex-row items-center justify-between gap-3 px-5">
          <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
            <Text class="min-w-0 shrink truncate text-sm font-medium text-white/90" tooltip={<Hint text={props.filePath || props.label} />}>
              {props.label}
            </Text>
            {!!dimensionsLabel() && (
              <Text class="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/70">
                {dimensionsLabel()}
              </Text>
            )}
          </View>
          <View class="shrink-0 flex-row items-center gap-2">
            {!!props.filePath && (
              <CopyButton
                testID="image-lightbox-copy-path"
                value={props.filePath}
                label={t("design.imagePreview.copyPath")}
                size="sm"
                class="h-9 rounded-full bg-white/10 px-3 text-white hover:bg-white/20"
              />
            )}
            {props.onOpenExternal && (
              <Button
                testID="image-lightbox-open-external"
                class={`h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 ${FOCUS}`}
                accessibilityLabel={t("design.imagePreview.openExternal")}
                tooltip={<Hint text={t("design.imagePreview.openExternal")} />}
                onPress={props.onOpenExternal}
              >
                <Icon name="external" size={16} />
              </Button>
            )}
            <Button
              testID="image-lightbox-close"
              class={`h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 ${FOCUS}`}
              accessibilityLabel={t("design.imagePreview.close")}
              tooltip={<Hint text={t("design.imagePreview.closeKey")} />}
              onPress={props.onClose}
            >
              <Icon name="close" size={18} />
            </Button>
          </View>
        </View>

        <Scroll
          class="min-h-0 flex-1"
          contentClass="grow items-center justify-center p-6"
          onWheel={(event) => {
            if (event.delta.y < 0) zoomIn();
            else if (event.delta.y > 0) zoomOut();
          }}
        >
          {!!props.src && (
            <Image
              testID="image-lightbox-img"
              src={props.src}
              accessibilityLabel={props.label}
              style={{ width: fitSize().width, height: fitSize().height, objectFit: "contain" }}
              class="rounded-md"
              onLoad={({ size }) => natural.set(size)}
            />
          )}
        </Scroll>

        <View class="h-16 shrink-0 flex-row items-center justify-center">
          <View class="flex-row items-center gap-1 rounded-full border border-white/15 bg-black/70 px-2 py-1">
            <Button
              testID="image-lightbox-zoom-out"
              class={`h-8 w-8 items-center justify-center rounded-full text-white hover:bg-white/15 disabled:opacity-40 ${FOCUS}`}
              accessibilityLabel={t("design.imagePreview.zoomOut")}
              tooltip={<Hint text={t("design.imagePreview.zoomOutKey")} />}
              disabled={scale() <= 0.15}
              onPress={zoomOut}
            >
              <Icon name="minus" size={15} />
            </Button>
            <Button
              testID="image-lightbox-reset"
              class={`h-8 min-w-14 items-center justify-center rounded-full px-2 text-xs font-medium text-white hover:bg-white/15 ${FOCUS}`}
              accessibilityLabel={t("design.imagePreview.fit")}
              tooltip={<Hint text={t("design.imagePreview.fitKey")} />}
              onPress={reset}
            >
              <Text class="text-xs text-white">{displayPercent()}%</Text>
            </Button>
            <Button
              testID="image-lightbox-zoom-in"
              class={`h-8 w-8 items-center justify-center rounded-full text-white hover:bg-white/15 disabled:opacity-40 ${FOCUS}`}
              accessibilityLabel={t("design.imagePreview.zoomIn")}
              tooltip={<Hint text={t("design.imagePreview.zoomInKey")} />}
              disabled={scale() >= 8}
              onPress={zoomIn}
            >
              <Icon name="plus" size={15} />
            </Button>
          </View>
        </View>
      </View>
    </Dialog>
  );
}

