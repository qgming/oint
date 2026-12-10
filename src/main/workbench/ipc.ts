import path from "node:path";
import { app, type BrowserWindow, dialog, ipcMain, shell } from "electron";
import { unifiedPermissionOptions } from "@/shared/permissions";
import {
  type ApprovalAnswer,
  type Attachment,
  BACKEND_IDS,
  type BackendId,
  backendCatalogIdentity,
  backendCommandCatalogIdentity,
  type GitRefKind,
  type ProjectAppearance,
  type ProjectDiffStatus,
  type SendMode,
  type TeamInput,
  WORKBENCH_IPC,
  type WorkbenchSettings,
  type WorkspaceOpenerId,
} from "@/shared/workbench";
import type { UpdateService } from "../updates";
import type { BackendDiscovery } from "./backend-discovery";
import { readBackendCommands, seedBackendCommands } from "./commands";
import { backendDetectionKey } from "./discovery";
import type { WorkbenchHost } from "./host";
import { attachmentPreview, importAttachmentData, importAttachments } from "./io";
import { readNativeSessionTitles } from "./native-titles";
import { readBackendOptions } from "./options";
import { workbenchPerformance } from "./performance";
import { recordRendererPerformance } from "./performance-ipc";
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitCreateBranch,
  gitFetch,
  gitPull,
  gitPush,
  gitStage,
  gitUnstage,
  projectDiff,
  projectDiffPatch,
} from "./project-diff";
import { listProjectFiles, readProjectFile } from "./project-files";
import { importProjectIcon } from "./project-icon";
import { toolImagePreview } from "./tool-image";
import { installedWorkspaceOpeners, openWorkspace } from "./workspace-openers";

function text(value: unknown): string {
  if (typeof value !== "string" || value.length > 1_000_000) throw new Error("无效的文本参数。");
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("无效的请求参数。");
  return value as Record<string, unknown>;
}

function paths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 1_000) throw new Error("无效的路径列表。");
  return value.map(text);
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || typeof value === "boolean") return value;
  throw new Error("无效的布尔参数。");
}

