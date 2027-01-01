. (Join-Path $PSScriptRoot 'test-support.ps1')
$sourceLines = Join-Path $PSScriptRoot 'source-lines.ps1'
$sandbox = New-PerformanceSandbox 'source-lines'
try {
    Initialize-PerformanceTestGit $sandbox
    foreach ($directory in @('src/alpha', 'src/Zeta', 'src/beta', 'crates/core/src/bin', 'crates/core/tests', 'tests/.native', 'src/__tests__', 'generated')) { New-Item -ItemType Directory -Path (Join-Path $sandbox $directory) -Force | Out-Null }
    $fixture = [ordered]@{
        '.gitignore' = "ignored/`ngenerated/`n"
        'App.tsx' = ''
        'src/alpha/main.ts' = "one`ntwo`n" # Two lines, not three.
        'src/Zeta/main.ts' = "one`rtwo`r" # Same count, CR-only.
        'src/beta/main.tsx' = "one`r`ntwo`r`nthree" # Unterminated final line.
        'src/中文 file.ts' = "`n" # NUL-delimited Git paths must survive Unicode/spaces.
        'src/alpha/cache.spec.ts' = "test`ntest"
        'src/__tests__/cache.ts' = "test`n"
        'tests/.native/smoke.test.ts' = "test`n"
        'crates/core/src/lib.rs' = "production`n#[cfg(test)]`nmod tests {}" # Inline tests stay in production.
        'crates/core/src/runtime_tests.rs' = "test`n"
        'crates/core/src/bin/oint-fixture.rs' = "fixture`n"
        'crates/core/tests/storage.rs' = "test`n"
        'assets.svg' = 'not source'
    }
    foreach ($entry in $fixture.GetEnumerator()) { [IO.File]::WriteAllText((Join-Path $sandbox $entry.Key), $entry.Value, [Text.UTF8Encoding]::new($false)) }
    # Tracked files must remain counted, even if their path is now ignored.
    [IO.File]::WriteAllText((Join-Path $sandbox 'generated/tracked.ts'), "tracked`n")
    Invoke-PerformanceTestGit $sandbox @('add', '.') | Out-Null
    Invoke-PerformanceTestGit $sandbox @('add', '-f', 'generated/tracked.ts') | Out-Null
    Invoke-PerformanceTestGit $sandbox @('commit', '-qm', 'baseline fixture') | Out-Null
    $baseline = (Invoke-PerformanceTestGit $sandbox @('rev-parse', 'HEAD') | Out-String).Trim()
    $working = (& $sourceLines -RepositoryRoot $sandbox | Out-String) | ConvertFrom-Json
    $revision = (& $sourceLines -RepositoryRoot $sandbox -Revision $baseline | Out-String) | ConvertFrom-Json
    Assert-Performance ($working.production.lines -eq 12 -and $working.production.files -eq 7) 'Physical line count/classification must include inline Rust tests and tracked ignored files.'
    Assert-Performance ($working.code.'ts_tsx.test'.lines -eq 4 -and $working.code.'rust.test'.lines -eq 3) 'Standalone test paths must be classified as tests.'
    foreach ($property in @('code', 'production', 'productionModules')) {
        Assert-Performance (($working.$property | ConvertTo-Json -Depth 10 -Compress) -ceq ($revision.$property | ConvertTo-Json -Depth 10 -Compress)) "Working-tree and exact-revision $property must agree for identical contents."
    }
    $moduleNames = @($working.productionModules | ForEach-Object module)
    Assert-Performance (($moduleNames -join '|') -ceq 'crates/core|src/beta|src/Zeta|src/alpha|generated/tracked.ts|src/中文 file.ts|App.tsx') 'Module sort must be numeric descending, then culture-independent ordinal names for ties.'
    [IO.File]::WriteAllText((Join-Path $sandbox 'src/alpha/main.ts'), "one`ntwo`nthree`n")
    [IO.File]::WriteAllText((Join-Path $sandbox 'src/untracked.ts'), 'new')
    New-Item -ItemType Directory -Path (Join-Path $sandbox 'ignored') | Out-Null
    [IO.File]::WriteAllText((Join-Path $sandbox 'ignored/not-counted.rs'), "ignored`nignored`n")
    Remove-Item -LiteralPath (Join-Path $sandbox 'src/Zeta/main.ts')
    $changed = (& $sourceLines -RepositoryRoot $sandbox | Out-String) | ConvertFrom-Json
    Assert-Performance ($changed.production.lines -eq 12) 'Modified/untracked/deleted/ignored files must use the documented working-tree policy.'
    Invoke-PerformanceTestGit $sandbox @('add', '-A') | Out-Null
    Invoke-PerformanceTestGit $sandbox @('commit', '-qm', 'candidate fixture') | Out-Null
    $frozen = (& $sourceLines -RepositoryRoot $sandbox -Revision $baseline | Out-String) | ConvertFrom-Json
    Assert-Performance ($frozen.source -eq $baseline -and $frozen.production.lines -eq 12) 'Advancing candidate HEAD must not change a frozen revision count.'
    Assert-PerformanceThrows { & $sourceLines -RepositoryRoot $sandbox -Revision 'not-a-real-ref' } 'Git failed'
    Write-Output 'Source lines: physical counts, test classification, frozen revisions and ordinal module-ordering checks passed.'
} finally { Remove-PerformanceSandbox $sandbox }
