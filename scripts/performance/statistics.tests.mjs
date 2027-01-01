import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeSamples } from "./statistics.mjs";

test("p50/p95 describe raw observations without mutating their order", () => {
  const input = [5, 1, 4, 2, 3];
  assert.deepEqual(summarizeSamples(input), { sampleCount: 5, median: 3, p50: 3, p95: 5, min: 1, max: 5, mean: 3, samples: input });
  assert.deepEqual(input, [5, 1, 4, 2, 3]);
  assert.equal(summarizeSamples([4, 1, 3, 2]).p50, 2.5);
  const twenty = summarizeSamples(Array.from({ length: 20 }, (_, index) => index + 1));
  assert.equal(twenty.p95, 19);
  assert.equal(twenty.sampleCount, 20);
});

test("empty, non-finite, negative and aggregate-only input is not a sample distribution", () => {
  for (const invalid of [[], [NaN], [Infinity], [-1], ["1"], { mean: 2, sampleCount: 30 }]) {
    assert.throws(() => summarizeSamples(invalid));
  }
});
