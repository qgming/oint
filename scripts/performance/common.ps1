$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Save-PerformanceText([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}

function Invoke-PerformanceCommand([string]$Root, [string]$Directory, [string]$Name, [string]$Executable, [string[]]$Arguments) {
    $logPath = Join-Path $Directory "$Name.log"
    $started = [datetime]::UtcNow
    $exitCode = $null
    $errorText = $null
    $writer = [IO.StreamWriter]::new($logPath, $false, [Text.UTF8Encoding]::new($false))
    $writer.AutoFlush = $true
    Write-Host "[$Name] $Executable $($Arguments -join ' ')"
    try {
        if (-not (Get-Command $Executable -ErrorAction SilentlyContinue)) { throw "Required executable not found: $Executable" }
        # Reset first: a failed launch must not inherit a previous command's zero.
        $global:LASTEXITCODE = $null
        & $Executable @Arguments 2>&1 | ForEach-Object { if ($null -ne $_) { $writer.WriteLine([string]$_) } }
        $exitCode = $global:LASTEXITCODE
        if ($null -eq $exitCode) { throw "Command did not provide an exit code: $Executable" }
        if ($exitCode -ne 0) { $errorText = "Command exited with code $exitCode" }
    } catch {
        $errorText = $_.Exception.Message
        $writer.WriteLine($errorText)
    } finally { $writer.Dispose() }
    return [pscustomobject]@{
        name = $Name
        executable = $Executable
        arguments = @($Arguments)
        status = if ($null -eq $errorText) { 'passed' } else { 'failed' }
        exitCode = $exitCode
        error = $errorText
        startedAt = $started.ToString('o')
        durationSeconds = ([datetime]::UtcNow - $started).TotalSeconds
        log = [IO.Path]::GetRelativePath($Root, $logPath).Replace('\', '/')
    }
}

function Read-PerformanceJson([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw "Required JSON report is missing: $Path" }
    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json -Depth 100
}

function Read-JUnitSummary([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw "Required JUnit report is missing: $Path" }
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $reader = [Xml.XmlReader]::Create($Path, $settings)
    try {
        $document = [Xml.XmlDocument]::new()
        $document.XmlResolver = $null
        $document.Load($reader)
    } finally { $reader.Dispose() }
    # Parent suites commonly repeat child totals. Sum leaf suites only.
    $suites = @($document.SelectNodes('//testsuite[not(testsuite)]'))
    if ($suites.Count -eq 0) { throw "JUnit has no leaf testsuites: $Path" }
    $totals = [ordered]@{ tests = 0; failures = 0; errors = 0; skipped = 0; passed = 0; timeSeconds = 0.0; summedSuiteTimeSeconds = 0.0; timeBasis = 'sum of leaf-suite times' }
    foreach ($suite in $suites) {
        $counts = @{}
        foreach ($key in @('tests', 'failures', 'errors', 'skipped')) {
            $value = 0
            $attribute = $suite.GetAttribute($key)
            if (($attribute -or $key -eq 'tests') -and (-not [int]::TryParse($attribute, [ref]$value) -or $value -lt 0)) { throw "Invalid JUnit $key count: $Path" }
            $counts[$key] = $value
            $totals[$key] += $value
        }
        if ($counts.failures + $counts.errors + $counts.skipped -gt $counts.tests) { throw "Inconsistent JUnit totals: $Path" }
        $cases = @($suite.SelectNodes('testcase'))
        if ($cases.Count -ne $counts.tests) { throw "JUnit tests attribute disagrees with actual testcases: $Path" }
        if ($cases.Count -gt 0) {
            foreach ($key in @('tests', 'failures', 'errors', 'skipped')) {
                $actual = if ($key -eq 'tests') { $cases.Count } else {
                    $element = @{ failures = 'failure'; errors = 'error'; skipped = 'skipped' }[$key]
                    @($suite.SelectNodes("testcase[$element]")).Count
                }
                if ($actual -ne $counts[$key]) { throw "JUnit $key attribute disagrees with testcases: $Path" }
            }
        }
        $time = 0.0
        if ($suite.HasAttribute('time') -and (-not [double]::TryParse($suite.GetAttribute('time'), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$time) -or -not [double]::IsFinite($time) -or $time -lt 0)) { throw "Invalid JUnit suite time: $Path" }
        $totals.summedSuiteTimeSeconds += $time
    }
    $totals.timeSeconds = $totals.summedSuiteTimeSeconds
    $rootTime = 0.0
    if ($document.DocumentElement.LocalName -eq 'testsuites' -and $document.DocumentElement.HasAttribute('time')) {
        if (-not [double]::TryParse($document.DocumentElement.GetAttribute('time'), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$rootTime) -or -not [double]::IsFinite($rootTime) -or $rootTime -lt 0) { throw "Invalid JUnit root time: $Path" }
        $totals.timeSeconds = $rootTime
        $totals.timeBasis = 'testsuites root wall time'
    }
    $totals.passed = $totals.tests - $totals.failures - $totals.errors - $totals.skipped
    foreach ($aggregate in @($document.SelectNodes('//testsuite[testsuite] | /testsuites'))) {
        $descendants = @($aggregate.SelectNodes('.//testsuite[not(testsuite)]'))
        foreach ($key in @('tests', 'failures', 'errors', 'skipped')) {
            if (-not $aggregate.HasAttribute($key)) { continue }
            $declared = 0
            if (-not [int]::TryParse($aggregate.GetAttribute($key), [ref]$declared) -or $declared -lt 0) { throw "Invalid JUnit aggregate $key count: $Path" }
            $actual = 0
            foreach ($descendant in $descendants) { if ($descendant.HasAttribute($key)) { $actual += [int]$descendant.GetAttribute($key) } }
            if ($declared -ne $actual) { throw "JUnit aggregate $key disagrees with leaf suites: $Path" }
        }
    }
    return [pscustomobject]$totals
}

function Assert-JUnitSuccess($Summary, [switch]$RequireAllExecuted) {
    if ($Summary.tests -le 0 -or $Summary.passed -le 0) { throw 'JUnit contains no executed passing tests' }
    if ($Summary.failures -gt 0 -or $Summary.errors -gt 0) { throw "JUnit reports $($Summary.failures) failures and $($Summary.errors) errors" }
    if ($RequireAllExecuted -and $Summary.skipped -gt 0) { throw 'The requested performance scenario was skipped' }
}

function Read-NshFpsSamples([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw "Native log is missing: $Path" }
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match 'nsh::fps\s+fps\s+(?<fps>\d+)/(?<refresh>\d+).*?\bover\s+(?<over>[\d.]+)%.*?\bcpu\s+(?<cpu>\d+)%\s+mem\s+(?<memory>[\d.]+)\s+MB') {
            [pscustomobject]@{
                fps = [int]$Matches.fps
                refreshRateHz = [int]$Matches.refresh
                overBudgetPercent = [double]::Parse($Matches.over, [Globalization.CultureInfo]::InvariantCulture)
                cpuPercent = [int]$Matches.cpu
                memoryMiB = [double]::Parse($Matches.memory, [Globalization.CultureInfo]::InvariantCulture)
                source = 'NSH --fps native log; diagnostic observation, not a visible-desktop benchmark'
            }
        }
    }
}

