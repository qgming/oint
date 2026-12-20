import { View } from "nsh";

export type StatusTone = "running" | "completed" | "attention" | "failed" | "paused" | "neutral";

const RUNNING_STATUSES = new Set(["running", "busy", "queued", "dispatching", "starting", "pendingInit", "in_progress", "waiting-child", "waiting_child", "stopping"]);
const ATTENTION_STATUSES = new Set(["attention", "waiting", "awaitingApproval", "waiting-approval", "awaitingInput", "awaitingUserInput", "waiting-input", "needs-input", "input-required", "needsInput", "pendingApproval"]);
const COMPLETED_STATUSES = new Set(["completed", "complete", "succeeded", "success", "active", "idle", "ready"]);
const FAILED_STATUSES = new Set(["failed", "error", "errored", "notFound", "interrupted"]);

export function statusTone(status: string): StatusTone {
  if (FAILED_STATUSES.has(status)) return "failed";
  if (ATTENTION_STATUSES.has(status)) return "attention";
  if (RUNNING_STATUSES.has(status)) return "running";
  if (COMPLETED_STATUSES.has(status)) return "completed";
  if (status === "paused") return "paused";
  return "neutral";
}

export function statusColor(status: string): string {
  switch (statusTone(status)) {
    case "running": return "bg-blue-500";
    case "completed": return "bg-emerald-500";
    case "attention": return "bg-amber-500";
    case "failed": return "bg-destructive";
    case "paused": return "bg-violet-500";
    default: return "bg-muted-foreground/60";
  }
}

export function StatusDot(props: { status: string; size?: number; testID?: string; class?: string }) {
  return <View testID={props.testID} accessible={false} class={`shrink-0 rounded-full ${statusColor(props.status)} ${props.class ?? ""}`} style={{ width: props.size ?? 6, height: props.size ?? 6 }} />;
}
