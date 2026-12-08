import type { BackendLaunchConfiguration } from "@/shared/workbench";
import { readMagpieAntigravityConfiguration } from "../magpie";
import { OwnedProcess } from "./process";

export async function startAntigravity(
  executable: string,
  cwd: string,
  launch: BackendLaunchConfiguration = {},
  permissionMode = "",
  session = false,
): Promise<OwnedProcess> {
  const magpie =
    launch.launchMode === "magpie"
      ? await readMagpieAntigravityConfiguration(launch, cwd)
      : undefined;
  return OwnedProcess.start(
    executable,
    [
      ...(magpie?.args ?? []),
      "acp",
      ...(permissionMode === "full-access" ? ["--dangerously-skip-permissions"] : []),
    ],
    cwd,
    magpie?.env,
    session,
  );
}
