param(
    # Historical hotspot/bundle comparison, NOT the code-reduction baseline.
    [string]$Baseline = 'v1.2.0',
    [string]$CodeBaseline = '1a0345a4e13304f539617b276c08c6eef03cb825',
    [ValidateRange(3, 101)][int]$Samples = 9,
    [ValidateRange(1, 32)][int]$UiJobs = 2,
    [switch]$SkipCore,
    [switch]$SkipUi,
    [switch]$SkipNativeFps,
    [switch]$SkipWorkCounts,
    [switch]$SkipRust,
    [switch]$SkipRustQuality,
    [switch]$SkipBundle
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'common.ps1')
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$previousDirectory = Get-Location
$previousDataHome = $env:OINT_NSH_DATA_HOME
Set-Location -LiteralPath $root
$runId = [datetime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff') + "-$PID-" + [guid]::NewGuid().ToString('N').Substring(0, 6)
$relativeRunDirectory = "logs/performance/$runId"
$runDirectory = Join-Path $root $relativeRunDirectory
New-Item -ItemType Directory -Path $runDirectory | Out-Null
$reportPath = Join-Path $runDirectory 'report.json'
$commands = [Collections.Generic.List[object]]::new()
$sections = [ordered]@{}
$stages = [ordered]@{}
foreach ($name in @('input-freeze', 'environment', 'source-lines', 'tsx-core', 'rust-core', 'rust-actor', 'rust-format', 'rust-workspace-tests', 'rust-clippy', 'nsh-test-fixture', 'nsh-functional', 'nsh-native-performance', 'nsh-work-counts', 'nsh-release-bundle', 'input-integrity')) {
    $stages[$name] = [pscustomobject]@{ name = $name; status = 'pending'; reason = $null; commands = @(); durationSeconds = $null }
}
$report = [ordered]@{
    schemaVersion = 2
    createdAt = [datetime]::UtcNow.ToString('o')
    updatedAt = $null
    runId = $runId
    runState = 'running'
    source = [ordered]@{ commit = $null; branch = $null; dirty = $null; statusAtStart = @(); statusAtEnd = @(); changedDuringRun = $null }
    baselines = [ordered]@{ code = [ordered]@{ ref = $CodeBaseline; commit = $null; purpose = 'frozen production-line reduction baseline' }; microbenchmarkAndBundle = [ordered]@{ ref = $Baseline; commit = $null; comparisonKind = $null; purpose = 'separate timed hotspot/bundle reference; not automatically the current-round baseline' } }
    environment = [ordered]@{}
    sections = $sections
    stages = @()
    commands = @()
    overallStatus = 'partial'
    interpretation = @(
        'Skipped, missing or uncollected sections are not passes. A partial report exits 2; failure exits 1; changed inputs invalidate the report and exit 3; only a complete passed run exits 0.',
        'Ordinary JUnit ignores are counted explicitly; native/work-count scenarios must execute without skips. Suite duration is not a startup or interaction benchmark.',
        'TSX core p50/p95 summarize per-operation batch averages in Node/V8, not NSH or individual interaction latency. Small sample counts do not establish reliable tail latency.',
        'Rust legacy means/batch totals retain sample counts and null unavailable percentiles; no p95 is inferred from a mean. Producer-reported actor percentiles are labeled as such.',
        'NSH workCounts are deterministic framework counters. Windows headless --fps/perfStats are API diagnostics, not representative visible-desktop FPS or whole-app memory reduction.',
        'NSH overBudgetPercent is not PerfStats.dropped; log memoryMiB is not perfStats.memory bytes. No cross-unit or cross-layer aggregate speedup is computed.',
        'The frozen code baseline is independent of the historical v1.2.0 microbenchmark/bundle baseline. Candidate HEAD never silently becomes the code baseline.',
        '100x requires baseline/candidate >= 100 for the same operation, equivalent outputs, workload, units, target and environment, with raw evidence and no tail/correctness regression. A hotspot is not a whole-application claim.',
        'Halving requires production physical lines <= floor(frozen baseline / 2), identical classifier and functional/native acceptance. Moving code into tests, generated files, dependencies or unsupported omissions is not a valid reduction.',
        'All Git-visible source/fixture/script/lockfile/resource inputs are SHA-256 inventoried before and after collection. Any inventory/content or HEAD change invalidates this report. An edit changed and restored between snapshots is not detectable; use a quiescent checkout for formal evidence.'
    )
}

function Save-RunReport {
    $report.updatedAt = [datetime]::UtcNow.ToString('o')
    $report.stages = @($stages.Values)
    $report.commands = @($commands)
    $report.overallStatus = Get-PerformanceOverallStatus @($stages.Values)
    Save-PerformanceText $reportPath ($report | ConvertTo-Json -Depth 100)
}

function Invoke-RunCommand([string]$Name, [string]$Executable, [string[]]$Arguments) {
    $result = Invoke-PerformanceCommand $root $runDirectory $Name $Executable $Arguments
    $commands.Add($result)
    return $result
}

function Assert-CommandSuccess($Result) {
    if ($Result.status -ne 'passed') { throw "$($Result.name): $($Result.error); see $($Result.log)" }
}

function Invoke-Stage([string]$Name, [bool]$Skip, [scriptblock]$Action) {
    $stage = $stages[$Name]
    if ($Skip) {
        $stage.status = 'skipped'
        $stage.reason = 'Explicitly disabled by runner parameter'
        Save-RunReport
        return
    }
    $stage.status = 'running'
    Save-RunReport
    $started = [datetime]::UtcNow
    $commandIndex = $commands.Count
    try {
        & $Action
        if ($stage.status -eq 'running') { $stage.status = 'passed' }
    } catch {
        $stage.status = 'failed'
        $stage.reason = $_.Exception.Message
        Write-Warning "[$Name] $($stage.reason)"
    } finally {
        $stage.commands = @($commands | Select-Object -Skip $commandIndex | ForEach-Object name)
        $stage.durationSeconds = ([datetime]::UtcNow - $started).TotalSeconds
        Save-RunReport
    }
}

function Read-GitMetadata([string[]]$Arguments) {
    $lines = @(& git -C $root @Arguments 2>&1 | ForEach-Object { $_.ToString() })
    if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed: $($lines -join ' ')" }
    return $lines
}

function Resolve-MicrobenchmarkBaseline {
    $resolved = (Read-GitMetadata @('rev-parse', '--verify', '--end-of-options', "$Baseline^{commit}") | Out-String).Trim()
    $manifest = Read-PerformanceJson (Join-Path $PSScriptRoot 'baselines.json')
    $report.baselines.microbenchmarkAndBundle.commit = $resolved
    $report.baselines.microbenchmarkAndBundle.comparisonKind = if ($resolved -eq $manifest.code.commit) { 'current-round-start' } elseif ($resolved -eq $manifest.historicalMicrobenchmark.commit) { 'historical-reference-not-current-round' } else { 'custom-reference' }
}

function Get-ToolVersion([string]$Executable, [string[]]$Arguments = @('--version')) {
    try {
        if (-not (Get-Command $Executable -ErrorAction SilentlyContinue)) { throw 'executable not found' }
        $global:LASTEXITCODE = $null
        $text = @(& $Executable @Arguments 2>&1 | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine
        if ($global:LASTEXITCODE -ne 0 -or -not $text) { throw "version command failed ($($global:LASTEXITCODE))" }
        return [pscustomobject]@{ status = 'available'; value = $text.Trim(); error = $null }
    } catch { return [pscustomobject]@{ status = 'unavailable'; value = $null; error = $_.Exception.Message } }
}

Save-RunReport
try {
    $env:OINT_NSH_DATA_HOME = Join-Path $root '.nsh/dev-data'
    New-Item -ItemType Directory -Force -Path $env:OINT_NSH_DATA_HOME | Out-Null
    Invoke-Stage 'input-freeze' $false {
        $report.source.commit = (Read-GitMetadata @('rev-parse', 'HEAD') | Out-String).Trim()
        $sections.inputManifestBefore = [pscustomobject]@{ path = "$relativeRunDirectory/inputs-before.json"; manifestSha256 = $null; fileCount = $null }
        $manifest = New-PerformanceInputManifest $root
        Save-PerformanceText (Join-Path $runDirectory 'inputs-before.json') ($manifest | ConvertTo-Json -Depth 10)
        $sections.inputManifestBefore.manifestSha256 = $manifest.manifestSha256
        $sections.inputManifestBefore.fileCount = $manifest.fileCount
    }
    Invoke-Stage 'environment' $false {
        if (-not $report.source.commit) { $report.source.commit = (Read-GitMetadata @('rev-parse', 'HEAD') | Out-String).Trim() }
        $report.source.branch = (Read-GitMetadata @('branch', '--show-current') | Out-String).Trim()
        $report.source.statusAtStart = @(Read-GitMetadata @('status', '--porcelain=v1', '--untracked-files=all'))
        $report.source.dirty = $report.source.statusAtStart.Count -gt 0
        $metadata = [ordered]@{ platform = [Environment]::OSVersion.ToString(); architecture = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString(); logicalProcessors = [Environment]::ProcessorCount; dataHome = '.nsh/dev-data'; uiJobs = $UiJobs; warnings = @() }
        if ($IsWindows) {
            try {
                $os = Get-CimInstance Win32_OperatingSystem
                $processor = Get-CimInstance Win32_Processor | Select-Object -First 1
                $metadata.os = $os.Caption
                $metadata.osVersion = $os.Version
                $metadata.osBuild = $os.BuildNumber
                $metadata.processor = $processor.Name
                $metadata.powerScheme = Get-ToolVersion 'powercfg' @('/getactivescheme')
            } catch { $metadata.warnings += $_.Exception.Message }
        } else { $metadata.warnings += 'Native Windows sections require Windows; skipped metadata is not timing evidence' }
        foreach ($tool in @('nsh', 'rustc', 'cargo', 'node')) { $metadata[$tool] = Get-ToolVersion $tool }
        $report.environment = $metadata
        $unavailable = @(@('nsh', 'rustc', 'cargo', 'node') | Where-Object { $metadata[$_].status -ne 'available' })
        if ($unavailable.Count -gt 0 -or $metadata.warnings.Count -gt 0 -or ($IsWindows -and $metadata.powerScheme.status -ne 'available')) {
            $stages['environment'].status = 'partial'
            $stages['environment'].reason = 'Incomplete environment/toolchain metadata: ' + (($unavailable + $metadata.warnings) -join '; ')
        }
    }

    Invoke-Stage 'source-lines' $false {
        $manifest = Read-PerformanceJson (Join-Path $PSScriptRoot 'baselines.json')
        $report.baselines.code.commit = (Read-GitMetadata @('rev-parse', '--verify', '--end-of-options', "$CodeBaseline^{commit}") | Out-String).Trim()
        $sections.sourceLines = (& (Join-Path $PSScriptRoot 'source-lines.ps1') | Out-String) | ConvertFrom-Json
        $sections.codeBaselineSourceLines = (& (Join-Path $PSScriptRoot 'source-lines.ps1') -Revision $report.baselines.code.commit | Out-String) | ConvertFrom-Json
        if ($sections.sourceLines.classifier -ne $sections.codeBaselineSourceLines.classifier) { throw 'Source line classifiers differ' }
        if ($report.baselines.code.commit -eq $manifest.code.commit -and ($sections.codeBaselineSourceLines.production.lines -ne $manifest.code.productionLines -or $sections.codeBaselineSourceLines.classifier -ne $manifest.code.classifier)) { throw 'Frozen code baseline no longer matches baselines.json' }
        $before = $sections.codeBaselineSourceLines.production.lines
        $after = $sections.sourceLines.production.lines
        if ($before -le 0) { throw 'Code baseline has no production source lines' }
        $sections.sourceLineComparison = [pscustomobject]@{
            baselineRef = $CodeBaseline; baselineCommit = $report.baselines.code.commit; classifier = $sections.sourceLines.classifier
            baselineProductionLines = $before; workingTreeProductionLines = $after; absoluteDelta = $after - $before
            reductionPercent = ($before - $after) / $before * 100; halfBaselineTargetMaximumLines = [int][Math]::Floor($before / 2)
            numericalHalfTargetMet = $after -le [Math]::Floor($before / 2)
            acceptance = 'Numeric threshold only; equivalent behavior/native acceptance and no scope shifting are independently required'
        }
    }

    Invoke-Stage 'tsx-core' $SkipCore {
        Resolve-MicrobenchmarkBaseline
        $corePath = Join-Path $runDirectory 'core.json'
        $result = Invoke-RunCommand 'tsx-core' 'node' @('--expose-gc', (Join-Path $PSScriptRoot 'core.mjs'), "--baseline=$($report.baselines.microbenchmarkAndBundle.commit)", "--samples=$Samples", "--output=$corePath")
        Assert-CommandSuccess $result
        $sections.tsxCore = Read-PerformanceJson $corePath
        $expectedNames = @('reuseRows.unchanged-10000', 'reconcileOverview.one-change-4000', 'statusAgents.256-agents-2048-tasks', 'utf8Bytes.ascii-256', 'utf8Bytes.ascii-8192', 'utf8Bytes.mixed-8192')
        if ($sections.tsxCore.schemaVersion -ne 2 -or @($sections.tsxCore.results).Count -ne $expectedNames.Count) { throw 'Core report has missing or incompatible scenarios' }
        if ($sections.tsxCore.baseline.commit -ne $report.baselines.microbenchmarkAndBundle.commit -or $sections.tsxCore.workingTree.head -ne $report.source.commit) { throw 'Core report does not match the frozen baseline/candidate commits' }
        foreach ($name in $expectedNames) { if (@($sections.tsxCore.results | Where-Object name -eq $name).Count -ne 1) { throw "Missing/duplicate core scenario: $name" } }
        foreach ($scenario in $sections.tsxCore.results) {
            if ($scenario.iterationsPerSample -le 0 -or $scenario.samples -ne $Samples) { throw "Core scenario has no timed iterations: $($scenario.name)" }
            foreach ($variant in @('baseline', 'workingTree')) {
                $measurement = $scenario.millisecondsPerOperation.$variant
                if (@($measurement.samples).Count -ne $Samples -or $measurement.sampleCount -ne $Samples) { throw "Missing raw core samples: $($scenario.name)/$variant" }
                foreach ($sample in $measurement.samples) { Assert-NonnegativeNumber $sample 'core sample' }
                Assert-NonnegativeNumber $measurement.p50 'core p50'
                Assert-NonnegativeNumber $measurement.p95 'core p95'
                $summary = Get-PerformanceSampleSummary $measurement.samples
                if ($measurement.p50 -ne $summary.p50 -or $measurement.p95 -ne $summary.p95 -or $measurement.p50 -le 0) { throw "Core percentiles disagree with raw samples or are below clock resolution: $($scenario.name)/$variant" }
            }
        }
    }

    Invoke-Stage 'rust-core' $SkipRust {
        $result = Invoke-RunCommand 'rust-core' 'cargo' @('test', '--locked', '--offline', '--release', '-p', 'oint-core', '--test', 'perf_bench', '--', '--ignored', '--nocapture', '--test-threads=1')
        $records = @(Read-RustBenchRecords (Join-Path $runDirectory 'rust-core.log'))
        $sections.rustCore = [pscustomobject]@{ records = $records; rawLog = $result.log }
        Assert-CommandSuccess $result
        Assert-RustBenchCoverage $records @('streaming_writes', 'streaming_writes_batched', 'lookup_via_overview', 'lookup_via_get_session', 'read_messages_40', 'workbench_open')
    }
    Invoke-Stage 'rust-actor' $SkipRust {
        $result = Invoke-RunCommand 'rust-actor' 'cargo' @('test', '--locked', '--offline', '--release', '-p', 'oint-workbench', 'bench_actor_idle_dispatch_and_startup', '--', '--ignored', '--nocapture', '--test-threads=1')
        $records = @(Read-RustBenchRecords (Join-Path $runDirectory 'rust-actor.log'))
        $sections.rustActor = [pscustomobject]@{ records = $records; rawLog = $result.log }
        Assert-CommandSuccess $result
        Assert-RustBenchCoverage $records @('client_open', 'actor_idle_dispatch', 'actor_burst_commands')
    }
    Invoke-Stage 'rust-format' $SkipRustQuality { Assert-CommandSuccess (Invoke-RunCommand 'rust-format' 'cargo' @('fmt', '--all', '--', '--check')) }
    Invoke-Stage 'rust-workspace-tests' $SkipRustQuality { Assert-CommandSuccess (Invoke-RunCommand 'rust-workspace-tests' 'cargo' @('test', '--locked', '--offline', '--workspace', '--all-targets', '--no-fail-fast')) }
    Invoke-Stage 'rust-clippy' $SkipRustQuality { Assert-CommandSuccess (Invoke-RunCommand 'rust-clippy' 'cargo' @('clippy', '--locked', '--offline', '--workspace', '--all-targets', '--', '-D', 'warnings')) }

    Invoke-Stage 'nsh-test-fixture' $SkipUi { Assert-CommandSuccess (Invoke-RunCommand 'nsh-test-fixture' 'cargo' @('build', '--locked', '--offline', '-p', 'oint-cli', '--bin', 'oint-fixture')) }
    Invoke-Stage 'nsh-functional' $SkipUi {
        $junit = Join-Path $runDirectory 'nsh-functional.xml'
        $result = Invoke-RunCommand 'nsh-functional' 'nsh' @('test', '--offline', '--jobs', "$UiJobs", '--junit', $junit)
        $sections.nshFunctionalTests = Read-JUnitSummary $junit
        Assert-CommandSuccess $result
        Assert-JUnitSuccess $sections.nshFunctionalTests
    }
    Invoke-Stage 'nsh-native-performance' $SkipNativeFps {
        if (-not $IsWindows) { throw 'Windows native host required; use -SkipNativeFps for an explicitly partial run elsewhere' }
        $junit = Join-Path $runDirectory 'nsh-native-performance.xml'
        $result = Invoke-RunCommand 'nsh-native-performance' 'nsh' @('test', '--offline', '--jobs', '1', '--target', 'windows', '--headless', '--fps', '--verbose', '--junit', $junit, 'tests/.native/performance-api.test.ts')
        $sections.nshNativePerformanceTests = Read-JUnitSummary $junit
        $sections.nshNativeFpsSamples = @(Read-NshFpsSamples (Join-Path $runDirectory 'nsh-native-performance.log'))
        $sections.nshNativeApiRecords = @(Read-NshPerfRecords (Join-Path $runDirectory 'nsh-native-performance.log'))
        Assert-CommandSuccess $result
        Assert-JUnitSuccess $sections.nshNativePerformanceTests -RequireAllExecuted
        if ($sections.nshNativeFpsSamples.Count -eq 0) { throw 'Native host emitted no --fps observations' }
        $records = @($sections.nshNativeApiRecords | Where-Object scenario -eq 'signal-commit')
        if ($records.Count -eq 0) { throw 'Native host emitted no perfStats record for signal-commit' }
        foreach ($record in $records) {
            if ($record.schemaVersion -ne 1 -or $record.mode -ne 'windows-native-headless-api-smoke' -or $record.sampleCount -ne 1 -or $record.memoryUnit -ne 'bytes') { throw 'Native API record has missing/invalid measurement identity or units' }
            foreach ($key in @('fps', 'refreshRate', 'dropped', 'memory')) { Assert-NonnegativeNumber $record.perfStats.$key "perfStats.$key" }
            if ($record.perfStats.dropped -gt 1 -or $record.perfStats.refreshRate -le 0 -or $record.perfStats.memory -le 0) { throw 'Native perfStats record is invalid or unavailable' }
        }
    }
    Invoke-Stage 'nsh-work-counts' $SkipWorkCounts {
        $junit = Join-Path $runDirectory 'nsh-work-counts.xml'
        $result = Invoke-RunCommand 'nsh-work-counts' 'nsh' @('test', '--offline', '--jobs', '1', '--junit', $junit, 'tests/performance-work-counts.test.ts', 'tests/list-source.test.ts', 'tests/workspace-performance.test.ts')
        $sections.nshWorkCountTests = Read-JUnitSummary $junit
        $sections.nshWorkCountRecords = @(Read-NshPerfRecords (Join-Path $runDirectory 'nsh-work-counts.log'))
        Assert-CommandSuccess $result
        Assert-JUnitSuccess $sections.nshWorkCountTests -RequireAllExecuted
        $scenarioCeilings = @{
            'append-10000-row-list' = @{ ops = 5; commits = 2; mountItems = 9; layouts = 0; textMeasures = 1 }
            'prepend-10000-row-list' = @{ ops = 49; commits = 1; mountItems = 49; layouts = 0; textMeasures = 0 }
            'visible-row-update-10000-row-list' = @{ ops = 2; commits = 1; mountItems = 1; layouts = 0; textMeasures = 1 }
        }
        foreach ($scenario in @('append-10000-row-list', 'prepend-10000-row-list', 'visible-row-update-10000-row-list')) {
            $ceilings = $scenarioCeilings[$scenario]
            $records = @($sections.nshWorkCountRecords | Where-Object scenario -eq $scenario)
            if ($records.Count -ne 3 -or ((@($records.repetition | Sort-Object) -join ',') -ne '1,2,3')) { throw "Headless host must emit exactly repetitions 1,2,3 for $scenario" }
            foreach ($record in $records) {
                if ($record.schemaVersion -ne 1 -or $record.sampleRows -ne 10000 -or $record.mode -ne 'headless-work-counts' -or $record.sampleCount -ne 1) { throw "Invalid work-count scenario identity: $scenario" }
                foreach ($key in @('ops', 'commits', 'mountItems', 'layouts', 'textMeasures')) {
                    $value = $record.workCounts.$key
                    Assert-NonnegativeNumber $value "workCounts.$key"
                    if ([Math]::Floor($value) -ne $value -or $value -gt $ceilings[$key]) { throw "workCounts exceeds frozen regression budget for $scenario/$key" }
                    if ($value -ne $records[0].workCounts.$key) { throw "workCounts is not repeatable for $scenario/$key" }
                }
                if ($record.workCounts.ops -le 0 -or $record.workCounts.commits -le 0) { throw 'workCounts did not observe any committed work' }
            }
        }
    }

    Invoke-Stage 'nsh-release-bundle' $SkipBundle {
        $bundleRelativeDirectory = "$relativeRunDirectory/package-size"
        if (-not $report.baselines.microbenchmarkAndBundle.commit) { Resolve-MicrobenchmarkBaseline }
        $result = Invoke-RunCommand 'nsh-release-bundle' 'pwsh' @('-NoProfile', '-File', (Join-Path $PSScriptRoot 'package-size.ps1'), '-Baseline', $report.baselines.microbenchmarkAndBundle.commit, '-OutputDirectory', $bundleRelativeDirectory)
        $sections.bundleSize = Read-PerformanceJson (Join-Path $root "$bundleRelativeDirectory/report.json")
        if ($result.exitCode -eq 2 -and $sections.bundleSize.status -eq 'partial') {
            $stages['nsh-release-bundle'].status = 'partial'
            $stages['nsh-release-bundle'].reason = 'Build measurements collected, but baseline worktree was preserved for manual inspection; see package-size/report.json'
        } else { Assert-CommandSuccess $result }
        if ($sections.bundleSize.status -notin @('passed', 'partial') -or @($sections.bundleSize.results).Count -ne 2) { throw 'Bundle report is incomplete' }
        foreach ($bundle in $sections.bundleSize.results) {
            if ($bundle.totals.files -le 0 -or $bundle.totals.totalBytes -le 0) { throw 'Bundle report contains no artifact bytes' }
        }
    }
    Invoke-Stage 'input-integrity' $false {
        $after = New-PerformanceInputManifest $root
        Save-PerformanceText (Join-Path $runDirectory 'inputs-after.json') ($after | ConvertTo-Json -Depth 10)
        $sections.inputManifestAfter = [pscustomobject]@{ path = "$relativeRunDirectory/inputs-after.json"; manifestSha256 = $after.manifestSha256; fileCount = $after.fileCount }
        $before = Read-PerformanceJson (Join-Path $runDirectory 'inputs-before.json')
        $sections.inputIntegrity = Compare-PerformanceInputManifests $before $after
        $endHead = (Read-GitMetadata @('rev-parse', 'HEAD') | Out-String).Trim()
        $report.source.statusAtEnd = @(Read-GitMetadata @('status', '--porcelain=v1', '--untracked-files=all'))
        $report.source.changedDuringRun = -not $sections.inputIntegrity.valid -or $endHead -ne $report.source.commit
    }
    if ($report.source.changedDuringRun) {
        $stages['input-integrity'].status = 'invalid'
        $stages['input-integrity'].reason = 'Git-visible input content/inventory or HEAD changed during collection; this run is not valid candidate evidence'
    }
    $report.runState = 'completed'
} catch {
    $report.runState = 'interrupted'
    $report.fatalError = $_.Exception.Message
    foreach ($stage in $stages.Values) {
        if ($stage.status -in @('pending', 'running')) { $stage.status = 'failed'; $stage.reason = 'Runner interrupted: ' + $_.Exception.Message }
    }
} finally {
    Save-RunReport
    Set-Location -LiteralPath $previousDirectory
    $env:OINT_NSH_DATA_HOME = $previousDataHome
    Write-Host "Unified report: $reportPath ($($report.overallStatus))"
}
if ($report.overallStatus -eq 'invalid') { exit 3 }
if ($report.runState -ne 'completed' -or $report.overallStatus -eq 'failed') { exit 1 }
if ($report.overallStatus -ne 'passed') { exit 2 }
exit 0
