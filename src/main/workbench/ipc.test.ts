import { beforeEach, describe, expect, it, vi } from "vitest";
import { WORKBENCH_IPC } from "@/shared/workbench";
import { attachmentPreview } from "./io";
import { registerWorkbenchIpc } from "./ipc";
import { projectDiffPatch } from "./project-diff";

const { handles } = vi.hoisted(() => ({
  handles: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      handles.set(name, handler),
  },
}));
vi.mock("./project-diff", async (original) => ({
  ...(await original<typeof import("./project-diff")>()),
  projectDiffPatch: vi.fn(async () => "patch"),
}));
vi.mock("./io", () => ({
  attachmentPreview: vi.fn(async () => "data:image/png;base64,preview"),
  importAttachmentData: vi.fn(),
  importAttachments: vi.fn(),
}));

function setup() {
  const frame = {};
  const contents = { mainFrame: frame };
  const host = { dataDir: "D:\\oint-data", snapshot: () => ({}) };
  registerWorkbenchIpc(
    host as never,
    () => ({ webContents: contents }) as never,
    async () => {},
    {} as never,
  );
  const handler = handles.get(WORKBENCH_IPC.invoke);
  if (!handler) throw new Error("Missing IPC invoke handler");
  return (method: string, ...args: unknown[]) =>
    handler({ sender: contents, senderFrame: frame }, method, ...args);
}

beforeEach(() => vi.clearAllMocks());

describe("optional IPC booleans", () => {
  it.each([undefined, true, false])("preserves the %s diff side", async (staged) => {
    await setup()("projectDiffPatch", "project", "a.txt", undefined, "modified", staged);
    expect(projectDiffPatch).toHaveBeenCalledExactlyOnceWith(
      {},
      "project",
      "a.txt",
      undefined,
      "modified",
      staged,
    );
  });

  it.each([undefined, true, false])("preserves the %s thumbnail option", async (thumbnail) => {
    await setup()("attachmentPreview", "D:\\oint-data\\attachments\\a.png", thumbnail);
    expect(attachmentPreview).toHaveBeenCalledExactlyOnceWith(
      "D:\\oint-data",
      "D:\\oint-data\\attachments\\a.png",
      thumbnail,
    );
  });

  it.each([null, 0, "false", {}])("rejects a nonboolean option: %s", async (invalid) => {
    const invoke = setup();
    await expect(
      invoke("projectDiffPatch", "project", "a.txt", undefined, "modified", invalid),
    ).rejects.toThrow("无效的布尔参数");
    await expect(invoke("attachmentPreview", "a.png", invalid)).rejects.toThrow("无效的布尔参数");
    expect(projectDiffPatch).not.toHaveBeenCalled();
    expect(attachmentPreview).not.toHaveBeenCalled();
  });
});
