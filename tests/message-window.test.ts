import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { Attachment, Message, SessionPage } from "../src/workbench";
import { createMessageHistory } from "../src/conversation/message-history";
import { fillLatestGap, latestWindow, mergeMessages, olderWindow, refreshCachedActivity, type MessageWindow } from "../src/conversation/message-window";

setLocale("zh-CN");

function page(items: SessionPage["items"], nextBefore: number | null): SessionPage {
  return {
    runtimeId: "runtime", sequence: 1, sessionId: "session", items, nextBefore, approvals: [],
    activeTurnId: null, lastStatus: "idle", error: null,
  };
}

function message(sequence: number, text: string): SessionPage["items"][number] {
  return {
    id: "m" + sequence, sequence, role: "assistant", createdAt: sequence, turnId: "turn-1",
    turnStartedAt: 1, turnFinishedAt: null, backend: "fixture", turnStatus: "running",
    toolName: "", toolStatus: "", toolInput: "", toolInputBytes: 0, contentVersion: 1,
    text, textBytes: text.length, textTruncated: false,
  };
}

test("reuses messages when fresh attachment arrays are empty or omitted", () => {
  const saved = { ...message(1, "text"), attachments: [] };
  const current = [saved];
  expect(mergeMessages(current, [{ ...saved, attachments: [] }])).toBe(current);
  expect(mergeMessages(current, [message(1, "text")])).toBe(current);
  const legacy = [message(1, "text")];
  expect(mergeMessages(legacy, [{ ...legacy[0]!, attachments: [] }])).toBe(legacy);
});

test("merges a small latest page without comparing every historical row", () => {
  let sequenceReads = 0;
  const history: Message[] = Array.from({ length: 6_000 }, (_, index) => ({
    ...message(index + 1, "history"),
    get sequence() { sequenceReads += 1; return index + 1; },
  }));
  for (const item of history) Object.freeze(item);
  Object.freeze(history);
  const latest = history.slice(-40).map((item) => ({ ...item }));
  sequenceReads = 0;
  expect(mergeMessages(history, latest)).toBe(history);
  expect(sequenceReads < history.length * 2 + 200).toBe(true);
  sequenceReads = 0;
  latest[39] = { ...latest[39]!, text: "streamed tail" };
  const updated = mergeMessages(history, latest);
  expect(updated[0]).toBe(history[0]);
  expect(updated.at(-1)!.text).toBe("streamed tail");
  expect(sequenceReads < 250).toBe(true);
});

test("lazy message merging preserves unchanged gaps and normalizes unordered pages", () => {
  const current = [message(1, "first"), message(3, "third"), message(5, "fifth")];
  const updated = mergeMessages(current, [message(2, "second"), { ...current[1]!, text: "updated" }]);
  expect(updated.map((item) => item.text)).toEqual(["first", "second", "updated", "fifth"]);
  expect(updated[0]).toBe(current[0]);
  expect(updated[3]).toBe(current[2]);
  expect(mergeMessages([...current].reverse(), [current[1]!]).map((item) => item.sequence)).toEqual([1, 3, 5]);
});

test("merging duplicate sequences keeps the last occurrence and leaves prior snapshots intact", () => {
  const current = [message(3, "old three"), message(1, "first"), message(3, "three")];
  const incoming = [message(4, "old four"), message(2, "second"), message(4, "four")];
  const snapshot = JSON.stringify(current);
  Object.freeze(current);
  Object.freeze(incoming);
  const merged = mergeMessages(current, incoming);
  expect(merged.map((item) => item.text)).toEqual(["first", "second", "three", "four"]);
  expect(merged[0]).toBe(current[1]);
  expect(merged[2]).toBe(current[2]);
  expect(JSON.stringify(current)).toBe(snapshot);
  expect(mergeMessages(current, current).map((item) => item.text)).toEqual(["first", "three"]);
});

