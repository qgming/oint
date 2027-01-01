# Performance and correctness evidence

PowerShell commands below require PowerShell 7.2+; the complete run targets
Windows and NSH 0.12.0. Ordinary headless tests do not require a native renderer.

Run the TypeScript/V8 comparison with Node.js 22.14+ (native
`stripTypeScriptTypes`) and Git:

```powershell
node --expose-gc scripts/performance/core.mjs --baseline=v1.2.0
```

The default is nine alternating baseline/working-tree samples. Each sample
times a batch and reports the raw observations, p50, nearest-rank p95, and
`(baseline - workingTree) / baseline * 100`. `--samples=9`, `--scale=1` and
`--output=logs/performance/core.json` override sampling and the report path. The
default raw JSON goes under ignored `logs/performance/`; do not commit it.

The benchmark type-strips real TypeScript modules, loads the old revision using
`git show`, and verifies matching outputs before timing. Its UTF-8 baseline is
the actual old encoder expression (or the old `src/utf8.ts` helper when that
exists), not a rewritten algorithm. Minimal unrelated workbench/i18n imports are
stubbed; measured record, status, ancestry and UTF-8 functions are unchanged.
Incoming DTO fixtures are constructed outside the timed batches.

Separate untimed instrumented calls count Map construction/writes,
`Object.keys`/`Object.entries` arrays and tuples, TextEncoder buffers/bytes, and
task-child property reads. These counts are reproducible operation counts, not
total heap allocations. Encoded buffer bytes removed are not the same as a
reduction in whole-process memory.

The scenarios cover 10,000 unchanged rows, a fresh 4,000-session overview with
one changed session, 256 delegated agents/2,048 tasks/128 native agents, and
256/8,192-code-unit ASCII plus mixed UTF-8 text. UTF-8 compares the actual old
encoder expression/helper, the current helper, a semantics-checked ASCII-regex
candidate and a singleton-encoder candidate. These are sample sizes, not
application defaults. Results describe isolated Node/V8 hotspots, not NSH frame
rate, startup, network throughput or package size. A negative time reduction is
a slowdown and must not be presented as an improvement. p95 is calculated only
from a raw sample array; an aggregate that reports only a mean keeps p50/p95
null.

For isolated release-bundle byte counts, run:

```powershell
./scripts/performance/package-size.ps1 -Baseline v1.2.0
```

It builds the tagged baseline in a temporary Git worktree and the current
working tree into separate ignored output directories. The report recursively
lists artifacts and separates `bundle.js`, `bundle.nshc`, source-map and
aggregate bytes. Cleanup is non-forced and only removes this invocation's clean
temporary worktree; a changed, untracked or ignored file is preserved for
manual inspection.

## Unified performance run

From the repository root on Windows, run this after all production owners have
finished:

```powershell
./scripts/performance/run.ps1 `
  -Baseline v1.2.0 `
  -CodeBaseline 1a0345a4e13304f539617b276c08c6eef03cb825
```

The runner writes one versioned `report.json`, input manifests and per-command
logs under ignored `logs/performance/<run-id>/`. It sets `OINT_NSH_DATA_HOME` to
this checkout's `.nsh/dev-data`, then captures:

- production/test TS/TSX/Rust physical-line counts by module;
- the existing TSX/V8 baseline-vs-working-tree microbenchmarks;
- existing release-mode Rust storage and actor benchmarks;
- the Rust fixture build, format check, workspace tests and strict Clippy;
- the full NSH functional suite and JUnit summary;
- a Windows headless NSH test-host run with `--fps`, plus explicit `perfStats()`
  records (FPS, refresh rate, dropped-frame fraction and process memory) as
  API/diagnostic smoke data, not representative desktop frame-rate results;
- headless `nsh/test` `App.workCounts()` deltas for repeated append, prepend and
  visible-row-update 10,000-row list scenarios, plus existing regressions;
- release bundle byte counts for the baseline tag and working tree.

`CodeBaseline` is frozen independently of `Baseline`: the former is the
production physical-line starting point, and the latter is only the historical
hotspot/bundle comparison. `baselines.json` records the audited start
(`99,470` production lines; `49,735` is the 50% upper bound) and labels
`v1.2.0` as an independent historical reference. Candidate `HEAD` is never
silently used as the code baseline. The old `v1.2.0 -> start` `statusAgents`
result is historical context, not a current-round improvement.

Before and after collection the runner hashes every Git-tracked and
non-ignored untracked regular input (source, fixtures, scripts, lockfiles and
resources) with SHA-256. Any content/file-set change or `HEAD` change makes the
report `overallStatus: "invalid"` and exits `3`; it cannot be presented as a
passed comparison. An edit that changes and restores between snapshots cannot
be detected, so formal runs still require a quiescent checkout.

The report is checkpointed after every stage, even when a command fails.

The runner records command status and continues collecting later sections so a
partial report still identifies what failed. Missing executables, nonzero exits,
missing/malformed/incomplete JUnit, missing NSH samples and absent benchmark
records fail their stage. `-SkipCore`, `-SkipUi`, `-SkipNativeFps`,
`-SkipWorkCounts`, `-SkipRust`, `-SkipRustQuality` and `-SkipBundle` support
focused local runs. Skips produce `partial` (exit `2`), never a passing zero;
failures exit `1`; invalidated input exits `3`. By default the runner also runs
the Rust fixture build, formatting, full locked/offline workspace test suite and
strict Clippy checks. Do not compare reports with different commits, input
manifests, fixtures, target, NSH/toolchain, display refresh rate, machine or
power mode as if they were equivalent.

`workCounts()` is available only in headless NSH tests; the native frame monitor
is collected separately from a Windows NSH host. `tests/.native/performance-api`
is intentionally hidden from the ordinary headless suite and must be invoked by
the native stage. Its `--fps` line and one `perfStats()` observation are API /
diagnostic smoke data, including idle/zero-FPS observations; they are not a
continuous visible-desktop frame-rate sample. NSH log `over` percentage and
`PerfStats.dropped` remain separately named metrics. Bundle bytes, source lines,
unit-level speedups, framework work counts and end-to-end frame performance are
independent dimensions and must not be collapsed into a single improvement
claim.

The append work-count regression has the audited NSH 0.12.0 ceiling and expected
delta `ops/commits/mountItems/layouts/textMeasures = 5/2/9/0/1`. It is checked
against that exact per-field ceiling, not only `ops > 0`. Prepend uses
`56/1/56/0/0`, and visible-row update uses `1/1/1/0/1`; those two are new
candidate-smoke regression budgets, not audited historical measurements or
improvement claims. Each uses fresh fixtures and three repeated records that
must be identical. Prepend verifies committed work and the retained visible tail;
visible-row update verifies keyed row mount/disposal stats do not change.

## Regression tests for this infrastructure

These are mocked/script-level tests. They do not run the full NSH suite, package
a release, or perform multi-core timing:

```powershell
./scripts/performance/source-lines.tests.ps1
./scripts/performance/common.tests.ps1
./scripts/performance/input-manifest.tests.ps1
./scripts/performance/run.tests.ps1
./scripts/performance/package-size.tests.ps1
node --test scripts/performance/statistics.tests.mjs
```

For formal evidence, archive the complete timestamped directory, including raw
logs and both input manifests. A `100x` claim requires the same
operation/workload/output, units, target and environment, raw evidence, and no
correctness or tail regression; a hotspot result is not a whole-application
speedup. The reduction claim requires production lines `<= 49,735` under this
frozen classifier plus equivalent functional/native acceptance. Moving code to
tests/generated output or changing the inventory is not a valid halving.
