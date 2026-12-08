import type { Choice } from "@/shared/workbench";
import { array, type JsonObject, object, string } from "./adapters/process";

/** UI aliases are local presets, never native app-server permission profile IDs. */
const presets = [
  {
    id: ":ask-for-approval",
    permissions: ":workspace",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
  },
  {
    id: ":approve-for-me",
    permissions: ":workspace",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
  },
  {
    id: ":full-access",
    permissions: ":danger-full-access",
    approvalPolicy: "never",
    approvalsReviewer: "user",
  },
] as const;

const builtInProfiles = new Set([":read-only", ":workspace", ":danger-full-access"]);
const builtinSandboxes = new Set(["read-only", "workspace-write", "danger-full-access"]);

function reviewer(value: unknown): string {
  return value === "guardian_subagent" ? "auto_review" : string(value);
}

/** Native profiles and sandbox settings retain their own approval inheritance. */
export function codexPermissionOverrides(selection: string): JsonObject {
  if (["ask-for-approval", "auto-edit", "full-access"].includes(selection))
    return {
      // Both restricted policies funnel writes through the host; Auto edit then
      // approves ordinary workspace patches without showing an approval card.
      permissions: selection === "full-access" ? ":danger-full-access" : ":read-only",
      // Even sandboxed destructive commands must reach the host in Auto edit.
      // `never` also rejects MCP information requests before the client sees them.
      approvalPolicy:
        selection === "full-access"
          ? {
              granular: {
                mcp_elicitations: true,
                request_permissions: false,
                rules: false,
                sandbox_approval: false,
                skill_approval: false,
              },
            }
          : "untrusted",
      approvalsReviewer: "user",
    };
  const preset = presets.find((item) => item.id === selection);
  if (preset)
    return {
      permissions: preset.permissions,
      approvalPolicy: preset.approvalPolicy,
      approvalsReviewer: preset.approvalsReviewer,
    };
  if (!selection) return {};
  return builtinSandboxes.has(selection) ? { sandbox: selection } : { permissions: selection };
}

function allowsProfile(requirements: JsonObject, id: string): boolean {
  const allowed = requirements.allowedPermissionProfiles;
  return allowed == null || object(allowed)[id] === true;
}

function allowsValue(requirements: JsonObject, field: string, value: string): boolean {
  const allowed = requirements[field];
  return (
    allowed == null ||
    array(allowed).some((item) =>
      field === "allowedApprovalsReviewers" ? reviewer(item) === value : item === value,
    )
  );
}

/** Match the native TUI's profile/policy/reviewer checks; unknown RPCs hide affected presets. */
export function codexPermissionModes(
  profiles: JsonObject[] | undefined,
  requirementsResponse: JsonObject | undefined,
  features: JsonObject[] | undefined,
  config: JsonObject,
): Choice[] {
  if (!profiles) return [];
  const knownRequirements =
    requirementsResponse !== undefined &&
    (requirementsResponse.requirements === null ||
      (requirementsResponse.requirements !== undefined &&
        requirementsResponse.requirements === object(requirementsResponse.requirements)));
  const requirements = object(requirementsResponse?.requirements);
  const allowedProfiles = profiles.filter(
    (profile) => profile.allowed === true && allowsProfile(requirements, string(profile.id)),
  );
  const guardian = features?.find((feature) => feature.name === "guardian_approval");
  // Feature/list without a thread uses global config. Config/read(cwd) supplies
  // trusted project overrides, which take precedence over that global value.
  const configuredGuardian = object(config.features).guardian_approval;
  const guardianEnabled =
    guardian !== undefined &&
    (typeof configuredGuardian === "boolean" ? configuredGuardian : guardian.enabled) === true;
  const available = knownRequirements
    ? presets.filter(
        (preset) =>
          allowedProfiles.some((profile) => profile.id === preset.permissions) &&
          allowsValue(requirements, "allowedApprovalPolicies", preset.approvalPolicy) &&
          allowsValue(requirements, "allowedApprovalsReviewers", preset.approvalsReviewer) &&
          (preset.approvalsReviewer !== "auto_review" || guardianEnabled),
      )
    : [];
  return [
    ...available.map((preset) => ({ id: preset.id, label: preset.id })),
    ...allowedProfiles
      .filter((profile) => !builtInProfiles.has(string(profile.id)))
      .map((profile) => ({
        id: string(profile.id),
        label: string(profile.id),
        description: string(profile.description),
      })),
  ];
}

function configuredPermission(
  config: JsonObject,
  layers: unknown,
  requirementsResponse?: JsonObject,
): string {
  const named = string(config.default_permissions);
  const sandbox = string(config.sandbox_mode);
  if (!named || !sandbox) return named || sandbox;
  // Native resolution compares the two selectors at their original layer
  // precedence. Same-layer named selection and explicit session profiles win.
  if (object(requirementsResponse?.requirements).allowedPermissionProfiles != null) return named;
  const activeLayers = array(layers)
    .map(object)
    .filter((layer) => layer.disabledReason == null);
  if (
    activeLayers.some(
      (layer) =>
        object(layer.name).type === "sessionFlags" &&
        typeof object(layer.config).default_permissions === "string",
    )
  )
    return named;
  for (const layer of activeLayers) {
    const selectors = object(layer.config);
    if (typeof selectors.default_permissions === "string") return named;
    if (typeof selectors.sandbox_mode === "string") return sandbox;
  }
  // A response without layers cannot establish which selector won.
  return [named, sandbox].join(" · ");
}

/** Describe only configured values: config/read does not resolve unset CLI defaults. */
export function codexDefaultPermission(
  config: JsonObject,
  layers?: unknown,
  requirementsResponse?: JsonObject,
): string {
  const permissions = configuredPermission(config, layers, requirementsResponse);
  const policy = config.approval_policy;
  const approvalsReviewer = reviewer(config.approvals_reviewer);
  const profile =
    (
      {
        "read-only": ":read-only",
        "workspace-write": ":workspace",
        "danger-full-access": ":danger-full-access",
      } as Record<string, string>
    )[permissions] || permissions;
  const preset = presets.find(
    (item) =>
      item.permissions === profile &&
      item.approvalPolicy === policy &&
      item.approvalsReviewer === approvalsReviewer &&
      !(permissions === "workspace-write" && config.sandbox_workspace_write != null),
  );
  if (preset) return preset.id;
  return [
    permissions,
    typeof policy === "string"
      ? policy
      : policy && typeof policy === "object"
        ? JSON.stringify(policy)
        : "",
    approvalsReviewer,
  ]
    .filter(Boolean)
    .join(" · ");
}
