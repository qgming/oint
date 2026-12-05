import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { WorkbenchSnapshot, WorkspaceOpener, WorkspaceOpenerId } from "@/shared/workbench";
import { findExecutable } from "./discovery";

interface InstalledOpener extends WorkspaceOpener {
  executable?: string;
}

async function regularFile(target: string) {
  return stat(target).then(
    (info) => info.isFile(),
    () => false,
  );
}

async function editorExecutable(id: "vscode" | "winc") {
  const name = id === "vscode" ? "code" : "winc";
  const executable = id === "vscode" ? "Code.exe" : "winc.exe";
  const onPath = await findExecutable(name);
  if (onPath) {
    if (process.platform !== "win32" || /\.exe$/i.test(onPath)) return onPath;
    // Installed editor launchers live in bin/. Launch their GUI executable directly;
    // a workspace path must never be interpreted by cmd.exe or PowerShell.
    const native = path.resolve(path.dirname(onPath), "..", executable);
    if (await regularFile(native)) return native;
  }
  if (process.platform !== "win32") return;
  const local = process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local");
  const directory = id === "vscode" ? "Microsoft VS Code" : "Winc";
  const candidates = [
    path.join(local, "Programs", directory, executable),
    ...(id === "winc" ? [path.join(local, "winc", executable)] : []),
    ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
      .filter((root): root is string => Boolean(root))
      .map((root) => path.join(root, directory, executable)),
  ];
  for (const candidate of candidates) if (await regularFile(candidate)) return candidate;
}

export async function installedWorkspaceOpeners(): Promise<InstalledOpener[]> {
  const editors = await Promise.all(
    (["vscode", "winc"] as const).map(async (id) => {
      const executable = await editorExecutable(id);
      return executable ? { id, label: id === "vscode" ? "VS Code" : "Winc", executable } : null;
    }),
  );
  return [
    { id: "explorer", label: "File Explorer" },
    ...editors.filter((editor): editor is NonNullable<typeof editor> => editor !== null),
  ];
}

export async function workspaceDirectory(snapshot: WorkbenchSnapshot, sessionId: string) {
  const session = snapshot.sessions.find((item) => item.id === sessionId);
  const project = snapshot.projects.find((item) => item.id === session?.projectId);
  const directory = session?.cwd ?? project?.path;
  if (!session || !directory || !path.isAbsolute(directory) || directory.includes("\0"))
    throw new Error("找不到会话工作目录。 / Conversation workspace not found.");
  if (!(await stat(directory)).isDirectory())
    throw new Error("工作目录不是文件夹。 / The workspace is not a directory.");
  return directory;
}

export async function openWorkspace(
  snapshot: WorkbenchSnapshot,
  sessionId: string,
  opener: WorkspaceOpenerId,
  openPath: (directory: string) => Promise<string>,
): Promise<void> {
  if (!["explorer", "vscode", "winc"].includes(opener))
    throw new Error("不支持的打开方式。 / Unsupported application.");
  const directory = await workspaceDirectory(snapshot, sessionId);
  if (opener === "explorer") {
    const error = await openPath(directory);
    if (error) throw new Error(error);
    return;
  }
  const executable = await editorExecutable(opener);
  if (!executable)
    throw new Error("找不到编辑器，请检查安装。 / Editor not found. Check its installation.");
  const args = opener === "winc" ? ["--launcher", directory] : ["--reuse-window", directory];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: directory,
      env,
      windowsHide: true,
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
