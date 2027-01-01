. (Join-Path $PSScriptRoot 'test-support.ps1')
. (Join-Path $PSScriptRoot 'common.ps1')
$sandbox = New-PerformanceSandbox 'runner'
$repository = Join-Path $sandbox 'repository'
try {
    New-Item -ItemType Directory -Path (Join-Path $repository 'scripts/performance') -Force | Out-Null
    foreach ($name in @('run.ps1', 'common.ps1', 'source-lines.ps1', 'baselines.json', 'core.mjs', 'statistics.mjs', 'package-size.ps1')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $repository "scripts/performance/$name") }
    foreach ($directory in @('src', 'tests/fixtures')) { New-Item -ItemType Directory -Path (Join-Path $repository $directory) -Force | Out-Null }
    Save-PerformanceText (Join-Path $repository '.gitignore') "logs/`n.nsh/`n"
    Save-PerformanceText (Join-Path $repository 'src/example.ts') "one`ntwo`n"
    Save-PerformanceText (Join-Path $repository 'tests/fixtures/example.tsx') 'fixture'
    Save-PerformanceText (Join-Path $repository 'scripts/performance/candidate-fixture.txt') 'script input'
    Initialize-PerformanceTestGit $repository
    Invoke-PerformanceTestGit $repository @('add', '.') | Out-Null
    Invoke-PerformanceTestGit $repository @('commit', '-qm', 'runner fixture baseline') | Out-Null
    $baseline = (Invoke-PerformanceTestGit $repository @('rev-parse', 'HEAD') | Out-String).Trim()
    # Candidate HEAD advances; -CodeBaseline must remain the earlier commit.
    Save-PerformanceText (Join-Path $repository 'src/example.ts') "one`ntwo`nthree`n"
    Invoke-PerformanceTestGit $repository @('add', '.') | Out-Null
    Invoke-PerformanceTestGit $repository @('commit', '-qm', 'runner fixture candidate') | Out-Null
    $wrapper = Join-Path $sandbox 'mock-tools.ps1'
    Save-PerformanceText $wrapper @'
