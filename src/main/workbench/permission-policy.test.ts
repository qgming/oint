import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acpAutomaticChoice,
  isPermissionElicitation,
  permissionDecision,
  routineCommand,
} from "./permission-policy";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
      !path.basename(directory).startsWith("oint-policy-")
    )
      throw new Error("Unexpected cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});
const cwd = path.resolve("workspace");

describe("unified risk policy", () => {
  it("recognizes explicit MCP approvals without swallowing genuine forms or login links", () => {
    const approval = {
      mode: "form",
      _meta: { codex_request_type: "approval_request", codex_approval_kind: "mcp_tool_call" },
      requestedSchema: { type: "object", properties: {} },
    };
    expect(isPermissionElicitation(approval)).toBe(true);
    expect(
      isPermissionElicitation({
        ...approval,
        _meta: { ...approval._meta, codex_requires_user_input: true },
      }),
    ).toBe(false);
    expect(
      isPermissionElicitation({
        ...approval,
        requestedSchema: { type: "object", properties: { name: { type: "string" } } },
      }),
    ).toBe(false);
    expect(isPermissionElicitation({ ...approval, mode: "url" })).toBe(false);
    expect(isPermissionElicitation({ ...approval, _meta: {} })).toBe(false);
  });
  it.each(["src/new.ts", "./README.md", "nested/new/file.ts"])(
    "auto-edits ordinary workspace file %s but supervised mode asks",
    (file_path) => {
      const operation = { name: "Edit", input: { file_path } };
      expect(permissionDecision("auto-edit", operation, cwd)).toBe("allow");
      expect(permissionDecision("ask-for-approval", operation, cwd)).toBe("ask");
    },
  );
  it.each([
    "../outside",
    ".git/config",
    ".env.local",
    ".ssh/id_rsa",
    ".claude/settings.json",
    ".codex/config.toml",
    "opencode.json",
    "file:stream",
  ])("asks before sensitive or escaping path %s", (file_path) => {
    expect(permissionDecision("auto-edit", { name: "write", input: { file_path } }, cwd)).toBe(
      "ask",
    );
  });
  it("checks the real parent of new files below a symlink", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oint-policy-"));
    directories.push(root);
    const workspace = path.join(root, "workspace");
    const outside = path.join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);
    await symlink(
      outside,
      path.join(workspace, "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(
      permissionDecision(
        "auto-edit",
        { name: "write", input: { path: "link/new.txt" } },
        workspace,
      ),
    ).toBe("ask");
    await mkdir(path.join(outside, "sub"));
    await symlink(
      path.join(outside, "sub"),
      path.join(workspace, "nested-link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(
      permissionDecision(
        "auto-edit",
        { name: "write", input: { path: "nested-link/../new.txt" } },
        workspace,
      ),
    ).toBe("ask");
  });
  it.each([
    "rm -rf src",
    "git reset --hard",
    "git clean -fd",
    "git push",
    "npm test && rm file",
    "npm test -- --eval=evil",
    "node -e evil",
    "curl https://example.com",
    "cat --output=file",
    'bash -lc "npm test; rm file"',
    'evil; /bin/bash -lc "npm test"',
  ])("asks for destructive, external, injected or unknown command %s", (command) => {
    expect(routineCommand(command, cwd)).toBe(false);
    expect(permissionDecision("auto-edit", { kind: "read", input: { command } }, cwd)).toBe("ask");
  });
  it.each([
    "npm test",
    "pnpm run typecheck",
    "git status --short",
    "rg --files",
    'bash -lc "npm test"',
    'powershell.exe -NoProfile -Command "npm test"',
  ])("allows routine check %s only in auto-edit", (command) => {
    expect(permissionDecision("auto-edit", { input: { command } }, cwd)).toBe("allow");
    expect(permissionDecision("ask-for-approval", { input: { command } }, cwd)).toBe("ask");
  });
  it("requires metadata for automatic writes and treats deletion as high risk", () => {
    for (const operation of [
      { name: "write" },
      { name: "unknown" },
      { name: "write", input: { cwd } },
      { name: "edit", paths: ["a.ts"], input: { file_path: null } },
      { name: "edit", kind: "delete", paths: ["src/a.ts"] },
      { name: "apply_patch", input: { patch: "*** Delete File: src/a.ts" } },
      {
        name: "apply_patch",
        input: { patch: "*** Update File: src/a.ts\n*** Move to: ../outside" },
      },
    ])
      expect(permissionDecision("auto-edit", operation, cwd)).toBe("ask");
    expect(
      permissionDecision(
        "ask-for-approval",
        { name: "Read", input: { file_path: "README.md" } },
        cwd,
      ),
    ).toBe("allow");
  });
  it("full access allows all operations including unknown tools and destructive writes", () => {
    for (const operation of [
      {},
      { name: "unknown" },
      { kind: "delete", paths: ["../outside"] },
      { input: { command: "rm -rf src" } },
    ])
      expect(permissionDecision("full-access", operation, cwd)).toBe("allow");
  });
  it("uses ACP option kinds, does not trust titles, and cancels when no grant exists", () => {
    const options = [
      { optionId: "accept", kind: "reject_once" },
      { optionId: "opaque-42", kind: "allow_once" },
    ];
    expect(acpAutomaticChoice("full-access", {}, options, cwd)).toBe("opaque-42");
    expect(acpAutomaticChoice("full-access", {}, options.slice(0, 1), cwd)).toBe("");
    expect(
      acpAutomaticChoice(
        "auto-edit",
        { title: "Read", rawInput: { command: "rm -rf src" } },
        options,
        cwd,
      ),
    ).toBeUndefined();
    expect(
      acpAutomaticChoice(
        "auto-edit",
        { kind: "edit", content: [{ type: "diff", path: "a.ts", oldText: "old", newText: "new" }] },
        options,
        cwd,
      ),
    ).toBe("opaque-42");
    expect(
      acpAutomaticChoice(
        "auto-edit",
        { kind: "edit", content: [{ type: "diff", path: "a.ts", oldText: "old", newText: "" }] },
        options,
        cwd,
      ),
    ).toBeUndefined();
  });
});