test("message ordering is revalidated for mutable arrays and mutable records in frozen arrays", () => {
  const current = [message(1, "first"), message(2, "second"), message(3, "third")];
  expect(mergeMessages(current, [current[2]!])).toBe(current);
  current.reverse();
  expect(mergeMessages(current, [current[1]!]).map((item) => item.sequence)).toEqual([1, 2, 3]);
  const frozen = [message(1, "first"), message(2, "second"), message(3, "third")];
  Object.freeze(frozen);
  expect(mergeMessages(frozen, [frozen[2]!])).toBe(frozen);
  frozen[0]!.sequence = 4;
  expect(mergeMessages(frozen, [message(5, "fifth")]).map((item) => item.sequence)).toEqual([2, 3, 4, 5]);
});

test("merge reuses unchanged rows by reference and leaves prior snapshots intact across insertions and suffix gaps", () => {
  const current = Array.from({ length: 20 }, (_, index) => message(index * 2 + 2, "row"));
  Object.freeze(current);
  const snapshot = [...current];
  for (const sequences of [[1], [41], [10], [9, 10, 11], [2, 3, 22, 23, 40, 41], [6, 30], [5, 20, 33]]) {
    const incoming = sequences.map((sequence) => message(sequence, "updated-" + sequence));
    const expected = [...new Map([...current, ...incoming].map((item) => [item.sequence, item])).values()].sort((left, right) => left.sequence - right.sequence);
    const merged = mergeMessages(current, incoming);
    expect(merged).toEqual(expected);
    expect(merged).not.toBe(current);
    for (let index = 0; index < merged.length; index += 1) {
      const saved = snapshot.find((item) => item.sequence === merged[index]!.sequence && !sequences.includes(item.sequence));
      if (saved) expect(merged[index]).toBe(saved);
    }
    expect(current).toEqual(snapshot);
  }
  expect(mergeMessages(current, [])).toBe(current);
});

test("merging normalizes omitted attachments and preserves own non-attachment field-set differences", () => {
  const base = message(1, "text");
  const explicitUndefined = { ...base, attachments: undefined };
  expect(mergeMessages([base], [explicitUndefined])[0]).toBe(base);
  expect(mergeMessages([explicitUndefined], [base])[0]).toBe(explicitUndefined);
  const withExtra = { ...base, extra: undefined };
  const changed = mergeMessages([withExtra], [base])[0]!;
  expect(changed).not.toBe(withExtra);
  expect(Object.prototype.hasOwnProperty.call(changed, "extra")).toBe(false);
  expect(changed.text).toBe("text");
});

test("reuses unchanged attachment metadata and arrays across message polls", () => {
  const attachment: Attachment = { id: "hash", name: "photo.png", mediaType: "image/png", size: 12, hash: "hash" };
  const saved = { ...message(1, "partial"), attachments: [attachment] };
  const current = [saved];
  expect(mergeMessages(current, [{ ...saved, attachments: [{ ...attachment }] }])).toBe(current);
  const updated = mergeMessages(current, [{ ...saved, text: "completed", attachments: [{ ...attachment }] }]);
  expect(updated[0]?.text).toBe("completed");
  expect(updated[0]?.attachments).toBe(saved.attachments);
  expect(updated[0]?.attachments?.[0]).toBe(attachment);
});

test("retains changed attachment metadata and attachment order", () => {
  const attachment: Attachment = { id: "hash", name: "photo.png", mediaType: "image/png", size: 12, hash: "hash" };
  const saved = { ...message(1, "text"), attachments: [attachment] };
  const current = [saved];
  for (const change of [{ id: "different" }, { name: "renamed.png" }, { mediaType: "image/jpeg" }, { size: 13 }, { hash: "different" }]) {
    const incoming = { ...saved, attachments: [{ ...attachment, ...change }] };
    expect(mergeMessages(current, [incoming])[0]).toBe(incoming);
  }
  const removed = { ...saved, attachments: [] };
  expect(mergeMessages(current, [removed])[0]).toBe(removed);
  const second = { ...attachment, id: "second", hash: "second" };
  const added = { ...saved, attachments: [attachment, second] };
  expect(mergeMessages(current, [added])[0]).toBe(added);
  const reordered = { ...saved, attachments: [second, attachment] };
  expect(mergeMessages([added], [reordered])[0]).toBe(reordered);
});

