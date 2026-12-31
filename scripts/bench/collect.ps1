<#
Run from the repo: ./scripts/bench/collect.ps1 [-Revision v1.3.2] [-ByModule] [-LogPath a.log,b.log]
-ByModule adds production totals by crate, extension or first-level UI module.
Without -Revision, include tracked and non-ignored untracked files on disk.
Count physical lines (including blanks, comments and an unterminated last line).
Tests are classified by path below; inline Rust #[cfg(test)] in production files
stays in production. No host is started. Logs are independent of -Revision.
#>
param([string]$Revision, [string[]]$LogPath, [switch]$ByModule)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$source = 'workingTree'
$target = '--untracked'
$extensions = '*.ts', '*.tsx', '*.rs'
if ($Revision) {
    $source = git -C $root rev-parse --verify --end-of-options "$Revision^{commit}"
    if ($LASTEXITCODE) { throw 'Invalid Git revision' }
    $target = $source
    $paths = git -C $root -c core.quotePath=false ls-tree -r --name-only $source
} else {
    $paths = git -C $root -c core.quotePath=false ls-files -co --exclude-standard --deduplicate -- @extensions
}
if ($LASTEXITCODE) { throw 'Cannot list source files' }

# One Git scan, not one git show per file. Empty files have no grep result.
$lines = @{}
$counts = git -C $root -c core.quotePath=false grep --no-color --no-heading --no-break -c -e '^' $target -- @extensions
if ($LASTEXITCODE -gt 1) { throw 'Cannot count source lines' }
foreach ($row in $counts) {
    if ($row -match '^(?:[0-9a-f]+:)?(.+):(\d+)$') { $lines[$Matches[1]] = [int]$Matches[2] }
}
$modules = @{}
$code = [ordered]@{}
foreach ($key in 'ts_tsx.production', 'ts_tsx.test', 'rust.production', 'rust.test') {
    $code[$key] = [ordered]@{ files = 0; lines = 0 }
}
foreach ($path in $paths) {
    if ($path -cnotmatch '\.(tsx?|rs)$') { continue }
    if (!$Revision -and ![IO.File]::Exists((Join-Path $root $path))) { continue }
    $language = if ($path.EndsWith('.rs')) { 'rust' } else { 'ts_tsx' }
    $test = $path -match '(^|/)(tests?|__tests__)/|\.(test|spec)\.tsx?$|(/|^|_)tests?\.rs$|/bin/oint-fixture\.rs$'
    $kind = if ($test) { 'test' } else { 'production' }
    $code["$language.$kind"].files++
    $code["$language.$kind"].lines += [int]$lines[$path]
    if ($ByModule -and !$test) {
        $module = if ($path -match '^((?:crates|ext|src)/[^/]+)/') { $Matches[1] } else { $path }
        if (!$modules.ContainsKey($module)) {
            $modules[$module] = [pscustomobject]@{ module = $module; files = 0; lines = 0 }
        }
        $modules[$module].files++
        $modules[$module].lines += [int]$lines[$path]
    }
}

# Only emit known labels from oint-git and oint-workbench, never raw log fields.
$operations = 'add|branch|cat-file|checkout|commit|config|diff|fetch|for-each-ref|init|log|ls-files|merge|pull|push|reset|restore|rev-parse|rm|show|status|symbolic-ref|update-ref|worktree|other'
$pattern = "(?:\[oint-git\] operation=($operations) arg_count=\d+|\[oint-workbench\] (actor_tick|actor_phase=kanban)) elapsed_ms=([0-9]+(?:\.[0-9]+)?)(?=\s|$)"
$samples = @{}
foreach ($file in $LogPath) {
    Get-Content -LiteralPath $file -Encoding UTF8 | ForEach-Object {
        if ($_ -cmatch $pattern) {
            $group = if ($Matches[1]) { 'git.' + $Matches[1] } else { $Matches[2] }
            if (!$samples.ContainsKey($group)) { $samples[$group] = [Collections.Generic.List[double]]::new() }
            $samples[$group].Add([double]$Matches[3])
        }
    }
}
$profile = foreach ($group in ($samples.Keys | Sort-Object)) {
    $ms = $samples[$group]
    $ms.Sort()
    $stats = [ordered]@{ group = $group; count = $ms.Count }
    foreach ($p in 50, 95, 99) {
        $stats["p${p}_ms"] = $ms[[Math]::Ceiling($ms.Count * $p / 100) - 1]
    }
    $stats
}
$report = [ordered]@{
    source = $source
    code = $code
    profile = @($profile)
    notes = @(
        'Physical lines including blanks/comments. File-based test split; inline tests remain in production.'
        'Nearest-rank ms from supplied logs only. Actor logs cover slow events only; no samples means no estimate.'
    )
}
if ($ByModule) {
    $report.productionModules = @($modules.Values | Sort-Object @{ Expression = 'lines'; Descending = $true }, module)
}
$report | ConvertTo-Json -Depth 4
