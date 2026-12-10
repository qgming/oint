import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BackendInfo, BackendOptions } from "@/shared/workbench";
import {
  BackendMetadataCache,
  backendMetadataCache,
  configureBackendMetadataCache,
} from "./backend-metadata-cache";

const directories: string[] = [];
const OPTIONS: BackendOptions = {
  models: [{ id: "native-model", label: "Native model", reasoningEfforts: ["low", "high"] }],
  permissionModes: [{ id: "default", label: "Default" }],
  defaultModel: "native-model",
  defaultPermission: "default",
};

async function directory() {
  const target = await mkdtemp(path.join(os.tmpdir(), "oint-metadata-cache-"));
  directories.push(target);
  return target;
}

afterEach(async () => {
  configureBackendMetadataCache(undefined);
  for (const target of directories.splice(0)) {
    const resolved = path.resolve(target);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-metadata-cache-")
    )
      throw new Error("Unexpected metadata cache cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("persistent backend metadata cache", () => {
  it("persists a successful context immediately and restores it after reopening", async () => {
    const target = await directory();
    const cache = await BackendMetadataCache.open(target, { now: () => 10_000 });
    expect(await cache.put("options", "project", "identity", OPTIONS)).toBe(true);
    expect(JSON.parse(await readFile(cache.filePath, "utf8"))).toMatchObject({
      schemaVersion: 1,
      entries: [{ kind: "options", key: "project", identity: "identity", updatedAt: 10_000 }],
    });
    const reopened = await BackendMetadataCache.open(target, { now: () => 10_010 });
    expect(reopened.peek("options", "project")).toEqual({
      kind: "options",
      key: "project",
      identity: "identity",
      value: OPTIONS,
      updatedAt: 10_000,
      lastUsedAt: 10_010,
    });
    await reopened.close();
    expect(JSON.parse(await readFile(reopened.filePath, "utf8")).entries[0].lastUsedAt).toBe(
      10_010,
    );
  });

  it("isolates returned values and preserves optional native model and agent fields", async () => {
    const cache = await BackendMetadataCache.open(await directory());
    const value: BackendOptions = {
      ...OPTIONS,
      models: [
        {
          ...OPTIONS.models[0]!,
          aliases: ["resolved-model"],
          defaultReasoningEffort: "high",
          supportsAutoMode: true,
          description: "Public description",
        },
      ],
      agentModes: [{ id: "plan", label: "Plan" }],
      defaultAgent: "plan",
      defaultReasoningEffort: "high",
    };
    await cache.put("options", "key", "identity", value);
    const first = cache.peek("options", "key")!;
    first.value.models.splice(0);
    expect(cache.peek("options", "key")?.value).toEqual(value);
    const entries = cache.entries("options");
    entries[0]!.value.models.splice(0);
    expect(cache.peek("options", "key")?.value.models).toHaveLength(1);
  });

  it("allowlists public display data and never stores native credentials or ephemeral errors", async () => {
    const target = await directory();
    const cache = await BackendMetadataCache.open(target);
    const value = {
      ...OPTIONS,
      models: [{ ...OPTIONS.models[0]!, headers: { Authorization: "private-model-header" } }],
      env: { SECRET: "private-environment" },
      authentication: "private-authentication",
      metadata: {
        identity: "private-metadata-identity",
        updatedAt: 10_000,
        stale: true,
        error: "private-error",
        refreshing: true,
      },
    };
    await cache.put("options", "options", "identity", value);
    const commandsWithSecret = {
      commands: [
        {
          name: "native",
          invocation: "/native",
          description: "Native command",
          kind: "skill" as const,
          aliases: ["/alias"],
          path: path.join(target, "skill.md"),
          scope: "project" as const,
          shortDescription: "Short",
          argumentHint: "[file]",
          secret: "private-command-secret",
        },
      ],
    };
    await cache.put("commands", "commands", "identity", commandsWithSecret);
    const source = await readFile(cache.filePath, "utf8");
    expect(source).not.toMatch(/private-|Authorization|authentication|refreshing|"env"/);
    expect(cache.peek("commands", "commands")?.value.commands[0]).toMatchObject({
      invocation: "/native",
      aliases: ["/alias"],
      scope: "project",
      shortDescription: "Short",
      argumentHint: "[file]",
    });
  });

  it("persists only successful installations including their confirmed public identity", async () => {
    const target = await directory();
    const cache = await BackendMetadataCache.open(target);
    const info: BackendInfo & { catalogIdentity: string } = {
      id: "pi",
      label: "Pi",
      path: path.join(target, "pi.exe"),
      version: "1.8.0",
      available: true,
      detecting: true,
      catalogIdentity: "confirmed-installation",
      capabilities: { images: true, resume: true, delegation: true },
    };
    await cache.put("installation", "pi", "fingerprint", info);
    expect(cache.peek("installation", "pi")?.value).toMatchObject({
      catalogIdentity: "confirmed-installation",
      available: true,
    });
    expect(cache.peek("installation", "pi")?.value.detecting).toBeUndefined();
    await expect(
      cache.put("installation", "pi", "missing", { ...info, available: false }),
    ).rejects.toThrow("Invalid CLI metadata cache value");
    expect(cache.peek("installation", "pi")?.identity).toBe("fingerprint");
  });

  it("ignores missing, malformed and incompatible caches while leaving history intact", async () => {
    const target = await directory();
    const history = path.join(target, "workbench.json");
    await writeFile(history, "authoritative-history");
    const empty = await BackendMetadataCache.open(target);
    expect(empty.entries("options")).toEqual([]);
    for (const content of ["{broken", JSON.stringify({ schemaVersion: 99, entries: [] }), "null"]) {
      await writeFile(empty.filePath, content);
      const cache = await BackendMetadataCache.open(target);
      expect(cache.entries("options")).toEqual([]);
      expect(await readFile(history, "utf8")).toBe("authoritative-history");
    }
  });

  it("drops invalid entries independently instead of discarding good metadata", async () => {
    const target = await directory();
    const cache = await BackendMetadataCache.open(target, { now: () => 100 });
    await cache.put("options", "good", "identity", OPTIONS);
    const data = JSON.parse(await readFile(cache.filePath, "utf8"));
    data.entries.push(
      { ...data.entries[0], key: "bad", value: { ...OPTIONS, models: [{ id: 5, label: "bad" }] } },
      { ...data.entries[0], key: "future", updatedAt: 1_000_000_000 },
    );
    await writeFile(cache.filePath, JSON.stringify(data));
    const reopened = await BackendMetadataCache.open(target, { now: () => 100 });
    expect(reopened.entries("options").map((entry) => entry.key)).toEqual(["good"]);
  });

  it("bounds entries and evicts least recently used contexts", async () => {
    let at = 100;
    const cache = await BackendMetadataCache.open(await directory(), {
      maxEntries: 2,
      now: () => at,
    });
    await cache.put("options", "first", "one", OPTIONS);
    at++;
    await cache.put("options", "second", "two", OPTIONS);
    at++;
    cache.peek("options", "first");
    at++;
    await cache.put("options", "third", "three", OPTIONS);
    expect(
      cache
        .entries("options")
        .map((entry) => entry.key)
        .sort(),
    ).toEqual(["first", "third"]);
    expect(JSON.parse(await readFile(cache.filePath, "utf8")).entries).toHaveLength(2);
  });

  it("bounds total disk bytes and rejects oversized input without parsing it", async () => {
    const target = await directory();
    const cache = await BackendMetadataCache.open(target, { maxBytes: 700 });
    for (let index = 0; index < 4; index++)
      await cache.put("options", `context-${index}`, "identity", OPTIONS);
    expect((await stat(cache.filePath)).size).toBeLessThanOrEqual(700);
    await writeFile(cache.filePath, "x".repeat(701));
    expect((await BackendMetadataCache.open(target, { maxBytes: 700 })).entries("options")).toEqual(
      [],
    );
  });

  it("evicts long unused contexts while a recently read context survives reopening", async () => {
    let at = 100;
    const target = await directory();
    const cache = await BackendMetadataCache.open(target, { maxAge: 20, now: () => at });
    await cache.put("options", "unused", "identity", OPTIONS);
    await cache.put("options", "active", "identity", OPTIONS);
    at = 115;
    cache.peek("options", "active");
    await cache.flush();
    at = 125;
    const reopened = await BackendMetadataCache.open(target, { maxAge: 20, now: () => at });
    expect(reopened.peek("options", "unused")).toBeUndefined();
    expect(reopened.peek("options", "active")?.value).toEqual(OPTIONS);
  });

  it("ignores late generations in memory and on disk", async () => {
    const cache = await BackendMetadataCache.open(await directory());
    const old = cache.begin("options", "context");
    const latest = cache.begin("options", "context");
    expect(cache.isCurrent("options", "context", old)).toBe(false);
    expect(await cache.put("options", "context", "fresh", OPTIONS, latest)).toBe(true);
    expect(
      await cache.put("options", "context", "old", { ...OPTIONS, defaultModel: "old" }, old),
    ).toBe(false);
    expect(cache.peek("options", "context")?.identity).toBe("fresh");
    expect(JSON.parse(await readFile(cache.filePath, "utf8")).entries[0].identity).toBe("fresh");
  });

  it("serializes concurrent writes so the last successful result is the persisted one", async () => {
    const cache = await BackendMetadataCache.open(await directory());
    await Promise.all([
      cache.put("options", "context", "first", OPTIONS),
      cache.put("options", "context", "second", { ...OPTIONS, defaultModel: "second" }),
      cache.put("commands", "other", "commands", { commands: [] }),
    ]);
    const reopened = await BackendMetadataCache.open(cache.directory);
    expect(reopened.peek("options", "context")?.identity).toBe("second");
    expect(reopened.peek("commands", "other")?.value.commands).toEqual([]);
  });

  it("keeps successful memory metadata after a failed atomic write and can retry", async () => {
    const target = await directory();
    const blocked = path.join(target, "blocked");
    await writeFile(blocked, "not-a-directory");
    const cache = await BackendMetadataCache.open(blocked);
    await expect(cache.put("options", "context", "identity", OPTIONS)).rejects.toThrow();
    expect(cache.peek("options", "context")?.value).toEqual(OPTIONS);
    await rm(blocked);
    await mkdir(blocked);
    await cache.flush();
    expect(JSON.parse(await readFile(cache.filePath, "utf8")).entries[0].identity).toBe("identity");
  });

  it("invalidates pending generations on close and refuses late results", async () => {
    const cache = await BackendMetadataCache.open(await directory());
    await cache.put("options", "context", "good", OPTIONS);
    const generation = cache.begin("options", "context");
    await cache.close();
    expect(cache.isCurrent("options", "context", generation)).toBe(false);
    expect(await cache.put("options", "context", "late", OPTIONS, generation)).toBe(false);
    expect(cache.begin("options", "context")).toBe(-1);
    expect(JSON.parse(await readFile(cache.filePath, "utf8")).entries[0].identity).toBe("good");
  });

  it("makes explicit runtime configuration available to all native readers", async () => {
    expect(backendMetadataCache()).toBeUndefined();
    const cache = await BackendMetadataCache.open(await directory());
    configureBackendMetadataCache(cache);
    expect(backendMetadataCache()).toBe(cache);
    configureBackendMetadataCache(undefined);
    expect(backendMetadataCache()).toBeUndefined();
  });
});
