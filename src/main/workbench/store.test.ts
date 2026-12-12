import { mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultWorkbenchSettings, validateSettings, WorkbenchStore } from "./store";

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
  it("loads legacy appearance settings and persists independent light and dark palettes", async () => {
    const { store, data } = await fixture();
    delete data.settings.themeStyles;
    await store.save(data);
    expect((await store.load()).settings.themeStyles).toBeUndefined();
    data.settings.themeStyles = { light: "sand", dark: "blue" };
    await store.save(data);
    expect((await store.load()).settings.themeStyles).toEqual({ light: "sand", dark: "blue" });
  });

  it("accepts partial palette preferences and rejects invalid settings before saving", () => {
    const settings = defaultWorkbenchSettings();
    expect(() => validateSettings({ ...settings, themeStyles: { dark: "green" } })).not.toThrow();
    for (const themeStyles of [null, [], "blue", { light: "unknown" }, { dark: 1 }])
      expect(() => validateSettings({ ...settings, themeStyles })).toThrow("工作台设置格式无效");
  });

  it("persists archive timestamps and rejects invalid archive metadata", async () => {
    const { store, data } = await fixture();
    data.projects.push({ id: "project", name: "test", path: store.directory, createdAt: 1 });
    data.sessions.push({
      id: "archived",
      projectId: "project",
      title: "Archived task",
      titleSource: "manual",
      backend: "codex",
      model: "",
      permissionMode: "auto-edit",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
      archivedAt: 1234,
      orchestrationPaused: true,
      messages: [],
    });
    await store.save(data);
    expect((await store.load()).sessions[0]?.archivedAt).toBe(1234);
    const invalid = structuredClone(data);
    invalid.sessions[0]!.archivedAt = "invalid" as never;
    await store.save(invalid);
    await expect(store.load()).rejects.toThrow("会话记录损坏");
    expect(JSON.parse(await readFile(store.filePath, "utf8")).sessions[0].archivedAt).toBe(
      "invalid",
    );
  });

  it("round-trips ordered native activities and validates both nested and legacy notice metadata", async () => {
    const { store, data } = await fixture();
    data.projects.push({ id: "project", name: "test", path: store.directory, createdAt: 1 });
    data.sessions.push({
      id: "session",
      projectId: "project",
      title: "Native history",
      titleSource: "manual",
      backend: "codex",
      model: "",
      permissionMode: "auto-edit",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
      messages: [
        {
          id: "answer",
          role: "assistant",
          text: "BeforeAfter",
          createdAt: 1,
          parts: [
            { type: "text", text: "Before" },
            {
              type: "notice",
              id: "compact",
              notice: {
                kind: "compaction",
                status: "completed",
                backend: "codex",
                detail: "Native success",
              },
            },
            { type: "text", text: "After" },
            ...(["running", "interrupted", "error"] as const).map((status) => ({
              type: "notice" as const,
              id: status,
              notice: { kind: "retry" as const, status },
            })),
          ],
        },
        {
          id: "legacy",
          role: "system",
          text: "Legacy warning",
          createdAt: 1,
          notice: { kind: "warning", detail: "Legacy warning" },
        },
      ],
    });
    await store.save(data);
    expect((await store.load()).sessions[0]!.messages).toEqual(data.sessions[0]!.messages);
    for (const invalidPart of [
      { id: undefined },
      { notice: undefined },
      { notice: { kind: "unknown" } },
      { notice: { kind: "retry", status: "queued" } },
      { notice: { kind: "warning", detail: 42 } },
      { notice: { kind: "retry", backend: "unknown" } },
    ]) {
      const invalid = structuredClone(data);
      Object.assign(invalid.sessions[0]!.messages[0]!.parts![1]!, invalidPart);
      await store.save(invalid);
      await expect(store.load()).rejects.toThrow("消息记录损坏");
    }
    const invalid = structuredClone(data);
    Object.assign(invalid.sessions[0]!.messages[1]!.notice!, { status: "unknown" });
    await store.save(invalid);
    await expect(store.load()).rejects.toThrow("消息记录损坏");
  });

  it("migrates team members to independent sessions and preserves their own delegation", async () => {
    const { store, data } = await fixture();
    data.projects.push({ id: "p", name: "test", path: store.directory, createdAt: 1 });
    const base = {
      projectId: "p",
      backend: "codex" as const,
      title: "test",
      titleSource: "manual" as const,
      createdAt: 1,
      updatedAt: 1,
      status: "idle" as const,
      model: "",
      permissionMode: "auto-edit",
      messages: [{ id: "history", role: "user" as const, text: "Keep this history", createdAt: 1 }],
    };
    data.sessions.push(
      { ...base, id: "lead", teamId: "team", teamRole: "lead" },
      {
        ...base,
        id: "member",
        parentSessionId: "lead",
        teamId: "team",
        teamRole: "teammate",
        permissionCeiling: 1,
        pendingMessages: [
          {
            id: "queued",
            text: "Keep this input",
            attachments: [],
            createdAt: 1,
            taskId: "old-receipt",
          },
        ],
        turns: [{ id: "turn", createdAt: 1, status: "completed", taskId: "old-receipt" }],
      },
      { ...base, id: "child", parentSessionId: "member" },
    );
    const task = {
      parentTurnId: "turn",
      attemptId: "attempt",
      requestId: "request",
      backend: "codex" as const,
      task: "test",
      status: "completed" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    data.tasks.push(
      {
        ...task,
        id: "old-receipt",
        parentSessionId: "lead",
        childSessionId: "member",
        notification: "pending",
      },
      { ...task, id: "owned-task", parentSessionId: "member", childSessionId: "child" },
    );
    data.teams.push({
      id: "team",
      projectId: "p",
      leadSessionId: "lead",
      name: "Team",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      members: ["lead", "member"].map((id) => ({
        id,
        sessionId: id,
        name: id,
        role: id === "lead" ? "lead" : "teammate",
        backend: "codex",
        model: "",
        status: "idle",
        joinedAt: 1,
        lastActiveAt: 1,
      })),
    });
    await store.save(data);
    const restored = await store.load();
    expect(restored.sessions[1]?.parentSessionId).toBeUndefined();
    expect(restored.sessions[1]?.teamLeadSessionId).toBe("lead");
    expect(restored.sessions[1]?.permissionCeiling).toBe(1);
    expect(restored.sessions[1]?.messages).toEqual(base.messages);
    expect(restored.sessions[1]?.pendingMessages?.[0]).toMatchObject({ text: "Keep this input" });
    expect(restored.sessions[1]?.pendingMessages?.[0]?.taskId).toBeUndefined();
    expect(restored.sessions[1]?.turns?.[0]?.taskId).toBeUndefined();
    expect(restored.sessions[2]?.parentSessionId).toBe("member");
    expect(restored.tasks.map((item) => item.id)).toEqual(["owned-task"]);
    await store.save(restored);
    expect(await store.load()).toEqual(restored);
  });

  it("migrates native modes and staged settings while preserving read-only and custom policies", async () => {
    const { store, data } = await fixture();
    delete data.settings.defaultPermissionMode;
    data.settings.backends.claude.permissionMode = "acceptEdits";
    data.settings.backends.codex.permissionMode = ":full-access";
    data.settings.backends.pi.permissionMode = "";
    data.projects.push({ id: "p", name: "test", path: store.directory, createdAt: 1 });
    const session = {
      projectId: "p",
      title: "test",
      titleSource: "default" as const,
      createdAt: 1,
      updatedAt: 1,
      status: "idle" as const,
      model: "",
      messages: [],
    };
    data.sessions.push(
      {
        ...session,
        id: "s",
        backend: "claude",
        permissionMode: "bypassPermissions",
        pendingConfiguration: {
          backend: "codex",
          model: "",
          permissionMode: ":approve-for-me",
          reasoningEffort: "",
        },
      },
      {
        ...session,
        id: "readonly",
        backend: "opencode",
        permissionMode: "",
        permissionCeiling: 0,
        agent: "plan",
        pendingConfiguration: { model: "", permissionMode: "", reasoningEffort: "", agent: "plan" },
      },
      { ...session, id: "custom", backend: "codex", permissionMode: "my-custom-profile" },
    );
    await store.save(data);
    const restored = await store.load();
    expect(restored.settings.defaultPermissionMode).toBe("auto-edit");
    expect(restored.settings.backends.claude.permissionMode).toBe("auto-edit");
    expect(restored.settings.backends.codex.permissionMode).toBe("full-access");
    expect(restored.settings.backends.pi.permissionMode).toBe("auto-edit");
    expect(restored.sessions[0]).toMatchObject({
      permissionMode: "full-access",
      pendingConfiguration: { permissionMode: "auto-edit" },
    });
    expect(restored.sessions[1]).toMatchObject({
      permissionMode: "",
      permissionCeiling: 0,
      agent: "plan",
      pendingConfiguration: { permissionMode: "" },
    });
    expect(restored.sessions[2]?.permissionMode).toBe("my-custom-profile");
    await store.save(restored);
    expect((await store.load()).sessions).toEqual(restored.sessions);
  });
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
