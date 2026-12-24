import type { ChangeFile, ChangeStats, GitMode } from "../../workbench";
import { t } from "../../i18n";

export type ChangeGroupKind = "conflicts" | "staged" | "changes" | "untracked" | "files";

export type ChangeRow = {
  file: ChangeFile;
  mode: GitMode;
  stats?: ChangeStats | null;
  code: string;
  group: string;
  groupKind?: ChangeGroupKind;
};

export function changeRows(files: ChangeFile[], grouped: boolean) {
  const rows: ChangeRow[] = [];
  const group = (kind: ChangeGroupKind, label: string, mode: GitMode, entries: ChangeFile[]) => {
    entries.forEach((file, index) => {
      const code = mode === "staged" ? file.index : mode === "changes" ? file.worktree : file.index.trim() || file.worktree;
      rows.push({
        file,
        mode,
        stats: file[mode],
        code: file.conflicted ? "!" : code === "?" ? "U" : code,
        group: index ? "" : label + "  " + entries.length,
        groupKind: index ? undefined : kind,
      });
    });
  };
  if (grouped) {
    group("conflicts", t("inspector.changeGroup.conflicts"), "combined", files.filter((file) => file.conflicted));
    group("staged", t("inspector.changeGroup.staged"), "staged", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.index)));
    group("changes", t("inspector.changeGroup.changes"), "changes", files.filter((file) => !file.conflicted && ![" ", "?"].includes(file.worktree)));
    group("untracked", t("inspector.changeGroup.untracked"), "changes", files.filter((file) => file.index === "?"));
  } else {
    group("files", t("inspector.changeGroup.files"), "combined", files);
  }
  return rows;
}