test("attachment field-set changes are not swallowed when both values are undefined", () => {
  const attachment = { id: "hash", name: "photo.png", mediaType: "image/png", size: 12, hash: "hash", old: undefined };
  const saved = { ...message(1, "text"), attachments: [attachment] };
  const { old: _old, ...fields } = attachment;
  const incoming = { ...saved, attachments: [{ ...fields, next: undefined }] };
  expect(mergeMessages([saved], [incoming])[0]).toBe(incoming);
});

test("merges newly streamed messages without following them to the bottom", () => {
  const current: MessageWindow = {
    ...page([message(1, "first"), message(2, "partial")], 1), atLatest: false,
  };
  const next = latestWindow({
    ...page([message(2, "updated"), message(3, "new output")], 1),
    activeTurnId: "turn-1", lastStatus: "running",
  }, current);
  expect(next.atLatest).toBe(false);
  expect(next.items.map((item) => item.text)).toEqual(["first", "updated", "new output"]);
  expect(next.activeTurnId).toBe("turn-1");
  expect(next.nextBefore).toBe(1);
});

test("keeps refreshed history in place when loading older pages", () => {
  const latest = Array.from({ length: 40 }, (_, index) => message(index + 81, "row"));
  const current = olderWindow({ ...page(latest, 81), atLatest: true }, page(Array.from({ length: 40 }, (_, index) => message(index + 41, "older")), 41));
  const refreshed = latestWindow(page(Array.from({ length: 40 }, (_, index) => message(index + 121, "new")), 121), current);
  expect(refreshed.items[0]?.sequence).toBe(41);
  expect(refreshed.items.at(-1)?.sequence).toBe(160);
  expect(refreshed.items).toHaveLength(120);
  expect(refreshed.atLatest).toBe(false);
});

test("fills multiple skipped message pages without replacing latest turn metadata", async () => {
  const range = (first: number, count: number) => Array.from({ length: count }, (_, index) => message(first + index, "row"));
  const current: MessageWindow = { ...page(range(1, 40), null), atLatest: false };
  const latest: SessionPage = { ...page(range(161, 40), 161), sequence: 4, activeTurnId: "active-turn", lastStatus: "running" };
  const cursors: number[] = [];
  const filled = await fillLatestGap(latest, current, async (before) => {
    cursors.push(before);
    return { ...page(range(before - 40, 40), before - 40), sequence: 1, activeTurnId: null, lastStatus: "completed" };
  });
  expect(cursors).toEqual([161, 121, 81]);
  expect(filled.activeTurnId).toBe("active-turn");
  expect(filled.lastStatus).toBe("running");
  expect(filled.sequence).toBe(4);
  const merged = latestWindow(filled, current);
  expect(merged.items.map((item) => item.sequence)).toEqual(Array.from({ length: 200 }, (_, index) => index + 1));
  expect(merged.nextBefore).toBeNull();
  expect(merged.atLatest).toBe(false);
});

test("overlapping and adjacent windows never fetch an older gap page", async () => {
  let reads = 0;
  const current = page([message(1, "first"), message(2, "second")], null);
  const readOlder = async () => { reads++; return page([], null); };
  const overlapping = page([message(2, "updated"), message(3, "new")], 2);
  const adjacent = page([message(3, "new"), message(4, "newer")], 3);
  expect(await fillLatestGap(overlapping, current, readOlder)).toBe(overlapping);
  expect(await fillLatestGap(adjacent, current, readOlder)).toBe(adjacent);
  expect(reads).toBe(0);
});

test("gap pages that extend loaded history update its exclusive older cursor", async () => {
  const range = (first: number, count: number) => Array.from({ length: count }, (_, index) => message(first + index, "row"));
  const current: MessageWindow = { ...page(range(70, 11), 70), atLatest: false };
  const filled = await fillLatestGap(page(range(101, 20), 101), current, async () => page(range(61, 40), 61));
  const merged = latestWindow(filled, current);
  expect(merged.items.map((item) => item.sequence)).toEqual(Array.from({ length: 60 }, (_, index) => index + 61));
  expect(merged.nextBefore).toBe(61);
});

test("an exhausted gap cursor stops reads even when old messages were removed", async () => {
  let reads = 0;
  const filled = await fillLatestGap(page([message(10, "new")], 10), page([message(1, "old")], null), async () => {
    reads++;
    return page([], null);
  });
  expect(reads).toBe(1);
  expect(filled.nextBefore).toBeNull();
  expect(filled.items.map((item) => item.sequence)).toEqual([10]);
});

