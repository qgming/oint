import { expect, open, test } from "nsh/test";

// Hidden from ordinary headless discovery: perfStats needs a native host.
// Run explicitly with --target windows --headless --fps; no silent skip.
test("NSH perfStats reports native frame, drop and memory measurements", async () => {
  const app = await open("../fixtures/performance-api.tsx", { width: 900, height: 620, platform: "windows" });
  await app.waitFor("id:perf-api-stats");
  await app.press("id:perf-api-commit");
  await app.waitFor("text:revision 1");
  await app.waitUntil(() => {
    const serialized = app.texts("id:perf-api-stats").join("");
    return serialized !== "null" && serialized.includes("\"fps\"");
  }, { timeout: 3000 });
  const stats = JSON.parse(app.texts("id:perf-api-stats").join("")) as { fps: number; refreshRate: number | null; dropped: number; memory: number | null };
  expect(Number.isFinite(stats.fps) && stats.fps >= 0).toBe(true);
  expect(Number.isFinite(stats.dropped) && stats.dropped >= 0 && stats.dropped <= 1).toBe(true);
  expect(typeof stats.refreshRate === "number" && Number.isFinite(stats.refreshRate) && stats.refreshRate > 0).toBe(true);
  expect(typeof stats.memory === "number" && Number.isFinite(stats.memory) && stats.memory > 0).toBe(true);
  console.log("[NSH_PERF] " + JSON.stringify({ schemaVersion: 1, scenario: "signal-commit", mode: "windows-native-headless-api-smoke", sampleCount: 1, memoryUnit: "bytes", perfStats: stats }));
});
