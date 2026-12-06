import { open, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import type { ProjectDirectory, ProjectFilePreview, WorkbenchSnapshot } from "@/shared/workbench";

const maxEntries = 2_000;
const maxTextBytes = 512 * 1024;
const maxImageBytes = 8 * 1024 * 1024;
const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function contained(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Resolve the working directory a project id (or session id) refers to. */
export async function projectRoot(snapshot: WorkbenchSnapshot, projectId: string) {
  const session = snapshot.sessions.find((item) => item.id === projectId);
  const project = snapshot.projects.find((item) => item.id === (session?.projectId ?? projectId));
  if (!project) throw new Error("项目不存在。 / Project not found.");
  return realpath(session?.cwd ?? project.path);
}

/** Validate a project-relative path before resolving it. */
export function validateProjectRelative(relative: string) {
  if (
    relative.length > 32_768 ||
    /[\0:]/.test(relative) ||
    path.isAbsolute(relative) ||
    path.win32.isAbsolute(relative) ||
    relative.split(/[\\/]/).includes("..")
  )
    throw new Error("只能查看当前项目内的文件。 / Files must be inside the current project.");
}

/** Resolve both the project and target so junctions cannot escape the selected project. */
async function projectPath(snapshot: WorkbenchSnapshot, projectId: string, relative: string) {
  validateProjectRelative(relative);
  const root = await projectRoot(snapshot, projectId);
  const target = await realpath(path.resolve(root, relative));
  if (!contained(root, target))
    throw new Error("链接指向项目外部。 / This link points outside the project.");
  return target;
}

export async function listProjectFiles(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  relative = "",
): Promise<ProjectDirectory> {
  const target = await projectPath(snapshot, projectId, relative);
  const entries: ProjectDirectory["entries"] = [];
  let truncated = false;
  for await (const entry of await opendir(target)) {
    if (entries.length === maxEntries) {
      truncated = true;
      break;
    }
    if (!entry.isDirectory() && !entry.isFile() && !entry.isSymbolicLink()) continue;
    entries.push({
      name: entry.name,
      path: [relative.replaceAll("\\", "/").replace(/\/$/, ""), entry.name]
        .filter(Boolean)
        .join("/"),
      kind: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : "file",
    });
  }
  entries.sort(
    (a, b) =>
      Number(b.kind === "directory") - Number(a.kind === "directory") ||
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );
  return { entries, truncated };
}

export async function readProjectFile(
  snapshot: WorkbenchSnapshot,
  projectId: string,
  relative: string,
): Promise<ProjectFilePreview> {
  const target = await projectPath(snapshot, projectId, relative);
  const handle = await open(target, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("请选择文件。 / Select a regular file.");
    const base = { path: relative, size: info.size };
    const imageType = imageTypes[path.extname(target).toLowerCase()];
    const limit = imageType ? maxImageBytes : maxTextBytes;
    if (info.size > limit) return { ...base, kind: "too-large" };
    // Bound the actual read too: a file can grow after stat().
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > limit) return { ...base, kind: "too-large" };
    const bytes = buffer.subarray(0, length);
    if (imageType)
      return {
        ...base,
        kind: "image",
        content: `data:${imageType};base64,${bytes.toString("base64")}`,
      };
    try {
      const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
      const utf16be = bytes[0] === 0xfe && bytes[1] === 0xff;
      const content = new TextDecoder(utf16 ? "utf-16le" : utf16be ? "utf-16be" : "utf-8", {
        fatal: true,
      }).decode(bytes);
      for (let index = 0; index < content.length; index++) {
        const code = content.charCodeAt(index);
        if (code < 9 || (code > 13 && code < 32)) return { ...base, kind: "binary" };
      }
      return { ...base, kind: "text", content };
    } catch {
      return { ...base, kind: "binary" };
    }
  } finally {
    await handle.close();
  }
}
