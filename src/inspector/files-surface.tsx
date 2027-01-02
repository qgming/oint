import { cleanup, computed, Image, linkedSignal, Scroll, Text, View } from "nsh";
import { Button, Editor, TextView, Tree, type TreeEntry, type TreeItem, type TreeRef } from "nsh/base";
import { Icon } from "../design/icons";
import { ICON_BUTTON, IconButton, ROW } from "../design/controls";
import { openImageLightbox } from "../design/image-lightbox-state";
import { isImageFile, type InspectorPreview } from "./controller";
import { CopyButton } from "../conversation/timeline/code-block";
import { listDirectory, openLocalImage, type DirectoryPage, type FileEntryView, type Project } from "../workbench";
import { Hint } from "../design/hint";
import { currentLanguage, t as translate, type Language } from "../i18n";
import { motionReduced, spinnerClass } from "../design/motion";
import { InspectorEmptyState } from "./empty-state";

export interface InspectorFilesProps {
  project: () => Project | null | undefined;
  directory: () => DirectoryPage | null;
  preview: () => InspectorPreview | null;
  fileBusy: () => boolean;
  fileError?: () => string | null | undefined;
  onOpenDirectory: (projectId: string, relativePath: string) => void;
  onOpenFile: (projectId: string, relativePath: string, line?: number) => void;
  onOpenInExplorer?: (projectId: string) => void;
  onClearPreview: () => void;
}

const COPY = {
  zh: {
    noProject: "添加项目后可浏览文件。", parent: "返回上一级", refresh: "刷新文件", reading: "读取中…", retry: "重试",
    emptyDirectory: "此文件夹为空。", directoryTruncated: "此目录仅显示前 500 项。",
    raw: "原始内容", rendered: "预览", backToFiles: "返回文件树", filePreview: "文件预览", previewTruncated: "预览已截断",
    binary: "二进制文件不支持文本预览。", unknownFile: "此文件类型暂不支持预览。", emptyFile: "此文件为空。",
  },
  en: {
    noProject: "Add a project to browse its files.", parent: "Go to parent directory", refresh: "Refresh files", reading: "Loading…", retry: "Retry",
    emptyDirectory: "This folder is empty.", directoryTruncated: "Only the first 500 entries are shown.",
    raw: "Source", rendered: "Preview", backToFiles: "Back to file tree", filePreview: "File preview", previewTruncated: "Preview truncated",
    binary: "Binary files cannot be previewed as text.", unknownFile: "Preview is not available for this file type.", emptyFile: "This file is empty.",
  },
};

