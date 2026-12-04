import { randomUUID } from "node:crypto";
import { copyFile, mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Attachment, ChangeSummary } from "@/shared/workbench";
import { findExecutable, runLocalCommand } from "./discovery";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

export async function importAttachments(dataDir: string, paths: string[]): Promise<Attachment[]> {
  if (paths.length > 12) throw new Error("一次最多添加 12 个附件。");
  const directory = path.join(dataDir, "attachments");
  await mkdir(directory, { recursive: true });
  return Promise.all(
    paths.map(async (source) => {
      if (!path.isAbsolute(source)) throw new Error("附件必须使用本地绝对路径。");
      const canonical = await realpath(source);
      const metadata = await stat(canonical);
      if (!metadata.isFile()) throw new Error("请选择文件作为附件。");
      if (metadata.size > 20 * 1024 * 1024)
        throw new Error(`附件超过 20 MB：${path.basename(source)}`);
      const id = randomUUID();
      const name = path.basename(canonical);
      const destination = path.join(directory, `${id}${path.extname(name)}`);
      await copyFile(canonical, destination);
      return {
        id,
        name,
        path: destination,
        mimeType: MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream",
        size: metadata.size,
      };
    }),
  );
}

export async function projectChanges(cwd: string): Promise<ChangeSummary> {
  const git = await findExecutable("git");
  if (!git)
    return {
      source: "unavailable",
      description: "未找到 Git，无法读取工作目录改动。",
      diff: "",
      files: [],
    };
  try {
    const [status, unstaged, staged] = await Promise.allSettled([
      runLocalCommand(
        git,
        ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--", "."],
        { cwd, trim: false },
      ),
      runLocalCommand(git, ["--no-pager", "diff", "--no-ext-diff", "--no-color", "--", "."], {
        cwd,
        maxBuffer: 512 * 1024,
        truncate: true,
      }),
      runLocalCommand(
        git,
        ["--no-pager", "diff", "--cached", "--no-ext-diff", "--no-color", "--", "."],
        { cwd, maxBuffer: 512 * 1024, truncate: true },
      ),
    ]);
    if (status.status === "rejected") throw status.reason;
    const records = status.value.split("\0");
    const files: ChangeSummary["files"] = [];
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      if (!record || record.length < 3) continue;
      const code = record.slice(0, 2);
      files.push({ path: record.slice(3), status: code.trim() });
      if (/[RC]/.test(code)) index++;
    }
    return {
      source: "git",
      description: "当前工作目录的 Git 改动，可能包含其他工具或会话的修改。未跟踪文件仅列出名称。",
      diff: [unstaged, staged]
        .map((result) =>
          result.status === "fulfilled"
            ? result.value
            : `无法读取部分差异：${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        )
        .filter(Boolean)
        .join("\n\n"),
      files,
    };
  } catch (error) {
    return {
      source: "unavailable",
      description: error instanceof Error ? error.message : String(error),
      diff: "",
      files: [],
    };
  }
}
