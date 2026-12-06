import { mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchStore } from "./store";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const directories: string[] = [];
const replace = vi.mocked(rename);
afterEach(async () => {
  replace.mockReset();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  replace.mockImplementation(fs.rename);
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-store-"));
  directories.push(directory);
  const store = new WorkbenchStore(directory);
  const data = await store.load();
  await store.save(data);
  replace.mockClear();
  return { store, data, original: await readFile(store.filePath, "utf8") };
}

describe("atomic workbench snapshots", () => {
  it.skipIf(process.platform !== "win32")(
    "retries transient Windows sharing failures without deleting the old snapshot",
    async () => {
      const { store, data, original } = await fixture();
      for (const code of ["EPERM", "EBUSY", "EACCES"])
        replace.mockImplementationOnce(async () => {
          expect(await readFile(store.filePath, "utf8")).toBe(original);
          throw Object.assign(new Error("File temporarily locked"), { code });
        });
      data.revision = 1;
      await store.save(data);
      expect(replace).toHaveBeenCalledTimes(4);
      expect((await store.load()).revision).toBe(1);
      expect(await readdir(store.directory)).toEqual(["workbench.json"]);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "bounds lock retries, preserves the original and allows a later save",
    async () => {
      const { store, data, original } = await fixture();
      const locked = Object.assign(new Error("File stays locked"), { code: "EPERM" });
      replace.mockRejectedValue(locked);
      data.revision = 1;
      await expect(store.save(data)).rejects.toBe(locked);
      expect(replace).toHaveBeenCalledTimes(6);
      expect(await readFile(store.filePath, "utf8")).toBe(original);
      expect(await readdir(store.directory)).toEqual(["workbench.json"]);
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      replace.mockImplementation(fs.rename);
      await store.save(data);
      expect((await store.load()).revision).toBe(1);
    },
  );

  it("reports other filesystem errors immediately and removes only the temporary file", async () => {
    const { store, data, original } = await fixture();
    const failure = Object.assign(new Error("I/O failure"), { code: "EIO" });
    replace.mockRejectedValue(failure);
    data.revision = 1;
    await expect(store.save(data)).rejects.toBe(failure);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(await readFile(store.filePath, "utf8")).toBe(original);
    expect(await readdir(store.directory)).toEqual(["workbench.json"]);
  });
});