param([string]$Repository, [string]$CodeBaseline, [string]$Case)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$global:fixtureCase = $Case
$global:fixtureRepository = $Repository
function node {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    if ($Arguments[0] -eq '--version') { return 'v26.13.0 mock' }
    if ($global:fixtureCase -eq 'missing-core-report') { return }
    $output = ($Arguments | Where-Object { $_.StartsWith('--output=') }).Substring(9)
    $measure = @{ sampleCount = 3; samples = @(1.0, 2.0, 3.0); p50 = 2; p95 = 3 }
    $names = @('reuseRows.unchanged-10000', 'reconcileOverview.one-change-4000', 'statusAgents.256-agents-2048-tasks', 'utf8Bytes.ascii-256', 'utf8Bytes.ascii-8192', 'utf8Bytes.mixed-8192')
    $results = @($names | ForEach-Object { @{ name = $_; iterationsPerSample = 1; samples = 3; millisecondsPerOperation = @{ baseline = $measure; workingTree = $measure } } })
    $baseline = ($Arguments | Where-Object { $_.StartsWith('--baseline=') }).Substring(11)
    $head = (& git -C $global:fixtureRepository rev-parse HEAD | Out-String).Trim()
    @{ schemaVersion = 2; baseline = @{ commit = $baseline }; workingTree = @{ head = $head }; results = $results } | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $output -Encoding utf8NoBOM
}
function rustc {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    return 'rustc mock'
}
function cargo {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    if ($Arguments[0] -eq '--version') { return 'cargo mock' }
    if ($global:fixtureCase -eq 'empty-rust') { return }
    if ($Arguments -contains 'perf_bench') {
        '[BENCH] workbench_open (avg of 5): 3.82 ms'
        '[BENCH] streaming_writes (300 text + 50 tool = 350 ops): 42.96 ms (8147.8 ops/sec)'
        '[BENCH] streaming_writes_batched (300 text + 50 tool in 10 ticks): 13.91 ms (25167.9 ops/sec)'
        '[BENCH] lookup_via_overview (200x over 20 proj / 200 sess): 49.10 ms (245.5 us/op)'
        '[BENCH] lookup_via_get_session (200x over 20 proj / 200 sess): 1.02 ms (5.1 us/op)'
        '[BENCH] read_messages_40 (200x): 27.87 ms (139.4 us/op)'
    } elseif ($Arguments -contains 'bench_actor_idle_dispatch_and_startup') {
        '[BENCH] client_open (10 collab groups): 35.40 ms'
        '[BENCH] actor_idle_dispatch (30 UI clicks): mean=179 us (0.18 ms), p50=145 us, p95=331 us'
        '[BENCH] actor_burst_commands (200 sequential): 3.13 ms (15.7 us/cmd)'
    }
}
function nsh {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    if ($Arguments[0] -eq '--version') { return 'nsh 0.12.0 mock' }
    $native = $Arguments -contains '--target'
    $work = $Arguments -contains 'tests/performance-work-counts.test.ts'
    $functional = -not $native -and -not $work
    if ($functional -and $global:fixtureCase -eq 'exception') { throw 'mock functional launch exception' }
    $junit = $Arguments[[array]::IndexOf($Arguments, '--junit') + 1]
    if (-not ($functional -and $global:fixtureCase -eq 'missing-junit')) {
        $xml = '<testsuites time="0.1"><testsuite tests="1"><testcase name="mock"/></testsuite></testsuites>'
        if ($functional -and $global:fixtureCase -eq 'malformed-junit') { $xml = '<testsuite' }
        if ($functional -and $global:fixtureCase -eq 'junit-failure') { $xml = '<testsuite tests="1" failures="1"><testcase><failure/></testcase></testsuite>' }
        if ($native -and $global:fixtureCase -eq 'native-skipped') { $xml = '<testsuite tests="1" skipped="1"><testcase><skipped/></testcase></testsuite>' }
        [IO.File]::WriteAllText($junit, $xml)
    }
    if ($functional) {
        if ($global:fixtureCase -eq 'nonzero') { $global:LASTEXITCODE = 7 }
        $path = switch ($global:fixtureCase) {
            'changed-source' { 'src/example.ts' }
            'changed-fixture' { 'tests/fixtures/example.tsx' }
            'changed-script' { 'scripts/performance/candidate-fixture.txt' }
            default { $null }
        }
        if ($path) { [IO.File]::WriteAllText((Join-Path $global:fixtureRepository $path), 'content changed during mocked test') }
    }
    if ($native -and $global:fixtureCase -ne 'empty-native') {
        'nsh::fps fps 0/90 | over 0.0% | cpu 3% mem 72.0 MB'
        '[NSH_PERF] {"schemaVersion":1,"mode":"windows-native-headless-api-smoke","sampleCount":1,"memoryUnit":"bytes","scenario":"signal-commit","perfStats":{"fps":0,"refreshRate":90,"dropped":0,"memory":72000000}}'
    }
    if ($work -and $global:fixtureCase -ne 'empty-work-counts') {
        foreach ($scenario in @('append-10000-row-list', 'prepend-10000-row-list', 'visible-row-update-10000-row-list')) {
            $counts = switch ($scenario) {
                'append-10000-row-list' { @{ ops = 5; commits = 2; mountItems = 9; layouts = 0; textMeasures = 1 } }
                'prepend-10000-row-list' { @{ ops = 49; commits = 1; mountItems = 49; layouts = 0; textMeasures = 0 } }
                'visible-row-update-10000-row-list' { @{ ops = 2; commits = 1; mountItems = 1; layouts = 0; textMeasures = 1 } }
            }
            foreach ($repetition in 1..3) { '[NSH_PERF] ' + (@{ schemaVersion = 1; mode = 'headless-work-counts'; sampleCount = 1; sampleRows = 10000; scenario = $scenario; repetition = $repetition; workCounts = $counts } | ConvertTo-Json -Compress -Depth 5) }
        }
    }
}
if ($Case -eq 'changed-source') { [IO.File]::WriteAllText((Join-Path $Repository 'src/example.ts'), 'already dirty before run') }
$codeRef = if ($Case -eq 'invalid-code-baseline') { 'does-not-exist' } else { $CodeBaseline }
& (Join-Path $Repository 'scripts/performance/run.ps1') -Baseline $CodeBaseline -CodeBaseline $codeRef -Samples 3 -SkipBundle
exit $LASTEXITCODE
'@
    $cases = @(
        @{ name = 'partial'; status = 'partial'; exitCode = 2; failedStage = $null },
        @{ name = 'missing-junit'; status = 'failed'; exitCode = 1; failedStage = 'nsh-functional' },
        @{ name = 'malformed-junit'; status = 'failed'; exitCode = 1; failedStage = 'nsh-functional' },
        @{ name = 'junit-failure'; status = 'failed'; exitCode = 1; failedStage = 'nsh-functional' },
        @{ name = 'nonzero'; status = 'failed'; exitCode = 1; failedStage = 'nsh-functional' },
        @{ name = 'exception'; status = 'failed'; exitCode = 1; failedStage = 'nsh-functional' },
        @{ name = 'empty-native'; status = 'failed'; exitCode = 1; failedStage = 'nsh-native-performance' },
        @{ name = 'native-skipped'; status = 'failed'; exitCode = 1; failedStage = 'nsh-native-performance' },
        @{ name = 'empty-work-counts'; status = 'failed'; exitCode = 1; failedStage = 'nsh-work-counts' },
        @{ name = 'empty-rust'; status = 'failed'; exitCode = 1; failedStage = 'rust-core' },
        @{ name = 'missing-core-report'; status = 'failed'; exitCode = 1; failedStage = 'tsx-core' },
        @{ name = 'invalid-code-baseline'; status = 'failed'; exitCode = 1; failedStage = 'source-lines' },
        @{ name = 'changed-source'; status = 'invalid'; exitCode = 3; failedStage = $null },
        @{ name = 'changed-fixture'; status = 'invalid'; exitCode = 3; failedStage = $null },
        @{ name = 'changed-script'; status = 'invalid'; exitCode = 3; failedStage = $null }
    )
    foreach ($case in $cases) {
        $before = @(Get-ChildItem -LiteralPath (Join-Path $repository 'logs/performance') -Directory -ErrorAction SilentlyContinue | ForEach-Object Name)
        $output = @(& pwsh -NoProfile -File $wrapper -Repository $repository -CodeBaseline $baseline -Case $case.name 2>&1 | ForEach-Object { $_.ToString() })
        $exitCode = $LASTEXITCODE
        $newRun = @(Get-ChildItem -LiteralPath (Join-Path $repository 'logs/performance') -Directory | Where-Object { $before -notcontains $_.Name })
        Assert-Performance ($newRun.Count -eq 1) "Mocked $($case.name) must create exactly one report directory."
        $report = Read-PerformanceJson (Join-Path $newRun[0].FullName 'report.json')
        if ($exitCode -ne $case.exitCode -or $report.overallStatus -ne $case.status) { throw "Mocked $($case.name): expected $($case.status)/$($case.exitCode), got $($report.overallStatus)/$exitCode`n$($output -join "`n")`n$($report.stages | ConvertTo-Json -Depth 5)" }
        Assert-Performance ($report.runState -eq 'completed') "Mocked $($case.name) must continue to a complete diagnostic report."
        if ($case.failedStage) { Assert-Performance (($report.stages | Where-Object name -eq $case.failedStage).status -eq 'failed') "Mocked $($case.name) stage must fail." }
        Assert-Performance (($report.stages | Where-Object name -eq 'input-integrity').status -in @('passed', 'invalid')) "Mocked $($case.name) must reach final input validation."
        if ($case.name -ne 'invalid-code-baseline') { Assert-Performance ($report.sections.sourceLineComparison.baselineCommit -eq $baseline -and $report.sections.sourceLineComparison.baselineProductionLines -eq 2) 'Code baseline must remain frozen after candidate HEAD advances.' }
        if ($case.status -eq 'invalid') { Assert-Performance (-not $report.sections.inputIntegrity.valid -and $report.sections.inputIntegrity.changedPaths.Count -gt 0) 'Changed contents must identify invalid inputs.' }
        if ($case.name -eq 'changed-source') { Assert-Performance (($report.source.statusAtStart -join "`n") -ceq ($report.source.statusAtEnd -join "`n")) 'Hash freezing must catch edits even when Git dirty status is unchanged.' }
        Save-PerformanceText (Join-Path $repository 'src/example.ts') "one`ntwo`nthree`n"
        Save-PerformanceText (Join-Path $repository 'tests/fixtures/example.tsx') 'fixture'
        Save-PerformanceText (Join-Path $repository 'scripts/performance/candidate-fixture.txt') 'script input'
    }
    Write-Output "Performance runner: $($cases.Count) mocked continuation, missing-data, exit-status, frozen-baseline and input-invalidation cases passed; no actual benchmark/build/test executed."
} finally { Remove-PerformanceSandbox $sandbox }
