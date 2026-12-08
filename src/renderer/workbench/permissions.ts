import { isPermissionMode, unifiedPermissionChoices } from "@/shared/permissions";
import type { BackendId, BackendOptions, Choice } from "@/shared/workbench";
import type { UIStrings } from "./strings";

const labels: Record<BackendId, Record<string, keyof UIStrings>> = {
  // Share names for corresponding approval behavior, retaining Claude's
  // independent edit, plan, and pre-approved-only modes.
  claude: {
    default: "permissionStandard",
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

export function permissionChoices(
  _backend: BackendId,
  _options: BackendOptions | undefined,
  _model = "",
): Choice[] {
  return unifiedPermissionChoices();
}

export function permissionAfterModelChange(
  _backend: BackendId,
  _options: BackendOptions | undefined,
  _model: string,
  current: string,
): string {
  return current;
}

export function permissionLabel(backend: BackendId, value: string, text: UIStrings): string {
  if (isPermissionMode(value))
    return value === "full-access"
      ? text.permissionFullAccess
      : value === "auto-edit"
        ? text.permissionAcceptEdits
        : text.permissionStandard;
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
