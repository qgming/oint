import type { UpdateProgress } from "nsh/updater";
import { t } from "../i18n";

function formatBytes(bytes: number): string {
  return bytes >= 1_000_000 ? (bytes / 1_000_000).toFixed(1) + " MB" : Math.max(0, Math.round(bytes / 1_000)) + " KB";
}

function knownTotal(progress: UpdateProgress | null): number | undefined {
  const total = progress?.total;
  return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : undefined;
}

export function downloadStatusText(progress: UpdateProgress | null): string {
  if (!progress) return t("settings.update.downloading") + "…";
  const received = formatBytes(progress.received);
  const bytes = knownTotal(progress);
  const total = bytes === undefined ? "" : t("settings.update.ofTotal", { total: formatBytes(bytes) });
  return t("settings.update.downloadingWithBytes", { received, total });
}

export function downloadPercentage(progress: UpdateProgress | null): number | undefined {
  const total = knownTotal(progress);
  return progress && total !== undefined && Number.isFinite(progress.received)
    ? Math.max(0, Math.min(100, Math.round(progress.received / total * 100))) : undefined;
}
