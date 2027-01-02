import { setLocale } from "nsh/i18n";
import { afterEach, expect, open, test } from "nsh/test";
import { canRetainLoadedBody } from "../src/conversation/timeline/message-body";
import { createImageUrlCache } from "../src/design/image-urls";
import { projectAvatarColor, projectInitials } from "../src/design/project-avatar";
import { applyLanguage, languageRevision, shouldApplyStartupLanguage } from "../src/i18n";
import { downloadPercentage, downloadStatusText } from "../src/settings/update-progress";
import { utf8Bytes } from "../src/utf8";
import { fakeWorkbench } from "./workbench";

const encoder = new TextEncoder();

afterEach(() => {
  applyLanguage("zh-CN");
  setLocale("zh-CN");
});

test("a language selected after the startup read wins over stale saved preferences", () => {
  const revision = languageRevision();
  expect(shouldApplyStartupLanguage(revision, false)).toBe(true);
  applyLanguage("en");
  expect(shouldApplyStartupLanguage(revision, false)).toBe(false);
  expect(shouldApplyStartupLanguage(languageRevision(), true)).toBe(false);
});

test("UTF-8 byte lengths match TextEncoder for ASCII and Unicode strings", () => {
  for (const value of ["", "ASCII", "x".repeat(8_192), "中文", "🙂", "a\ud800z", "a\udc00z", "é"]) {
    expect(utf8Bytes(value)).toBe(encoder.encode(value).length);
  }
});

test("stream appends and metadata-only updates retain loaded bodies while replacements reset them", () => {
  const previous = "token".repeat(3_000);
  const appended = previous + "next stream chunk";
  const replacement = "replacement" + "other".repeat(3_000);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, appended)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, previous)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_000, previous, previous)).toBe(true);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 40_018, previous, replacement)).toBe(false);
  expect(canRetainLoadedBody("message-1", "message-2", 40_000, 40_018, previous, appended)).toBe(false);
  expect(canRetainLoadedBody("message-1", "message-1", 40_000, 10_000, previous, previous.slice(0, 10_000))).toBe(false);
});

test("native test bridge ignores serialized callbacks without breaking project creation", async () => {
  const fake = fakeWorkbench();
  const app = await open("../App.tsx", { width: 1180, height: 780, modules: fake.modules });
  await app.waitFor("id:empty-state");
  await app.press("id:navigation-add-project");
  await app.waitFor("label:新建会话：project");
  expect(app.texts()).not.toContain("not a function");
  expect(fake.model.overview.projects).toHaveLength(1);
});

test("workbench test helpers notify independent listeners until unsubscribed", () => {
  const fake = fakeWorkbench();
  const first: number[] = [];
  const second: number[] = [];
  const subscribe = fake.modules["oint-workbench"]["Workbench.watch"];
  const unsubscribe = subscribe((stamp) => first.push(stamp.sequence));
  subscribe((stamp) => second.push(stamp.sequence));
  subscribe(null);
  fake.changed();
  unsubscribe();
  fake.changed();
  expect(first).toEqual([2]);
  expect(second).toEqual([2, 3]);
});

test("project avatars use word initials, pinyin initials, digits, and deterministic palettes", () => {
  expect(projectInitials("  Oint workspace  ")).toBe("OW");
  expect(projectInitials("Oint")).toBe("OI");
  expect(projectInitials("native-shell")).toBe("NS");
  expect(projectInitials("foo_bar")).toBe("FB");
  expect(projectInitials("éclair")).toBe("EC");
  expect(projectInitials("项目 名称")).toBe("XM");
  expect(projectInitials("测试工程")).toBe("CS");
  expect(projectInitials("中文")).toBe("ZW");
  expect(projectInitials("臺灣專案")).toBe("TW");
  expect(projectInitials("🙂一二")).toBe("YE");
  expect(projectInitials("a1")).toBe("A1");
  expect(projectInitials("7zip")).toBe("7Z");
  expect(projectInitials("2 workspace")).toBe("2W");
  expect(projectInitials("name 3")).toBe("N3");
  expect(projectInitials("项 2")).toBe("X2");
  expect(projectInitials("2026")).toBe("20");
  expect(projectInitials("Ａ１")).toBe("A1");
  expect(projectInitials("a")).toBe("AA");
  expect(projectInitials("7")).toBe("77");
  expect(projectInitials("项")).toBe("XX");
  for (const name of ["", "   ", "🙂", "--", "project", "我的项目", "a1", "7"]) {
    expect(/^[A-Z0-9]{2}$/.test(projectInitials(name))).toBe(true);
  }
  expect(projectInitials("   ")).toBe("OI");
  expect(projectAvatarColor("project-1")).toBe(projectAvatarColor("project-1"));
  expect(projectAvatarColor("project-1")).not.toBe(projectAvatarColor("project-2"));
  const palettes = new Set(Array.from({ length: 32 }, (_, index) => projectAvatarColor("project-" + index)));
  expect(palettes.size).toBeGreaterThan(1);
});

