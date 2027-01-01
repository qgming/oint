import { expect, open, test, type App, type LayoutTreeNode } from "nsh/test";
import { reuseRows, sameRecord } from "../src/records";
import { conversationRows, createConversationRows, type ConversationRow } from "../src/conversation/conversation-rows";
import { latestWindow, olderWindow, type MessageWindow } from "../src/conversation/message-window";
import type { Message, SessionPage } from "../src/workbench";

type Stats = { reads: number; mounts: number; disposals: number };

async function stats(app: App, button: string): Promise<Stats> {
  await app.press(`id:${button}`);
  return JSON.parse(app.texts().find((text) => text.startsWith("Stats: "))!.slice(7)) as Stats;
}

// Visible <List> row testIDs in visual top-to-bottom order (not source model order).
function rowIds(app: App, prefix: string): string[] {
  const found: { id: string; y: number }[] = [];
  const walk = (nodes: LayoutTreeNode[]) => {
    for (const node of nodes) {
      if (node.testID?.startsWith(prefix) && !node.hidden) found.push({ id: node.testID, y: node.frame.y });
      walk(node.children ?? []);
    }
  };
  walk(app.layoutTree());
  return found.sort((left, right) => left.y - right.y).map((entry) => entry.id);
}

test("native plain-array List mounts only viewport rows and counts indexed item reads", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  const initial = await stats(app, "list-stats");
  expect(initial.mounts > 0 && initial.mounts < 150).toBe(true);
  expect(initial.reads > 0 && initial.reads < 500).toBe(true);
  expect(rowIds(app, "snapshot-row-").length < 100).toBe(true);
  expect(app.shows("id:snapshot-row-appended")).toBe(false);
});

test("native keyed List refreshes content in retained cells when fresh DTOs share keys", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  const before = await stats(app, "keyed-stats");
  await app.press("id:keyed-rebuild");
  await app.waitFor("id:keyed-row-9999");
  const afterRebuild = await stats(app, "keyed-stats");
  expect(afterRebuild.mounts).toBe(before.mounts);
  expect(afterRebuild.disposals).toBe(before.disposals);
  expect(app.texts("id:keyed-row-9999")).toContain("Item 9999");

  await app.press("id:keyed-stream");
  await app.waitFor("text:Stream 1");
  const afterStream = await stats(app, "keyed-stats");
  expect(afterStream.mounts).toBe(before.mounts);
  expect(afterStream.disposals).toBe(before.disposals);
  expect(afterStream.reads).toBeGreaterThan(afterRebuild.reads);
  expect(afterStream.reads - afterRebuild.reads < 10).toBe(true);
  expect(app.texts("id:keyed-row-9999")).toEqual(["Stream 1"]);
});

test("native keyed List moves reverses and slides rows by key without remounting surviving cells", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  await app.press("id:keyed-small");
  await app.waitFor("id:keyed-row-one");
  const before = await stats(app, "keyed-stats");
  expect(rowIds(app, "keyed-row-")).toEqual(["keyed-row-one", "keyed-row-two", "keyed-row-three"]);

  await app.press("id:keyed-reverse");
  await app.waitUntil(() => rowIds(app, "keyed-row-")[0] === "keyed-row-three");
  expect(rowIds(app, "keyed-row-")).toEqual(["keyed-row-three", "keyed-row-two", "keyed-row-one"]);
  expect(app.texts("id:keyed-row-three")).toEqual(["third"]);
  expect(app.texts("id:keyed-row-one")).toEqual(["first"]);
  const afterReverse = await stats(app, "keyed-stats");
  expect(afterReverse.mounts).toBe(before.mounts);
  expect(afterReverse.disposals).toBe(before.disposals);

  // Remove the middle row from the reversed list and confirm keys, not slots.
  await app.press("id:keyed-remove-second");
  await app.waitUntil(() => rowIds(app, "keyed-row-").length === 2);
  expect(rowIds(app, "keyed-row-")).toEqual(["keyed-row-three", "keyed-row-one"]);
  expect(app.shows("id:keyed-row-two")).toBe(false);
});

