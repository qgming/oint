import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PERMISSION_MODE, unifiedPermissionChoices } from "@/shared/permissions";
import {
  type BackendId,
  type BackendInfo,
  type BackendOptions,
  backendOptionsCatalogIdentity,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import { backendInfo } from "./discovery";
import type { BackendMetadataState } from "./host";
import { backendOptionsUpdates, metadataRoutingState } from "./metadata-publishing";
import type { OptionsCatalogUpdate } from "./options";
import { defaultWorkbenchSettings } from "./store";

const projectDirectory = path.join(homedir(), "oint-metadata-project");
const worktreeDirectory = path.join(homedir(), "oint-metadata-worktree");
const otherDirectory = path.join(homedir(), "oint-metadata-other");

function installed(id: BackendId): BackendInfo {
  return {
    ...backendInfo(id),
    path: `${id}.exe`,
    version: "stable",
    available: true,
    catalogIdentity: `installed-${id}`,
  };
}

function state(): BackendMetadataState {
  return {
    settings: defaultWorkbenchSettings(),
    backends: [installed("codex"), installed("pi")],
    projects: [
      { id: "project", path: projectDirectory },
      { id: "same-directory", path: projectDirectory },
      { id: "other-project", path: otherDirectory },
      { id: "home-project", path: homedir() },
    ],
    sessions: [
      { id: "session", projectId: "project", backend: "codex" },
      { id: "other-cli", projectId: "project", backend: "pi" },
      { id: "worktree", projectId: "project", backend: "codex", cwd: worktreeDirectory },
      { id: "explicit-cwd", projectId: "other-project", backend: "codex", cwd: projectDirectory },
      { id: "home-session", projectId: "home-project", backend: "codex" },
      { id: "orphan", projectId: "removed-project", backend: "codex", cwd: projectDirectory },
    ],
  };
}

function update(
  current: BackendMetadataState,
  cwd = projectDirectory,
  id: BackendId = "codex",
): OptionsCatalogUpdate {
  const options: BackendOptions = {
    models: [{ id: "native-model", label: "Native model", reasoningEfforts: ["low", "high"] }],
    agentModes: [{ id: "build", label: "Build" }],
    defaultAgent: "build",
    permissionModes: [{ id: "native-mode", label: "Native mode" }],
    defaultModel: "native-model",
    defaultPermission: "native-mode",
    defaultReasoningEffort: "high",
    metadata: {
      identity: "native-configuration-fingerprint",
      updatedAt: 123,
      stale: true,
      refreshing: true,
      error: "CLI temporarily offline",
    },
  };
  return {
    backend: id,
    info: { ...current.backends.find((info) => info.id === id)! },
    cwd,
    options,
  };
}

describe("lightweight metadata routing state", () => {
  it("keeps only routing fields without reading messages or copying session history", () => {
    const current = state();
    const messages = vi.fn(() => {
      throw new Error("Routing must not read conversation history.");
    });
    const snapshot: WorkbenchSnapshot = {
      revision: 1,
      settings: current.settings,
      backends: current.backends,
      projects: [
        {
          id: "project",
          name: "Project",
          path: projectDirectory,
          icon: "private-icon",
          createdAt: 1,
        },
      ],
      sessions: [
        {
          id: "session",
          projectId: "project",
          backend: "codex",
          cwd: worktreeDirectory,
          title: "Private conversation title",
          titleSource: "prompt",
          model: "private-model",
          permissionMode: DEFAULT_PERMISSION_MODE,
          status: "idle",
          createdAt: 1,
          updatedAt: 1,
          pendingConfiguration: {
            backend: "pi",
            model: "",
            permissionMode: DEFAULT_PERMISSION_MODE,
            reasoningEffort: "",
          },
          get messages() {
            return messages();
          },
        },
      ],
      tasks: [],
      teams: [],
      approvals: [],
    };
    expect(metadataRoutingState(snapshot)).toEqual({
      settings: current.settings,
      backends: current.backends,
      projects: [{ id: "project", path: projectDirectory }],
      sessions: [{ id: "session", projectId: "project", backend: "codex", cwd: worktreeDirectory }],
    });
    expect(messages).not.toHaveBeenCalled();
  });
});

describe("background backend option publication", () => {
  it("maps a directory result to its projects and sessions while excluding a different worktree and orphan", () => {
    const current = state();
    const result = backendOptionsUpdates(current, update(current));
    expect(result.map((item) => item.projectOrSessionId)).toEqual([
      "project",
      "same-directory",
      "session",
      "other-cli",
      "explicit-cwd",
    ]);
    for (const item of result) {
      expect(item.backend).toBe("codex");
      expect(item.identity).toBe(
        backendOptionsCatalogIdentity(current.backends[0], projectDirectory),
      );
    }
  });

  it("publishes a worktree result only to sessions that actually use that worktree", () => {
    const current = state();
    const result = backendOptionsUpdates(current, update(current, worktreeDirectory));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      backend: "codex",
      projectOrSessionId: "worktree",
      identity: backendOptionsCatalogIdentity(current.backends[0], worktreeDirectory),
    });
  });

  it("distinguishes the default home catalog from projects and sessions that use the home directory", () => {
    const current = state();
    const result = backendOptionsUpdates(current, update(current, homedir()));
    expect(result.map((item) => item.projectOrSessionId)).toEqual([
      undefined,
      "home-project",
      "home-session",
    ]);
    expect(result[0]).not.toHaveProperty("projectOrSessionId");
    expect(result[0]?.identity).toBe(backendOptionsCatalogIdentity(current.backends[0]));
    expect(result[1]?.identity).toBe(backendOptionsCatalogIdentity(current.backends[0], homedir()));
    expect(result[2]?.identity).toBe(result[1]?.identity);
  });

  it("uses normalized directory comparison without changing the renderer's context identity", () => {
    const current = state();
    const result = backendOptionsUpdates(
      current,
      update(current, `${projectDirectory}${path.sep}`),
    );
    expect(result.map((item) => item.projectOrSessionId)).toContain("session");
    expect(result[0]?.identity).toBe(
      backendOptionsCatalogIdentity(current.backends[0], projectDirectory),
    );
  });

  it("updates a preloaded or pending CLI catalog even when the session currently uses another backend", () => {
    const current = state();
    const result = backendOptionsUpdates(current, update(current, projectDirectory, "pi"));
    expect(result.find((item) => item.projectOrSessionId === "session")).toMatchObject({
      backend: "pi",
      identity: backendOptionsCatalogIdentity(current.backends[1], projectDirectory),
    });
  });

  it("retains cache metadata and model choices when exposing the unified permission policies", () => {
    const current = state();
    const native = update(current);
    const result = backendOptionsUpdates(current, native);
    expect(result[0]?.options).toEqual({
      ...native.options,
      permissionModes: unifiedPermissionChoices(),
      defaultPermission: DEFAULT_PERMISSION_MODE,
    });
    expect(result[0]?.options.metadata).toBe(native.options.metadata);
    expect(native.options.defaultPermission).toBe("native-mode");
    expect(native.options.permissionModes[0]?.id).toBe("native-mode");
  });

  it("keeps the last good catalog routable while a known installation is offline", () => {
    const current = state();
    const native = update(current);
    Object.assign(current.backends[0]!, { available: false, error: "CLI temporarily offline" });
    const result = backendOptionsUpdates(current, native);
    expect(result.map((item) => item.projectOrSessionId)).toContain("session");
    expect(result[0]?.options.metadata).toMatchObject({
      stale: true,
      error: "CLI temporarily offline",
    });
  });

  const rejected: Array<
    [string, (current: BackendMetadataState, native: OptionsCatalogUpdate) => void]
  > = [
    [
      "a disabled backend",
      (current) => {
        current.settings.backends.codex.enabled = false;
      },
    ],
    [
      "an installation with no known path",
      (current) => {
        current.backends[0]!.path = null;
      },
    ],
    [
      "a removed installation",
      (current) => {
        current.backends = current.backends.filter((info) => info.id !== "codex");
      },
    ],
    [
      "a retired installation fingerprint at the same path",
      (_current, native) => {
        native.info.catalogIdentity = "retired-codex";
      },
    ],
    [
      "a different executable under the fallback identity",
      (current, native) => {
        current.backends[0]!.catalogIdentity = undefined;
        native.info.catalogIdentity = undefined;
        native.info.path = "retired-codex.exe";
      },
    ],
    [
      "a different version under the fallback identity",
      (current, native) => {
        current.backends[0]!.catalogIdentity = undefined;
        native.info.catalogIdentity = undefined;
        native.info.version = "retired-version";
      },
    ],
    [
      "contexts removed before discovery completes",
      (current) => {
        current.projects = [];
        current.sessions = [];
      },
    ],
  ];

  it.each(rejected)("does not publish options for %s", (_label, change) => {
    const current = state();
    const native = update(current);
    change(current, native);
    expect(backendOptionsUpdates(current, native)).toEqual([]);
  });
});
