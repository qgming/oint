param(
    [string]$Baseline = 'v1.2.0',
    [string]$OutputDirectory = 'logs/performance/package-size'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outputRoot = [System.IO.Path]::GetFullPath((Join-Path $root $OutputDirectory))
$baselineTree = Join-Path $outputRoot 'baseline-worktree'
$baselineBundle = Join-Path $outputRoot 'bundle-baseline'
$workingBundle = Join-Path $outputRoot 'bundle-working-tree'

if (-not $outputRoot.StartsWith($root + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to build into an output directory outside the repository: $outputRoot"
}
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null

function Measure-Bundle([string]$Label, [string]$Path) {
    $files = @(Get-ChildItem -LiteralPath $Path -File | Sort-Object Name)
    if ($files.Count -eq 0) { throw "NSH build produced no files: $Path" }
    $totals = @{ files = $files.Count; totalBytes = [long](($files | Measure-Object Length -Sum).Sum) }
    foreach ($extension in @('.js', '.nshc')) {
        $size = ($files | Where-Object Extension -eq $extension | Measure-Object Length -Sum).Sum
        if ($null -ne $size) { $totals[$extension.TrimStart('.').Replace('.', '_') + 'Bytes'] = [long]$size }
    }
    $mapSize = ($files | Where-Object Name -Like '*.js.map' | Measure-Object Length -Sum).Sum
    if ($null -ne $mapSize) { $totals['jsMapBytes'] = [long]$mapSize }
    return [pscustomobject]@{ label = $Label; directory = $Path; totals = $totals; files = @($files | ForEach-Object { [pscustomobject]@{ name = $_.Name; bytes = $_.Length } }) }
}

git worktree add --detach $baselineTree $Baseline
try {
    nsh build --release --out $baselineBundle $baselineTree
    nsh build --release --out $workingBundle $root
    $results = @(
        (Measure-Bundle $Baseline $baselineBundle)
        (Measure-Bundle 'workingTree' $workingBundle)
    )
    $report = [pscustomobject]@{
        createdAt = [datetime]::UtcNow.ToString('o')
        baseline = $Baseline
        workingHead = (git -C $root rev-parse HEAD).Trim()
        toolchain = (nsh --version).Trim()
        results = $results
        limitations = @(
            'Measures generated bundle files only; does not measure installed package size, download compression, application memory, startup or frame rate.',
            'Build artifacts vary with the checked-out source, Rust/NSH toolchain, target, build flags and generated assets.',
            'Source maps are included in aggregate size for diagnostic transparency and are not necessarily shipped by a release.'
        )
    }
    $reportPath = Join-Path $outputRoot 'report.json'
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportPath -Encoding utf8NoBOM
    Write-Output "Raw report: $reportPath"
} finally {
    git worktree remove --force $baselineTree
}