test("native keyed List moves a row across a 10,000-row array while keeping cells bounded", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  await app.press("id:keyed-scroll-top");
  await app.waitFor("id:keyed-row-0");
  const before = await stats(app, "keyed-stats");

  await app.press("id:keyed-move-front-tail");
  await app.waitFor("id:keyed-row-1");
  await app.waitUntil(() => !app.shows("id:keyed-row-0"));
  const afterMove = await stats(app, "keyed-stats");
  expect(afterMove.mounts - before.mounts < 40).toBe(true);
  expect(rowIds(app, "keyed-row-")[0]).toBe("keyed-row-1");

  // Move "0" (now the tail) back to the front: it returns with its own content.
  await app.press("id:keyed-move-tail-front");
  await app.waitFor("id:keyed-row-0");
  await app.waitUntil(() => rowIds(app, "keyed-row-")[0] === "keyed-row-0");
  expect(app.texts("id:keyed-row-0")).toEqual(["Item 0"]);
  expect(app.texts("id:keyed-row-1")).toEqual(["Item 1"]);
});

test("native plain-array List handles append prepend replace update remove and clear spans", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.press("id:list-small");
  await app.waitFor("id:snapshot-row-one");
  expect(rowIds(app, "snapshot-row-")).toEqual(["snapshot-row-one", "snapshot-row-two", "snapshot-row-three"]);

  await app.press("id:list-small-append");
  await app.waitFor("id:snapshot-row-four-1");
  expect(rowIds(app, "snapshot-row-")).toEqual(["snapshot-row-one", "snapshot-row-two", "snapshot-row-three", "snapshot-row-four-1"]);

  await app.press("id:list-prepend");
  await app.waitFor("id:snapshot-row-pre-1");
  await app.waitUntil(() => rowIds(app, "snapshot-row-")[0] === "snapshot-row-pre-1");
  expect(rowIds(app, "snapshot-row-")).toEqual(["snapshot-row-pre-1", "snapshot-row-one", "snapshot-row-two", "snapshot-row-three", "snapshot-row-four-1"]);
  expect(app.texts("id:snapshot-row-pre-1")).toEqual(["Prepended 1"]);

  await app.press("id:list-replace-first");
  await app.waitFor("id:snapshot-row-changed");
  expect(app.shows("id:snapshot-row-pre-1")).toBe(false);
  expect(app.texts("id:snapshot-row-changed")).toEqual(["Changed first"]);

  await app.press("id:list-update-first");
  await app.waitFor("text:Updated first");
  expect(rowIds(app, "snapshot-row-")[0]).toBe("snapshot-row-changed");
  expect(app.texts("id:snapshot-row-changed")).toEqual(["Updated first"]);

  await app.press("id:list-remove-second");
  await app.waitUntil(() => !app.shows("id:snapshot-row-one") && rowIds(app, "snapshot-row-").length === 4);
  expect(rowIds(app, "snapshot-row-")).toEqual(["snapshot-row-changed", "snapshot-row-two", "snapshot-row-three", "snapshot-row-four-1"]);

  await app.press("id:list-remove-last");
  await app.waitUntil(() => !app.shows("id:snapshot-row-four-1") && rowIds(app, "snapshot-row-").length === 3);
  expect(rowIds(app, "snapshot-row-")).toEqual(["snapshot-row-changed", "snapshot-row-two", "snapshot-row-three"]);

  await app.press("id:list-clear");
  await app.waitUntil(() => rowIds(app, "snapshot-row-").length === 0);
  expect(app.shows("id:snapshot-row-changed")).toBe(false);
});

test("native plain-array List removes a middle key on a 10,000-row list without shifting item content", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  await app.press("id:list-middle");
  await app.waitFor("id:snapshot-row-5000");
  await app.press("id:list-remove-middle");
  await app.waitUntil(() => app.texts("id:snapshot-row-5000").length === 0);
  // Old row 5001 kept its id/content and moved into index 5000.
  expect(app.texts("id:snapshot-row-5001")).toEqual(["Item 5001"]);
  expect(app.shows("id:snapshot-row-9999")).toBe(false);
  await app.press("id:list-last");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.texts("id:snapshot-row-9999")).toEqual(["Item 9999"]);
});

