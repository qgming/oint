param(
    [string]$Revision,
    [string]$RepositoryRoot = (Join-Path $PSScriptRoot '../..')
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $RepositoryRoot).Path

function Read-GitText([string[]]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command git -CommandType Application -ErrorAction Stop).Source
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    try {
        [void]$process.Start()
        $errorTask = $process.StandardError.ReadToEndAsync()
        $text = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        $errorText = $errorTask.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw "Git failed ($($process.ExitCode)): $errorText" }
        return $text
    } finally { $process.Dispose() }
}

if ($Revision) {
    $source = (Read-GitText @('rev-parse', '--verify', '--end-of-options', "$Revision^{commit}")).Trim()
    $paths = (Read-GitText @('ls-tree', '-r', '-z', '--name-only', $source)).Split([char]0, [StringSplitOptions]::RemoveEmptyEntries)
} else {
    $source = 'workingTree'
    $paths = (Read-GitText @('ls-files', '-z', '-co', '--exclude-standard', '--deduplicate', '--', '*.ts', '*.tsx', '*.rs')).Split([char]0, [StringSplitOptions]::RemoveEmptyEntries)
}

$code = [ordered]@{}
foreach ($key in 'ts_tsx.production', 'ts_tsx.test', 'rust.production', 'rust.test') {
    $code[$key] = [ordered]@{ files = 0; lines = 0 }
}
$modules = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
foreach ($path in ($paths | Sort-Object -CaseSensitive)) {
    if ($path -cnotmatch '\.(tsx?|rs)$') { continue }
    $fullPath = Join-Path $root $path
    if (-not $Revision -and -not [IO.File]::Exists($fullPath)) { continue }
    $language = if ($path.EndsWith('.rs', [StringComparison]::Ordinal)) { 'rust' } else { 'ts_tsx' }
    $isTest = $path -match '(^|/)(tests?|__tests__)/|\.(test|spec)\.tsx?$|(/|^|_)tests?\.rs$|/bin/oint-fixture\.rs$'
    $kind = if ($isTest) { 'test' } else { 'production' }
    $content = if ($Revision) { Read-GitText @('show', '--no-ext-diff', "$source`:$path") } else { [IO.File]::ReadAllText($fullPath) }
    # Match ReadAllLines for empty files, CR/LF/CRLF and final unterminated lines.
    # Counting git's pipeline objects loses trailing/empty-line information.
    $lineCount = [regex]::Matches($content, '\r\n|\n|\r').Count
    if ($content.Length -gt 0 -and $content[-1] -ne "`n" -and $content[-1] -ne "`r") { $lineCount++ }
    $code["$language.$kind"].files++
    $code["$language.$kind"].lines += $lineCount
    if (-not $isTest) {
        $module = if ($path -match '^((?:crates|ext|src)/[^/]+)/') { $Matches[1] } else { $path }
        if (-not $modules.ContainsKey($module)) { $modules[$module] = [ordered]@{ module = $module; files = 0; lines = 0 } }
        $modules[$module].files++
        $modules[$module].lines += $lineCount
    }
}

$totalProductionLines = $code['ts_tsx.production'].lines + $code['rust.production'].lines
$moduleRows = [Collections.Generic.List[object]]::new()
foreach ($value in $modules.Values) { $moduleRows.Add([pscustomobject]$value) }
$moduleRows.Sort([Comparison[object]]{
    param($left, $right)
    $byLines = ([int]$right.lines).CompareTo([int]$left.lines)
    if ($byLines -ne 0) { return $byLines }
    return [StringComparer]::Ordinal.Compare([string]$left.module, [string]$right.module)
})
[ordered]@{
    schemaVersion = 2
    classifier = 'physical-ts-tsx-rust-v1'
    source = $source
    requestedRevision = if ($Revision) { $Revision } else { $null }
    countedAt = [datetime]::UtcNow.ToString('o')
    code = $code
    production = [ordered]@{
        files = $code['ts_tsx.production'].files + $code['rust.production'].files
        lines = $totalProductionLines
        halfTargetMaximumLines = [int][Math]::Floor($totalProductionLines / 2)
    }
    productionModules = @($moduleRows)
    methodology = @(
        'Counts physical source lines including blank lines, comments and a final unterminated line; CRLF, LF and CR each delimit one line.',
        'Classifies tests by path/name; inline Rust tests in other production files remain in production, matching the frozen starting classifier.',
        'Working-tree counts include tracked and non-ignored untracked .ts, .tsx and .rs files (tracked files remain counted even if subsequently ignored); revision counts use tracked files at that exact commit.',
        'Non-source extensions and untracked ignored build/dependency output are excluded; tracked source is never silently dropped as generated output.',
        'Modules are sorted by numeric line count descending and then ordinal module name ascending; ties, input file order and machine culture do not change the report.'
    )
} | ConvertTo-Json -Depth 8
