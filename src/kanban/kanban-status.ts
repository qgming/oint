import { t, type TranslationKey } from "../i18n";

export interface KanbanStatusMeta {
  label: string;
  dotClass: string;
  pillClass: string;
}

const STATUS_KEYS: Record<string, TranslationKey> = {
  planning: "kanban.status.planning",
  running: "kanban.status.running",
  paused: "kanban.status.paused",
  merging: "kanban.status.merging",
  completed: "kanban.status.completed",
  merged: "kanban.status.merged",
  failed: "kanban.status.failed",
  pending: "kanban.status.pending",
  queued: "kanban.status.queued",
  awaiting_approval: "kanban.status.awaiting_approval",
  awaiting_confirmation: "kanban.status.awaiting_confirmation",
  awaiting_gate: "kanban.status.awaiting_gate",
  active: "kanban.status.active",
  merge_conflict: "kanban.status.merge_conflict",
  cancelled: "kanban.status.cancelled",
};

export function kanbanStatusMeta(status: string): KanbanStatusMeta {
  const key = STATUS_KEYS[status];
  const label = key ? t(key) : status;
  switch (status) {
    case "running":
    case "merging":
      return {
        label,
        dotClass: "bg-emerald-500",
        pillClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
      };
    case "completed":
    case "merged":
      return {
        label,
        dotClass: "bg-sky-500",
        pillClass: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
      };
    case "paused":
    case "awaiting_approval":
    case "awaiting_confirmation":
    case "awaiting_gate":
    case "queued":
      return {
        label,
        dotClass: "bg-amber-500",
        pillClass: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
      };
    case "failed":
    case "merge_conflict":
      return {
        label,
        dotClass: "bg-destructive",
        pillClass: "bg-destructive/15 text-destructive",
      };
    default:
      return {
        label,
        dotClass: "bg-muted-foreground/60",
        pillClass: "bg-muted text-muted-foreground",
      };
  }
}
