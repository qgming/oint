import type { AgentCatalog, Backend } from "./workbench";
import type { IconName } from "./design/icons";
import { t, type TranslationKey } from "./i18n";

export const PERMISSION_MODES = [
  { id: "ask-for-approval", label: "common.permission.askForApproval", description: "conversation.permission.askForApprovalDescription", icon: "shieldCheck" },
  { id: "auto-edit", label: "common.permission.autoEdit", description: "conversation.permission.autoEditDescription", icon: "squarePen" },
  { id: "full-access", label: "common.permission.fullAccess", description: "conversation.permission.fullAccessDescription", icon: "shieldOff" },
] as const satisfies readonly { id: string; label: TranslationKey; description: TranslationKey; icon: IconName }[];

export const SESSION_MODES = [
  { id: "default", label: "common.mode.default", description: "conversation.mode.defaultDescription", icon: "circleDot" },
  { id: "persistent", label: "common.mode.persistent", description: "conversation.mode.persistentDescription", icon: "clock3" },
] as const satisfies readonly { id: string; label: TranslationKey; description: TranslationKey; icon: IconName }[];

export const BACKEND_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  antigravity: "Antigravity CLI",
  opencode: "OpenCode",
  omp: "Oh My Pi",
};

export function permissionLabel(id: string): string {
  const label = PERMISSION_MODES.find((mode) => mode.id === id)?.label;
  return label ? t(label) : id;
}

export function permissionDescription(id: string): string {
  const description = PERMISSION_MODES.find((mode) => mode.id === id)?.description;
  return description ? t(description) : "";
}

export function permissionIcon(id: string): IconName {
  return PERMISSION_MODES.find((mode) => mode.id === id)?.icon ?? "shieldCheck";
}

export function sessionModeLabel(id: string): string {
  const label = SESSION_MODES.find((mode) => mode.id === id)?.label;
  return label ? t(label) : t("common.mode.default");
}

export function sessionModeDescription(id: string): string {
  const description = SESSION_MODES.find((mode) => mode.id === id)?.description;
  return description ? t(description) : t("conversation.mode.defaultDescription");
}

export function sessionModeIcon(id: string): IconName {
  return SESSION_MODES.find((mode) => mode.id === id)?.icon ?? "circleDot";
}

export function backendLabel(id: string): string {
  return BACKEND_LABELS[id] ?? id;
}

export function backendChoices(catalog: AgentCatalog) {
  return catalog.backends.map((backend) => ({
    value: backend.id,
    title: backendLabel(backend.id),
    disabled: !backend.enabled || !backend.available,
  }));
}

/** Inherit the requested default when available; otherwise choose the first usable backend. */
export function sessionDefaults(catalog: AgentCatalog) {
  const usable = (id: string) => catalog.backends.find((backend) => backend.id === id && backend.enabled && backend.available);
  const preferred = usable(catalog.defaultBackend);
  const backend = preferred ?? ["claude", "codex", "pi", "antigravity", "opencode", "omp"]
    .map(usable)
    .find((value) => value !== undefined);
  return {
    backend: backend?.id ?? catalog.defaultBackend,
    model: "",
    permissionMode: catalog.defaultPermissionMode,
    sessionMode: "default",
  };
}
