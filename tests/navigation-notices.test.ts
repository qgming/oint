import { expect, test } from "nsh/test";
import { createNavNoticeRegistry, sessionIndicator } from "../src/navigation/notices";
import { statusColor, statusTone } from "../src/design/status-dot";

test("navigation reminders only track status transitions, clear on selection, and ignore deleted or archived sessions", () => {
  const registry = createNavNoticeRegistry();
  const initial = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "running" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(initial).toEqual({ "needs-attention": "attention", "historical-error": "failed" });

  const awaiting = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "awaitingApproval" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(awaiting).toEqual({ "needs-attention": "attention", "historical-error": "failed", running: "attention" });

  const completed = registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "idle" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ]);
  expect(completed).toEqual({ "needs-attention": "attention", "historical-error": "failed", running: "completed" });
  expect(registry.update([
    { id: "old-completed", status: "completed" },
    { id: "running", status: "idle" },
    { id: "archived", status: "idle", archived: true },
    { id: "needs-attention", status: "awaitingApproval" },
    { id: "historical-error", status: "interrupted" },
  ])).toBe(completed);
  expect(registry.update([{ id: "old-completed", status: "completed" }, { id: "running", status: "idle" }, { id: "needs-attention", status: "awaitingApproval" }, { id: "historical-error", status: "interrupted" }], "running")).toEqual({ "needs-attention": "attention", "historical-error": "failed" });
  expect(registry.update([{ id: "old-completed", status: "completed" }])).toEqual({});
});

test("attention and failure states use consistent shared tones and never overlap loading indicators", () => {
  expect(sessionIndicator("running")).toBe("loading");
  expect(sessionIndicator("awaitingApproval", "attention")).toBe("attention");
  expect(sessionIndicator("idle", "failed")).toBe("failed");
  expect(sessionIndicator("idle")).toBeUndefined();
  expect(sessionIndicator("awaitingApproval")).toBeUndefined();
  expect(sessionIndicator("awaitingApproval", undefined, true)).toBeUndefined();
  expect(statusTone("running")).toBe("running");
  expect(statusColor("running")).toBe("bg-blue-500");
  expect(statusColor("completed")).toBe("bg-emerald-500");
  expect(statusColor("awaitingApproval")).toBe("bg-amber-500");
  expect(statusColor("failed")).toBe("bg-destructive");
});

test("navigation hydration avoids false completed reminders and acknowledged interaction stays cleared", () => {
  const registry = createNavNoticeRegistry();
  expect(registry.update([])).toEqual({});
  const hydrated = [{ id: "completed", status: "completed" }, { id: "attention", status: "awaitingApproval" }];
  expect(registry.update(hydrated)).toEqual({ attention: "attention" });
  expect(registry.acknowledge("attention")).toEqual({});
  expect(registry.update(hydrated, "attention")).toEqual({});
  expect(registry.update(hydrated, "completed")).toEqual({});
  expect(registry.update([{ id: "completed", status: "completed" }, { id: "attention", status: "running" }])).toEqual({});
  expect(registry.update(hydrated)).toEqual({ attention: "attention" });
});

test("new idle sessions stay quiet, collaboration children are excluded and cancellation clears attention", () => {
  const registry = createNavNoticeRegistry();
  registry.update([{ id: "existing", status: "idle" }]);
  expect(registry.update([{ id: "existing", status: "idle" }, { id: "new", status: "idle" }])).toEqual({});
  expect(registry.update([{ id: "existing", status: "awaitingApproval" }, { id: "child", status: "failed", collaborationRootId: "existing" }])).toEqual({ existing: "attention" });
  expect(registry.update([{ id: "existing", status: "cancelled" }])).toEqual({});
});
