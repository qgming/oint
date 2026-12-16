import { cleanup, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Button, Menu, TextView } from "nsh/base";
import { Icon } from "../design/icons";
import { ICON_BUTTON, IconButton, MENU as MENU_POPUP, ROW } from "../design/controls";
import { ActionMenuItem } from "../design/action-menu";
import type { SurfaceProps } from "./inspector-panel";
import { readImage } from "../workbench";

function isImageFile(path: string) {
  return /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(path);
}

export function FilesSurface(props: SurfaceProps) {
  const p = props.inspector;
  const t = props.text;
  const rendered = signal(false);
  const imagePath = signal("");
  const imageSource = signal("");
  const imageError = signal("");
  const imageBusy = signal(false);
  let imageRequest = 0;
  cleanup(() => { imageRequest += 1; });
  let imageProject = p.project()?.id ?? "";
  effect(() => {
    const projectId = p.project()?.id ?? "";
    if (projectId === imageProject) return;
    imageProject = projectId;
    imageRequest += 1;
    imagePath.set("");
    imageSource.set("");
    imageError.set("");
    imageBusy.set(false);
  });
  const markdown = () => p.preview()?.kind === "text" && /[.](md|markdown|mdown|mkd|mkdn)$/i.test(p.preview()!.path);
  const directoryPath = () => p.directory()?.path ?? "";
  const openDirectory = (projectId: string, path: string) => p.onOpenDirectory(projectId, path);
  const readFile = (projectId: string, path: string) => p.onOpenFile(projectId, path);
  const refresh = () => {
    const project = p.project();
    if (!project) return;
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
    imagePath.set("");
    imageSource.set("");
    imageError.set("");
    imageBusy.set(false);
  };
  const loadImage = async (projectId: string, path: string) => {
    const request = ++imageRequest;
    imagePath.set(path);
    imageSource.set("");
    imageError.set("");
    imageBusy.set(true);
    try {
      const source = await readImage(projectId, path);
      if (request === imageRequest) imageSource.set(source);
    } catch (reason) {
      if (request === imageRequest) imageError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === imageRequest) imageBusy.set(false);
    }
  };

  return <View testID="inspector-files" class="min-h-0 min-w-0 flex-1">
    <View class="min-h-10 min-w-0 flex-row items-center gap-1 border-b border-border px-2">
      {p.preview() || imagePath() ? <Button testID="inspector-preview-back" class={ICON_BUTTON} accessibilityLabel={t().backToFiles} disabled={p.fileBusy() || imageBusy()} onPress={() => { clearImage(); p.onClearPreview(); }}><Icon name="chevronLeft" size={16} /></Button>
        : <Button testID="inspector-files-parent" class={ICON_BUTTON} accessibilityLabel={t().parent} disabled={!p.project() || !directoryPath() || p.fileBusy() || imageBusy()} onPress={goParent}><Icon name="chevronLeft" size={16} /></Button>}
      {(p.projects?.().length ?? 0) > 1 || !p.project() && (p.projects?.().length ?? 0) > 0 ? <Menu presentation="popover" popupClass={MENU_POPUP} class="min-w-0 flex-1" trigger={<Button testID="inspector-file-project" class="min-h-8 min-w-0 flex-row items-center gap-1 rounded-md px-2 text-left hover:bg-accent focus-visible:bg-accent" accessibilityLabel={t().selectProject}><Text class="min-w-0 flex-1 line-clamp-1 text-xs text-muted-foreground">{p.project()?.name ?? t().selectProject}</Text><Icon name="chevronDown" size={14} /></Button>}>
        <Each of={p.projects?.() ?? []} key={(project) => project.id}>
          {(project) => <ActionMenuItem testID={`inspector-project-${project().id}`} presentation={{ label: project().name, icon: "folder", trailing: project().id === p.project()?.id ? <Icon name="check" size={14} /> : undefined }} onSelect={() => openDirectory(project().id, "")} />}
        </Each>
      </Menu> : <Text class="min-w-0 flex-1 line-clamp-1 text-xs text-muted-foreground">{p.project()?.name ?? t().files}</Text>}
      {markdown() && <>
        <IconButton testID="file-raw" label={t().raw} icon="code" selected={!rendered()} onPress={() => rendered.set(false)} />
        <IconButton testID="file-rendered" label={t().rendered} icon="details" selected={rendered()} onPress={() => rendered.set(true)} />
      </>}
      <Button testID="inspector-files-refresh" class={ICON_BUTTON} accessibilityLabel={t().refresh} disabled={!p.project() || p.fileBusy() || imageBusy()} onPress={refresh}><Icon name="refresh" size={15} /></Button>
    </View>
    {!!directoryPath() && !p.preview() && !imagePath() && <Text class="shrink-0 px-3 py-1 text-xs text-muted-foreground line-clamp-1">{directoryPath()}</Text>}
    {!p.project() ? <Scroll class="min-h-0 flex-1" contentClass="grow items-center justify-center p-4"><Text class="text-xs leading-5 text-muted-foreground">{t().noProject}</Text></Scroll> : <>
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
      {p.preview() || imagePath() ? <View class="min-h-0 min-w-0 flex-1">
        <View class="min-h-9 min-w-0 flex-row items-center gap-2 border-b border-border px-2">
          <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{imagePath() || p.preview()!.path}</Text>
        </View>
        {p.preview()?.truncated && <Text testID="inspector-preview-truncated" class="px-3 py-2 text-xs text-muted-foreground">{t().previewTruncated}</Text>}
        {imagePath() ? <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="grow items-center justify-center p-3">
          {imageSource() ? <View testID="inspector-file-image" class="max-h-full max-w-full overflow-hidden rounded-lg border border-border bg-muted"><Image src={imageSource()} accessibilityLabel={imagePath()} class="max-h-96 max-w-full object-contain" /></View>
            : <Text class={imageError() ? "text-xs text-destructive" : "text-xs text-muted-foreground"} accessibilityLiveRegion="polite">{imageError() || (imageBusy() ? t().reading : t().unknownFile)}</Text>}
        </Scroll> : <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="p-3">
          {markdown() && rendered() ? <TextView testID="markdown-preview" markdown={p.preview()!.text || t().emptyFile} selectable class="text-[13px] leading-5" />
            : p.preview()!.kind === "text" ? <View selectable class="min-w-0"><Text class="font-mono text-xs leading-5">{p.preview()!.text || t().emptyFile}</Text></View>
            : <Text class="text-xs leading-5 text-muted-foreground">{p.preview()!.kind === "binary" ? t().binary : t().unknownFile}</Text>}
        </Scroll>}
      </View> : <Scroll testID="inspector-file-list" class="min-h-0 min-w-0 flex-1" contentClass="gap-0.5 p-2">
        <Each of={p.directory()?.entries ?? []} key={(entry) => entry.path}>
          {(entry) => <Button testID={`inspector-file-${entry().path}`} class={`${ROW} w-full min-w-0`} accessibilityLabel={entry().link ? `${entry().name} — ${t().link}` : entry().name} disabled={p.fileBusy() || imageBusy() || entry().link} onPress={() => {
            const project = p.project();
            // Symlinks are deliberately not followed, even if a test invokes a
            // disabled row's callback directly. The bridge also enforces roots.
            if (!project || entry().link || p.fileBusy() || imageBusy()) return;
            if (entry().directory) openDirectory(project.id, entry().path);
            else if (isImageFile(entry().path)) { p.onClearPreview(); void loadImage(project.id, entry().path); }
            else { clearImage(); rendered.set(false); readFile(project.id, entry().path); }
          }}>
            <Icon name={entry().link ? "external" : entry().directory ? "folder" : "file"} size={15} />
            <Text class="min-w-0 flex-1 line-clamp-1 text-[13px]">{entry().name}</Text>
            {entry().directory && <Icon name="chevronRight" size={13} class="text-muted-foreground" />}
          </Button>}
        </Each>
        {p.directory() && !p.directory()!.entries.length && !p.fileBusy() && !p.fileError?.() && <Text class="px-2 py-2 text-xs text-muted-foreground">{t().emptyDirectory}</Text>}
        {p.directory()?.truncated && <Text testID="inspector-directory-truncated" class="px-2 py-2 text-xs text-muted-foreground">{t().directoryTruncated}</Text>}
        {!p.directory() && !p.fileBusy() && !p.fileError?.() && <Button testID="inspector-open-project-files" class="min-h-9 self-start rounded-md border border-border px-3 text-sm hover:bg-accent focus-visible:bg-accent" onPress={() => { const project = p.project(); if (project) openDirectory(project.id, ""); }}>{t().openFiles}</Button>}
      </Scroll>}
    </>}
  </View>;
}
