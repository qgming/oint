# Core performance comparison

Run with Node.js 22.14+ (native `stripTypeScriptTypes`) and Git:

```powershell
node --expose-gc scripts/performance/core.mjs --baseline=v1.2.0
```

The default is nine alternating baseline/working-tree samples. Each sample times a
batch, then reports the median milliseconds per operation and
`(baseline - workingTree) / baseline * 100`. `--samples=9`, `--scale=1` and
`--output=logs/performance/core.json` override sampling and the report path. The
default raw JSON goes under ignored `logs/performance/`; do not commit it.

The benchmark type-strips real TypeScript modules, loads the old revision using
`git show`, and verifies matching outputs before timing. Its UTF-8 baseline is the
actual `size` function expression extracted from the old `nativeMessages` source,
not a rewritten algorithm. Minimal unrelated workbench/i18n imports are stubbed;
the measured record, status, ancestry and UTF-8 functions are unchanged. Incoming
DTO fixtures are constructed outside the timed batches.

Separate untimed instrumented calls count Map construction/writes,
`Object.keys`/`Object.entries` arrays and tuples, TextEncoder buffers/bytes, and
task-child property reads. These counts are reproducible operation counts, not
total heap allocations. In particular, encoded buffer bytes removed are not the
same as a reduction in whole-process memory.

The scenarios cover 10,000 unchanged rows, a fresh 4,000-session overview with
one changed session, 256 delegated agents/2,048 tasks/128 native agents, and
256/8,192-code-unit ASCII plus mixed UTF-8 text. UTF-8 compares the actual old
encoder expression, the current helper, a semantics-checked ASCII-regex candidate
and a singleton-encoder candidate. These are sample sizes, not application
defaults. Results describe isolated Node/V8 hotspots, not NSH frame rate, startup,
network throughput or package size. A negative time reduction is a slowdown and
must not be presented as an improvement.

For isolated release-bundle byte counts, run
`./scripts/performance/package-size.ps1 -Baseline v1.2.0`. It builds the tagged
baseline in a temporary Git worktree and the current working tree into separate
ignored output directories. The JSON report separates `bundle.js`, `bundle.nshc`,
source-map and aggregate bytes.
