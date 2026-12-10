import { contextBridge, ipcRenderer, webUtils } from "electron";
import { UPDATE_IPC, type UpdateState } from "@/shared/updates";
import {
  type AgentCommandCatalogUpdate,
  type BackendOptionsUpdate,
  TERMINAL_IPC,
  type TerminalEvent,
  WORKBENCH_IPC,
  type WorkbenchApi,
  type WorkbenchSnapshot,
} from "@/shared/workbench";

const invoke = (method: string, ...args: unknown[]) =>
  ipcRenderer.invoke(WORKBENCH_IPC.invoke, method, ...args);

const api: WorkbenchApi = {
  performanceEnabled: process.env.OINT_PERF === "1",
  recordPerformance: (samples) => invoke("recordPerformance", samples),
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
  detectBackends: (backend) => invoke("detectBackends", backend),
  backendOptions: (backend, projectId, refresh) =>
    invoke("backendOptions", backend, projectId, refresh),
  subscribeBackendOptions: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, update: BackendOptionsUpdate) =>
      callback(update);
    ipcRenderer.on(WORKBENCH_IPC.options, listener);
    return () => ipcRenderer.removeListener(WORKBENCH_IPC.options, listener);
  },
  backendCommands: (backend, contextId, refresh) =>
    invoke("backendCommands", backend, contextId, refresh),
  subscribeBackendCommands: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, update: AgentCommandCatalogUpdate) =>
      callback(update);
    ipcRenderer.on(WORKBENCH_IPC.commands, listener);
    return () => ipcRenderer.removeListener(WORKBENCH_IPC.commands, listener);
  },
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
  archiveSession: (id) => invoke("archiveSession", id),
  restoreSession: (id) => invoke("restoreSession", id),
  deleteSession: (id) => invoke("deleteSession", id),
  teamDetail: (teamId) => invoke("teamDetail", teamId),
  teamAction: (input) => invoke("teamAction", input),
  send: (input) => invoke("send", input),
  sendQueuedMessage: (sessionId, messageId, action) =>
    invoke("sendQueuedMessage", sessionId, messageId, action),
  removeQueuedMessage: (sessionId, messageId) =>
    invoke("removeQueuedMessage", sessionId, messageId),
  stop: (sessionId) => invoke("stop", sessionId),
  backgroundTasks: (sessionId) => invoke("backgroundTasks", sessionId),
  respondApproval: (id, answer) => invoke("respondApproval", id, answer),
  pickAttachments: () => invoke("pickAttachments"),
  importAttachments: (paths) => invoke("importAttachments", paths),
  importAttachmentData: (name, data) => invoke("importAttachmentData", name, data),
  attachmentPreview: (path, thumbnail) => invoke("attachmentPreview", path, thumbnail),
  toolImagePreview: (sessionId, toolId) => invoke("toolImagePreview", sessionId, toolId),
  listProjectFiles: (projectId, directory) => invoke("listProjectFiles", projectId, directory),
  readProjectFile: (projectId, path) => invoke("readProjectFile", projectId, path),
  projectDiff: (projectId) => invoke("projectDiff", projectId),
  projectDiffPatch: (projectId, path, oldPath, status, staged) =>
    invoke("projectDiffPatch", projectId, path, oldPath, status, staged),
  gitStage: (projectId, paths) => invoke("gitStage", projectId, paths),
  gitUnstage: (projectId, paths) => invoke("gitUnstage", projectId, paths),
  gitCommit: (projectId, message, amend) => invoke("gitCommit", projectId, message, amend),
  gitBranches: (projectId) => invoke("gitBranches", projectId),
  gitCheckout: (projectId, name, kind) => invoke("gitCheckout", projectId, name, kind),
  gitCreateBranch: (projectId, name) => invoke("gitCreateBranch", projectId, name),
  gitPull: (projectId) => invoke("gitPull", projectId),
  gitPush: (projectId) => invoke("gitPush", projectId),
  gitFetch: (projectId) => invoke("gitFetch", projectId),
  filePath: (file) => webUtils.getPathForFile(file),
  openPath: (target) => invoke("openPath", target),
  workspaceOpeners: () => invoke("workspaceOpeners"),
  openWorkspace: (sessionId, opener) => invoke("openWorkspace", sessionId, opener),
  createTerminal: (input) => ipcRenderer.invoke(TERMINAL_IPC.create, input),
  writeTerminal: (id, data) => ipcRenderer.send(TERMINAL_IPC.write, id, data),
  resizeTerminal: (id, cols, rows) => ipcRenderer.send(TERMINAL_IPC.resize, id, cols, rows),
  closeTerminal: (id) => ipcRenderer.invoke(TERMINAL_IPC.close, id),
  readyTerminal: (id) => ipcRenderer.send(TERMINAL_IPC.ready, id),
  subscribeTerminal: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: TerminalEvent) => callback(event);
    ipcRenderer.on(TERMINAL_IPC.data, listener);
    ipcRenderer.on(TERMINAL_IPC.exit, listener);
    return () => {
      ipcRenderer.removeListener(TERMINAL_IPC.data, listener);
      ipcRenderer.removeListener(TERMINAL_IPC.exit, listener);
    };
  },
  window: (action) => invoke("window", action),
};

contextBridge.exposeInMainWorld("oint", api);
