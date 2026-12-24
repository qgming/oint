import { cleanup, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Button, Collapsible, Editor, TextView } from "nsh/base";
import { Icon } from "../design/icons";
import { ICON_BUTTON, IconButton, ROW } from "../design/controls";
import { ImageLightbox } from "../design/image-lightbox";
import { chevronStyle, COLLAPSIBLE_SPRING } from "../design/motion";
import { CopyButton } from "../conversation/timeline/code-block";
import type { SurfaceProps } from "./inspector-panel";
import { listDirectory, openLocalImage, readImage, type FileEntryView } from "../workbench";
import { Hint } from "../design/hint";
import { t as translate } from "../i18n";
import { InspectorEmptyState } from "./empty-state";

function isImageFile(path: string) {
  return /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(path);
}

function isMarkdownFile(path: string) {
  return /[.](md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

function fileBasename(path: string) {
  return path.split("/").at(-1) ?? path;
}

interface TreeBranchProps {
  projectId: string;
  entry: FileEntryView;
  refreshTick: () => number;
  depth: number;
  onSelectFile(path: string): void;
}

function FileTreeNode(props: TreeBranchProps) {
  if (!props.entry.directory) {
    return (
      <Button
        testID={`inspector-file-${props.entry.path}`}
        class={`${ROW} min-h-7 w-full gap-1.5`}
        style={{ paddingLeft: 8 + props.depth * 14 }}
        tooltip={<Hint text={props.entry.link ? `${props.entry.path} (${translate("inspector.files.symbolicLink")})` : props.entry.path} />}
        disabled={props.entry.link}
        onPress={() => props.onSelectFile(props.entry.path)}
      >
        <Icon name={props.entry.link ? "link" : isImageFile(props.entry.path) ? "image" : "file"} size={14} class="shrink-0 text-muted-foreground" />
        <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{props.entry.name}</Text>
      </Button>
    );
  }

  const open = signal(false);
  const children = signal<FileEntryView[]>([]);
  const loading = signal(false);
  const error = signal("");
  let loadedTick = -1;
  let reqId = 0;

  const load = async () => {
    const id = ++reqId;
    loading.set(true);
    error.set("");
    try {
      const page = await listDirectory(props.projectId, props.entry.path);
      if (id === reqId) {
        children.set(page.entries);
        loadedTick = props.refreshTick();
      }
    } catch (reason) {
      if (id === reqId) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (id === reqId) loading.set(false);
    }
  };

  effect(() => {
    const tick = props.refreshTick();
    if (open() && tick !== loadedTick) {
      queueMicrotask(() => { void load(); });
    }
  });

  cleanup(() => { reqId += 1; });

  return (
    <Collapsible
      open={open()}
      reveal
      revealSpring={COLLAPSIBLE_SPRING}
      content={
        <View class="gap-0.5">
          {loading() && children().length === 0 && (
            <View class="flex-row items-center gap-1.5 py-1" style={{ paddingLeft: 24 + props.depth * 14 }}>
              <Icon name="loader" size={12} class="animate-spin text-muted-foreground" />
              <Text class="text-[11px] text-muted-foreground">{translate("inspector.files.reading")}</Text>
            </View>
          )}
          {!!error() && (
            <Text class="py-1 text-[11px] text-destructive" style={{ paddingLeft: 24 + props.depth * 14 }}>
              {error()}
            </Text>
          )}
          {!loading() && !error() && children().length === 0 && (
            <Text class="py-1 text-[11px] text-muted-foreground" style={{ paddingLeft: 24 + props.depth * 14 }}>
              {translate("inspector.files.emptyFolder")}
            </Text>
          )}
          <Each of={children()} key={(child) => child.path}>
            {(child) => (
              <FileTreeNode
                projectId={props.projectId}
                entry={child()}
                refreshTick={props.refreshTick}
                depth={props.depth + 1}
                onSelectFile={props.onSelectFile}
              />
            )}
          </Each>
        </View>
      }
    >
      <Button
        testID={`inspector-file-${props.entry.path}`}
        class={`${ROW} min-h-7 w-full gap-1.5`}
        style={{ paddingLeft: 4 + props.depth * 14 }}
        tooltip={<Hint text={props.entry.path} />}
        accessibilityState={{ expanded: open() }}
        onPress={() => open.set(!open())}
      >
        <View style={chevronStyle(open())} class="h-3.5 w-3.5 shrink-0 items-center justify-center">
          <Icon name="chevronRight" size={12} class="text-muted-foreground" />
        </View>
        <Icon name={open() ? "folderOpen" : "folder"} size={14} class="shrink-0 text-muted-foreground" />
        <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{props.entry.name}</Text>
      </Button>
    </Collapsible>
  );
}

export function FilesSurface(props: SurfaceProps) {
  const p = props.inspector;
  const t = props.text;
  const rendered = signal(false);
  const refreshTick = signal(0);
  const imagePath = signal("");
  const imageSource = signal("");
  const imageError = signal("");
  const imageBusy = signal(false);
  const lightboxOpen = signal(false);
  let imageRequest = 0;
  let imageLease: { source: string; release(): void } | undefined;
  const releaseImage = () => { imageLease?.release(); imageLease = undefined; };
  cleanup(() => { imageRequest += 1; releaseImage(); });
  let imageProject = p.project()?.id ?? "";
  effect(() => {
    const projectId = p.project()?.id ?? "";
    if (projectId === imageProject) return;
    imageProject = projectId;
    imageRequest += 1;
    queueMicrotask(() => {
      releaseImage();
      imagePath.set("");
      imageSource.set("");
      imageError.set("");
      imageBusy.set(false);
      lightboxOpen.set(false);
    });
  });

  const markdown = () => p.preview()?.kind === "text" && isMarkdownFile(p.preview()!.path);
  const directoryPath = () => p.directory()?.path ?? "";
  const openDirectory = (projectId: string, path: string) => p.onOpenDirectory(projectId, path);
  const readFile = (projectId: string, path: string) => p.onOpenFile(projectId, path);
  const refresh = () => {
    const project = p.project();
    if (!project) return;
    refreshTick.update((n) => n + 1);
    if (imagePath()) { void loadImage(project.id, imagePath()); return; }
    const preview = p.preview();
    if (preview) readFile(project.id, preview.path);
    else openDirectory(project.id, directoryPath());
  };
  const goParent = () => {
    const project = p.project();
    if (!project) return;
    const path = directoryPath();
    openDirectory(project.id, path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  };
  const clearImage = () => {
    imageRequest += 1;
    releaseImage();
    imagePath.set("");
    imageSource.set("");
    imageError.set("");
    imageBusy.set(false);
    lightboxOpen.set(false);
  };
  const loadImage = async (projectId: string, path: string) => {
    const request = ++imageRequest;
    releaseImage();
    imagePath.set(path);
    imageSource.set("");
    imageError.set("");
    imageBusy.set(true);
    try {
      const lease = await readImage(projectId, path);
      if (request === imageRequest) {
        imageLease = lease;
        imageSource.set(lease.source);
      } else lease.release();
    } catch (reason) {
      if (request === imageRequest) imageError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === imageRequest) imageBusy.set(false);
    }
  };
  const selectFilePath = (path: string) => {
    const project = p.project();
    if (!project) return;
    if (isImageFile(path)) {
      p.onClearPreview();
      void loadImage(project.id, path);
    } else {
      clearImage();
      readFile(project.id, path);
    }
  };

  const activeFilePath = () => imagePath() || p.preview()?.path || "";

  return <View testID="inspector-files" class="min-h-0 min-w-0 flex-1">
    {!!activeFilePath() && <View class="min-h-10 min-w-0 flex-row items-center gap-1 border-b border-border px-2">
      <Button
        testID="inspector-preview-back"
        class={ICON_BUTTON}
        accessibilityLabel={t().backToFiles}
        tooltip={<Hint text={t().backToFiles} />}
        disabled={p.fileBusy() || imageBusy()}
        onPress={() => { clearImage(); p.onClearPreview(); }}
      >
        <Icon name="arrowLeft" size={15} />
      </Button>
      <Text class="min-w-0 flex-1 line-clamp-1 text-xs font-medium text-foreground" tooltip={<Hint text={activeFilePath()} />}>
        {fileBasename(activeFilePath())}
      </Text>
      {markdown() && <>
        <IconButton testID="file-raw" label={t().raw} icon="codeXml" selected={!rendered()} onPress={() => rendered.set(false)} />
        <IconButton testID="file-rendered" label={t().rendered} icon="eye" selected={rendered()} onPress={() => rendered.set(true)} />
      </>}
      {p.preview()?.kind === "text" && !!p.preview()?.text && (
        <CopyButton value={p.preview()!.text} label={translate("inspector.files.copyContent")} size="sm" />
      )}
      <Button testID="inspector-files-refresh" class={ICON_BUTTON} accessibilityLabel={t().refresh} tooltip={<Hint text={t().refresh} />} disabled={!p.project() || p.fileBusy() || imageBusy()} onPress={refresh}>
        <Icon name="refresh" size={15} />
      </Button>
    </View>}
    {!activeFilePath() && p.project() && <View class="min-h-10 min-w-0 shrink-0 flex-row items-center gap-1 border-b border-border px-2">
      {!!directoryPath() && (
        <Button testID="inspector-files-parent" class={ICON_BUTTON} accessibilityLabel={t().parent} tooltip={<Hint text={t().parent} />} disabled={p.fileBusy() || imageBusy()} onPress={goParent}>
          <Icon name="chevronLeft" size={16} />
        </Button>
      )}
      <Button
        testID="inspector-files-open-explorer"
        class="min-h-7 min-w-0 flex-1 flex-row items-center gap-1.5 rounded-md px-1.5 text-left text-foreground hover:bg-accent focus-visible:bg-accent"
        accessibilityLabel={`${translate("inspector.files.openInExplorer")}: ${p.project()!.path}`}
        tooltip={<Hint text={`${translate("inspector.files.openInExplorer")} · ${p.project()!.path}`} />}
        onPress={() => {
          const project = p.project();
          if (project) p.onOpenInExplorer?.(project.id);
        }}
      >
        <Icon name="folderOpen" size={14} class="shrink-0 text-muted-foreground" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium">{directoryPath() || p.project()!.name}</Text>
        <Icon name="external" size={12} class="shrink-0 text-muted-foreground" />
      </Button>
    </View>}
    {!p.project() ? (
      <InspectorEmptyState icon="inspectorFiles" message={t().noProject} />
    ) : <>
      {!!p.fileError?.() && <View role="alert" accessibilityLiveRegion="polite" class="gap-2 px-3 py-2">
        <Text testID="inspector-file-error" class="text-xs text-destructive">{p.fileError?.()}</Text>
        <Button testID="inspector-file-retry" class={`${ROW} self-start`} disabled={p.fileBusy()} onPress={() => {
          const project = p.project();
          if (!project) return;
          const preview = p.preview();
          if (preview) readFile(project.id, preview.path);
          else openDirectory(project.id, directoryPath());
        }}>{t().retry}</Button>
      </View>}
      {p.fileBusy() && <View accessibilityLiveRegion="polite" class="shrink-0 flex-row items-center gap-2 px-3 py-2"><Icon name="loader" size={14} class="animate-spin text-muted-foreground" /><Text class="text-xs text-muted-foreground">{t().reading}</Text></View>}
      {activeFilePath() ? (
        <View class="min-h-0 min-w-0 flex-1">
          {p.preview()?.truncated && <Text testID="inspector-preview-truncated" class="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">{t().previewTruncated}</Text>}
          {imagePath() ? (
            <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="grow items-center justify-center p-3">
              {imageSource() ? (
                <>
                  <Button
                    testID="inspector-file-image"
                    class="max-h-full max-w-full overflow-hidden rounded-lg border border-border bg-muted hover:border-muted-foreground"
                    style={{ cursor: "zoom-in" }}
                    accessibilityLabel={translate("inspector.files.viewOriginal", { path: imagePath() })}
                    tooltip={<Hint text={translate("inspector.files.clickFullscreen")} />}
                    onPress={() => lightboxOpen.set(true)}
                  >
                    <Image src={imageSource()} accessibilityLabel={imagePath()} class="max-h-96 max-w-full object-contain" />
                  </Button>
                  <ImageLightbox
                    open={lightboxOpen()}
                    src={imageSource()}
                    label={fileBasename(imagePath())}
                    filePath={imagePath()}
                    onOpenExternal={p.project() ? () => { void openLocalImage(p.project()!.id, imagePath()).catch(() => {}); } : undefined}
                    onClose={() => lightboxOpen.set(false)}
                  />
                </>
              ) : (
                <Text class={imageError() ? "text-xs text-destructive" : "text-xs text-muted-foreground"} accessibilityLiveRegion="polite">
                  {imageError() || (imageBusy() ? t().reading : t().unknownFile)}
                </Text>
              )}
            </Scroll>
          ) : markdown() && rendered() ? (
            <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="p-3">
              <TextView testID="markdown-preview" markdown={p.preview()!.text || t().emptyFile} selectable links="open" class="text-[13px] leading-5" />
            </Scroll>
          ) : p.preview()?.kind === "text" ? (
            <View testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1">
              {p.preview()!.text ? (
                <Editor
                  value={p.preview()!.text}
                  language={p.preview()!.path}
                  readOnly
                  lineNumbers
                  softWrap={false}
                  activeLine={false}
                  fontSize={12}
                  lineHeight={19}
                  scrollBeyondLastLine={false}
                  class="min-h-0 min-w-0 flex-1"
                />
              ) : (
                <Text class="p-3 text-xs text-muted-foreground">{t().emptyFile}</Text>
              )}
            </View>
          ) : (
            <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="p-3">
              <Text class="text-xs leading-5 text-muted-foreground">{p.preview()?.kind === "binary" ? t().binary : t().unknownFile}</Text>
            </Scroll>
          )}
        </View>
      ) : (
        <Scroll testID="inspector-file-list" class="min-h-0 min-w-0 flex-1" contentClass="grow gap-0.5 p-2">
          <Each of={p.directory()?.entries ?? []} key={(entry) => entry.path}>
            {(entry) => (
              <FileTreeNode
                projectId={p.project()!.id}
                entry={entry()}
                refreshTick={refreshTick}
                depth={0}
                onSelectFile={selectFilePath}
              />
            )}
          </Each>
          {p.directory() && p.directory()!.entries.length === 0 && (
            <View class="min-h-full items-center justify-center p-5">
              <View class="max-w-[260px] items-center gap-3">
                <Icon name="folderOpen" size={24} class="text-muted-foreground" />
                <Text class="text-center text-xs leading-5 text-muted-foreground">{t().emptyDirectory}</Text>
              </View>
            </View>
          )}
          {p.directory()?.truncated && <Text class="px-2 py-2 text-xs text-muted-foreground">{t().directoryTruncated}</Text>}
        </Scroll>
      )}
    </>}
  </View>;
}
