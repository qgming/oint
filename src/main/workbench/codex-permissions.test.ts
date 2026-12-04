import { describe, expect, it } from "vitest";
import type { JsonObject } from "./adapters/process";
import {
  codexDefaultPermission,
  codexPermissionModes,
  codexPermissionOverrides,
} from "./codex-permissions";

const profiles = [
  { id: ":read-only", allowed: true },
  { id: ":workspace", allowed: true },
  { id: ":danger-full-access", allowed: true },
  { id: "project-policy", allowed: true, description: "Native project profile" },
  { id: "forbidden-policy", allowed: false },
];
const requirements = { requirements: null };
const features = [{ name: "guardian_approval", enabled: true }];
const ids = (
  restrictions: JsonObject = requirements,
  flags: JsonObject[] = features,
  config: JsonObject = {},
) => codexPermissionModes(profiles, restrictions, flags, config).map((item) => item.id);

describe("Codex native permission presets", () => {
  it("offers three complete presets and allowed custom profiles instead of raw built-ins", () => {
    expect(ids()).toEqual([
      ":ask-for-approval",
      ":approve-for-me",
      ":full-access",
      "project-policy",
    ]);
    expect(codexPermissionModes(profiles, requirements, features, {}).at(-1)).toMatchObject({
      id: "project-policy",
      description: "Native project profile",
    });
  });

  it.each([
    [":ask-for-approval", ":workspace", "on-request", "user"],
    [":approve-for-me", ":workspace", "on-request", "auto_review"],
    [":full-access", ":danger-full-access", "never", "user"],
  ])(
    "maps %s to its real native profile, policy, and reviewer",
    (id, permissions, policy, mode) => {
      expect(codexPermissionOverrides(id)).toEqual({
        permissions,
        approvalPolicy: policy,
        approvalsReviewer: mode,
      });
    },
  );

  it("preserves CLI defaults and historical raw profile and sandbox semantics", () => {
    expect(codexPermissionOverrides("")).toEqual({});
    for (const id of [":read-only", ":workspace", ":danger-full-access", "project-policy", "auto"])
      expect(codexPermissionOverrides(id)).toEqual({ permissions: id });
    for (const id of ["read-only", "workspace-write", "danger-full-access"])
      expect(codexPermissionOverrides(id)).toEqual({ sandbox: id });
  });

  it("requires the native catalog's allowed profile and respects managed allow-lists", () => {
    expect(
      codexPermissionModes(
        profiles.map((profile) =>
          profile.id === ":workspace" ? { ...profile, allowed: false } : profile,
        ),
        requirements,
        features,
        {},
      ).map((item) => item.id),
    ).toEqual([":full-access", "project-policy"]);
    expect(
      ids({
        requirements: {
          allowedPermissionProfiles: { ":workspace": true, "project-policy": true },
          allowedApprovalPolicies: ["on-request"],
          allowedApprovalsReviewers: ["user"],
        },
      }),
    ).toEqual([":ask-for-approval", "project-policy"]);
    expect(ids({ requirements: { allowedApprovalsReviewers: ["guardian_subagent"] } })).toEqual([
      ":approve-for-me",
      "project-policy",
    ]);
  });

  it.each(["allowedPermissionProfiles", "allowedApprovalPolicies", "allowedApprovalsReviewers"])(
    "does not mistake an empty %s allow-list for an absent restriction",
    (field) => {
      const restrictions = {
        requirements: { [field]: field === "allowedPermissionProfiles" ? {} : [] },
      };
      expect(ids(restrictions)).toEqual(
        field === "allowedPermissionProfiles" ? [] : ["project-policy"],
      );
      expect(ids({ requirements: { [field]: null } })).toEqual(ids());
    },
  );

  it("never equates a granular approval policy with the on-request preset", () => {
    expect(
      ids({
        requirements: {
          allowedApprovalPolicies: [{ granular: { sandbox_approval: true, rules: true } }],
        },
      }),
    ).toEqual(["project-policy"]);
  });

  it("uses trusted project guardian settings before global enabled flags", () => {
    expect(ids(requirements, features, { features: { guardian_approval: false } })).toEqual([
      ":ask-for-approval",
      ":full-access",
      "project-policy",
    ]);
    expect(
      ids(requirements, [{ name: "guardian_approval", enabled: false }], {
        features: { guardian_approval: true },
      }),
    ).toEqual(ids());
    expect(ids(requirements, [{ name: "guardian_approval", enabled: false }])).not.toContain(
      ":approve-for-me",
    );
  });

  it("hides affected choices when optional native discovery is unavailable or malformed", () => {
    expect(codexPermissionModes(undefined, requirements, features, {})).toEqual([]);
    for (const unknown of [undefined, {}, { requirements: [] }])
      expect(codexPermissionModes(profiles, unknown, features, {}).map((item) => item.id)).toEqual([
        "project-policy",
      ]);
    for (const unknown of [undefined, [], [{ name: "other_feature", enabled: true }]])
      expect(
        codexPermissionModes(profiles, requirements, unknown, {}).map((item) => item.id),
      ).toEqual([":ask-for-approval", ":full-access", "project-policy"]);
    // A config key alone does not establish support in this executable.
    expect(
      codexPermissionModes(profiles, requirements, [], { features: { guardian_approval: true } }),
    ).not.toContainEqual(expect.objectContaining({ id: ":approve-for-me" }));
  });

  it.each([
    [":workspace", "on-request", "user", ":ask-for-approval"],
    [":workspace", "on-request", "auto_review", ":approve-for-me"],
    ["workspace-write", "on-request", "guardian_subagent", ":approve-for-me"],
    [":danger-full-access", "never", "user", ":full-access"],
  ])("recognizes a fully configured default tuple %s/%s/%s", (profile, policy, mode, expected) => {
    expect(
      codexDefaultPermission({
        default_permissions: profile,
        approval_policy: policy,
        approvals_reviewer: mode,
      }),
    ).toBe(expected);
  });

  it("does not invent missing defaults or lose custom and granular policy details", () => {
    expect(codexDefaultPermission({})).toBe("");
    expect(
      codexDefaultPermission({
        default_permissions: null,
        sandbox_mode: null,
        approval_policy: null,
        approvals_reviewer: null,
      }),
    ).toBe("");
    expect(
      codexDefaultPermission({ default_permissions: ":workspace", approval_policy: "on-request" }),
    ).toBe(":workspace · on-request");
    expect(
      codexDefaultPermission({
        default_permissions: "project-policy",
        approval_policy: { granular: { sandbox_approval: false, rules: true } },
        approvals_reviewer: "auto_review",
      }),
    ).toBe('project-policy · {"granular":{"sandbox_approval":false,"rules":true}} · auto_review');
  });

  it("resolves competing configured selectors using native enabled layer precedence", () => {
    const config = {
      default_permissions: ":danger-full-access",
      sandbox_mode: "read-only",
      approval_policy: "never",
      approvals_reviewer: "user",
    };
    const user = { name: { type: "user" }, config: { default_permissions: ":danger-full-access" } };
    const project = { name: { type: "project" }, config: { sandbox_mode: "read-only" } };
    expect(codexDefaultPermission(config, [project, user])).toBe("read-only · never · user");
    expect(codexDefaultPermission(config, [user, project])).toBe(":full-access");
    expect(
      codexDefaultPermission(config, [{ ...project, disabledReason: "Project not trusted" }, user]),
    ).toBe(":full-access");
    expect(
      codexDefaultPermission(config, [{ name: { type: "project" }, config: { ...config } }, user]),
    ).toBe(":full-access");
    expect(
      codexDefaultPermission(config, [project, { ...user, name: { type: "sessionFlags" } }]),
    ).toBe(":full-access");
    expect(
      codexDefaultPermission(config, [project, user], {
        requirements: { allowedPermissionProfiles: { ":danger-full-access": true } },
      }),
    ).toBe(":full-access");
    expect(codexDefaultPermission(config)).toBe(":danger-full-access · read-only · never · user");
    expect(
      codexDefaultPermission({
        sandbox_mode: "workspace-write",
        sandbox_workspace_write: { network_access: true },
        approval_policy: "on-request",
        approvals_reviewer: "user",
      }),
    ).toBe("workspace-write · on-request · user");
  });
});
