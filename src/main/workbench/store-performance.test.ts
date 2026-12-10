import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchPerformance } from "./performance";
import { emptyWorkbenchData, WorkbenchStore } from "./store";

const directories: string[] = [];

async function fixture(diagnostics: WorkbenchPerformance) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oint-store-performance-"));
  directories.push(directory);
  const store = new WorkbenchStore(directory, diagnostics);
  const data = emptyWorkbenchData();
  data.projects.push({ id: "project", name: "private project", path: directory, createdAt: 1 });
  data.sessions.push({
    id: "session",
    projectId: "project",
    title: "private title",
    titleSource: "manual",
    backend: "codex",
    model: "",
    permissionMode: "auto-edit",
    status: "idle",
    createdAt: 1,
    updatedAt: 1,
    messages: [{ id: "message", role: "user", text: "private conversation text", createdAt: 1 }],
  });
  return { store, data };
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
      !path.basename(resolved).startsWith("oint-store-performance-")
    )
      throw new Error("Unexpected store performance cleanup target");
    await rm(resolved, { recursive: true, force: true });
  }
});

describe("workbench store performance phases", () => {
  it("measures the real persistence phases with numerical sizes and preserves complete messages", async () => {
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    const { store, data } = await fixture(diagnostics);
    await store.save(data);
    expect(await store.load()).toEqual(data);
    const report = diagnostics.snapshot();
    expect(report.metrics["store.load.parse"]?.dimensions.bytes?.last).toBe(
      (await stat(store.filePath)).size,
    );
    expect(report.metrics["store.load.validate"]?.count).toBe(1);
    expect(report.metrics["store.load.validate.final"]?.count).toBe(1);
    expect(report.metrics["store.load.migrate.teams"]?.count).toBe(1);
    expect(report.metrics["store.load.migrate.permissions"]?.count).toBe(1);
    expect(report.metrics["store.save.serialize"]?.count).toBe(1);
    expect(report.metrics["store.save.write"]?.dimensions.sessions?.last).toBe(1);
    expect(report.metrics["store.save.queue_depth"]?.dimensions.active?.max).toBe(1);
    expect(report.metrics["store.save.queue_depth"]?.dimensions.waiting?.last).toBe(0);
    expect(report.counters["store.save.enqueued"]).toBe(1);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("private");
    expect(serialized).not.toContain(store.directory);
  });

  it("keeps queued save snapshots independent of later streamed mutations", async () => {
    const diagnostics = new WorkbenchPerformance({ enabled: true });
    const { store, data } = await fixture(diagnostics);
    data.revision = 1;
    const first = store.save(data);
    data.revision = 2;
    data.sessions[0]!.messages[0]!.text = "second snapshot";
    const second = store.save(data);
    data.revision = 3;
    data.sessions[0]!.messages[0]!.text = "later streamed mutation";
    await Promise.all([first, second]);
    await store.flush();
    const restored = await store.load();
    expect(restored.revision).toBe(2);
    expect(restored.sessions[0]!.messages[0]!.text).toBe("second snapshot");
    expect(diagnostics.snapshot().metrics["store.save.queue_depth"]?.dimensions.waiting?.max).toBe(
      2,
    );
    expect(diagnostics.snapshot().metrics["store.save.queue_depth"]?.dimensions.active?.max).toBe(
      1,
    );
    expect(await readdir(store.directory)).toEqual(["workbench.json"]);
  });

  it("does not collect sizes, sample clocks or emit diagnostic files during ordinary storage", async () => {
    const now = vi.fn(() => 1);
    const wallClock = vi.fn(() => 1);
    const diagnostics = new WorkbenchPerformance({ enabled: false, now, wallClock });
    const { store, data } = await fixture(diagnostics);
    await store.save(data);
    expect(await store.load()).toEqual(data);
    expect(now).not.toHaveBeenCalled();
    expect(wallClock).not.toHaveBeenCalled();
    expect(diagnostics.snapshot()).toMatchObject({ metrics: {}, counters: {} });
    expect(await readdir(store.directory)).toEqual(["workbench.json"]);
  });
});