test("a repeated gap cursor fails instead of looping forever", async () => {
  let reads = 0;
  let error = "";
  try {
    await fillLatestGap(page([message(10, "new")], 10), page([message(1, "old")], null), async (before) => {
      reads++;
      return page([message(9, "older")], before);
    });
  } catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
  expect(reads).toBe(1);
  expect(error).toBe("消息分页游标未向更早位置推进。");
});

test("refreshes earlier tools in shared pages while preserving latest metadata and middle rows", async () => {
  const items = Array.from({ length: 120 }, (_, index) => ({ ...message(index + 1, "row"), turnStatus: "completed" }));
  items[4] = { ...items[4]!, role: "tool", toolStatus: "running", turnStatus: "running", text: "" };
  items[34] = { ...items[34]!, role: "tool", toolStatus: "queued", turnStatus: "running", text: "" };
  items[36] = { ...items[36]!, role: "tool", toolStatus: "running", turnStatus: "running", text: "" };
  const current: MessageWindow = { ...page(items, null), activeTurnId: "turn-1", atLatest: true };
  const latestState = { root: "session", agents: [], nativeAgents: [], tasks: [], swarm: null, posts: [], nextSeq: 0, mailbox: [], board: [], receipts: [] };
  const latest: SessionPage = { ...page(items.slice(80), 81), sequence: 9, activeTurnId: "turn-1", lastStatus: "running", collaborationState: latestState };
  const cursors: number[] = [];
  const refreshed = await refreshCachedActivity(latest, current, async (before) => {
    cursors.push(before);
    const rows = items.filter((item) => item.sequence < before).slice(-40).map((item) => item.sequence === 5 ? { ...item, toolStatus: "completed", text: "Finished early tool output" } : item.sequence === 35 ? { ...item, toolStatus: "error", text: "Earlier tool failed" } : { ...item, toolStatus: "completed" });
    return { ...page(rows, null), sequence: 10, activeTurnId: null, lastStatus: "completed", collaborationState: { ...latestState, root: "older" } };
  });
  expect(cursors).toEqual([38]);
  expect(refreshed.sequence).toBe(9);
  expect(refreshed.activeTurnId).toBe("turn-1");
  expect(refreshed.lastStatus).toBe("running");
  expect(refreshed.collaborationState).toBe(latestState);
  const merged = latestWindow(refreshed, current);
  expect(merged.items).toHaveLength(120);
  expect(merged.items[4]).toMatchObject({ toolStatus: "completed", text: "Finished early tool output" });
  expect(merged.items[34]).toMatchObject({ toolStatus: "error", text: "Earlier tool failed" });
  expect(merged.items[59]?.sequence).toBe(60);
  expect(merged.atLatest).toBe(true);
  expect(merged.nextBefore).toBeNull();
});

test("refreshes cached terminal turn state immediately even when running queries are throttled", async () => {
  const previous = Array.from({ length: 100 }, (_, index) => ({ ...message(index + 1, "row"), turnStatus: "completed" }));
  previous[1] = { ...previous[1]!, turnStatus: "awaitingApproval" };
  previous[49] = { ...previous[49]!, role: "tool", turnStatus: "running", toolStatus: "running" };
  const current: MessageWindow = { ...page(previous, null), activeTurnId: "turn-1", atLatest: false };
  const latest: SessionPage = { ...page(previous.slice(60), 61), activeTurnId: null, lastStatus: "interrupted" };
  const cursors: number[] = [];
  const refreshed = await refreshCachedActivity(latest, current, async (before) => {
    cursors.push(before);
    const rows = previous.filter((item) => item.sequence < before).slice(-40).map((item) => ({ ...item, turnStatus: "interrupted", turnFinishedAt: 100, toolStatus: item.role === "tool" ? "interrupted" : item.toolStatus }));
    return { ...page(rows, before > 40 ? rows[0]!.sequence : null), activeTurnId: null, lastStatus: "completed" };
  }, false);
  expect(cursors).toEqual([51, 3]);
  const merged = latestWindow(refreshed, current);
  expect(merged.items[1]).toMatchObject({ turnStatus: "interrupted", turnFinishedAt: 100 });
  expect(merged.items[49]).toMatchObject({ turnStatus: "interrupted", toolStatus: "interrupted" });
  expect(merged.lastStatus).toBe("interrupted");
  expect(merged.atLatest).toBe(false);
});

