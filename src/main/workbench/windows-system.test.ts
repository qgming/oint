import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { windowsSystemExecutable } from "./windows-system";

afterEach(() => vi.unstubAllEnvs());

describe("Windows system helpers", () => {
  it("resolves every helper under the absolute Windows system directory", () => {
    vi.stubEnv("SystemRoot", "D:\\Windows");
    expect(windowsSystemExecutable("powershell")).toBe(
      "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(windowsSystemExecutable("taskkill")).toBe("D:\\Windows\\System32\\taskkill.exe");
    expect(windowsSystemExecutable("cmd")).toBe("D:\\Windows\\System32\\cmd.exe");
  });

  it("ignores relative or network system roots and never consults PATH or ComSpec", () => {
    vi.stubEnv("SystemRoot", "project\\fake-windows");
    vi.stubEnv("windir", "E:\\Windows");
    vi.stubEnv("ComSpec", "project\\cmd.exe");
    vi.stubEnv("PATH", ".");
    expect(windowsSystemExecutable("cmd")).toBe("E:\\Windows\\System32\\cmd.exe");
    vi.stubEnv("SystemRoot", "\\\\untrusted\\share");
    vi.stubEnv("windir", "C:relative");
    expect(windowsSystemExecutable("powershell")).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(path.win32.isAbsolute(windowsSystemExecutable("taskkill"))).toBe(true);
  });
});