test("native plain-array List prepend keeps the visible tail and its measurements in place", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  const before = await stats(app, "list-stats");
  const layoutBefore = app.layout("id:snapshot-row-9999");
  await app.press("id:list-prepend");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.texts("id:snapshot-row-9999")).toEqual(["Item 9999"]);
  const after = await stats(app, "list-stats");
  expect(after.mounts - before.mounts < 60).toBe(true);
  const layoutAfter = app.layout("id:snapshot-row-9999");
  expect(layoutBefore && layoutAfter && Math.abs(layoutBefore.y - layoutAfter.y) < 1).toBe(true);

  // Prepending moves new content to the start; scrolling there reveals it first.
  await app.press("id:list-first");
  await app.waitFor("id:snapshot-row-pre-1");
  await app.waitUntil(() => rowIds(app, "snapshot-row-")[0] === "snapshot-row-pre-1");
  expect(rowIds(app, "snapshot-row-").slice(0, 3)).toEqual(["snapshot-row-pre-1", "snapshot-row-0", "snapshot-row-1"]);
});

test("native plain-array List skipped snapshots converge to exact rows keys and content", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  const before = await stats(app, "list-stats");
  await app.press("id:list-jump");
  await app.waitFor("text:Jumped tail");
  expect(app.texts("id:snapshot-row-9999")).toEqual(["Jumped tail"]);
  await app.press("id:list-first");
  await app.waitFor("id:snapshot-row-jump-pre");
  await app.waitUntil(() => rowIds(app, "snapshot-row-")[0] === "snapshot-row-jump-pre");
  expect(rowIds(app, "snapshot-row-").slice(0, 4)).toEqual(["snapshot-row-jump-pre", "snapshot-row-1", "snapshot-row-2", "snapshot-row-3"]);
  expect(app.shows("id:snapshot-row-0")).toBe(false);
  const after = await stats(app, "list-stats");
  expect(after.mounts - before.mounts < 150).toBe(true);
});

test("native keyed List skipped snapshots drop removed keys and ignore intermediate-only rows", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  const before = await stats(app, "keyed-stats");
  await app.press("id:keyed-jump");
  await app.press("id:keyed-scroll-top");
  await app.waitFor("id:keyed-row-jump-top");
  await app.waitUntil(() => rowIds(app, "keyed-row-")[0] === "keyed-row-jump-top");
  expect(rowIds(app, "keyed-row-").slice(0, 4)).toEqual(["keyed-row-jump-top", "keyed-row-jump-key", "keyed-row-0", "keyed-row-1"]);
  expect(app.texts("id:keyed-row-jump-key")).toEqual(["Intermediate row"]);

  await app.press("id:keyed-scroll-end");
  await app.waitFor("id:keyed-row-9998");
  expect(app.texts("id:keyed-row-9998")).toEqual(["Item 9998"]);
  expect(app.shows("id:keyed-row-9999")).toBe(false);
  const after = await stats(app, "keyed-stats");
  expect(after.mounts - before.mounts < 150).toBe(true);
});

test("native plain-array List recycles cells on scroll while binding the right key and text", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  await app.press("id:list-first");
  await app.waitFor("id:snapshot-row-0");
  await app.scroll("id:snapshot-list", 1_200);
  await app.waitUntil(() => !app.shows("id:snapshot-row-0") && rowIds(app, "snapshot-row-").length > 0);
  const middleRows = rowIds(app, "snapshot-row-");
  expect(middleRows.length > 0 && middleRows.length < 60).toBe(true);
  for (const id of middleRows) {
    const key = id.slice("snapshot-row-".length);
    expect(app.texts(`id:${id}`)).toEqual([`Item ${key}`]);
  }
  await app.press("id:list-last");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.texts("id:snapshot-row-9999")).toEqual(["Item 9999"]);
});