test("cached activity without pending tools skips reads including standalone messages", async () => {
  const current: MessageWindow = { ...page([{ ...message(1, "done"), role: "tool", toolStatus: "completed" }, { ...message(2, "standalone"), turnId: "", role: "tool", toolStatus: "running" }], null), activeTurnId: "turn-1", atLatest: true };
  const latest = { ...page([message(3, "new")], 3), activeTurnId: "turn-1" };
  let reads = 0;
  const readOlder = async () => { reads++; return page([], null); };
  expect(await refreshCachedActivity(latest, current, readOlder)).toBe(latest);
  expect(await refreshCachedActivity(latest, { ...current, items: [{ ...message(1, "pending"), role: "tool", toolStatus: "running" }] }, readOlder, false)).toBe(latest);
  expect(await refreshCachedActivity(latest, { ...current, runtimeId: "other runtime" }, readOlder)).toBe(latest);
  expect(reads).toBe(0);
});

test("targeted activity refresh updates the older cursor only when it extends loaded history", async () => {
  const current: MessageWindow = { ...page([{ ...message(70, "pending"), role: "tool", toolStatus: "running" }, message(80, "answer")], 70), activeTurnId: "turn-1", atLatest: false };
  const latest = { ...page([message(80, "updated answer")], 80), activeTurnId: "turn-1" };
  const refreshed = await refreshCachedActivity(latest, current, async () => page(Array.from({ length: 40 }, (_, index) => ({ ...message(index + 31, "older"), turnStatus: "completed" })), 31));
  expect(latestWindow(refreshed, current).nextBefore).toBe(31);
});

test("targeted activity rejects changed sources and invalid page cursors", async () => {
  const current: MessageWindow = { ...page([{ ...message(2, "pending"), role: "tool", toolStatus: "running" }], 2), activeTurnId: "turn-1", atLatest: false };
  const latest = { ...page([message(50, "new")], 50), activeTurnId: "turn-1" };
  const errors: string[] = [];
  for (const response of [{ ...page([message(2, "done")], null), runtimeId: "restarted" }, page([message(2, "done")], 3), page([message(1, "wrong row")], null)]) {
    try { await refreshCachedActivity(latest, current, async () => response); }
    catch (reason) { errors.push(reason instanceof Error ? reason.message : String(reason)); }
  }
  expect(errors).toEqual(["会话记录来源已变化，请重新加载。", "缓存消息分页未覆盖目标位置。", "缓存消息分页未覆盖目标位置。"]);
});

test("dirtySequences refreshes an already-completed off-page compaction row once per revision", async () => {
  const items = Array.from({ length: 100 }, (_, index) => ({ ...message(index + 1, "row"), turnStatus: "completed" }));
  items[4] = {
    ...items[4]!, role: "tool", toolName: "context_compaction", toolStatus: "completed",
    turnStatus: "completed", text: "", textBytes: 0,
  };
  const current: MessageWindow = { ...page(items, null), activeTurnId: null, atLatest: true };
  const latest: SessionPage = {
    ...page(items.slice(60), 61),
    sequence: 12,
    activeTurnId: null,
    lastStatus: "completed",
    dirtySequences: [{ sequence: 5, revision: 1 }],
  };
  const cursors: number[] = [];
  const refreshed = await refreshCachedActivity(latest, current, async (before) => {
    cursors.push(before);
    const rows = items
      .filter((item) => item.sequence < before)
      .slice(-40)
      .map((item) => item.sequence === 5 ? { ...item, text: "## Post-turn summary\nRetained.", textBytes: 29 } : item);
    return { ...page(rows, null), sequence: 12, activeTurnId: null, lastStatus: "completed" };
  }, false);
  expect(cursors).toEqual([6]);
  const merged = latestWindow(refreshed, current);
  expect(merged.items[4]).toMatchObject({ text: "## Post-turn summary\nRetained." });
  expect(merged.seenDirtyRevisions).toEqual({ 5: 1 });

  // Second poll with the same revision skips redundant refetch
  const secondCursors: number[] = [];
  const unchanged = await refreshCachedActivity(latest, merged, async (before) => {
    secondCursors.push(before);
    return page([], null);
  }, false);
  expect(secondCursors).toEqual([]);
  expect(unchanged).toBe(latest);
});

