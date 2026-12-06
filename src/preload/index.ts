import { contextBridge, ipcRenderer, webUtils } from "electron";
import { UPDATE_IPC, type UpdateState } from "@/shared/updates";
import { WORKBENCH_IPC, type WorkbenchApi, type WorkbenchSnapshot } from "@/shared/workbench";

const invoke = (method: string, ...args: unknown[]) =>
  ipcRenderer.invoke(WORKBENCH_IPC.invoke, method, ...args);

const api: WorkbenchApi = {
  updateState: () => invoke("updateState"),
  checkForUpdates: () => invoke("checkForUpdates"),
  downloadUpdate: () => invoke("downloadUpdate"),
  installUpdate: () => invoke("installUpdate"),
  subscribeUpdates: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on(UPDATE_IPC.state, listener);
    return () => ipcRenderer.removeListener(UPDATE_IPC.state, listener);
  },
  snapshot: () => invoke("snapshot"),
  usageStats: (input) => invoke("usageStats", input),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: WorkbenchSnapshot) =>
      callback(snapshot);
    ipcRenderer.on(WORKBENCH_IPC.snapshot, listener);
    return () => ipcRenderer.removeListener(WORKBENCH_IPC.snapshot, listener);
  },
  detectBackends: () => invoke("detectBackends"),
  backendOptions: (backend, projectId, refresh) =>
    invoke("backendOptions", backend, projectId, refresh),
  saveSettings: (settings) => invoke("saveSettings", settings),
  pickProject: () => invoke("pickProject"),
  pickProjectDirectory: () => invoke("pickProjectDirectory"),
  pickProjectIcon: () => invoke("pickProjectIcon"),
  addProject: (target, appearance) => invoke("addProject", target, appearance),
  updateProject: (id, appearance) => invoke("updateProject", id, appearance),
  removeProject: (id) => invoke("removeProject", id),
  createSession: (input) => invoke("createSession", input),
  renameSession: (id, title) => invoke("renameSession", id, title),
  configureSession: (id, configuration) => invoke("configureSession", id, configuration),
  deleteSession: (id) => invoke("deleteSession", id),
  send: (input) => invoke("send", input),
  sendQueuedMessage: (sessionId, messageId, action) =>
    invoke("sendQueuedMessage", sessionId, messageId, action),
  stop: (sessionId) => invoke("stop", sessionId),
  respondApproval: (id, answer) => invoke("respondApproval", id, answer),
  pickAttachments: () => invoke("pickAttachments"),
  importAttachments: (paths) => invoke("importAttachments", paths),
  importAttachmentData: (name, data) => invoke("importAttachmentData", name, data),
  attachmentPreview: (path) => invoke("attachmentPreview", path),
  toolImagePreview: (sessionId, toolId) => invoke("toolImagePreview", sessionId, toolId),
  listProjectFiles: (projectId, directory) => invoke("listProjectFiles", projectId, directory),
  readProjectFile: (projectId, path) => invoke("readProjectFile", projectId, path),
  projectDiff: (projectId) => invoke("projectDiff", projectId),
  projectDiffPatch: (projectId, path, oldPath, status) =>
    invoke("projectDiffPatch", projectId, path, oldPath, status),
  filePath: (file) => webUtils.getPathForFile(file),
  openPath: (target) => invoke("openPath", target),
  workspaceOpeners: () => invoke("workspaceOpeners"),
  openWorkspace: (sessionId, opener) => invoke("openWorkspace", sessionId, opener),
  window: (action) => invoke("window", action),
};

contextBridge.exposeInMainWorld("oint", api);