function isMarkdownFile(path: string) {
  return /[.](md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

function fileBasename(path: string) {
  return path.split("/").at(-1) ?? path;
}

// Directory entries have project-relative IDs. The leading slash reserves a separate
// namespace for non-interactive rows, which the native tree skips during navigation.
function notice(kind: string, parent: string, label: string): TreeItem {
  return { id: `/${kind}/${parent}`, label, disabled: true };
}

function createFileTree(p: InspectorFilesProps, truncated: () => string) {
  type Branch = DirectoryPage | Error | { loading: true; previous: DirectoryPage | null };
  const projectId = computed(() => p.project()?.id);
  // Virtual rows and previews can unmount without discarding the current directory.
  const root = computed(() => ({ projectId: projectId(), page: p.directory() }));
  const expanded = linkedSignal<string[]>(() => { root(); return []; });
  const selected = linkedSignal<string | null>(() => { root(); return null; });
  const branches = linkedSignal(() => { root(); return new Map<string, Branch>(); });
  const requests = new Map<string, number>();
  let requestId = 0;
  let disposed = false;
  cleanup(() => { disposed = true; });

  const tree = computed(() => {
    const entries = new Map<string, FileEntryView>();
    const children = branches();
    function items(page: DirectoryPage, parent = page.path): TreeItem[] {
      const rows: TreeItem[] = [];
      const prefix = parent ? parent + "/" : "";
      for (const entry of page.entries) {
        const { name, path, directory, link } = entry;
        if (!name || name === "." || name === ".." || /[\\/\0]|^[a-z]:/i.test(name)) continue;
        if (path !== prefix + name || entries.has(path)) continue;
        entries.set(path, entry);
        const row: TreeItem = { id: path, label: name, expandable: directory && !link, disabled: link };
        const branch = children.get(path);
        if (branch instanceof Error) row.children = [notice("error", path, branch.message)];
        else if (branch && "loading" in branch) {
          row.children = branch.previous ? items(branch.previous, path) : [];
          row.children.push(notice("loading", path, translate("inspector.files.reading")));
        } else if (branch) row.children = items(branch, path);
        rows.push(row);
      }
      if (page.truncated) rows.push(notice("truncated", parent, truncated()));
      if (!rows.length && page !== root().page) rows.push(notice("empty", parent, translate("inspector.files.emptyFolder")));
      return rows;
    }
    const page = p.directory();
    return { items: page ? items(page) : [], entries };
  });

  const load = async (id: string, refresh = false) => {
    const scope = root();
    const entry = tree().entries.get(id);
    const cached = branches().get(id);
    if (!scope.projectId || !entry?.directory || entry.link) return;
    if (!refresh && cached && !(cached instanceof Error) && !("loading" in cached)) return;
    const previous = cached && !(cached instanceof Error) ? ("loading" in cached ? cached.previous : cached) : null;
    const request = ++requestId;
    requests.set(id, request);
    branches.update((current) => new Map(current).set(id, { loading: true, previous }));
    let result: DirectoryPage | Error;
    try {
      result = await listDirectory(scope.projectId, entry.path);
    } catch (reason) {
      result = reason instanceof Error ? reason : new Error(String(reason));
    }
    if (disposed || scope !== root() || requests.get(id) !== request) return;
    requests.delete(id);
    branches.update((current) => new Map(current).set(id, result));
  };
  const expand = ({ id }: { id: string }) => { void load(id); };
  const collapse = (id: string) => {
    requests.delete(id);
    const pending = branches().get(id);
    if (pending && "loading" in pending) branches.update((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  };
  const refresh = () => {
    for (const id of expanded()) void load(id, true);
  };
  const open = ({ id }: { id: string }) => {
    const project = projectId();
    const entry = tree().entries.get(id);
    if (project && entry && !entry.directory && !entry.link && !p.preview()) p.onOpenFile(project, entry.path);
  };
  // The second click reports both events; let the single-click preview win over onAction.
  let doublePressAction = "";
  const press = ({ id, clicks }: { id: string; clicks: number }) => {
    doublePressAction = clicks === 2 ? id : "";
    selected.set(id);
    if (clicks < 2) open({ id });
  };
  const action = ({ id }: { id: string }) => {
    if (doublePressAction === id) { doublePressAction = ""; return; }
    selected.set(id);
    open({ id });
  };
  const openable = (id: string) => {
    const entry = tree().entries.get(id);
    return !!entry && !entry.directory && !entry.link && !p.preview();
  };
  const isVisible = (id: string | null): id is string => {
    const entry = id && tree().entries.get(id);
    if (!entry || entry.link) return false;
    const directory = root().page?.path;
    const opened = expanded();
    for (let slash = entry.path.lastIndexOf("/"); slash > 0; slash = entry.path.lastIndexOf("/", slash - 1)) {
      const parent = entry.path.slice(0, slash);
      if (parent === directory) break;
      if (!opened.includes(parent)) return false;
    }
    return true;
  };
  return { items: () => tree().items, expanded, selected, projectId, openable, isVisible, expand, collapse, press, action, refresh };
}

function renderFileRow({ id, label, folder, depth, disabled }: TreeEntry) {
  if (id.startsWith("/")) {
    return <View class="min-h-7 min-w-0 flex-row items-center gap-1.5" style={{ paddingLeft: 8 + depth * 14 }}>
      {id.startsWith("/loading/") && <Icon name="loader" size={12} class={"text-muted-foreground " + spinnerClass()} />}
      <Text class={"min-w-0 flex-1 text-[11px] " + (id.startsWith("/error/") ? "text-destructive" : "text-muted-foreground")}>{label}</Text>
    </View>;
  }
  return <View testID={`inspector-file-${id}`} class="h-7 min-w-0 w-full flex-row items-center gap-1.5 pr-2"
    style={{ paddingLeft: (folder ? 4 : 8) + depth * 14 }}
    tooltip={<Hint text={disabled ? `${id} (${translate("inspector.files.symbolicLink")})` : id} />}>
    {folder ? <>
      <Icon name="chevronRight" size={12} class={`text-muted-foreground ${motionReduced() ? "" : "transition-transform duration-150"} group-aria-expanded:rotate-90`} />
      <Icon name="folder" size={14} class="text-muted-foreground group-aria-expanded:hidden" />
      <Icon name="folderOpen" size={14} class="hidden text-muted-foreground group-aria-expanded:flex" />
    </> : <Icon name={disabled ? "link" : isImageFile(id) ? "image" : "file"} size={14} class="text-muted-foreground" />}
    <Text class="min-w-0 flex-1 line-clamp-1 text-xs">{label}</Text>
  </View>;
}

export function FilesSurface(props: { inspector: InspectorFilesProps; language?: () => Language }) {
  const p = props.inspector;
  const t = () => COPY[props.language?.() ?? currentLanguage()];
  const previewPath = computed(() => p.preview()?.path);
  const previewLine = computed(() => p.preview()?.line);
  const rendered = linkedSignal(() => {
    previewPath();
    previewLine();
    return false;
  });
  const tree = createFileTree(p, () => t().directoryTruncated);
  let treeRef: TreeRef | undefined;
  let returnToTree = false;
  let returnTreeProjectId = "";
  let returnTreeFileId = "";
  let treeFocusRequest = 0;
  const restoreTreeFocus = (ref: TreeRef) => {
    if (!returnToTree || returnTreeProjectId !== tree.projectId()) return;
    returnToTree = false;
    const fileId = returnTreeFileId;
    returnTreeFileId = "";
    const selected = tree.isVisible(fileId) ? fileId : tree.selected();
    if (!tree.isVisible(selected)) return;
    tree.selected.set(selected);
    const request = ++treeFocusRequest;
    queueMicrotask(() => {
      if (request !== treeFocusRequest || treeRef !== ref || !tree.isVisible(selected)) return;
      ref.revealItem(selected);
    });
  };
  const attachTree = (ref: TreeRef) => {
    treeRef = ref;
    restoreTreeFocus(ref);
  };
  const file = () => p.preview()?.file;
  const image = () => p.preview()?.image;
  const markdown = () => file()?.kind === "text" && isMarkdownFile(file()!.path);
  const directoryPath = () => p.directory()?.path ?? "";
  const openDirectory = (projectId: string, path: string) => p.onOpenDirectory(projectId, path);
  const refresh = () => {
    const project = p.project();
    if (!project) return;
    const preview = p.preview();
    if (preview) {
      tree.refresh();
      p.onOpenFile(project.id, preview.path, preview.line);
    } else openDirectory(project.id, directoryPath());
  };
  const goParent = () => {
    const project = p.project();
    if (!project) return;
    const path = directoryPath();
    openDirectory(project.id, path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  };
  const activeFilePath = () => p.preview()?.path ?? "";

  return <View testID="inspector-files" class="min-h-0 min-w-0 flex-1">
    {!!activeFilePath() && <View class="min-h-10 min-w-0 flex-row items-center gap-1 border-b border-border px-2">
      <Button
        testID="inspector-preview-back"
        class={ICON_BUTTON}
        accessibilityLabel={t().backToFiles}
        tooltip={<Hint text={t().backToFiles} />}
        disabled={p.fileBusy()}
        onPress={() => { returnToTree = true; returnTreeProjectId = tree.projectId() ?? ""; returnTreeFileId = p.preview()?.path ?? tree.selected() ?? ""; p.onClearPreview(); }}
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
      {file()?.kind === "text" && !!file()?.text && (
        <CopyButton value={file()!.text} label={translate("inspector.files.copyContent")} size="sm" />
      )}
      <Button testID="inspector-files-refresh" class={ICON_BUTTON} accessibilityLabel={t().refresh} tooltip={<Hint text={t().refresh} />} disabled={!p.project() || p.fileBusy()} onPress={refresh}>
        <Icon name="refresh" size={15} />
      </Button>
    </View>}
    {!activeFilePath() && p.project() && <View class="min-h-10 min-w-0 shrink-0 flex-row items-center gap-1 border-b border-border px-2">
      {!!directoryPath() && (
        <Button testID="inspector-files-parent" class={ICON_BUTTON} accessibilityLabel={t().parent} tooltip={<Hint text={t().parent} />} disabled={p.fileBusy()} onPress={goParent}>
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
          if (preview) p.onOpenFile(project.id, preview.path, preview.line);
          else openDirectory(project.id, directoryPath());
        }}>{t().retry}</Button>
      </View>}
      {p.fileBusy() && <View accessibilityLiveRegion="polite" class="shrink-0 flex-row items-center gap-2 px-3 py-2"><Icon name="loader" size={14} class={"text-muted-foreground " + spinnerClass()} /><Text class="text-xs text-muted-foreground">{t().reading}</Text></View>}
      {activeFilePath() ? (
        <View class="min-h-0 min-w-0 flex-1">
          {file()?.truncated && <Text testID="inspector-preview-truncated" class="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">{t().previewTruncated}</Text>}
          {image() ? (
            <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="grow items-center justify-center p-3">
              <Button
                testID="inspector-file-image"
                class="max-h-full max-w-full overflow-hidden rounded-lg border border-border bg-muted hover:border-muted-foreground"
                style={{ cursor: "zoom-in" }}
                accessibilityLabel={translate("inspector.files.viewOriginal", { path: activeFilePath() })}
                tooltip={<Hint text={translate("inspector.files.clickFullscreen")} />}
                onPress={() => {
                  const projectId = p.project()!.id;
                  const path = activeFilePath();
                  openImageLightbox({
                    src: image()!.source, label: fileBasename(path), filePath: path, lease: image(),
                    onOpenExternal: () => { void openLocalImage(projectId, path).catch(() => {}); },
                  });
                }}
              >
                <Image src={image()!.source} accessibilityLabel={activeFilePath()} class="max-h-96 max-w-full object-contain" />
              </Button>
            </Scroll>
          ) : !file() ? null : markdown() && rendered() ? (
            <Scroll testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1" contentClass="p-3">
              <TextView testID="markdown-preview" markdown={file()!.text || t().emptyFile} selectable links="open" class="text-[13px] leading-5" />
            </Scroll>
          ) : file()?.kind === "text" ? (
            <View testID="inspector-file-preview" accessibilityLabel={t().filePreview} class="min-h-0 min-w-0 flex-1">
              {file()!.text ? (
                <Editor
                  ref={(editor) => {
                    const line = previewLine();
                    if (line) {
                      const last = file()!.text.match(/\n/g)?.length ?? 0;
                      editor.revealLineAtTop(Math.min(line - 1, last));
                    }
                  }}
                  value={file()!.text}
                  language={file()!.path}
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
              <Text class="text-xs leading-5 text-muted-foreground">{file()?.kind === "binary" ? t().binary : t().unknownFile}</Text>
            </Scroll>
          )}
        </View>
      ) : (
        <Tree testID="inspector-file-list" class="min-h-0 min-w-0 flex-1" listClass="gap-0.5 p-2"
          ref={attachTree}
          onLayout={() => { if (treeRef) restoreTreeFocus(treeRef); }}
          accessibilityLabel={directoryPath() || p.project()?.name}
          itemClass="group rounded-md hover:bg-hover selected:bg-accent focus-visible:ring-1 focus-visible:ring-ring/60 disabled:opacity-50"
          items={tree.items()} renderItem={renderFileRow} reveal={!motionReduced()}
          selected={tree.selected()} onSelectedChange={({ selected }) => { if (!p.preview()) tree.selected.set(selected); }}
          expanded={tree.expanded()} onExpandedChange={({ expanded }) => {
            const next = new Set(expanded);
            for (const id of tree.expanded()) if (!next.has(id)) tree.collapse(id);
            tree.expanded.set(expanded);
          }} onExpand={tree.expand} onCollapse={({ id }) => tree.collapse(id)}
          onItemPress={(event) => {
            if (tree.openable(event.id)) {
              returnToTree = true;
              returnTreeProjectId = tree.projectId() ?? "";
              returnTreeFileId = event.id;
            }
            tree.press(event);
          }} onAction={(event) => {
            if (tree.openable(event.id)) {
              returnToTree = true;
              returnTreeProjectId = tree.projectId() ?? "";
              returnTreeFileId = event.id;
            }
            tree.action(event);
          }}
          empty={p.directory() && <View class="min-h-full items-center justify-center p-5">
            <View class="max-w-[260px] items-center gap-3">
              <Icon name="folderOpen" size={24} class="text-muted-foreground" />
              <Text class="text-center text-xs leading-5 text-muted-foreground">{t().emptyDirectory}</Text>
            </View>
          </View>}
        />
      )}
    </>}
  </View>;
}
