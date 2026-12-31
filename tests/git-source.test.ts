import { expect, test } from "nsh/test";
import { createGitSource } from "../src/git-source";
import type { GitOverview } from "oint-workbench";

const overview = (branch: string): GitOverview => ({
  branch, files: [], upstream: "", ahead: 0, behind: 0, detached: false, unborn: false, truncated: false,
});
const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("Git consumers share registration and in-flight reads by project, not completed reads", async () => {
  const reads: string[] = [];
  const stops: string[] = [];
  const source = createGitSource({
    watchGit(id, notify) {
      notify(id);
      return () => { stops.push(id); };
    },
    async gitOverview(id) { reads.push(id); return overview(id); },
  });
  const seen: string[] = [];
  const status = source.subscribe("p", (git) => seen.push("status:" + git?.branch));
  const inspector = source.subscribe("p", (git) => seen.push("inspector:" + git?.branch));
  const worktree = source.subscribe("w", (git) => seen.push("worktree:" + git?.branch));
  source.refresh("p");
  await wait();
  expect(reads).toEqual(["p", "w"]);
  expect(seen).toEqual(["status:p", "inspector:p", "worktree:w"]);
  inspector();
  expect(stops).toEqual([]);
  const reopened = source.subscribe("p", () => {});
  await wait();
  expect(reads).toEqual(["p", "w", "p"]);
  status();
  reopened();
  worktree();
  expect(stops).toEqual(["p", "w"]);
});

test("Git invalidation bursts during a read survive a write and trigger just one trailing refresh", async () => {
  let notify!: (value: string) => void;
  let reads = 0;
  const first = deferred<GitOverview>();
  const source = createGitSource({
    async watchGit(id, listener) { notify = listener; listener(id); return () => {}; },
    gitOverview() { return ++reads === 1 ? first.promise : Promise.resolve(overview("latest")); },
  });
  const seen: string[] = [];
  const stop = source.subscribe("p", (git) => seen.push(git!.branch));
  notify("p");
  notify("p");
  await source.write("p", async () => overview("write"));
  first.resolve(overview("stale"));
  await wait();
  expect(seen).toEqual(["write"]);
  notify("p");
  await wait(220);
  expect(reads).toBe(2);
  expect(seen).toEqual(["write", "latest"]);
  notify("p");
  stop();
  notify("p");
  await wait(220);
  expect(reads).toBe(2);
});

test("Git writes replace stale reads and old bridges keep manual refresh available", async () => {
  const first = deferred<GitOverview>();
  let reads = 0;
  const source = createGitSource({
    async gitOverview() {
      if (++reads === 1) return first.promise;
      if (reads === 2) throw new Error("not a git repository");
      return overview("initialized");
    },
  });
  const seen: string[] = [];
  const stop = source.subscribe("p", (git, error) => seen.push(git?.branch ?? error));
  await source.write("p", async () => overview("write"));
  first.resolve(overview("obsolete"));
  await wait();
  expect(seen).toEqual(["write"]);
  expect(reads).toBe(1);
  source.refresh("p");
  await wait();
  source.refresh("p", true);
  await wait();
  expect(seen).toEqual(["write", "not a git repository", "initialized"]);
  stop();
});

test("A late write cannot replace a newer snapshot, and its final state is reconciled", async () => {
  const slow = deferred<GitOverview>();
  const source = createGitSource({
    async gitOverview() { return overview("current"); },
  });
  const seen: string[] = [];
  const stop = source.subscribe("p", (git) => seen.push(git!.branch));
  const earlier = source.write("p", () => slow.promise);
  await source.write("p", async () => overview("new"));
  slow.resolve(overview("old"));
  await earlier;
  expect(seen).toEqual(["new"]);
  await wait(220);
  expect(seen).toEqual(["new", "current"]);
  stop();
});

test("Git watcher failure and late asynchronous stop cannot wake a replacement subscription", async () => {
  const registration = deferred<() => Promise<void>>();
  let old!: (value: string) => void;
  let stops = 0;
  let reads = 0;
  const source = createGitSource({
    watchGit(id, listener) {
      if (!old) { old = listener; listener(""); return registration.promise; }
      listener(id);
      return () => { stops++; };
    },
    async gitOverview(id) { reads++; return overview(id); },
  });
  const seen: string[] = [];
  source.subscribe("p", () => seen.push("old"))();
  const stop = source.subscribe("p", () => seen.push("new"));
  registration.resolve(async () => { stops++; });
  old("p");
  await wait(220);
  expect(reads).toBe(2);
  expect(seen).toEqual(["new"]);
  expect(stops).toBe(1);
  stop();
  expect(stops).toBe(2);
});
