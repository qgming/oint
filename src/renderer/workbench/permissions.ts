import type { BackendId, BackendOptions, Choice } from "@/shared/workbench";
import type { UIStrings } from "./strings";

const labels: Record<BackendId, Record<string, keyof UIStrings>> = {
  // Share names for corresponding approval behavior, retaining Claude's
  // independent edit, plan, and pre-approved-only modes.
  claude: {
    default: "permissionStandard",
    manual: "permissionStandard",
    acceptEdits: "permissionAcceptEdits",
    auto: "permissionAuto",
    bypassPermissions: "permissionBypass",
    dontAsk: "permissionDontAsk",
    plan: "permissionPlan",
  },
  codex: {
    // These UI presets resolve to profile + approval policy + reviewer in the adapter.
    ":ask-for-approval": "permissionStandard",
    ":approve-for-me": "permissionAuto",
    ":full-access": "permissionFullAccess",
    ":read-only": "permissionReadOnly",
    "read-only": "permissionReadOnly",
    ":workspace": "permissionWorkspace",
    "workspace-write": "permissionWorkspace",
    ":danger-full-access": "permissionFullAccess",
    "danger-full-access": "permissionFullAccess",
    never: "approvalNever",
    "on-request": "approvalOnRequest",
    "on-failure": "approvalOnFailure",
    untrusted: "approvalUntrusted",
    user: "approvalReviewerUser",
    auto_review: "permissionAuto",
    guardian_subagent: "permissionAuto",
  },
  pi: { native: "permissionNative", default: "permissionNative" },
  antigravity: {
    default: "permissionStandard",
    "accept-edits": "permissionAcceptEdits",
    auto: "permissionAuto",
    plan: "permissionPlan",
  },
  opencode: {},
};

export function permissionValue(backend: BackendId, value: string): string {
  return backend === "claude" && value === "manual" ? "default" : value;
}

export function permissionChoices(
  backend: BackendId,
  options: BackendOptions | undefined,
  model = "",
): Choice[] {
  if (!options) return [];
  if (backend !== "claude") return options.permissionModes;
  const selected = model || options.defaultModel;
  const nativeModel = options.models.find(
    (item) => item.id === selected || item.aliases?.includes(selected),
  );
  return options.permissionModes.filter(
    (mode) => mode.id !== "auto" || nativeModel?.supportsAutoMode === true,
  );
}

export function permissionAfterModelChange(
  backend: BackendId,
  options: BackendOptions | undefined,
  model: string,
  current: string,
): string {
  if (
    backend === "claude" &&
    current === "auto" &&
    !permissionChoices(backend, options, model).some((mode) => mode.id === "auto")
  )
    return options?.permissionModes.some((mode) => mode.id === "default") ? "default" : "";
  return current;
}

export function permissionLabel(backend: BackendId, value: string, text: UIStrings): string {
  if (!value) return text.nativeDefault;
  return value
    .split(" · ")
    .map((part) => {
      const key = labels[backend][part];
      // Preserve user-defined profile names; only the CLI's built-in identifiers are translated.
      return key ? text[key] : part;
    })
    .join(" · ");
}
