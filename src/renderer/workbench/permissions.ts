import type { BackendId } from "@/shared/workbench";
import type { UIStrings } from "./strings";

const labels: Record<BackendId, Record<string, keyof UIStrings>> = {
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
  },
  pi: { native: "permissionNative", default: "permissionNative" },
};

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
