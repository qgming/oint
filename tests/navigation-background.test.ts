import { expect, test } from "nsh/test";
import { createProjectAndSession, openApp } from "./workbench";

test("background sessions show unread completion interaction and error reminders until viewed", async () => {
  const { app, model, changed } = await openApp();
  await createProjectAndSession(app);
  await app.press("id:navigation-new-session-project-1");
  const background = model.overview.sessions.find((session) => session.id === "session-2")!;
  const row = "navigation-project-session-session-2";

  expect(app.shows(`id:${row}-notice`)).toBe(false);
  background.status = "running";
  changed();
  await app.waitFor(`id:${row}-loading`);
  background.status = "completed";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.shows(`id:${row}-loading`)).toBe(false);
  expect(app.accessibility(`id:${row}`)?.description).toBe("已完成 · 有未查看的完成结果");

  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);
  background.status = "awaitingApproval";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.accessibility(`id:${row}`)?.description).toBe("等待审批 · 需要交互");
  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);

  background.status = "failed";
  changed();
  await app.waitFor(`id:${row}-notice`);
  expect(app.accessibility(`id:${row}`)?.description).toBe("失败 · 异常终止");
  await app.press(`id:${row}`);
  await app.press("id:navigation-project-session-session-3");
  expect(app.shows(`id:${row}-notice`)).toBe(false);
});
