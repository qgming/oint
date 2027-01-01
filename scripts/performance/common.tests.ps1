. (Join-Path $PSScriptRoot 'test-support.ps1')
. (Join-Path $PSScriptRoot 'common.ps1')
$sandbox = New-PerformanceSandbox 'common'
try {
    $xml = Join-Path $sandbox 'tests.xml'
    Save-PerformanceText $xml '<testsuites tests="3" failures="0" errors="0" skipped="1" time="1.5"><testsuite tests="3" failures="0" skipped="1"><testsuite tests="2" time="2"><testcase/><testcase/></testsuite><testsuite tests="1" skipped="1" time="3"><testcase><skipped/></testcase></testsuite></testsuite></testsuites>'
    $summary = Read-JUnitSummary $xml
    Assert-Performance ($summary.tests -eq 3 -and $summary.passed -eq 2 -and $summary.skipped -eq 1) 'Nested aggregate suites must not be double-counted.'
    Assert-Performance ($summary.timeSeconds -eq 1.5 -and $summary.summedSuiteTimeSeconds -eq 5) 'JUnit wall time and summed suite time must remain distinct.'
    Assert-JUnitSuccess $summary
    Assert-PerformanceThrows { Assert-JUnitSuccess $summary -RequireAllExecuted } 'skipped'
    Assert-PerformanceThrows { Read-JUnitSummary (Join-Path $sandbox 'missing.xml') } 'missing'
    Save-PerformanceText $xml '<testsuites/>'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } 'no leaf'
    Save-PerformanceText $xml '<testsuite tests="0"/>'
    Assert-PerformanceThrows { Assert-JUnitSuccess (Read-JUnitSummary $xml) } 'no executed'
    Save-PerformanceText $xml '<testsuite tests="1" failures="1"><testcase><failure/></testcase></testsuite>'
    Assert-PerformanceThrows { Assert-JUnitSuccess (Read-JUnitSummary $xml) } 'no executed|failures'
    Save-PerformanceText $xml '<testsuite tests="1" failures="0"><testcase><failure/></testcase></testsuite>'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } 'disagrees'
    Save-PerformanceText $xml '<testsuites tests="1" failures="1"><testsuite tests="1"><testcase/></testsuite></testsuites>'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } 'aggregate failures disagrees'
    Save-PerformanceText $xml '<testsuite tests="1" skipped="2"/>'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } 'Inconsistent'
    Save-PerformanceText $xml '<testsuite tests="not a number"/>'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } 'Invalid JUnit'
    Save-PerformanceText $xml '<testsuite'
    Assert-PerformanceThrows { Read-JUnitSummary $xml } '.'
    $log = Join-Path $sandbox 'bench.log'
    Save-PerformanceText $log @'
