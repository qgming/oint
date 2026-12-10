import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readClaudeSessionTitle } from "./adapters/claude";
import { readCodexSessionTitles } from "./adapters/codex";
import { readOpenCodeSessionTitles } from "./adapters/opencode-titles";
import { readPiSessionTitle } from "./adapters/pi";
import type { NativeTitleTarget } from "./backend";
import { readNativeSessionTitles } from "./native-titles";

vi.mock("./adapters/claude", () => ({ readClaudeSessionTitle: vi.fn() }));
vi.mock("./adapters/codex", () => ({ readCodexSessionTitles: vi.fn() }));
vi.mock("./adapters/opencode-titles", () => ({ readOpenCodeSessionTitles: vi.fn() }));
vi.mock("./adapters/pi", () => ({ readPiSessionTitle: vi.fn() }));

const claude = vi.mocked(readClaudeSessionTitle);
const codex = vi.mocked(readCodexSessionTitles);
const opencode = vi.mocked(readOpenCodeSessionTitles);
const pi = vi.mocked(readPiSessionTitle);

function target(
  sessionId: string,
  backend: NativeTitleTarget["backend"],
  overrides: Partial<NativeTitleTarget> = {},
): NativeTitleTarget {
  return {
    sessionId,
    backend,
    nativeSessionId: `native-${sessionId}`,
    cwd: "D:/project",
    executable: `D:/cli/${backend}.exe`,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("native session title reading", () => {
  it("does not start any reader for an empty target list", async () => {
    expect(await readNativeSessionTitles([])).toEqual(new Map());
    expect(claude).not.toHaveBeenCalled();
    expect(codex).not.toHaveBeenCalled();
    expect(opencode).not.toHaveBeenCalled();
    expect(pi).not.toHaveBeenCalled();
  });

  it("bounds individual reads to two and keeps progressing when one read fails", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<string | undefined>>>();
    const active = new Set<string>();
    let peak = 0;
    claude.mockImplementation((id) => {
      const reading = deferred<string | undefined>();
      pending.set(id, reading);
      active.add(id);
      peak = Math.max(peak, active.size);
      return reading.promise.finally(() => {
        active.delete(id);
      });
    });
    const reading = readNativeSessionTitles(
      Array.from({ length: 5 }, (_, index) => target(`s${index}`, "claude")),
    );
    expect(claude).toHaveBeenCalledTimes(2);
    expect(active.size).toBe(2);

    pending.get("native-s0")!.resolve("First");
    await vi.advanceTimersByTimeAsync(0);
    expect(claude).toHaveBeenCalledTimes(3);
    expect(active.size).toBe(2);
    pending.get("native-s2")!.resolve("Third");
    await vi.advanceTimersByTimeAsync(0);
    expect(claude).toHaveBeenCalledTimes(4);
    pending.get("native-s1")!.reject(new Error("missing metadata"));
    await vi.advanceTimersByTimeAsync(0);
    expect(claude).toHaveBeenCalledTimes(5);
    expect(active.size).toBe(2);
    pending.get("native-s3")!.resolve("Fourth");
    pending.get("native-s4")!.resolve("Fifth");

    expect(await reading).toEqual(
      new Map([
        ["s0", "First"],
        ["s2", "Third"],
        ["s3", "Fourth"],
        ["s4", "Fifth"],
      ]),
    );
    expect(peak).toBe(2);
    expect(active.size).toBe(0);
  });

  it("shares the two-read limit between individual files and grouped CLI queries", async () => {
    const claudeTitle = deferred<string | undefined>();
    const piTitle = deferred<string | undefined>();
    const codexTitles = deferred<Map<string, string>>();
    const openCodeTitles = deferred<Map<string, string>>();
    const active = new Set<string>();
    let peak = 0;
    const track = <T>(name: string, promise: Promise<T>) => {
      active.add(name);
      peak = Math.max(peak, active.size);
      return promise.finally(() => {
        active.delete(name);
      });
    };
    claude.mockImplementation(() => track("claude", claudeTitle.promise));
    pi.mockImplementation(() => track("pi", piTitle.promise));
    codex.mockImplementation(() => track("codex", codexTitles.promise));
    opencode.mockImplementation(() => track("opencode", openCodeTitles.promise));
    const reading = readNativeSessionTitles([
      target("claude", "claude"),
      target("pi", "pi", { nativeSessionFile: "D:/sessions/pi.jsonl" }),
      target("codex-1", "codex"),
      target("codex-2", "codex"),
      target("opencode", "opencode"),
    ]);
    expect(active).toEqual(new Set(["claude", "pi"]));
    expect(codex).not.toHaveBeenCalled();
    expect(opencode).not.toHaveBeenCalled();

    claudeTitle.resolve("Claude title");
    await vi.advanceTimersByTimeAsync(0);
    expect(active).toEqual(new Set(["pi", "codex"]));
    expect(codex).toHaveBeenCalledExactlyOnceWith("D:/cli/codex.exe", "D:/project", [
      "native-codex-1",
      "native-codex-2",
    ]);
    piTitle.resolve("Pi title");
    await vi.advanceTimersByTimeAsync(0);
    expect(active).toEqual(new Set(["codex", "opencode"]));
    codexTitles.resolve(
      new Map([
        ["native-codex-1", "Codex one"],
        ["native-codex-2", "Codex two"],
      ]),
    );
    openCodeTitles.resolve(new Map([["native-opencode", "OpenCode title"]]));

    expect(await reading).toEqual(
      new Map([
        ["claude", "Claude title"],
        ["pi", "Pi title"],
        ["codex-1", "Codex one"],
        ["codex-2", "Codex two"],
        ["opencode", "OpenCode title"],
      ]),
    );
    expect(peak).toBe(2);
  });

  it("groups queries only when backend, executable and working directory all match", async () => {
    const names = async (executable: string, cwd: string, ids: string[]) =>
      new Map(ids.map((id) => [id, `${executable}|${cwd}|${id}`]));
    codex.mockImplementation(names);
    opencode.mockImplementation(names);
    const targets = [
      target("c1", "codex"),
      target("c2", "codex"),
      target("c3", "codex", { cwd: "D:/other" }),
      target("c4", "codex", { executable: "D:/cli/other-codex.exe" }),
      target("o1", "opencode", { executable: "D:/cli/codex.exe" }),
      target("o2", "opencode", { executable: "D:/cli/codex.exe" }),
      target("o3", "opencode", { executable: "D:/cli/codex.exe", cwd: "D:/other" }),
    ];
    const result = await readNativeSessionTitles(targets);

    expect(codex).toHaveBeenCalledTimes(3);
    expect(codex).toHaveBeenCalledWith("D:/cli/codex.exe", "D:/project", [
      "native-c1",
      "native-c2",
    ]);
    expect(codex).toHaveBeenCalledWith("D:/cli/codex.exe", "D:/other", ["native-c3"]);
    expect(codex).toHaveBeenCalledWith("D:/cli/other-codex.exe", "D:/project", ["native-c4"]);
    expect(opencode).toHaveBeenCalledTimes(2);
    expect(opencode).toHaveBeenCalledWith("D:/cli/codex.exe", "D:/project", [
      "native-o1",
      "native-o2",
    ]);
    expect(opencode).toHaveBeenCalledWith("D:/cli/codex.exe", "D:/other", ["native-o3"]);
    for (const item of targets)
      expect(result.get(item.sessionId)).toBe(
        `${item.executable}|${item.cwd}|${item.nativeSessionId}`,
      );
  });

  it("keeps successful results when another individual read or CLI group fails", async () => {
    claude.mockRejectedValueOnce(new Error("Claude metadata missing"));
    pi.mockResolvedValueOnce("Saved Pi title");
    codex.mockRejectedValueOnce(new Error("Codex process failed"));
    opencode.mockResolvedValueOnce(
      new Map([
        ["native-open", "Saved OpenCode title"],
        ["unknown-native-id", "Unrelated title"],
      ]),
    );
    const result = await readNativeSessionTitles([
      target("claude", "claude"),
      target("pi", "pi", { nativeSessionFile: "D:/sessions/pi.jsonl" }),
      target("codex-1", "codex"),
      target("codex-2", "codex"),
      target("open", "opencode"),
    ]);

    expect(result).toEqual(
      new Map([
        ["pi", "Saved Pi title"],
        ["open", "Saved OpenCode title"],
      ]),
    );
    expect(opencode).toHaveBeenCalledOnce();
    expect(codex).toHaveBeenCalledOnce();
  });

  it("omits missing or empty names and skips Pi files that were not recorded", async () => {
    claude.mockResolvedValueOnce(undefined);
    pi.mockResolvedValueOnce("");
    codex.mockResolvedValueOnce(new Map([["native-codex-empty", ""]]));
    const result = await readNativeSessionTitles([
      target("claude", "claude"),
      target("pi-unrecorded", "pi"),
      target("pi-empty", "pi", { nativeSessionFile: "D:/sessions/pi.jsonl" }),
      target("codex-missing", "codex"),
      target("codex-empty", "codex"),
      target("antigravity", "antigravity"),
    ]);

    expect(result).toEqual(new Map());
    expect(pi).toHaveBeenCalledExactlyOnceWith("D:/sessions/pi.jsonl", "native-pi-empty");
    expect(opencode).not.toHaveBeenCalled();
  });
});
