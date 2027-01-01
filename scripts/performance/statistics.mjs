import assert from "node:assert/strict";

// These are percentiles of the supplied observations, not of operations hidden
// inside a batch. Never call this with a producer's single reported mean.
export function summarizeSamples(samples) {
  assert(Array.isArray(samples) && samples.length > 0, "at least one raw sample is required");
  assert(samples.every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0), "samples must be finite non-negative numbers");
  const ordered = [...samples].sort((first, second) => first - second);
  const middle = Math.floor(ordered.length / 2);
  const p50 = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  return {
    sampleCount: samples.length,
    median: p50,
    p50,
    p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
    min: ordered[0],
    max: ordered.at(-1),
    mean: samples.reduce((sum, value) => sum + value, 0) / samples.length,
    samples: [...samples],
  };
}
