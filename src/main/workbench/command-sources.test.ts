import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandSourceWatcher } from "./command-sources";

const directories: string[] = [];
const watchers: CommandSourceWatcher[] = [];
afterEach(async () => {
  for (const watcher of watchers.splice(0)) watcher.close();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-command-sources-")
    )
      throw new Error("Unexpected fixture path");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-command-sources-"));
  directories.push(directory);
  const changed = vi.fn();
  const watcher = new CommandSourceWatcher(changed, 40);
  watchers.push(watcher);
  return { directory, changed, watcher };
}

describe("native command resource watching", () => {
  it("ignores unrelated files, debounces resource edits and stops after close", async () => {
    const { directory, watcher, changed } = await fixture();
    const resource = path.join(directory, "command.md");
    await writeFile(resource, "first");
    await watcher.update([{ path: resource, directory: false }]);
    await writeFile(path.join(directory, "unrelated.txt"), "ignored");
    await delay(150);
    expect(changed).not.toHaveBeenCalled();
    await writeFile(resource, "updated");
    await writeFile(resource, "updated again");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    await delay(100);
    expect(changed).toHaveBeenCalledOnce();
    watcher.close();
    await writeFile(resource, "after close");
    await delay(150);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("follows missing resource directories through creation, nested edits and recreation", async () => {
    const { directory, watcher, changed } = await fixture();
    const resource = path.join(directory, ".pi", "prompts");
    const sources = [{ path: resource, directory: true }];
    await watcher.update(sources);
    await mkdir(resource, { recursive: true });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await watcher.update(sources);
    changed.mockClear();
    const nested = path.join(resource, "nested");
    await mkdir(nested);
    await writeFile(path.join(nested, "command.md"), "native");
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await delay(100);
    changed.mockClear();
    await rename(path.join(nested, "command.md"), path.join(nested, "renamed.md"));
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await delay(100);
    changed.mockClear();
    await rm(resource, { recursive: true });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await watcher.update(sources);
    changed.mockClear();
    await mkdir(resource);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await watcher.update(sources);
    changed.mockClear();
    await writeFile(path.join(resource, "new.md"), "new native command");
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });
});
