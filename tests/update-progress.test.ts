import { setLocale } from "nsh/i18n";
import { afterEach, beforeEach, expect, test } from "nsh/test";
import { downloadPercentage, downloadStatusText } from "../src/settings/update-progress";

beforeEach(() => setLocale("zh-CN"));
afterEach(() => setLocale(null));

test("download progress uses the actual transfer total and decimal MB", () => {
  const progress = { received: 5_000_000, total: 23_000_000 };
  expect(downloadStatusText(progress)).toBe("正在下载更新… 5.0 MB / 23.0 MB");
  expect(downloadPercentage(progress)).toBe(22);
  expect(downloadStatusText({ received: 3_000, total: 9_000 })).toBe("正在下载更新… 3 KB / 9 KB");
});

test("download progress follows the app language", () => {
  setLocale("en");
  expect(downloadStatusText({ received: 3_000, total: 9_000 })).toBe("Downloading update… 3 KB / 9 KB");
  expect(downloadStatusText(null)).toBe("Downloading update…");
});

test("download progress does not guess unknown totals and clamps its percentage", () => {
  expect(downloadStatusText(null)).toBe("正在下载更新…");
  expect(downloadStatusText({ received: 5_000_000 })).toBe("正在下载更新… 5.0 MB");
  expect(downloadPercentage(null)).toBe(0);
  expect(downloadPercentage({ received: 500, total: 0 })).toBe(0);
  expect(downloadPercentage({ received: 200, total: 100 })).toBe(100);
  expect(downloadPercentage({ received: -10, total: 100 })).toBe(0);
});