[BENCH] workbench_open (avg of 5): 3.82 ms
[BENCH] lookup_via_overview (200x over 20 proj / 200 sess): 49.10 ms (245.5 us/op)
[BENCH] streaming_writes (300 text + 50 tool = 350 ops): 42.96 ms (8147.8 ops/sec)
[BENCH] actor_idle_dispatch (30 UI clicks): mean=179 us (0.18 ms), p50=145 us, p95=331 us
[BENCH_JSON] {"schemaVersion":1,"name":"raw","unit":"milliseconds","samples":[5,1,4,2,3],"fixture":{"rows":10}}
[BENCH_JSON] {"schemaVersion":1,"name":"aggregate","unit":"milliseconds","sampleCount":9,"mean":2}
'@
    $records = @(Read-RustBenchRecords $log)
    Assert-Performance ($records.Count -eq 6) 'All Rust legacy/JSON records must be parsed.'
    Assert-Performance ($records[0].sampleCount -eq 5 -and $records[0].mean -eq 3.82 -and $null -eq $records[0].p50 -and $null -eq $records[0].p95 -and $null -eq $records[0].rawSamples) 'A mean of five observations must not become five invented samples or percentiles.'
    Assert-Performance ($records[1].sampleCount -eq 1 -and $records[1].operationCount -eq 200 -and $null -eq $records[1].p95) 'A 200-operation batch is one observed batch, not 200 latency samples.'
    Assert-Performance ($records[2].operationCount -eq 350 -and $records[2].operationsPerSecond -eq 8147.8) 'Rust throughput units must stay explicit.'
    Assert-Performance ($records[3].sampleCount -eq 30 -and $records[3].p50 -eq 145 -and $records[3].p95 -eq 331 -and $null -eq $records[3].rawSamples) 'Actual producer actor percentiles must be preserved without claiming raw samples exist.'
    Assert-Performance ($records[4].sampleCount -eq 5 -and $records[4].p50 -eq 3 -and $records[4].p95 -eq 5 -and $records[4].rawSamples.Count -eq 5) 'Structured raw samples must produce defined p50/p95.'
    Assert-Performance ($null -eq $records[5].p95 -and $null -eq $records[5].p50) 'Structured aggregate-only data must not acquire percentiles.'
    Assert-RustBenchCoverage $records @('raw', 'aggregate')
    Assert-PerformanceThrows { Assert-RustBenchCoverage $records @('missing') } 'exactly one'
    foreach ($invalid in @('[BENCH] unsupported!', '[BENCH_JSON] {"schemaVersion":1,"name":"raw","unit":"milliseconds","samples":[]}', '[BENCH_JSON] {"schemaVersion":1,"name":"raw","unit":"milliseconds","samples":[-1]}')) {
        Save-PerformanceText $log $invalid
        Assert-PerformanceThrows { Read-RustBenchRecords $log } '.'
    }
    Save-PerformanceText $log ''
    Assert-Performance (@(Read-RustBenchRecords $log).Count -eq 0) 'No benchmark log lines must remain empty, not a passing zero result.'
    Save-PerformanceText $log 'nsh::fps fps 0/90 | over 0.0% | cpu 3% mem 72.0 MB'
    $fps = @(Read-NshFpsSamples $log)
    Assert-Performance ($fps.Count -eq 1 -and $fps[0].fps -eq 0 -and $fps[0].memoryMiB -eq 72 -and $fps[0].overBudgetPercent -eq 0) 'Zero observed idle FPS is valid diagnostic data; units must not be relabeled.'
    Save-PerformanceText $log '[NSH_PERF] {"scenario":"test","perfStats":{"fps":1}}'
    Assert-Performance (@(Read-NshPerfRecords $log).Count -eq 1) 'Valid API records must be retained.'
    Save-PerformanceText $log '[NSH_PERF] {invalid}'
    Assert-PerformanceThrows { Read-NshPerfRecords $log } 'Invalid NSH_PERF'
    foreach ($value in @($null, '1', $true, -1, [double]::NaN)) { Assert-PerformanceThrows { Assert-NonnegativeNumber $value 'fixture' } 'Invalid numeric' }
    Assert-Performance ((Get-PerformanceOverallStatus @([pscustomobject]@{ status = 'passed' })) -eq 'passed') 'Only complete passed stages can pass.'
    Assert-Performance ((Get-PerformanceOverallStatus @([pscustomobject]@{ status = 'skipped' })) -eq 'partial') 'Skips must remain partial.'
    Assert-Performance ((Get-PerformanceOverallStatus @([pscustomobject]@{ status = 'pending' })) -eq 'partial') 'Uncollected stages must remain partial.'
    Assert-Performance ((Get-PerformanceOverallStatus @([pscustomobject]@{ status = 'failed' }, [pscustomobject]@{ status = 'skipped' })) -eq 'failed') 'Failure takes precedence over partial.'
    Assert-Performance ((Get-PerformanceOverallStatus @([pscustomobject]@{ status = 'failed' }, [pscustomobject]@{ status = 'invalid' })) -eq 'invalid') 'Changed input evidence must be invalid even if other commands failed.'
    $missing = Invoke-PerformanceCommand $sandbox $sandbox 'missing-tool' 'oint-no-such-performance-tool' @()
    Assert-Performance ($missing.status -eq 'failed' -and $null -eq $missing.exitCode -and (Test-Path (Join-Path $sandbox $missing.log))) 'Missing executable must fail and retain a raw log, not reuse an earlier exit code.'
    $pass = Invoke-PerformanceCommand $sandbox $sandbox 'success' 'pwsh' @('-NoProfile', '-Command', 'Write-Output fixture; exit 0')
    $empty = Invoke-PerformanceCommand $sandbox $sandbox 'empty-success' 'pwsh' @('-NoProfile', '-Command', 'exit 0')
    $fail = Invoke-PerformanceCommand $sandbox $sandbox 'failure' 'pwsh' @('-NoProfile', '-Command', 'Write-Output retained; exit 7')
    Assert-Performance ($pass.status -eq 'passed' -and $pass.exitCode -eq 0) 'Actual successful subprocess must report success.'
    Assert-Performance ($empty.status -eq 'passed' -and $empty.exitCode -eq 0) 'A successful command with empty stdout must retain an empty log without a launch/parsing failure.'
    Assert-Performance ($fail.status -eq 'failed' -and $fail.exitCode -eq 7 -and (Get-Content (Join-Path $sandbox $fail.log) -Raw).Contains('retained')) 'Failed subprocess must preserve its nonzero code and output.'
    Write-Output 'Performance common: JUnit, samples, Rust normalization, missing tools, subprocess exit/log and status checks passed.'
} finally { Remove-PerformanceSandbox $sandbox }
