import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { createImageUrlCache } from "../src/design/image-urls";

setLocale("zh-CN");

test("image URL cache deduplicates concurrent reads and keeps leased URLs alive", async () => {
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

test("image URL cache retries failures and does not double-revoke a lease", async () => {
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
});

test("temporary image URLs release bytes immediately and allow a fresh file read", async () => {
  const revoked: string[] = [];
  let created = 0;
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 4,
    maxEntries: 1,
    sizeOf: (blob) => blob.size,
    createUrl: () => "blob:" + ++created,
    revokeUrl: (source) => revoked.push(source),
  });
  const first = await cache.acquire("file", async () => ({ size: 4 }), false);
  const visible = await cache.acquire("file", async () => ({ size: 4 }), false);
  first.release();
  expect(revoked).toEqual([]);
  visible.release();
  expect(revoked).toEqual(["blob:1"]);
  const refreshed = await cache.acquire("file", async () => ({ size: 4 }), false);
  expect(refreshed.source).toBe("blob:2");
  refreshed.release();
});

test("concurrent image completions cannot evict an unresolved consumer's URL", async () => {
  const revoked: string[] = [];
  const cache = createImageUrlCache<{ size: number }>({
    maxBytes: 4,
    maxEntries: 1,
    sizeOf: (blob) => blob.size,
    createUrl: () => "blob:active",
    revokeUrl: (source) => revoked.push(source),
  });
  const firstRequest = cache.acquire("first", async () => ({ size: 4 }));
  const otherRequest = cache.acquire("second", async () => ({ size: 4 }));
  const first = await firstRequest;
  await expect(otherRequest).rejects.toThrow("图片缓存已满");
  expect(revoked).toEqual([]);
  first.release();
});
