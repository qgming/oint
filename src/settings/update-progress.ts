import type { UpdateProgress } from "nsh/updater";

function formatBytes(bytes: number): string {
  return bytes >= 1_000_000 ? (bytes / 1_000_000).toFixed(1) + " MB" : Math.max(0, Math.round(bytes / 1_000)) + " KB";
}

export function downloadStatusText(progress: UpdateProgress | null): string {
  if (!progress) return "正在下载更新…";
  const received = formatBytes(progress.received);
  return "正在下载更新… " + received + (progress.total ? " / " + formatBytes(progress.total) : "");
}

export function downloadPercentage(progress: UpdateProgress | null): number {
  const total = progress?.total;
  return progress && total && total > 0 ? Math.max(0, Math.min(100, Math.round(progress.received / total * 100))) : 0;
}