function Read-NshPerfRecords([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw "NSH log is missing: $Path" }
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '\[NSH_PERF\]\s+(?<json>\{.*\})') {
            try { $Matches.json | ConvertFrom-Json -Depth 30 } catch { throw "Invalid NSH_PERF record in $Path`: $($_.Exception.Message)" }
        } elseif ($line.Contains('[NSH_PERF]')) { throw "Invalid NSH_PERF record in $Path`: $line" }
    }
}

function Assert-NonnegativeNumber($Value, [string]$Name) {
    if ($null -eq $Value -or $Value -is [string] -or $Value -is [bool] -or -not [double]::IsFinite([double]$Value) -or [double]$Value -lt 0) { throw "Invalid numeric measurement: $Name" }
}

function Get-PerformanceSampleSummary([double[]]$Samples) {
    if ($Samples.Count -eq 0) { throw 'No raw samples were supplied' }
    foreach ($sample in $Samples) { Assert-NonnegativeNumber $sample 'raw sample' }
    $ordered = @($Samples | Sort-Object)
    $middle = [int][Math]::Floor($ordered.Count / 2)
    $p50 = if ($ordered.Count % 2) { $ordered[$middle] } else { ($ordered[$middle - 1] + $ordered[$middle]) / 2 }
    return [pscustomobject]@{ sampleCount = $Samples.Count; mean = ($Samples | Measure-Object -Average).Average; p50 = $p50; p95 = $ordered[[int][Math]::Ceiling(0.95 * $ordered.Count) - 1]; rawSamples = @($Samples) }
}

