import { createHash } from "node:crypto";
import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type WorkbenchSettings,
} from "@/shared/workbench";
import type { BackendMetadataCache } from "./backend-metadata-cache";
import {
  backendDetectionKey,
  backendInfo,
  executableCommand,
  findExecutable,
  findMagpieExecutable,
  validateCliVersion,
} from "./discovery";
import { installationFingerprint } from "./metadata-context";
import { directoryKey } from "./scheduler";

export function installationCacheKey(id: BackendId, settings: WorkbenchSettings): string {
  return JSON.stringify([id, backendDetectionKey(settings, id)]);
}

export function confirmedInstallation(info: BackendInfo, fingerprint: string): BackendInfo {
  return {
    ...info,
    detecting: false,
    catalogIdentity: createHash("sha256")
      .update(
        JSON.stringify([
          info.id,
          info.path ? directoryKey(info.path) : null,
          info.version,
          info.launchMode ?? "direct",
          info.launchMode === "magpie" ? info.magpieExecutable : undefined,
          fingerprint,
        ]),
      )
      .digest("hex"),
  };
}

/** Restore public installation information; execution still checks its current source files. */
export function cachedInstallations(
  cache: BackendMetadataCache | undefined,
  settings: WorkbenchSettings,
): BackendInfo[] {
  return BACKEND_IDS.map((id) => {
    const empty = backendInfo(id);
    if (settings.backends[id].enabled === false) return { ...empty, detecting: false };
    const entry = cache?.peek("installation", installationCacheKey(id, settings));
    if (entry?.value.available && entry.value.path && entry.value.version) {
      try {
        validateCliVersion(id, entry.value.version);
        return confirmedInstallation(entry.value, entry.identity);
      } catch {
        // A new Oint version can require a newer CLI than a previous cache accepted.
      }
    }
    return { ...empty, detecting: true };
  });
}

/** Resolve the current launcher without running a version, SDK or catalog process. */
export async function inspectInstallation(
  id: BackendId,
  settings: WorkbenchSettings,
  signal?: AbortSignal,
): Promise<{ info: BackendInfo; fingerprint: string }> {
  signal?.throwIfAborted();
  const info = backendInfo(id);
  const preference = settings.backends[id];
  if (preference.enabled === false) return { info, fingerprint: "disabled" };
  const configured = preference.executable.trim();
  const target = await findExecutable(configured || (id === "antigravity" ? "agy" : id), signal);
  if (!target)
    throw new Error(
      configured ? `找不到指定的 CLI：${configured}` : `未在 PATH 中找到 ${info.label}`,
    );
  // npm shims and JS entrypoints must still resolve their real entry and Node.
  await executableCommand(target, [], signal);
  info.path = target;
  if (id === "antigravity") {
    info.launchMode = preference.launchMode ?? "direct";
    if (info.launchMode === "magpie") {
      const launcher = await findMagpieExecutable(preference.magpieExecutable, signal);
      if (!launcher)
        throw new Error(
          "找不到 Magpie，请检查 Antigravity 的启动器路径。 / Magpie launcher not found.",
        );
      await executableCommand(launcher, [], signal);
      info.magpieExecutable = launcher;
    }
  }
  const fingerprint = await installationFingerprint(id, target, info);
  signal?.throwIfAborted();
  return { info, fingerprint };
}

export function sameInstallation(left: BackendInfo, right: BackendInfo): boolean {
  return (
    left.id === right.id &&
    Boolean(left.path && right.path) &&
    directoryKey(left.path ?? "") === directoryKey(right.path ?? "") &&
    (left.launchMode ?? "direct") === (right.launchMode ?? "direct") &&
    (left.launchMode !== "magpie" ||
      directoryKey(left.magpieExecutable ?? "") === directoryKey(right.magpieExecutable ?? ""))
  );
}
