import { batch, cleanup, signal, windowSize } from "nsh";
import { DESKTOP_WIDTH } from "../design/layout";
import type { ImageUrlLease } from "../design/image-urls";
import { listDirectory, readFile, readImage, type DirectoryPage, type FilePreview } from "../workbench";
import type { InspectorPanelId, InspectorView } from "./inspector-panel";

export interface InspectorPreview {
  path: string;
  line?: number;
  file?: FilePreview;
  image?: ImageUrlLease;
}

export function isImageFile(path: string) {
  return /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(path);
}

export function createInspector(
  persist: (key: string, value: string) => void,
  onWillToggleOpen?: (open: boolean) => void,
  options?: { initialOpen: boolean },
) {
  const inspectorOpen = signal(options?.initialOpen ?? windowSize().width >= DESKTOP_WIDTH);
  const inspectorProject = signal("");
  // Reselecting Files while a terminal covers it must also activate the panel.
  const panel = signal<InspectorPanelId>("menu", { equals: false });
  const surfaces = signal<InspectorView[]>([]);
  const selectedAgentId = signal("");
  const agentSelectionVersion = signal(0);
  const directory = signal<DirectoryPage | null>(null);
  const preview = signal<InspectorPreview | null>(null);
  const fileBusy = signal(false);
  const fileError = signal("");
  let fileRequest = 0;
  let disposed = false;
  cleanup(() => { disposed = true; preview()?.image?.release(); });

  const resetPreview = () => {
    fileRequest += 1;
    preview()?.image?.release();
    preview.set(null);
    fileBusy.set(false);
    fileError.set("");
  };

  const selectFileProject = (id: string) => {
    if (inspectorProject() === id) return;
    resetPreview();
    inspectorProject.set(id);
    directory.set(null);
    if (id && inspectorOpen() && panel() === "files") void openFiles(id);
  };

  const openFiles = async (projectId: string, path = "") => {
    resetPreview();
    inspectorProject.set(projectId);
    const request = fileRequest;
    fileBusy.set(true);
    directory.set(null);
    try {
      const result = await listDirectory(projectId, path);
      if (!disposed && request === fileRequest && projectId === inspectorProject()) directory.set(result);
    } catch (reason) {
      if (!disposed && request === fileRequest) fileError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed && request === fileRequest) fileBusy.set(false);
    }
  };
  const selectFile = async (projectId: string, path: string, line?: number) => {
    batch(() => {
      resetPreview();
      if (projectId !== inspectorProject()) directory.set(null);
      inspectorProject.set(projectId);
      preview.set({ path, line });
      fileBusy.set(true);
    });
    const request = fileRequest;
    try {
      const result: InspectorPreview = isImageFile(path)
        ? { path, image: await readImage(projectId, path) }
        : { path, line, file: await readFile(projectId, path) };
      if (disposed || request !== fileRequest || projectId !== inspectorProject()) result.image?.release();
      else preview.set(result);
    } catch (reason) {
      if (!disposed && request === fileRequest) fileError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed && request === fileRequest) fileBusy.set(false);
    }
  };

  const loadIfNeeded = () => {
    if (inspectorOpen() && panel() === "files" && inspectorProject() && !directory() && !preview() && !fileBusy()) {
      void openFiles(inspectorProject());
    }
  };
  const setInspectorOpen = (value: boolean) => {
    if (inspectorOpen() === value) { loadIfNeeded(); return; }
    onWillToggleOpen?.(value);
    inspectorOpen.set(value);
    persist("inspectorOpen", String(value));
    loadIfNeeded();
  };
  const restoreInspectorOpen = (value: boolean) => {
    if (inspectorOpen() === value) { loadIfNeeded(); return; }
    onWillToggleOpen?.(value);
    inspectorOpen.set(value);
    loadIfNeeded();
  };
  const selectPanel = (value: InspectorPanelId) => {
    panel.set(value);
    loadIfNeeded();
  };
  const showSurface = (surface: InspectorView) => {
    if (!surfaces().includes(surface)) surfaces.update((items) => [...items, surface]);
    panel.set(surface);
    setInspectorOpen(true);
  };
  const inspectAgent = (id = "") => {
    selectedAgentId.set(id);
    agentSelectionVersion.update((value) => value + 1);
    showSurface("agents");
  };
  const openProjectFiles = (projectId: string) => {
    selectFileProject(projectId);
    showSurface("files");
  };
  const openProjectFile = (projectId: string, path: string, line?: number) => {
    void selectFile(projectId, path, line);
    showSurface("files");
  };
  const clearPreview = () => {
    resetPreview();
    loadIfNeeded();
  };
  return {
    inspectorProject, selectFileProject, inspectorOpen, setInspectorOpen, restoreInspectorOpen, panel, selectPanel, surfaces, showSurface,
    directory, preview, fileBusy, fileError, openFiles, selectFile, openProjectFiles, openProjectFile, clearPreview,
    selectedAgentId, agentSelectionVersion, inspectAgent,
  };
}
