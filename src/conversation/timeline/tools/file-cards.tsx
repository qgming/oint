import { cleanup, effect, Image, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS } from "../../../design/controls";
import { spinnerClass } from "../../../design/motion";
import { Hint } from "../../../design/hint";
import { Icon } from "../../../design/icons";
import { openImageLightbox } from "../../../design/image-lightbox-state";
import type { ImageUrlLease } from "../../../design/image-urls";
import { t } from "../../../i18n";
import { openLocalImage, readLocalImage } from "../../../workbench";
import { CodeBlockContent, CopyButton, DiffCodeBlock } from "../code-block";
import { ConversationFileText } from "../markdown-view";
import type { ToolDiff, ToolImage, ToolReadMeta } from "../tool-presentation";
import { lineCount } from "./shared";

export function ToolImageCard(props: { src?: string; path?: string; projectId: string; projectPath: string }) {
  const image = signal("");
  const error = signal("");
  const loading = signal(false);
  const natural = signal<{ width: number; height: number } | null>(null);
  let request = 0;
  let imageLease: ImageUrlLease | undefined;
  const releaseImage = () => { imageLease?.release(); imageLease = undefined; };

  cleanup(() => { request += 1; releaseImage(); });

  effect(() => {
    const current = props.src;
    const targetPath = props.path;
    const projectId = props.projectId;
    const id = ++request;
    releaseImage();
    queueMicrotask(() => {
      if (id !== request) return;
      image.set("");
      natural.set(null);
      if (current) {
        image.set(current);
        error.set("");
        loading.set(false);
        return;
      }
      if (!targetPath) {
        image.set("");
        error.set("");
        loading.set(false);
        return;
      }
      image.set("");
      error.set("");
      loading.set(true);
      readLocalImage(projectId, targetPath)
        .then((preview) => {
          if (id !== request) { preview.release(); return; }
          imageLease = preview;
          image.set(preview.source);
          loading.set(false);
        })
        .catch((reason) => {
          if (id !== request) return;
          error.set(reason instanceof Error ? reason.message : t("timeline.detail.imageReadFailed"));
          loading.set(false);
        });
    });
  });

  const label = () => props.path?.split(/[\\/]/).at(-1) || t("timeline.detail.toolImage");
  const thumbSize = () => {
    const size = natural();
    if (!size || size.width <= 0 || size.height <= 0) {
      return { width: 220, height: 148 };
    }
    const scale = Math.min(1, 260 / size.width, 180 / size.height);
    return {
      width: Math.max(44, Math.round(size.width * scale)),
      height: Math.max(44, Math.round(size.height * scale)),
    };
  };

  return (
    <View class="self-start">
      {image() ? (
        <>
          <Button
            testID="tool-image-trigger"
            class={`overflow-hidden rounded-[10px] border border-border bg-muted hover:border-muted-foreground ${FOCUS}`}
            style={{ cursor: "zoom-in" }}
            accessibilityLabel={t("timeline.detail.viewImage", { label: label() })}
            tooltip={<Hint text={t("timeline.detail.imageHint", { path: props.path || label() })} />}
            onPress={() => {
              const projectId = props.projectId;
              const path = props.path;
              openImageLightbox({
                src: image(), label: label(), filePath: path, size: natural() ?? undefined, lease: imageLease,
                onOpenExternal: path ? () => { void openLocalImage(projectId, path).catch(() => {}); } : undefined,
              });
            }}
          >
            <Image
              src={image()}
              accessibilityLabel={label()}
              style={{ width: thumbSize().width, height: thumbSize().height, objectFit: "contain" }}
              onLoad={({ size }) => natural.set(size)}
              onError={() => { error.set(t("timeline.detail.imageDecodeFailed")); image.set(""); releaseImage(); }}
            />
          </Button>
        </>
      ) : error() ? (
        <View class="flex-row items-center gap-2 rounded-[10px] border border-border bg-muted-surface px-3 py-2.5" tooltip={<Hint text={props.path || label()} />}>
          <Icon name="imageOff" size={16} class="shrink-0 text-muted-foreground" />
          <Text class="text-xs text-muted-foreground">{error()}</Text>
        </View>
      ) : (
        <View class="flex-row items-center gap-2 rounded-[10px] border border-border bg-muted/30 px-3 py-2.5">
          {loading() && <Icon name="loader" size={14} class={`${spinnerClass()} text-muted-foreground`} />}
          <Text class="text-xs text-muted-foreground">{t("timeline.detail.imageLoading")}</Text>
        </View>
      )}
    </View>
  );
}

export function ReadFileCard(props: { id: string; meta?: ToolReadMeta; title: string; outputText: string; language: string }) {
  const path = () => props.meta?.path || props.title || t("timeline.tool.read");
  const rangeLabel = () => {
    const offset = props.meta?.offset;
    const limit = props.meta?.limit;
    if (offset !== undefined && limit !== undefined) return `L${offset}–${offset + Math.max(0, limit - 1)}`;
    if (offset !== undefined) return `L${offset}+`;
    if (limit !== undefined) return `1–${limit}`;
    return "";
  };
  const lines = () => lineCount(props.outputText);

  return (
    <View testID={`tool-read-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="fileText" size={13} class="text-muted-foreground" />
        <ConversationFileText testID={`tool-read-${props.id}-file`} path={props.meta?.path} line={props.meta?.offset} label={path()} />
        {!!rangeLabel() && (
          <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">{rangeLabel()}</Text>
        )}
        {lines() > 0 && (
          <Text class="shrink-0 rounded-full bg-muted/70 px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {t("timeline.detail.linesCount", { count: lines() })}
          </Text>
        )}
        {!!props.outputText && <CopyButton value={props.outputText} class="-my-1 -mr-1" />}
      </View>
      {!!props.outputText && (
        <CodeBlockContent code={props.outputText} language={props.language} contentClass="px-2 py-1.5" maxHeightClass="max-h-72" />
      )}
    </View>
  );
}

export function DiffCards(props: { id: string; diffs: ToolDiff[] }) {
  return (
    <>
      {props.diffs.map((diff: ToolDiff, index: number) => (
        <DiffCodeBlock testID={`tool-diff-${props.id}-${index}`} diff={diff} />
      ))}
    </>
  );
}

export function ImageGallery(props: { id: string; images: ToolImage[]; fallbackPath?: string; projectId: string; projectPath: string }) {
  return (
    <View class="flex-row flex-wrap items-start gap-2">
      {props.images.map((image, index) => (
        <View testID={`tool-image-${props.id}-${index}`}>
          <ToolImageCard src={image.source || undefined} path={image.name || props.fallbackPath} projectId={props.projectId} projectPath={props.projectPath} />
        </View>
      ))}
    </View>
  );
}
