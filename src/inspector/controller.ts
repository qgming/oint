import { cleanup, signal, windowSize } from "nsh";
import { DESKTOP_WIDTH } from "../design/layout";
import { listDirectory, readFile, type DirectoryPage, type FilePreview } from "../workbench";
import type { InspectorPanelId, InspectorView } from "./inspector-panel";

export function createInspector(persist: (key: string, value: string) => void, onWillToggleOpen?: (open: boolean) => void) {
  const inspectorOpen = signal(windowSize().width >= DESKTOP_WIDTH);
  const inspectorProject = signal("");
  const panel = signal<InspectorPanelId>("menu");
  const surfaces = signal<InspectorView[]>([]);
  const selectedAgentId = signal("");
  const agentSelectionVersion = signal(0);
  const directory = signal<DirectoryPage | null>(null);
  const preview = signal<FilePreview | null>(null);
  const fileBusy = signal(false);
  const fileError = signal("");
  let fileRequest = 0;
  let disposed = false;
  cleanup(() => { disposed = true; });

  const selectFileProject = (id: string) => {
    if (inspectorProject() === id) return;
    fileRequest += 1;
    fileBusy.set(false);
    fileError.set("");
    inspectorProject.set(id);
    directory.set(null);
    preview.set(null);
    if (id && inspectorOpen() && panel() === "files") void openFiles(id);
  };

  const openFiles = async (projectId: string, path = "") => {
    inspectorProject.set(projectId);
    const request = ++fileRequest;
    fileBusy.set(true);
    fileError.set("");
    directory.set(null);
    preview.set(null);
    try {
      const result = await listDirectory(projectId, path);
      if (!disposed && request === fileRequest && projectId === inspectorProject()) directory.set(result);
    } catch (reason) {
      if (!disposed && request === fileRequest) fileError.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed && request === fileRequest) fileBusy.set(false);
    }
  };
  const selectFile = async (projectId: string, path: string) => {
    const request = ++fileRequest;
    fileBusy.set(true);
    fileError.set("");
    try {
      const result = await readFile(projectId, path);
      if (!disposed && request === fileRequest && projectId === inspectorProject()) preview.set(result);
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
  return {
    inspectorProject, selectFileProject, inspectorOpen, setInspectorOpen, panel, selectPanel, surfaces, showSurface,
    directory, preview, fileBusy, fileError, openFiles, selectFile, openProjectFiles,
    selectedAgentId, agentSelectionVersion, inspectAgent,
  };
}