export function registerWorkbenchIpc(
  host: WorkbenchHost,
  window: () => BrowserWindow | null,
  quit: () => Promise<void>,
  updates: UpdateService,
  discovery: Pick<BackendDiscovery, "detect">,
): void {
  let firstSnapshotMeasured = false;
  ipcMain.handle(WORKBENCH_IPC.invoke, async (event, method: unknown, ...args: unknown[]) => {
    const win = window();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      throw new Error("无效的应用窗口。");
    switch (method) {
      case "recordPerformance":
        return recordRendererPerformance(args[0]);
      case "updateState":
        return updates.snapshot();
      case "checkForUpdates":
        return updates.check();
      case "downloadUpdate":
        return updates.download();
      case "installUpdate":
        return updates.install();
      case "snapshot": {
        workbenchPerformance.count("ipc.snapshot.requests");
        const snapshot = workbenchPerformance.measureSync("ipc.snapshot.initial", () =>
          host.snapshot(),
        );
        if (workbenchPerformance.enabled && !firstSnapshotMeasured) {
          firstSnapshotMeasured = true;
          const started = performance.now();
          const bytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
          workbenchPerformance.record("ipc.snapshot.json_estimate", performance.now() - started, {
            bytes,
          });
        }
        return snapshot;
      }
      case "backgroundTasks":
        return host.backgroundTasks(text(args[0]));
      case "usageStats": {
        if (args[0] === undefined || args[0] === null) return host.usageStats();
        const input = object(args[0]);
        const source =
          input.source === "native" ? "native" : input.source === "app" ? "app" : undefined;
        const projectId =
          input.projectId === undefined || input.projectId === null
            ? undefined
            : text(input.projectId);
        return host.usageStats({
          ...(source ? { source } : {}),
          ...(projectId ? { projectId } : {}),
        });
      }
      case "detectBackends": {
        let backend: BackendId | undefined;
        if (args[0] !== undefined) {
          const value = text(args[0]);
          if (!BACKEND_IDS.includes(value as BackendId)) throw new Error("不支持的 Agent 后端。");
          backend = value as BackendId;
        }
        const detected = await discovery.detect(backend === undefined ? undefined : [backend], {
          force: true,
        });
        void host.refreshSessionTitles(readNativeSessionTitles).catch(() => undefined);
        return detected;
      }
      case "backendOptions": {
        const { info: backend, cwd } = host.catalogContext(
          text(args[0]) as BackendId,
          args[1] === undefined ? undefined : text(args[1]),
        );
        return unifiedPermissionOptions(
          await readBackendOptions(
            backend.id,
            backend.path,
            cwd,
            optionalBoolean(args[2]) === true,
            backend,
          ),
        );
      }
      case "backendCommands": {
        const {
          info: backend,
          cwd,
          session,
        } = host.catalogContext(
          text(args[0]) as BackendId,
          args[1] === undefined ? undefined : text(args[1]),
        );
        const refresh = optionalBoolean(args[2]) === true;
        const legacyIdentity =
          backend.launchMode === "magpie"
            ? JSON.stringify([backend.path, "magpie", backend.magpieExecutable ?? ""])
            : backend.path;
        if (
          session?.nativeCommands?.backend === backend.id &&
          (session.nativeCommands.identity === backendCatalogIdentity(backend) ||
            session.nativeCommands.identity === legacyIdentity)
        ) {
          seedBackendCommands(backend.id, backend, cwd, {
            commands: session.nativeCommands.commands,
          });
        }
        const catalog = await readBackendCommands(backend.id, backend, cwd, refresh);
        if (refresh)
          host.updateCommandCatalog({
            backend: backend.id,
            identity: backendCommandCatalogIdentity(backend, cwd),
            catalog,
          });
        return catalog;
      }
      case "saveSettings": {
        const previous = host.settings();
        await host.saveSettings(object(args[0]) as unknown as WorkbenchSettings);
        const current = host.settings();
        const changed = BACKEND_IDS.filter(
          (id) => backendDetectionKey(previous, id) !== backendDetectionKey(current, id),
        );
        if (changed.length)
          void discovery
            .detect(changed)
            .then(() => host.refreshSessionTitles(readNativeSessionTitles))
            .catch(() => undefined);
        return;
      }
      case "pickProject": {
        const selected = await dialog.showOpenDialog(win, {
          title: "选择项目文件夹",
          properties: ["openDirectory"],
        });
        const target = selected.filePaths[0];
        return selected.canceled || !target ? null : host.addProject(target);
      }
      case "pickProjectDirectory": {
        const selected = await dialog.showOpenDialog(win, {
          title: host.settings().language === "zh-CN" ? "选择项目目录" : "Choose project directory",
          properties: ["openDirectory"],
        });
        return selected.canceled ? null : (selected.filePaths[0] ?? null);
      }
      case "pickProjectIcon": {
        const chinese = host.settings().language === "zh-CN";
        const selected = await dialog.showOpenDialog(win, {
          title: chinese ? "选择项目图标" : "Choose project icon",
          properties: ["openFile"],
          filters: [{ name: chinese ? "图片" : "Images", extensions: ["png", "jpg", "jpeg"] }],
        });
        const target = selected.filePaths[0];
        return selected.canceled || !target ? null : importProjectIcon(target);
      }
      case "addProject":
        return host.addProject(
          text(args[0]),
          args[1] === undefined ? undefined : (object(args[1]) as unknown as ProjectAppearance),
        );
      case "updateProject":
        return host.updateProject(text(args[0]), object(args[1]) as unknown as ProjectAppearance);
      case "removeProject":
        return host.removeProject(text(args[0]));
      case "createSession": {
        const input = object(args[0]);
        return host.createSession({
          projectId: text(input.projectId),
          backend: text(input.backend) as BackendId,
          ...(typeof input.model === "string" ? { model: input.model } : {}),
          ...(typeof input.permissionMode === "string"
            ? { permissionMode: input.permissionMode }
            : {}),
          ...(typeof input.reasoningEffort === "string"
            ? { reasoningEffort: input.reasoningEffort }
            : {}),
          ...(typeof input.agent === "string" ? { agent: input.agent } : {}),
        });
      }
      case "renameSession":
        return host.renameSession(text(args[0]), text(args[1]));
      case "configureSession": {
        const input = object(args[1]);
        return host.configureSession(text(args[0]), {
          ...(input.backend === undefined ? {} : { backend: text(input.backend) as BackendId }),
          model: text(input.model),
          permissionMode: text(input.permissionMode),
          reasoningEffort: text(input.reasoningEffort),
          ...(typeof input.agent === "string" ? { agent: input.agent } : {}),
        });
      }
      case "archiveSession":
        return host.archiveSession(text(args[0]));
      case "restoreSession":
        return host.restoreSession(text(args[0]));
      case "deleteSession":
        return host.deleteSession(text(args[0]));
      case "sendQueuedMessage":
        return host.sendQueuedMessage(
          text(args[0]),
          text(args[1]),
          text(args[2]) as "now" | "next",
        );
      case "removeQueuedMessage":
        return host.removeQueuedMessage(text(args[0]), text(args[1]));
      case "send": {
        const input = object(args[0]);
        const attachments: Attachment[] = [];
        if (input.attachments !== undefined) {
          if (!Array.isArray(input.attachments) || input.attachments.length > 12)
            throw new Error("无效的附件列表。");
          const root = path.resolve(host.dataDir, "attachments");
          for (const value of input.attachments) {
            const attachment = object(value);
            const target = path.resolve(text(attachment.path));
            const relative = path.relative(root, target);
            if (relative.startsWith("..") || path.isAbsolute(relative))
              throw new Error("请先导入附件。");
            attachments.push({
              id: text(attachment.id),
              name: text(attachment.name),
              path: target,
              mimeType: text(attachment.mimeType),
              size: typeof attachment.size === "number" ? attachment.size : 0,
            });
          }
        }
        return host.send({
          sessionId: text(input.sessionId),
          text: text(input.text),
          attachments,
          mode: input.mode === undefined ? undefined : (text(input.mode) as SendMode),
          freshContext: input.freshContext === true,
          ...(input.command !== undefined
            ? {
                command: {
                  backend: text(object(input.command).backend) as BackendId,
                  invocation: text(object(input.command).invocation),
                  ...(object(input.command).path !== undefined
                    ? { path: text(object(input.command).path) }
                    : {}),
                },
              }
            : {}),
        });
      }
      case "stop":
        return host.stop(text(args[0]));
      case "teamDetail":
        return host.teamDetail(text(args[0]));
      case "teamAction":
        return host.teamAction(object(args[0]) as unknown as TeamInput);
      case "respondApproval": {
        const answer = object(args[1]);
        text(answer.choice);
        return host.respondApproval(text(args[0]), answer as unknown as ApprovalAnswer);
      }
      case "pickAttachments": {
        const selected = await dialog.showOpenDialog(win, {
          title: "添加文件或图片",
          properties: ["openFile", "multiSelections"],
        });
        return selected.canceled ? [] : importAttachments(host.dataDir, selected.filePaths);
      }
      case "importAttachments": {
        if (!Array.isArray(args[0])) throw new Error("无效的附件列表。");
        return importAttachments(host.dataDir, args[0].map(text));
      }
      case "importAttachmentData":
        return importAttachmentData(host.dataDir, text(args[0]), args[1] as Uint8Array);
      case "attachmentPreview":
        return attachmentPreview(host.dataDir, text(args[0]), optionalBoolean(args[1]));
      case "toolImagePreview":
        return toolImagePreview(host.snapshot(), host.dataDir, text(args[0]), text(args[1]));
      case "listProjectFiles":
        return listProjectFiles(
          host.snapshot(),
          text(args[0]),
          args[1] === undefined ? "" : text(args[1]),
        );
      case "readProjectFile":
        return readProjectFile(host.snapshot(), text(args[0]), text(args[1]));
      case "projectDiff":
        return projectDiff(host.snapshot(), text(args[0]));
      case "projectDiffPatch":
        return projectDiffPatch(
          host.snapshot(),
          text(args[0]),
          text(args[1]),
          args[2] === undefined ? undefined : text(args[2]),
          args[3] === undefined ? undefined : (text(args[3]) as ProjectDiffStatus),
          optionalBoolean(args[4]),
        );
      case "gitStage":
        return gitStage(host.snapshot(), text(args[0]), paths(args[1]));
      case "gitUnstage":
        return gitUnstage(host.snapshot(), text(args[0]), paths(args[1]));
      case "gitCommit":
        return gitCommit(host.snapshot(), text(args[0]), text(args[1]), args[2] === true);
      case "gitBranches":
        return gitBranches(host.snapshot(), text(args[0]));
      case "gitCheckout": {
        const kind = text(args[2]);
        if (kind !== "local" && kind !== "remote" && kind !== "tag")
          throw new Error("无效的分支类型。");
        return gitCheckout(host.snapshot(), text(args[0]), text(args[1]), kind as GitRefKind);
      }
      case "gitCreateBranch":
        return gitCreateBranch(host.snapshot(), text(args[0]), text(args[1]));
      case "gitPull":
        return gitPull(host.snapshot(), text(args[0]));
      case "gitPush":
        return gitPush(host.snapshot(), text(args[0]));
      case "gitFetch":
        return gitFetch(host.snapshot(), text(args[0]));
      case "openPath": {
        const target = text(args[0]);
        if (!path.isAbsolute(target)) throw new Error("只能打开本地绝对路径。");
        const result = await shell.openPath(target);
        if (result) throw new Error(result);
        return;
      }
      case "workspaceOpeners":
        return Promise.all(
          (await installedWorkspaceOpeners()).map(async ({ executable, ...opener }) => ({
            ...opener,
            ...(executable
              ? {
                  icon: await app.getFileIcon(executable, { size: "small" }).then(
                    (image) => image.toDataURL(),
                    () => undefined,
                  ),
                }
              : {}),
          })),
        );
      case "openWorkspace":
        return openWorkspace(
          host.snapshot(),
          text(args[0]),
          text(args[1]) as WorkspaceOpenerId,
          (directory) => shell.openPath(directory),
        );
      case "window": {
        switch (args[0]) {
          case "minimize":
            win.minimize();
            return;
          case "maximize":
            if (win.isMaximized()) win.unmaximize();
            else win.maximize();
            return;
          case "close":
            win.close();
            return;
          case "quit":
            return quit();
          default:
            throw new Error("不支持的窗口操作。");
        }
      }
      default:
        throw new Error("不支持的应用操作。");
    }
  });
}
