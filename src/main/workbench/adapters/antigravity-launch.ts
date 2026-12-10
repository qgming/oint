import type { BackendLaunchConfiguration } from "@/shared/workbench";
import { executableCommand } from "../discovery";
import { readMagpieAntigravityConfiguration } from "../magpie";
import { OwnedProcess, spawnOwned } from "./process";

export async function startAntigravity(
  executable: string,
  cwd: string,
  launch: BackendLaunchConfiguration = {},
  permissionMode = "",
  session = false,
  signal?: AbortSignal,
): Promise<OwnedProcess> {
  signal?.throwIfAborted();
  const magpie =
    launch.launchMode === "magpie"
      ? await readMagpieAntigravityConfiguration(launch, cwd, signal)
      : undefined;
  signal?.throwIfAborted();
  const command = await executableCommand(
    executable,
    [
      ...(magpie?.args ?? []),
      "acp",
      ...(permissionMode === "full-access" ? ["--dangerously-skip-permissions"] : []),
    ],
    signal,
  );
  signal?.throwIfAborted();
  return new OwnedProcess(
    spawnOwned(command.executable, command.args, cwd, { ...command.env, ...magpie?.env }, session),
  );
}
