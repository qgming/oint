import type { IconName } from "../../design/icons";
import { t } from "../../i18n";
import type { ConversationRow } from "../conversation-rows";
import { presentTool, type ToolPresentation } from "./tool-presentation";

export interface RunStatus {
  label: string;
  icon: IconName;
  status: "running" | "pending" | "error";
}

const ACTIVE_TOOLS = new Set(["running", "in_progress", "inprogress", "input-available", "pending", "queued", "waiting", "dispatching", "starting"]);

function toolActivity(tool: ToolPresentation, name: string): RunStatus {
  if (tool.kind === "connection") return { label: tool.title, icon: tool.icon, status: tool.status === "pending" ? "pending" : "running" };
  const file = tool.title !== name ? Array.from(tool.title.split(/[\\/]/).at(-1) ?? "").slice(0, 80).join("") : "";
  const target = file ? ` ${file}` : "";
  const labels: Partial<Record<ToolPresentation["kind"], string>> = {
    edit: t("timeline.activity.editing", { target }), write: t("timeline.activity.writing", { target }), delete: t("timeline.activity.deleting", { target }), read: t("timeline.activity.reading", { target }),
    search: t("timeline.activity.searching"), web: t("timeline.activity.searching"), fetch: t("timeline.activity.fetching"), terminal: t("timeline.activity.terminal"),
    agent: t("timeline.activity.agent"), capabilities: t("timeline.activity.capabilities"), swarm: t("timeline.activity.swarm"), kanban: t("timeline.activity.kanban"), plan: t("timeline.activity.plan"), message: t("timeline.activity.message"),
    compaction: t("timeline.activity.compaction"),
    clock: t("timeline.activity.clock"),
    sleep: t("timeline.activity.sleep"),
    checkpoint: t("timeline.activity.checkpoint"),
    image: /generat/i.test(name) ? t("timeline.activity.generatingImage") : t("timeline.activity.viewingImage"),
  };
  return { label: labels[tool.kind] ?? t("timeline.activity.executing", { name: Array.from(name || t("timeline.activity.toolFallback")).slice(0, 80).join("") }), icon: tool.icon, status: tool.status === "pending" ? "pending" : "running" };
}

export function conversationRunStatus(row: ConversationRow): RunStatus {
  const message = row.message;
  if (message.turnStatus === "awaitingApproval") return { label: t("timeline.status.awaitingPermission"), icon: "shieldQuestion", status: "pending" };
  if (message.turnStatus === "failed") return { label: t("timeline.status.failed"), icon: "circleAlert", status: "error" };
  if (["cancelled", "interrupted"].includes(message.turnStatus)) return { label: t("timeline.status.stopped"), icon: "interrupted", status: "error" };
  const latest = row.timeline.at(-1);
  if (latest?.role === "tool" && ACTIVE_TOOLS.has(latest.toolStatus.toLowerCase())) {
    const tool = presentTool(latest);
    if (tool.kind === "connection" && (tool.status === "running" || tool.status === "pending")) return toolActivity(tool, latest.toolName);
  }
  if (message.textBytes > 0 || message.text) return { label: t("timeline.activity.replying"), icon: "loader", status: "running" };
  if (latest?.role === "reasoning") return { label: t("timeline.thinkingNow"), icon: "brain", status: "running" };
  if (latest?.role === "tool") {
    for (let index = row.timeline.length - 1; index >= 0; index -= 1) {
      const candidate = row.timeline[index]!;
      if (candidate.role !== "tool" || !ACTIVE_TOOLS.has(candidate.toolStatus.toLowerCase())) continue;
      const tool = presentTool(candidate);
      if (tool.status === "running" || tool.status === "pending") return toolActivity(tool, candidate.toolName);
    }
  }
  return { label: t("timeline.thinkingNow"), icon: "brain", status: "running" };
}