test("streamed tails and sparse dirty patches don't revisit a long active turn", async () => {
  let touches = 0;
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    ...message(i + 1, "row"),
    get sequence() { touches++; return i + 1; },
    get turnId() { touches++; return "turn-1"; },
  }));
  const active = (items: SessionPage["items"]) => ({ ...page(items, null), activeTurnId: "turn-1" });
  let current = latestWindow(active(rows));
  const cursors: number[] = [];
  const read = async (before: number) => {
    cursors.push(before);
    return active([message(before - 1, "patched")]);
  };
  const tail = rows.slice(-40).map((item) => ({ ...item }));
  await refreshCachedActivity(active(tail), current, read);
  touches = 0;
  for (let i = 1; i <= 5; i++) {
    const latest = {
      ...active([...tail.slice(0, -1), message(6000, "stream " + i)]),
      dirtySequences: [{ sequence: 5, revision: i < 4 ? 1 : 2 }, { sequence: 7000, revision: 1 }],
    };
    current = latestWindow(await refreshCachedActivity(latest, current, read), current);
  }
  expect(cursors).toEqual([6, 6]);
  expect(current.items[4]?.text).toBe("patched");
  expect(current.items.at(-1)?.text).toBe("stream 5");
  expect(current.seenDirtyRevisions).toEqual({ 5: 2 });
  expect(touches < 1500).toBe(true);
});

test("unchanged polls retain the window but not stale metadata", () => {
  const snapshot = () => ({ ...page([message(1, "one")], null), dirtySequences: [{ sequence: 1, revision: 7 }] });
  const current = latestWindow(snapshot());
  expect(latestWindow(snapshot(), current)).toBe(current);
  const next = latestWindow({ ...snapshot(), outputTokens: 10 }, current);
  expect(next.outputTokens).toBe(10);
  expect(next.items).toBe(current.items);
});

test("prepended running tools are tracked and removed without corrupting an earlier snapshot", async () => {
  const latest = { ...page([message(2, "tail")], 2), activeTurnId: "turn-1" };
  const tool = { ...message(1, "tool"), role: "tool", toolStatus: "pending" };
  const cursors: number[] = [];
  const read = async (before: number) => {
    cursors.push(before);
    return page([{ ...tool, toolStatus: "completed" }], null);
  };
  const initial = latestWindow(latest);
  await refreshCachedActivity(latest, initial, read);
  const previous = olderWindow(initial, page([tool], null));
  const current = latestWindow(await refreshCachedActivity(latest, previous, read), previous);
  await refreshCachedActivity(latest, current, read);
  expect(cursors).toEqual([2]);
  await refreshCachedActivity(latest, previous, read);
  expect(cursors).toEqual([2, 2]);
});

