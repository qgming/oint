import { signal, Text, View } from "nsh";
import { Icon } from "../../../design/icons";
import { t, type TranslationKey } from "../../../i18n";

const detailExpansion = new Map<string, ReturnType<typeof signal<boolean>>>();

export function detailOpen(id: string) {
  let state = detailExpansion.get(id);
  if (!state) {
    state = signal(false);
    detailExpansion.set(id, state);
  }
  return state;
}

export function lineCount(value: string): number {
  if (!value) return 0;
  return value.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

export function flatParams(input: unknown): { key: string; value: string }[] | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length || entries.length > 8) return null;
  const rows: { key: string; value: string }[] = [];
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      if (value.includes("\n") || value.length > 180) return null;
      rows.push({ key, value });
    } else if (typeof value === "number" || typeof value === "boolean") {
      rows.push({ key, value: String(value) });
    } else {
      return null;
    }
  }
  return rows.length ? rows : null;
}

export function outputLanguage(input: unknown): string {
  try {
    const fields = typeof input === "string" ? JSON.parse(input) as Record<string, unknown> : input as Record<string, unknown>;
    const path = [fields.file_path, fields.filePath, fields.path].find((value): value is string => typeof value === "string");
    const extension = path?.split(/[?#]/, 1)[0]?.split(".").pop()?.toLowerCase();
    const languages: Record<string, string> = {
      c: "c", cc: "cpp", cpp: "cpp", cs: "csharp", css: "css", go: "go", h: "c", hpp: "cpp",
      html: "html", java: "java", js: "javascript", jsx: "jsx", json: "json", kt: "kotlin",
      md: "markdown", mjs: "javascript", py: "python", rb: "ruby", rs: "rust", sh: "bash",
      sql: "sql", toml: "toml", ts: "typescript", tsx: "tsx", txt: "text", vue: "html",
      xml: "xml", yaml: "yaml", yml: "yaml",
    };
    return extension ? languages[extension] ?? "text" : "text";
  } catch {
    return "text";
  }
}

const BADGE_STATUS_KEYS: Record<string, TranslationKey> = {
  planning: "timeline.badgeStatus.planning",
  awaiting_confirmation: "timeline.badgeStatus.awaiting_confirmation",
  awaiting_approval: "timeline.badgeStatus.awaiting_approval",
  awaiting_gate: "timeline.badgeStatus.awaiting_gate",
  active: "timeline.badgeStatus.active",
  running: "timeline.badgeStatus.running",
  in_progress: "timeline.badgeStatus.in_progress",
  inprogress: "timeline.badgeStatus.in_progress",
  paused: "timeline.badgeStatus.paused",
  merging: "timeline.badgeStatus.merging",
  merged: "timeline.badgeStatus.merged",
  merge_conflict: "timeline.badgeStatus.merge_conflict",
  completed: "timeline.badgeStatus.completed",
  done: "timeline.badgeStatus.done",
  pending: "timeline.badgeStatus.pending",
  queued: "timeline.badgeStatus.queued",
  waiting: "timeline.badgeStatus.waiting",
  idle: "timeline.badgeStatus.idle",
  offline: "timeline.badgeStatus.offline",
  ready: "timeline.badgeStatus.ready",
  unavailable: "timeline.badgeStatus.unavailable",
  disabled: "timeline.badgeStatus.disabled",
  blocked: "timeline.badgeStatus.blocked",
  failed: "timeline.badgeStatus.failed",
  error: "timeline.badgeStatus.error",
  cancelled: "timeline.badgeStatus.cancelled",
  canceled: "timeline.badgeStatus.cancelled",
  stopped: "timeline.badgeStatus.stopped",
  closed: "timeline.badgeStatus.closed",
  open: "timeline.badgeStatus.open",
  ok: "timeline.badgeStatus.ok",
  woken: "timeline.badgeStatus.woken",
  degraded: "timeline.badgeStatus.degraded",
};

const KANBAN_ACTION_KEYS: Record<string, TranslationKey> = {
  create_board: "timeline.kanbanAction.create_board",
  get_board: "timeline.kanbanAction.get_board",
  set_plan: "timeline.kanbanAction.set_plan",
  add_stage: "timeline.kanbanAction.add_stage",
  add_module: "timeline.kanbanAction.add_module",
  update_module: "timeline.kanbanAction.update_module",
  remove_module: "timeline.kanbanAction.remove_module",
  send_module: "timeline.kanbanAction.send_module",
  read_module: "timeline.kanbanAction.read_module",
  set_handoff: "timeline.kanbanAction.set_handoff",
  pause_board: "timeline.kanbanAction.pause_board",
  resume_board: "timeline.kanbanAction.resume_board",
  report_progress: "timeline.kanbanAction.report_progress",
};

export function localizeStatus(raw: string): string {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const key = BADGE_STATUS_KEYS[normalized];
  return key ? t(key) : raw;
}

export function kanbanActionLabel(action: string): string {
  const normalized = action.trim().toLowerCase();
  const key = KANBAN_ACTION_KEYS[normalized];
  return key ? t(key) : action;
}

export function statusPillTone(status: string): string {
  const normalized = status.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["completed", "done", "ready", "success", "succeeded", "active", "merged", "ok"].includes(normalized)) {
    return "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]";
  }
  if (["error", "failed", "blocked", "unavailable", "denied", "rejected", "merge_conflict"].includes(normalized)) {
    return "bg-destructive/12 text-destructive";
  }
  if (["paused", "waiting", "queued", "pending", "woken", "degraded", "disabled", "awaiting_confirmation", "awaiting_approval", "awaiting_gate", "planning"].includes(normalized)) {
    return "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]";
  }
  if (["running", "in_progress", "inprogress", "dispatching", "starting", "merging"].includes(normalized)) {
    return "bg-primary/12 text-primary";
  }
  return "bg-muted text-muted-foreground";
}

export function StatusPill(props: { text: string; status?: string; mono?: boolean }) {
  const display = () => (props.status !== undefined ? props.text : localizeStatus(props.text));
  return (
    <Text class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${props.mono ? "font-mono " : ""}${statusPillTone(props.status ?? props.text)}`}>
      {display()}
    </Text>
  );
}

export function ErrorBanner(props: { message: string }) {
  return (
    <View class="min-w-0 flex-row items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5">
      <Icon name="circleAlert" size={13} class="mt-0.5 text-destructive" />
      <Text role="alert" class="min-w-0 flex-1 text-xs leading-4 text-destructive">{props.message}</Text>
    </View>
  );
}
