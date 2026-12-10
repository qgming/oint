import { homedir } from "node:os";
import path from "node:path";
import { unifiedPermissionOptions } from "@/shared/permissions";
import {
  type BackendOptionsUpdate,
  backendCatalogIdentity,
  backendOptionsCatalogIdentity,
  type WorkbenchSnapshot,
} from "@/shared/workbench";
import type { BackendMetadataState } from "./host";
import type { OptionsCatalogUpdate } from "./options";
import { directoryKey } from "./scheduler";

function normalizedDirectory(directory: string): string {
  return directoryKey(path.resolve(directory));
}

/** Source routing never copies message bodies, including during initial host recovery. */
export function metadataRoutingState(snapshot: WorkbenchSnapshot): BackendMetadataState {
  return {
    settings: snapshot.settings,
    backends: snapshot.backends,
    projects: snapshot.projects.map(({ id, path }) => ({ id, path })),
    sessions: snapshot.sessions.map(({ id, projectId, backend, cwd }) => ({
      id,
      projectId,
      backend,
      cwd,
    })),
  };
}

/** A native directory can serve a project and several sessions, but never a different worktree. */
export function backendOptionsUpdates(
  state: BackendMetadataState,
  update: OptionsCatalogUpdate,
): BackendOptionsUpdate[] {
  const info = state.backends.find((backend) => backend.id === update.backend);
  if (
    !info?.path ||
    state.settings.backends[update.backend].enabled === false ||
    backendCatalogIdentity(info) !== backendCatalogIdentity(update.info)
  )
    return [];
  const cwd = normalizedDirectory(update.cwd);
  const contexts = new Map<string | undefined, string | undefined>();
  if (cwd === normalizedDirectory(homedir())) contexts.set(undefined, undefined);
  for (const project of state.projects)
    if (normalizedDirectory(project.path) === cwd) contexts.set(project.id, project.path);
  for (const session of state.sessions) {
    const project = state.projects.find((item) => item.id === session.projectId);
    if (project && normalizedDirectory(session.cwd ?? project.path) === cwd)
      contexts.set(session.id, session.cwd ?? project.path);
  }
  const options = unifiedPermissionOptions(update.options);
  return [...contexts].map(([projectOrSessionId, directory]) => ({
    backend: update.backend,
    identity: backendOptionsCatalogIdentity(info, directory),
    ...(projectOrSessionId === undefined ? {} : { projectOrSessionId }),
    options,
  }));
}