test("reuseRows returns plain unfrozen arrays and preserves row objects across structural edits", () => {
  const items = Array.from({ length: 12 }, (_, index) => ({ id: String(index), text: "original" }));
  for (let start = 0; start <= items.length; start += 1) {
    for (const removedCount of [0, 1, 3]) {
      const incoming = items.map((item) => ({ ...item }));
      incoming.splice(start, removedCount, { id: "inserted", text: "new" });
      const retained = reuseRows(items, incoming, (item) => item.id);
      expect(Array.isArray(retained)).toBe(true);
      expect(Object.getPrototypeOf(retained)).toBe(Array.prototype);
      expect(Object.isFrozen(retained)).toBe(false);
      expect(retained.map((row) => row.id)).toEqual(incoming.map((row) => row.id));
      expect(retained).toEqual(incoming);
      for (const row of retained) if (row.id !== "inserted") expect(row).toBe(items[Number(row.id)]);
    }
  }
  expect(reuseRows(items, items.map((item) => ({ ...item })), (item) => item.id)).toBe(items);
  expect(reuseRows(items, items.slice(0, -2), (item) => item.id)).toEqual(items.slice(0, -2));
  const callerOwned = [{ id: "one" }, { id: "two" }, { id: "three" }];
  const retained = reuseRows(callerOwned, [...callerOwned].reverse(), (item) => item.id);
  expect(Object.isFrozen(callerOwned)).toBe(false);
  expect(callerOwned.map((row) => row.id)).toEqual(["one", "two", "three"]);
  callerOwned.reverse();
  expect(callerOwned[0]!.id).toBe("three");
  expect(retained.map((row) => row.id)).toEqual(["three", "two", "one"]);
});

test("record reuse compares own field names even when different fields both contain undefined", () => {
  const previous = { id: "x", old: undefined };
  const incoming = { id: "x", next: undefined };
  expect(sameRecord<object>(previous, incoming)).toBe(false);
  expect(sameRecord<object>(incoming, previous)).toBe(false);
  expect(sameRecord(previous, { ...previous })).toBe(true);
  expect(sameRecord({ id: "x", value: undefined }, { id: "x" })).toBe(false);
  const inherited = Object.create({ next: undefined }) as { id: string; old?: undefined; next?: undefined };
  inherited.id = "x";
  inherited.old = undefined;
  expect(sameRecord(inherited, incoming)).toBe(false);
  expect(reuseRows<{ id: string }>([previous], [incoming], (item) => item.id)[0]).toBe(incoming);
});