function Read-RustBenchRecords([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw "Rust benchmark log is missing: $Path" }
    $lineNumber = 0
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        $lineNumber++
        if ($line -match '\[BENCH_JSON\]\s+(?<json>\{.*\})') {
            $record = $Matches.json | ConvertFrom-Json -AsHashtable
            if ($record.schemaVersion -ne 1 -or -not $record.name -or $record.unit -notin @('milliseconds', 'microseconds', 'bytes', 'count')) { throw "Invalid BENCH_JSON identity at $Path`:$lineNumber" }
            if ($record.ContainsKey('samples')) {
                if ($record.samples -isnot [array] -or $record.samples.Count -eq 0) { throw 'BENCH_JSON samples must be a non-empty array' }
                foreach ($sample in $record.samples) { Assert-NonnegativeNumber $sample 'BENCH_JSON sample' }
                $summary = Get-PerformanceSampleSummary $record.samples
                foreach ($key in @('sampleCount', 'mean', 'p50', 'p95')) { $record[$key] = $summary.$key }
                $record.rawSamples = $summary.rawSamples
                $record.Remove('samples')
                $record.statisticProvenance = 'computed from supplied raw samples; median p50, nearest-rank p95'
            } else {
                if ($record.sampleCount -isnot [long] -and $record.sampleCount -isnot [int]) { throw 'BENCH_JSON sampleCount must be an integer' }
                if ($record.sampleCount -le 0 -or -not $record.ContainsKey('mean')) { throw 'BENCH_JSON requires a positive sampleCount and mean or raw samples' }
                Assert-NonnegativeNumber $record.mean 'BENCH_JSON mean'
                foreach ($key in @('mean', 'p50', 'p95')) {
                    if ($record.ContainsKey($key) -and $null -ne $record[$key]) { Assert-NonnegativeNumber $record[$key] $key } else { $record[$key] = $null }
                }
                $record.rawSamples = $null
                $record.statisticProvenance = 'producer-reported aggregate only; absent percentiles remain null'
            }
            $record.sourceLine = $lineNumber
            $record.rawLine = $line
            foreach ($key in @('sampleCount', 'mean', 'p50', 'p95', 'totalMilliseconds', 'operationCount', 'meanMicrosecondsPerOperation', 'operationsPerSecond')) {
                if ($null -ne $record[$key]) { Assert-NonnegativeNumber $record[$key] "legacy Rust $key" }
            }
            if ($record.sampleCount -le 0) { throw "Rust benchmark contains no observations: $line" }
            [pscustomobject]$record
        } elseif ($line -match '\[BENCH\]\s+(?<name>\w+)\s+\((?<fixture>[^)]*)\):\s+(?<measurement>.*)$') {
            $name = $Matches.name
            $fixture = $Matches.fixture
            $measurement = $Matches.measurement
            $record = [ordered]@{ schemaVersion = 1; name = $name; fixture = $fixture; unit = 'milliseconds'; sampleCount = $null; rawSamples = $null; mean = $null; p50 = $null; p95 = $null; totalMilliseconds = $null; operationCount = $null; meanMicrosecondsPerOperation = $null; operationsPerSecond = $null; statisticProvenance = 'legacy producer-reported aggregate; absent raw samples/percentiles remain null'; sourceLine = $lineNumber; rawLine = $line }
            if ($name -eq 'actor_idle_dispatch' -and $fixture -match '^(?<n>\d+) UI clicks$') {
                $record.sampleCount = [int]$Matches.n
                if ($measurement -notmatch '^mean=(?<mean>[\d.]+) us \([\d.]+ ms\), p50=(?<p50>[\d.]+) us, p95=(?<p95>[\d.]+) us$') { throw "Unrecognized actor benchmark measurement: $line" }
                $record.unit = 'microseconds'
                foreach ($key in @('mean', 'p50', 'p95')) { $record[$key] = [double]::Parse($Matches[$key], [Globalization.CultureInfo]::InvariantCulture) }
                $record.statisticProvenance = 'legacy producer-reported rounded microseconds; p50=sorted[n/2], p95=sorted[floor(n*95/100)] (zero-based), not recomputed; raw latency samples unavailable'
            } elseif ($measurement -match '^(?<ms>[\d.]+) ms(?: \((?<extra>[^)]*)\))?$') {
                $record.totalMilliseconds = [double]::Parse($Matches.ms, [Globalization.CultureInfo]::InvariantCulture)
                $extra = $Matches.extra
                if ($fixture -match '^avg of (?<n>\d+)$') {
                    $record.sampleCount = [int]$Matches.n
                    $record.mean = $record.totalMilliseconds
                    $record.totalMilliseconds = $null
                } else {
                    $record.sampleCount = 1 # One observed batch/startup, NOT n latency samples.
                    if ($fixture -match '(?<n>\d+)x|(?<n>\d+) sequential') { $record.operationCount = [int]$Matches.n }
                    elseif ($name -in @('streaming_writes', 'streaming_writes_batched')) { $record.operationCount = 350 }
                    if ($extra -match '^(?<n>[\d.]+) us/(?:op|cmd)$') { $record.meanMicrosecondsPerOperation = [double]::Parse($Matches.n, [Globalization.CultureInfo]::InvariantCulture) }
                    elseif ($extra -match '^(?<n>[\d.]+) ops/sec$') { $record.operationsPerSecond = [double]::Parse($Matches.n, [Globalization.CultureInfo]::InvariantCulture) }
                    elseif ($extra) { throw "Unrecognized Rust benchmark unit: $line" }
                }
            } else { throw "Unrecognized Rust benchmark measurement: $line" }
            foreach ($key in @('sampleCount', 'mean', 'p50', 'p95', 'totalMilliseconds', 'operationCount', 'meanMicrosecondsPerOperation', 'operationsPerSecond')) {
                if ($null -ne $record[$key]) { Assert-NonnegativeNumber $record[$key] 'Rust benchmark measurement' }
            }
            if ($record.sampleCount -le 0) { throw "Rust benchmark contains no observations: $line" }
            [pscustomobject]$record
        } elseif ($line.Contains('[BENCH')) { throw "Unrecognized Rust benchmark record at $Path`:$lineNumber" }
    }
}

