import type { BackendId, BackendOptions, Choice } from "./workbench";

/** Product policies, never native CLI mode/profile identifiers. */
export const PERMISSION_MODES = ["ask-for-approval", "auto-edit", "full-access"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export const DEFAULT_PERMISSION_MODE: PermissionMode = "auto-edit";

export function unifiedPermissionChoices(): Choice[] {
  return [
    {
      id: "ask-for-approval",
      label: "Ask for approval",
      description: "Ask before edits, commands and other consequential operations.",
    },
    {
      id: "auto-edit",
      label: "Auto edit",
      description:
        "Allow ordinary workspace edits and routine checks; ask for high-risk or unknown operations.",
    },
    {
      id: "full-access",
      label: "Full access",
      description: "Automatically approve all permission requests.",
    },
  ];
}

/** Public catalogs describe Oint policies; adapters retain the native catalog internally. */
export function unifiedPermissionOptions(options: BackendOptions): BackendOptions {
  return {
    ...options,
    permissionModes: unifiedPermissionChoices(),
    defaultPermission: DEFAULT_PERMISSION_MODE,
  };
}

export function isPermissionMode(value: string): value is PermissionMode {
  return (PERMISSION_MODES as readonly string[]).includes(value);
}

/** Migrate known equivalents only. Preserve read-only and custom native policies. */
export function migratePermissionMode(backend: BackendId, value: string): string {
  if (isPermissionMode(value)) return value;
  if (!value) return DEFAULT_PERMISSION_MODE;
  const aliases: Record<BackendId, Record<string, PermissionMode>> = {
    claude: {
      default: "ask-for-approval",
      manual: "ask-for-approval",
      acceptEdits: "auto-edit",
      auto: "auto-edit",
      bypassPermissions: "full-access",
    },
    codex: {
      ":ask-for-approval": "ask-for-approval",
      ":approve-for-me": "auto-edit",
      ":full-access": "full-access",
    },
    pi: { "oint-ask": "ask-for-approval", native: "full-access", default: "full-access" },
    antigravity: { default: "ask-for-approval", "accept-edits": "auto-edit", auto: "auto-edit" },
    opencode: {},
  };
  return aliases[backend][value] ?? value;
}

export function permissionRank(mode: PermissionMode): number {
  return PERMISSION_MODES.indexOf(mode);
}
