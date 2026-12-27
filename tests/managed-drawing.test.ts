import { expect, open, test } from "nsh/test";
import { createProjectAndSession, fakeWorkbench } from "./workbench";

// Real rasterization is covered by tests/.native/drawing-board.test.ts.
// Here the fixture supplies its result to the open board's real import callback.
test("managed-agent drawing stays in its draft across tab unmounts and sends only to that agent", async () => {
  const { model, modules } = fakeWorkbench();
  {
    model.overview.sessions.push({
      id: "drawing-child", projectId: "project-1", title: "Drawing worker",
      backend: "claude", model: "", permissionMode: "ask-for-approval", reasoningEffort: "",
      sessionMode: "default", executionMode: "native", status: "idle",
      createdAt: 1, updatedAt: 1, archived: false, collaborationRootId: "session-2",
    });
    model.collaborations.set("session-2", {
      root: "session-2",
      agents: [{
        id: "drawing-child", parent: "session-2", name: "Drawing worker",
        backend: "claude", model: "", cwd: "", role: "worker", group: "", status: "idle",
        member: false, stopped: false, lastReadSeq: 0, lastWokenSeq: 0, lastActivityAt: 0,
      }],
      tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [], nativeAgents: [],
    });
  }
  const app = await open("./fixtures/managed-drawing-app.tsx", { width: 1180, height: 780, modules });
  await app.waitFor("id:empty-state");
  await createProjectAndSession(app);
  await app.type("id:message-input", "Keep this main-session draft");
  await app.press("id:inspector-choose-agents");
  await app.waitFor("id:agent-row-drawing-child");
  await app.press("id:agent-row-drawing-child");
  await app.waitFor("id:agent-detail-tab");
  await app.press("id:composer-attach");
  await app.press("id:composer-attach-drawing");
  await app.waitUntil(() => model.importedAttachments.length === 1 || app.shows("id:drawing-error"), { timeout: 15000 });
  expect(app.texts("id:drawing-error").join("")).toBe("");
  await app.waitFor("id:drawing-board", { state: "gone" });
  const attachment = model.importedAttachments[0]!;
  expect(attachment.mediaType).toBe("image/png");
  expect(attachment.size).toBeGreaterThan(8);
  await app.waitFor(`id:composer-attachments-image-${attachment.id}`);

  // The managed tab unmounts when the main session becomes active.
  await app.press("id:workspace-tab-session:session-2");
  await app.waitFor("id:message-list");
  expect(app.value("id:message-input")).toBe("Keep this main-session draft");
  expect(app.shows("id:composer-attachments")).toBe(false);
  await app.press("id:workspace-tab-agent:drawing-child");
  await app.waitFor("id:agent-detail-tab");
  await app.waitFor(`id:composer-attachments-image-${attachment.id}`);
  await app.press("id:send-message");
  await app.waitUntil(() => model.startRequests.length === 1);
  expect(model.startRequests[0]).toMatchObject({ sessionId: "drawing-child", text: "", attachments: [attachment] });
  expect(model.messages.get("session-2") ?? []).toHaveLength(0);
  expect(model.messages.get("drawing-child")?.find((message) => message.role === "user")?.attachments).toEqual([attachment]);
});