function Assert-RustBenchCoverage([object[]]$Records, [string[]]$Names) {
    foreach ($name in $Names) {
        if (@($Records | Where-Object name -eq $name).Count -ne 1) { throw "Expected exactly one Rust benchmark record: $name" }
    }
}

function Get-PerformanceOverallStatus([object[]]$Stages) {
    if ($Stages.Count -eq 0) { return 'partial' }
    if (@($Stages | Where-Object status -eq 'invalid').Count -gt 0) { return 'invalid' }
    if (@($Stages | Where-Object status -eq 'failed').Count -gt 0) { return 'failed' }
    if (@($Stages | Where-Object status -ne 'passed').Count -gt 0) { return 'partial' }
    return 'passed'
}

function New-PerformanceInputManifest([string]$Root) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command git -CommandType Application -ErrorAction Stop).Source
    $start.WorkingDirectory = $Root
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in @('ls-files', '-z', '-co', '--exclude-standard', '--deduplicate')) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    try {
        [void]$process.Start()
        $errorTask = $process.StandardError.ReadToEndAsync()
        $text = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        $errorText = $errorTask.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw "Cannot freeze Git input inventory: $errorText" }
    } finally { $process.Dispose() }
    [string[]]$paths = $text.Split([char]0, [StringSplitOptions]::RemoveEmptyEntries)
    [Array]::Sort($paths, [StringComparer]::Ordinal)
    $files = [Collections.Generic.List[object]]::new()
    $canonical = [Text.StringBuilder]::new()
    foreach ($path in $paths) {
        $fullPath = Join-Path $Root $path
        $exists = [IO.File]::Exists($fullPath)
        $bytes = $null
        $sha256 = $null
        if ($exists) {
            $item = Get-Item -LiteralPath $fullPath -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing to freeze an external/reparse input: $path" }
            $bytes = $item.Length
            $sha256 = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash.ToLowerInvariant()
        } elseif (Test-Path -LiteralPath $fullPath) { throw "Input is a directory/submodule, not a regular file: $path" }
        $files.Add([pscustomobject][ordered]@{ path = $path; exists = $exists; bytes = $bytes; sha256 = $sha256 })
        # NUL delimiters avoid ambiguous concatenations and work for Unicode paths.
        [void]$canonical.Append($path).Append([char]0).Append([string]$exists).Append([char]0).Append([string]$bytes).Append([char]0).Append([string]$sha256).Append([char]0)
    }
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($canonical.ToString()))).ToLowerInvariant()
    return [pscustomobject]@{
        schemaVersion = 1; createdAt = [datetime]::UtcNow.ToString('o'); algorithm = 'sha256'; manifestSha256 = $hash; fileCount = $files.Count; files = @($files)
        policy = 'All Git tracked and non-ignored untracked regular files, including source, fixtures, performance scripts, lockfiles and resources; deleted tracked paths remain as exists=false. Ignored build/runtime output is excluded. Ordinal paths, NUL-delimited path/exists/bytes/sha256 aggregate.'
    }
}

function Compare-PerformanceInputManifests($Before, $After) {
    $beforeByPath = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
    $afterByPath = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
    foreach ($file in $Before.files) { $beforeByPath[$file.path] = $file }
    foreach ($file in $After.files) { $afterByPath[$file.path] = $file }
    $changed = @(@($beforeByPath.Keys) + @($afterByPath.Keys) | Sort-Object -Unique -CaseSensitive | Where-Object {
        -not $beforeByPath.ContainsKey($_) -or -not $afterByPath.ContainsKey($_) -or
        $beforeByPath[$_].sha256 -cne $afterByPath[$_].sha256 -or $beforeByPath[$_].exists -ne $afterByPath[$_].exists
    })
    return [pscustomobject]@{ valid = $Before.manifestSha256 -ceq $After.manifestSha256; beforeSha256 = $Before.manifestSha256; afterSha256 = $After.manifestSha256; changedPaths = $changed }
}
