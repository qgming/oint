. (Join-Path $PSScriptRoot 'test-support.ps1')
. (Join-Path $PSScriptRoot 'common.ps1')
$sandbox = New-PerformanceSandbox 'input-manifest'
try {
    Initialize-PerformanceTestGit $sandbox
    foreach ($directory in @('src', 'tests/fixtures', 'scripts/performance', 'logs')) { New-Item -ItemType Directory -Path (Join-Path $sandbox $directory) -Force | Out-Null }
    $files = @{ '.gitignore' = 'logs/'; 'src/example.ts' = 'let value = 1;'; 'tests/fixtures/example.tsx' = 'fixture'; 'scripts/performance/mock.ps1' = 'script'; 'nsh.lock' = 'lockfile' }
    foreach ($entry in $files.GetEnumerator()) { Save-PerformanceText (Join-Path $sandbox $entry.Key) $entry.Value }
    Invoke-PerformanceTestGit $sandbox @('add', '.') | Out-Null
    Invoke-PerformanceTestGit $sandbox @('commit', '-qm', 'manifest baseline') | Out-Null
    $before = New-PerformanceInputManifest $sandbox
    Assert-Performance ($before.fileCount -eq 5 -and $before.manifestSha256.Length -eq 64) 'Source, fixtures, scripts, lockfile and ignore policy must all be frozen.'
    foreach ($file in $before.files) { Assert-Performance ($file.sha256.Length -eq 64) 'Every present input needs an individual SHA-256.' }
    $same = New-PerformanceInputManifest $sandbox
    Assert-Performance ((Compare-PerformanceInputManifests $before $same).valid) 'Identical contents must have identical aggregate hashes regardless of capture time.'
    Save-PerformanceText (Join-Path $sandbox 'logs/runtime.log') 'ignored noise'
    Assert-Performance ((Compare-PerformanceInputManifests $before (New-PerformanceInputManifest $sandbox)).valid) 'Ignored runtime output must not invalidate a run.'
    foreach ($path in @('src/example.ts', 'tests/fixtures/example.tsx', 'scripts/performance/mock.ps1', 'nsh.lock')) {
        Save-PerformanceText (Join-Path $sandbox $path) ($files[$path] + ' changed')
        $comparison = Compare-PerformanceInputManifests $before (New-PerformanceInputManifest $sandbox)
        Assert-Performance (-not $comparison.valid -and $comparison.changedPaths -ccontains $path) "Changed $path must invalidate the run."
        Save-PerformanceText (Join-Path $sandbox $path) $files[$path]
    }
    Save-PerformanceText (Join-Path $sandbox 'src/new.ts') 'new untracked input'
    $added = Compare-PerformanceInputManifests $before (New-PerformanceInputManifest $sandbox)
    Assert-Performance (-not $added.valid -and $added.changedPaths -ccontains 'src/new.ts') 'New non-ignored inputs must invalidate a run.'
    Remove-Item -LiteralPath (Join-Path $sandbox 'src/new.ts')
    Remove-Item -LiteralPath (Join-Path $sandbox 'src/example.ts')
    $deletedManifest = New-PerformanceInputManifest $sandbox
    $deleted = Compare-PerformanceInputManifests $before $deletedManifest
    Assert-Performance (-not $deleted.valid -and $deleted.changedPaths -ccontains 'src/example.ts') 'Deleted tracked inputs must invalidate a run.'
    Assert-Performance (-not ($deletedManifest.files | Where-Object path -eq 'src/example.ts').exists) 'Tracked deletion must remain in the inventory with exists=false.'
    Write-Output 'Performance input manifest: stable hashes, source/fixture/script/lockfile changes, ignored output, addition and deletion checks passed.'
} finally { Remove-PerformanceSandbox $sandbox }
