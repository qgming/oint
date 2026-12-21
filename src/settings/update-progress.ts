import type { UpdateProgress } from "nsh/updater";
import { t } from "../i18n";

function formatBytes(bytes: number): string {
  return bytes >= 1_000_000 ? (bytes / 1_000_000).toFixed(1) + " MB" : Math.max(0, Math.round(bytes / 1_000)) + " KB";
}

export function downloadStatusText(progress: UpdateProgress | null): string {
  if (!progress) return t("settings.update.downloading") + "…";
  const received = formatBytes(progress.received);
  const total = progress.total ? t("settings.update.ofTotal", { total: formatBytes(progress.total) }) : "";
  return t("settings.update.downloadingWithBytes", { received, total });
}

export function downloadPercentage(progress: UpdateProgress | null): number {
  const total = progress?.total;
  return progress && total && total > 0 ? Math.max(0, Math.min(100, Math.round(progress.received / total * 100))) : 0;
}
