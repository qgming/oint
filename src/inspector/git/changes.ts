import type { ChangeFile, ChangeStats, GitMode } from "../../workbench";

export type ChangeRow = {
  file: ChangeFile;
  mode: GitMode;
  stats?: ChangeStats | null;
  code: string;
  group: string;
};

export function changeRows(files: ChangeFile[], grouped: boolean) {
  const rows: ChangeRow[] = [];
  const group = (label: string, mode: GitMode, entries: ChangeFile[]) => {
    entries.forEach((file, index) => {
      const code = mode === "staged" ? file.index : mode === "changes" ? file.worktree : file.index.trim() || file.worktree;
      rows.push({ file, mode, stats: file[mode], code: file.conflicted ? "!" : code === "?" ? "U" : code, group: index ? "" : label + "  " + entries.length });
    });
  };
  if (grouped) {
    group("合并冲突", "combined", files.filter((file) => file.conflicted));
    group("已暂存", "staged", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.index)));
    group("更改", "changes", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.worktree)));
    group("未跟踪", "changes", files.filter((file) => file.index === "?"));
  } else {
    group("更改的文件", "combined", files);
  }
  return rows;
}
