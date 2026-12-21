import type { IconName } from "../../design/icons";
import type { ConversationRow } from "../conversation-rows";
import { presentTool, type ToolPresentation } from "./tool-presentation";

export interface RunStatus {
  label: string;
  icon: IconName;
  status: "running" | "pending" | "error";
}

const THINKING: RunStatus = { label: "思考中…", icon: "brain", status: "running" };
const ACTIVE_TOOLS = new Set(["running", "in_progress", "inprogress", "input-available", "pending", "queued", "waiting", "dispatching", "starting"]);

function toolActivity(tool: ToolPresentation, name: string): RunStatus {
  const file = tool.title !== name ? Array.from(tool.title.split(/[\\/]/).at(-1) ?? "").slice(0, 80).join("") : "";
  const target = file ? ` ${file}` : "";
  const labels: Partial<Record<ToolPresentation["kind"], string>> = {
    edit: `正在编辑${target}…`, write: `正在写入${target}…`, delete: `正在删除${target}…`, read: `正在读取${target}…`,
    search: "搜索中…", web: "搜索中…", fetch: "正在读取网页…", terminal: "正在运行命令…",
    agent: "子智能体执行中…", plan: "正在更新计划…", message: "正在发送消息…",
    compaction: "上下文压缩中…",
    image: /generat/i.test(name) ? "正在生成图片…" : "正在查看图片…",
  };
  return { label: labels[tool.kind] ?? `正在执行 ${Array.from(name || "工具").slice(0, 80).join("")}…`, icon: tool.icon, status: tool.status === "pending" ? "pending" : "running" };
}

export function conversationRunStatus(row: ConversationRow): RunStatus {
  const message = row.message;
  if (message.turnStatus === "awaitingApproval") return { label: "等待权限确认", icon: "shieldQuestion", status: "pending" };
  if (message.turnStatus === "failed") return { label: "处理未完成", icon: "circleAlert", status: "error" };
  if (["cancelled", "interrupted"].includes(message.turnStatus)) return { label: "处理已停止", icon: "interrupted", status: "error" };
  if (message.textBytes > 0 || message.text) return { label: "正在回复…", icon: "loader", status: "running" };
  const latest = row.timeline.at(-1);
  if (latest?.role === "reasoning") return THINKING;
  if (latest?.role === "tool") {
    for (let index = row.timeline.length - 1; index >= 0; index -= 1) {
      const candidate = row.timeline[index]!;
      if (candidate.role !== "tool" || !ACTIVE_TOOLS.has(candidate.toolStatus.toLowerCase())) continue;
      const tool = presentTool(candidate);
      if (tool.status === "running" || tool.status === "pending") return toolActivity(tool, candidate.toolName);
    }
  }
  return THINKING;
}
