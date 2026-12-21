import type { ChangeFile, ChangeStats, GitMode } from "../../workbench";
import { t } from "../../i18n";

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
    group(t("inspector.changeGroup.conflicts"), "combined", files.filter((file) => file.conflicted));
    group(t("inspector.changeGroup.staged"), "staged", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.index)));
    group(t("inspector.changeGroup.changes"), "changes", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.worktree)));
    group(t("inspector.changeGroup.untracked"), "changes", files.filter((file) => file.index === "?"));
  } else {
    group(t("inspector.changeGroup.files"), "combined", files);
  }
  return rows;
}
