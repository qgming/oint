import path from "node:path";

/** System helpers must never be resolved from a project's working directory or PATH. */
export function windowsSystemExecutable(name: "powershell" | "taskkill" | "cmd"): string {
  const root =
    [process.env.SystemRoot, process.env.windir].find(
      (value) => value && /^[a-z]:[\\/]/i.test(value),
    ) ?? "C:\\Windows";
  return path.win32.join(
    root,
    "System32",
    ...(name === "powershell" ? ["WindowsPowerShell", "v1.0", "powershell.exe"] : [`${name}.exe`]),
  );
}
