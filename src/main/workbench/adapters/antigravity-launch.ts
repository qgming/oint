import type { BackendLaunchConfiguration } from "@/shared/workbench";
import { readMagpieAntigravityConfiguration } from "../magpie";
import { OwnedProcess } from "./process";

export async function startAntigravity(
  executable: string,
  cwd: string,
  launch: BackendLaunchConfiguration = {},
): Promise<OwnedProcess> {
  const magpie =
    launch.launchMode === "magpie"
      ? await readMagpieAntigravityConfiguration(launch, cwd)
      : undefined;
  return OwnedProcess.start(executable, [...(magpie?.args ?? []), "acp"], cwd, magpie?.env);
}