test("the complete message pipeline feeds plain row arrays matching full grouping through skipped snapshots and disjoint changes", () => {
  const message = (sequence: number, role: string, turnId: string, text = String(sequence)): Message => ({
    id: "message-" + sequence, sequence, role, createdAt: sequence, turnId, turnStartedAt: 1, turnFinishedAt: null,
    backend: "fixture", turnStatus: "running", toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0,
    contentVersion: 1, text, textBytes: text.length, textTruncated: false,
  });
  const page = (items: Message[], runtimeId = "runtime"): SessionPage => ({
    runtimeId, sessionId: "session", sequence: 1, items, nextBefore: items[0]?.sequence ?? null,
    approvals: [], activeTurnId: "second", lastStatus: "running", error: null,
  });
  const buildRows = createConversationRows();
  let current: MessageWindow | undefined;
  let previousRows: ConversationRow[] = [];
  const check = (next: MessageWindow) => {
    const beforeRows = previousRows;
    const beforeSnapshot = JSON.stringify(beforeRows);
    current = next;
    const rows = buildRows(next.items, next.activeTurnId, next.collaborationState, next.sessionId);
    expect(Array.isArray(rows)).toBe(true);
    expect(Object.getPrototypeOf(rows)).toBe(Array.prototype);
    expect(rows).toEqual(conversationRows(next.items, next.activeTurnId, next.collaborationState, next.sessionId));
    expect(JSON.stringify(beforeRows)).toBe(beforeSnapshot);
    previousRows = rows;
    return rows;
  };
  const initial = [message(5, "user", "first"), message(6, "assistant", "first")];
  const first = check(latestWindow(page(initial)));
  expect(first.map((row) => row.key)).toEqual(["message-5", "response-first"]);
  // Native commit skips two intermediate windows (turn-2 user/tool, then assistant): jump straight to the final tail.
  const skipped1 = latestWindow(page([message(7, "user", "second"), message(8, "tool", "second")]), current);
  const skipped2 = latestWindow(page([message(9, "assistant", "second")]), skipped1);
  const streamedPage = latestWindow(page([message(9, "assistant", "second", "streamed")]), skipped2);
  const streamed = check(streamedPage);
  expect(streamed.length).toBeGreaterThan(first.length);
  expect(streamed[0]).toBe(first[0]);
  expect(streamed[1]).toBe(first[1]);

  const prepended = check(olderWindow(current!, page([message(1, "user", "older"), message(2, "assistant", "older")])));
  expect(current!.atLatest).toBe(false);
  expect(prepended.length).toBeGreaterThan(streamed.length);
  const disjoint = check(latestWindow(page([message(2, "assistant", "older", "older corrected"), message(6, "error", "first", "late failure"), message(9, "assistant", "second", "tail corrected")]), current));
  expect(disjoint.at(-1)?.message.text).toBe("tail corrected");
  expect(current!.atLatest).toBe(false);
  const raw = [...current!.items].reverse().filter((item) => item.sequence !== 7);
  raw[0] = { ...raw[0]!, createdAt: 2 };
  check({ ...current!, items: raw });
  const otherSession = check(latestWindow({ ...page([message(20, "assistant", "other")]), sessionId: "other-session", activeTurnId: null }, current));
  expect(otherSession.length).toBe(1);
  const reset = check(latestWindow(page([], "restarted"), current));
  expect(reset).toEqual([]);
  expect(reset).toHaveLength(0);
});

test("native keyed lists update visible content without remounting their cells across 10 streams", async () => {
  const app = await open("./fixtures/keyed-list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:keyed-row-9999");
  const before = await stats(app, "keyed-stats");
  for (let index = 1; index <= 10; index += 1) {
    await app.press("id:keyed-stream");
    await app.waitFor("text:Stream " + index);
  }
  const after = await stats(app, "keyed-stats");
  expect(after.mounts).toBe(before.mounts);
  expect(after.disposals).toBe(before.disposals);
  expect(after.reads - before.reads < 40).toBe(true);
  expect(app.texts("id:keyed-row-9999")).toEqual(["Stream 10"]);
  await app.press("id:keyed-prepend");
  await app.waitFor("id:keyed-row-9999");
  expect(app.shows("id:keyed-row-9999")).toBe(true);
  expect(app.texts("id:keyed-row-9999")).toEqual(["Stream 10"]);
});

test("native plain-array lists read visible items and preserve append replace update and removal behavior", async () => {
  const app = await open("./fixtures/list-source.tsx", { width: 420, height: 600 });
  await app.waitFor("id:snapshot-row-9999");
  const initial = await stats(app, "list-stats");
  expect(initial.mounts > 0 && initial.mounts < 150).toBe(true);
  expect(initial.reads > 0 && initial.reads < 500).toBe(true);
  await app.press("id:list-append");
  await app.waitFor("id:snapshot-row-appended");
  expect(app.texts("id:snapshot-row-appended")).toContain("Appended");
  await app.press("id:list-replace-first");
  await app.press("id:list-first");
  await app.waitFor("id:snapshot-row-changed");
  expect(app.texts()).toContain("Changed first");
  await app.press("id:list-update-first");
  await app.waitFor("text:Updated first");
  expect(app.texts("id:snapshot-row-changed")).toEqual(["Updated first"]);
  await app.press("id:list-remove-last");
  await app.press("id:list-last");
  await app.waitFor("id:snapshot-row-9999");
  expect(app.shows("id:snapshot-row-appended")).toBe(false);
  expect(app.texts("id:snapshot-row-9999")).toEqual(["Item 9999"]);
});
