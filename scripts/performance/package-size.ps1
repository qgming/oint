param(
    [string]$Baseline = 'v1.2.0',
    [string]$OutputDirectory = ('logs/performance/package-size-' + [datetime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'common.ps1')
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outputRoot = [IO.Path]::GetFullPath((Join-Path $root $OutputDirectory))
if (-not $outputRoot.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw "Refusing output outside the repository: $outputRoot" }
if ((Test-Path -LiteralPath $outputRoot) -and @(Get-ChildItem -LiteralPath $outputRoot -Force).Count -gt 0) { throw "Refusing to overwrite an existing non-empty output directory: $outputRoot" }
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
$baselineTree = Join-Path $outputRoot ('baseline-worktree-' + [guid]::NewGuid().ToString('N'))
$baselineBundle = Join-Path $outputRoot 'bundle-baseline'
$workingBundle = Join-Path $outputRoot 'bundle-working-tree'
$createdWorktree = $false
$commands = [Collections.Generic.List[object]]::new()
$report = [ordered]@{
    schemaVersion = 2; createdAt = [datetime]::UtcNow.ToString('o'); status = 'running'; error = $null
    baseline = [ordered]@{ ref = $Baseline; commit = $null }; workingHead = $null; toolchain = $null
    results = @(); commands = @(); worktreeCleanup = [ordered]@{ directory = $baselineTree; status = 'not-created'; reason = $null }
    limitations = @(
        'Measures recursively generated bundle bytes only; not installed size, compression, startup, frame rate or process memory.',
        'The two builds use the same toolchain/flags. Baseline compatibility/build failures remain failures; no fallback revision is substituted.',
        'Source maps are included in aggregate bytes and separately listed; they are not necessarily shipped.',
        'Baseline worktree cleanup is non-forced and only attempted for this invocation''s worktree after verifying no tracked, untracked or ignored files changed. Preserved worktrees require manual inspection.'
    )
}

function Run-BundleCommand([string]$Name, [string]$Executable, [string[]]$Arguments) {
    $result = Invoke-PerformanceCommand $root $outputRoot $Name $Executable $Arguments
    $commands.Add($result)
    if ($result.status -ne 'passed') { throw "$Name failed: $($result.error); see $($result.log)" }
    return $result
}

function Measure-Bundle([string]$Label, [string]$Path) {
    $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File | Sort-Object FullName)
    if ($files.Count -eq 0) { throw "NSH build produced no files: $Path" }
    foreach ($required in @('bundle.js', 'bundle.nshc')) {
        if (@($files | Where-Object { $_.Name -eq $required -and $_.Length -gt 0 }).Count -ne 1) { throw "Expected one non-empty $required in $Path" }
    }
    $totals = [ordered]@{ files = $files.Count; totalBytes = [long](($files | Measure-Object Length -Sum).Sum) }
    foreach ($extension in @('.js', '.nshc')) { $totals[$extension.TrimStart('.') + 'Bytes'] = [long](($files | Where-Object Extension -eq $extension | Measure-Object Length -Sum).Sum) }
    $totals.jsMapBytes = [long](($files | Where-Object Name -Like '*.js.map' | Measure-Object Length -Sum).Sum)
    return [pscustomobject]@{
        label = $Label; directory = [IO.Path]::GetRelativePath($root, $Path).Replace('\', '/'); totals = $totals
        files = @($files | ForEach-Object { [pscustomobject]@{ name = [IO.Path]::GetRelativePath($Path, $_.FullName).Replace('\', '/'); bytes = $_.Length } })
    }
}

try {
    $resolved = Run-BundleCommand 'baseline-revision' 'git' @('-C', $root, 'rev-parse', '--verify', '--end-of-options', "$Baseline^{commit}")
    $report.baseline.commit = (Get-Content -LiteralPath (Join-Path $root $resolved.log) -Raw).Trim()
    $headResult = Run-BundleCommand 'working-revision' 'git' @('-C', $root, 'rev-parse', 'HEAD')
    $report.workingHead = (Get-Content -LiteralPath (Join-Path $root $headResult.log) -Raw).Trim()
    $versionResult = Run-BundleCommand 'nsh-version' 'nsh' @('--version')
    $report.toolchain = (Get-Content -LiteralPath (Join-Path $root $versionResult.log) -Raw).Trim()
    [void](Run-BundleCommand 'worktree-add' 'git' @('-C', $root, 'worktree', 'add', '--detach', $baselineTree, $report.baseline.commit))
    $createdWorktree = $true
    [void](Run-BundleCommand 'build-baseline' 'nsh' @('build', '--release', '--out', $baselineBundle, $baselineTree))
    $report.results += Measure-Bundle $Baseline $baselineBundle
    [void](Run-BundleCommand 'build-working-tree' 'nsh' @('build', '--release', '--out', $workingBundle, $root))
    $report.results += Measure-Bundle 'workingTree' $workingBundle
    $report.status = 'passed'
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
} finally {
    if ($createdWorktree) {
        $report.worktreeCleanup.status = 'preserved'
        try {
            $statusResult = Run-BundleCommand 'worktree-status' 'git' @('-C', $baselineTree, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored')
            $status = [IO.File]::ReadAllText((Join-Path $root $statusResult.log)).Trim()
            if ($status) { $report.worktreeCleanup.reason = 'Worktree contains changed/untracked/ignored files; refusing automatic removal' } else {
                [void](Run-BundleCommand 'worktree-remove' 'git' @('-C', $root, 'worktree', 'remove', $baselineTree))
                $report.worktreeCleanup.status = 'removed'
            }
        } catch { $report.worktreeCleanup.reason = $_.Exception.Message + [Environment]::NewLine + $_.ScriptStackTrace }
        if ($report.worktreeCleanup.status -ne 'removed' -and $report.status -eq 'passed') { $report.status = 'partial' }
    }
    $report.commands = @($commands)
    $reportPath = Join-Path $outputRoot 'report.json'
    Save-PerformanceText $reportPath ($report | ConvertTo-Json -Depth 30)
    Write-Host "Raw report: $reportPath ($($report.status))"
}
if ($report.status -eq 'failed') { exit 1 }
if ($report.status -ne 'passed') { exit 2 }
exit 0