function deferredPage() {
  let resolve!: (result: SessionPage) => void;
  const promise = new Promise<SessionPage>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function historyFixture(read: (id: string, before?: number) => Promise<SessionPage>, id = "session", loadAllOnOpen = false) {
  const errors: string[] = [];
  const history = createMessageHistory({
    sessionId: () => id, runtimeId: () => "runtime", read, loadAllOnOpen,
    onLoaded() {}, onActivityDue() {},
    onError: (reason) => errors.push(reason instanceof Error ? reason.message : String(reason)),
  });
  return { ...history, errors };
}

test("managed history drains only on open and preserves a stalled cursor for manual retry", async () => {
  const reads: (number | undefined)[] = [];
  let stalled = true;
  const history = historyFixture(async (_, before) => {
    reads.push(before);
    if (before === 3) return page([{ ...message(2, "middle"), turnStatus: "completed" }], 2);
    if (before === 2) return stalled ? page([], 2) : page([message(1, "first")], null);
    return page([message(3, "tail")], 3);
  }, "session", true);
  await history.refresh();
  expect(reads).toEqual([undefined, 3, 2]);
  expect(history.loading()).toBe(false);
  expect(history.errors).toHaveLength(1);
  expect(history.page()?.nextBefore).toBe(2);
  stalled = false;
  await history.refresh();
  expect(reads).toEqual([undefined, 3, 2, undefined]);
  await history.loadOlder();
  expect(history.page()?.items.map((item) => item.text)).toEqual(["first", "middle", "tail"]);
  expect(history.page()?.nextBefore).toBeNull();
  history.dispose();
});

test("switching agents during automatic pagination discards the old page and drains the new session", async () => {
  const pending = deferredPage();
  let selected = "first";
  const reads: string[] = [];
  const history = createMessageHistory({
    sessionId: () => selected, runtimeId: () => "runtime", loadAllOnOpen: true,
    read: async (id, cursor) => {
      reads.push(`${id}:${cursor ?? "latest"}`);
      if (cursor && id === "first") return pending.promise;
      return { ...page([message(cursor ? 1 : 2, id)], cursor ? null : 2), sessionId: id };
    },
    onActivityDue() {}, onLoaded() {}, onError(reason) { throw reason; },
  });
  const initial = history.refresh();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(history.olderLoading()).toBe(true);
  selected = "second";
  history.invalidate();
  history.page.set(null);
  const next = history.refresh();
  pending.resolve({ ...page([message(1, "stale")], null), sessionId: "first" });
  await Promise.all([initial, next]);
  expect(reads).toEqual(["first:latest", "first:2", "second:latest", "second:2"]);
  expect(history.page()?.items.map((item) => item.text)).toEqual(["second", "second"]);
  expect(history.loading()).toBe(false);
  history.dispose();
});

test("older requests share a cursor and commit against the refreshed visible tail", async () => {
  const older = deferredPage();
  const reads: (number | undefined)[] = [];
  const history = historyFixture(async (_, before) => {
    reads.push(before);
    return before == null ? page([message(2, "updated")], 2) : older.promise;
  });
  history.page.set(latestWindow(page([message(2, "old")], 2)));
  const pending = history.loadOlder();
  await history.loadOlder();
  await history.refresh();
  expect(history.olderLoading()).toBe(true);
  older.resolve(page([message(1, "history")], null));
  await pending;
  await history.loadOlder();
  expect(reads).toEqual([2, undefined]);
  expect(history.page()?.items.map((item) => item.text)).toEqual(["history", "updated"]);
  expect(history.page()?.atLatest).toBe(false);
  expect(history.olderLoading()).toBe(false);
  expect(history.errors).toEqual([]);
  history.dispose();
});

test("coalesced refreshes stay local and stop gap reads after invalidation", async () => {
  const pending = deferredPage();
  const cursors: (number | undefined)[] = [];
  const main = historyFixture(async (_, before) => {
    cursors.push(before);
    return cursors.length === 1 ? pending.promise : page([message(1, "current")], null);
  });
  main.page.set(latestWindow(page([message(1, "old")], null)));
  const side = historyFixture(async (id) => ({ ...page([message(1, "side")], null), sessionId: id }), "side");
  const task = main.refresh();
  main.invalidate();
  expect(main.refresh()).toBe(task);
  expect(main.refresh()).toBe(task);
  await side.refresh();
  pending.resolve(page([message(100, "stale")], 100));
  await task;
  expect(cursors).toEqual([undefined, undefined]);
  expect(main.page()?.items[0]?.text).toBe("current");
  expect(main.errors).toEqual([]);
  expect(side.page()?.items[0]?.text).toBe("side");
  main.dispose();
  side.dispose();
});

test("wrong sources are rejected before backfill and exhausted cursors stop repeat reads", async () => {
  const reads: (number | undefined)[] = [];
  const history = historyFixture(async (_, before) => {
    reads.push(before);
    return before == null ? { ...page([message(100, "other")], 100), sessionId: "side" } : page([], null);
  });
  history.page.set(latestWindow(page([message(2, "current")], 2)));
  await history.refresh();
  await history.loadOlder();
  await history.loadOlder();
  expect(history.errors).toEqual(["会话记录来源已变化，请重新加载。"]);
  expect(history.page()?.items[0]?.text).toBe("current");
  expect(reads).toEqual([undefined, 2]);
  history.dispose();
});