test("image URL cache deduplicates concurrent reads and keeps leased URLs alive", async () => {
  setLocale("zh-CN");
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 8,
    maxEntries: 2,
    sizeOf: (blob) => blob.size,
    createUrl: (blob) => "blob:" + blob.size,
    revokeUrl: (source) => revoked.push(source),
  });
  let loads = 0;
  const load = async () => { loads += 1; return { size: 4 }; };
  const [first, second] = await Promise.all([cache.acquire("pixel", load), cache.acquire("pixel", load)]);
  expect(loads).toBe(1);
  expect(first.source).toBe("blob:4");
  await cache.acquire("other", async () => ({ size: 4 }));
  await expect(cache.acquire("too-large", async () => ({ size: 1 }))).rejects.toThrow("图片缓存已满");
  expect(revoked).toEqual([]);
  first.release();
  second.release();
  const replacement = await cache.acquire("replacement", async () => ({ size: 4 }));
  expect(revoked).toEqual(["blob:4"]);
  replacement.release();
});

test("image URL cache retries failures, handles temporary leases, and guards concurrent eviction", async () => {
  setLocale("zh-CN");
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 4,
    maxEntries: 1,
    sizeOf: (blob) => blob.size,
    createUrl: () => "blob:one",
    revokeUrl: (source) => revoked.push(source),
  });
  await expect(cache.acquire("pixel", async () => { throw new Error("read failed"); })).rejects.toThrow("read failed");
  const image = await cache.acquire("pixel", async () => ({ size: 4 }));
  image.release();
  image.release();
  await cache.acquire("next", async () => ({ size: 1 }));
  expect(revoked).toEqual(["blob:one"]);

  const tempRevoked: string[] = [];
  let created = 0;
  const tempCache = createImageUrlCache<{ size: number }>({
    maxBytes: 4,
    maxEntries: 1,
    sizeOf: (blob) => blob.size,
    createUrl: () => "blob:" + ++created,
    revokeUrl: (source) => tempRevoked.push(source),
  });
  const first = await tempCache.acquire("file", async () => ({ size: 4 }), false);
  const visible = await tempCache.acquire("file", async () => ({ size: 4 }), false);
  first.release();
  expect(tempRevoked).toEqual([]);
  visible.release();
  expect(tempRevoked).toEqual(["blob:1"]);
  const refreshed = await tempCache.acquire("file", async () => ({ size: 4 }), false);
  expect(refreshed.source).toBe("blob:2");
  refreshed.release();

  const concurrentRevoked: string[] = [];
  const concurrentCache = createImageUrlCache<{ size: number }>({
    maxBytes: 4,
    maxEntries: 1,
    sizeOf: (blob) => blob.size,
    createUrl: () => "blob:active",
    revokeUrl: (source) => concurrentRevoked.push(source),
  });
  const firstRequest = concurrentCache.acquire("first", async () => ({ size: 4 }));
  const otherRequest = concurrentCache.acquire("second", async () => ({ size: 4 }));
  const activeLease = await firstRequest;
  await expect(otherRequest).rejects.toThrow("图片缓存已满");
  expect(concurrentRevoked).toEqual([]);
  activeLease.release();
});

test("retained image leases survive their source owner and release independently", async () => {
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 4, maxEntries: 1, sizeOf: (blob) => blob.size,
    createUrl: () => "blob:retained", revokeUrl: (source) => revoked.push(source),
  });
  const source = await cache.acquire("source", async () => ({ size: 4 }), false);
  const preview = source.retain();
  source.release();
  source.release();
  expect(revoked).toEqual([]);
  expect(() => source.retain()).toThrow("released");
  const editor = preview.retain();
  preview.release();
  expect(revoked).toEqual([]);
  const exporting = editor.retain();
  editor.release();
  expect(revoked).toEqual([]);
  exporting.release();
  exporting.release();
  expect(revoked).toEqual(["blob:retained"]);
});

test("download progress formats actual transfer totals, follows app language, and clamps percentage", () => {
  setLocale("zh-CN");
  const progress = { received: 5_000_000, total: 23_000_000 };
  expect(downloadStatusText(progress)).toBe("正在下载更新… 5.0 MB / 23.0 MB");
  expect(downloadPercentage(progress)).toBe(22);
  expect(downloadStatusText({ received: 3_000, total: 9_000 })).toBe("正在下载更新… 3 KB / 9 KB");
  expect(downloadStatusText(null)).toBe("正在下载更新…");
  expect(downloadStatusText({ received: 5_000_000 })).toBe("正在下载更新… 5.0 MB");
  expect(downloadPercentage(null)).toBeUndefined();
  expect(downloadPercentage({ received: 500 })).toBeUndefined();
  expect(downloadPercentage({ received: 500, total: 0 })).toBeUndefined();
  expect(downloadPercentage({ received: 0, total: 100 })).toBe(0);
  expect(downloadPercentage({ received: 200, total: 100 })).toBe(100);
  expect(downloadPercentage({ received: -10, total: 100 })).toBe(0);
  setLocale("en");
  expect(downloadStatusText({ received: 3_000, total: 9_000 })).toBe("Downloading update… 3 KB / 9 KB");
  expect(downloadStatusText(null)).toBe("Downloading update…");
});
