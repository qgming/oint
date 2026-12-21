import { t } from "../i18n";

export function agentDisplayName(value: string): string {
  const name = value.trim().split(/[\\/]+/).filter(Boolean).at(-1) || "";
  if (!name) return "";
  return /^(?:root|home|users?)$/i.test(name) ? t("conversation.collaboration.defaultAgentName") : name;
}
