import { homedir } from "node:os";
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
import { observeBackendCommands, readBackendCommands } from "./commands";
import { detectBackends } from "./discovery";
import type { WorkbenchHost } from "./host";
import { attachmentPreview, importAttachmentData, importAttachments } from "./io";
import { readNativeSessionTitles } from "./native-titles";
import { readBackendOptions } from "./options";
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
): void {
  ipcMain.handle(WORKBENCH_IPC.invoke, async (event, method: unknown, ...args: unknown[]) => {
    const win = window();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      throw new Error("无效的应用窗口。");
    switch (method) {
      case "updateState":
        return updates.snapshot();
      case "checkForUpdates":
        return updates.check();
      case "downloadUpdate":
        return updates.download();
      case "installUpdate":
        return updates.install();
      case "snapshot":
        return host.snapshot();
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
        const detected = await detectBackends(host.snapshot().settings);
        host.setBackends(detected);
        await host.refreshSessionTitles(readNativeSessionTitles);
        return detected;
      }
      case "backendOptions": {
        const snapshot = host.snapshot();
        const backend = snapshot.backends.find((item) => item.id === text(args[0]));
        if (
          !backend?.available ||
          !backend.path ||
          snapshot.settings.backends[backend.id].enabled === false
        )
          throw new Error("CLI 不可用，请先检查路径。 / CLI unavailable. Check its path first.");
        const session = snapshot.sessions.find((item) => item.id === args[1]);
        const project =
          args[1] === undefined
            ? undefined
            : snapshot.projects.find((item) => item.id === (session?.projectId ?? text(args[1])));
        if (args[1] !== undefined && !project) throw new Error("项目不存在。");
        return unifiedPermissionOptions(
          await readBackendOptions(
            backend.id,
            backend.path,
            session?.cwd ?? project?.path ?? homedir(),
            args[2] === true,
            backend,
          ),
        );
      }
      case "backendCommands": {
        const snapshot = host.snapshot();
        const backend = snapshot.backends.find((item) => item.id === text(args[0]));
        if (
          !backend?.available ||
          !backend.path ||
          snapshot.settings.backends[backend.id].enabled === false
        )
          throw new Error("CLI 不可用。 / CLI unavailable.");
        const contextId = args[1] === undefined ? undefined : text(args[1]);
        const session = snapshot.sessions.find((item) => item.id === contextId);
        const project = snapshot.projects.find(
          (item) => item.id === (session?.projectId ?? contextId),
        );
        if (contextId !== undefined && !project) throw new Error("项目或会话不存在。");
        const cwd = session?.cwd ?? project?.path ?? homedir();
        if (
          args[2] !== true &&
          session?.nativeCommands?.backend === backend.id &&
          session.nativeCommands.identity === backendCatalogIdentity(backend)
        ) {
          const catalog = { commands: session.nativeCommands.commands };
          await observeBackendCommands(backend.id, backend, cwd, catalog);
          return catalog;
        }
        const catalog = await readBackendCommands(backend.id, backend, cwd, args[2] === true);
        if (args[2] === true)
          host.updateCommandCatalog({
            backend: backend.id,
            identity: backendCommandCatalogIdentity(backend, cwd),
            catalog,
          });
        return catalog;
      }
      case "saveSettings": {
        const previous = host.snapshot().settings;
        await host.saveSettings(object(args[0]) as unknown as WorkbenchSettings);
        const current = host.snapshot().settings;
        if (
          BACKEND_IDS.some(
            (id) =>
              previous.backends[id].executable !== current.backends[id].executable ||
              previous.backends[id].enabled !== current.backends[id].enabled ||
              previous.backends[id].launchMode !== current.backends[id].launchMode ||
              previous.backends[id].magpieExecutable !== current.backends[id].magpieExecutable,
          )
        ) {
          host.setBackends(await detectBackends(current));
          await host.refreshSessionTitles(readNativeSessionTitles);
        }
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
          title:
            host.snapshot().settings.language === "zh-CN"
              ? "选择项目目录"
              : "Choose project directory",
          properties: ["openDirectory"],
        });
        return selected.canceled ? null : (selected.filePaths[0] ?? null);
      }
      case "pickProjectIcon": {
        const chinese = host.snapshot().settings.language === "zh-CN";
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
