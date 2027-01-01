. (Join-Path $PSScriptRoot 'test-support.ps1')
. (Join-Path $PSScriptRoot 'common.ps1')
$sandbox = New-PerformanceSandbox 'bundle'
$repository = Join-Path $sandbox 'repository'
try {
    New-Item -ItemType Directory -Path (Join-Path $repository 'scripts/performance') -Force | Out-Null
    foreach ($name in @('package-size.ps1', 'common.ps1')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $repository "scripts/performance/$name") }
    Save-PerformanceText (Join-Path $repository '.gitignore') "logs/`n.nsh/`n"
    Save-PerformanceText (Join-Path $repository 'sentinel.txt') 'tracked original'
    Initialize-PerformanceTestGit $repository
    Invoke-PerformanceTestGit $repository @('add', '.') | Out-Null
    Invoke-PerformanceTestGit $repository @('commit', '-qm', 'bundle fixture baseline') | Out-Null
    $wrapper = Join-Path $sandbox 'mock-build.ps1'
    Save-PerformanceText $wrapper @'
param([string]$Repository, [string]$Case)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$global:fixtureCase = $Case
$global:fixtureRepository = $Repository
function nsh {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    if ($Arguments[0] -eq '--version') { return 'nsh 0.12.0 mock' }
    $output = $Arguments[[array]::IndexOf($Arguments, '--out') + 1]
    $tree = $Arguments[-1]
    $baseline = $tree -ne $global:fixtureRepository
    if ($global:fixtureCase -eq 'failure' -and $baseline) { $global:LASTEXITCODE = 9; return 'mock failed build' }
    if ($global:fixtureCase -eq 'no-files') { return }
    New-Item -ItemType Directory -Path (Join-Path $output 'assets') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $output 'bundle.js'), 'mock js')
    if ($global:fixtureCase -ne 'missing-bytecode') { [IO.File]::WriteAllText((Join-Path $output 'bundle.nshc'), 'mock bytecode') }
    [IO.File]::WriteAllText((Join-Path $output 'bundle.js.map'), 'mock map')
    [IO.File]::WriteAllText((Join-Path $output 'assets/resource.bin'), 'mock resource')
    if ($baseline -and $global:fixtureCase -eq 'dirty-tracked') { [IO.File]::WriteAllText((Join-Path $tree 'sentinel.txt'), 'user change must survive') }
    if ($baseline -and $global:fixtureCase -eq 'dirty-untracked') { [IO.File]::WriteAllText((Join-Path $tree 'user-file.txt'), 'user file must survive') }
    if ($baseline -and $global:fixtureCase -eq 'dirty-ignored') {
        New-Item -ItemType Directory -Path (Join-Path $tree '.nsh') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $tree '.nsh/keep.txt'), 'ignored file must survive')
    }
}
$output = if ($Case -eq 'overwrite') { 'logs/performance/clean' } else { "logs/performance/$Case" }
$ref = if ($Case -eq 'invalid-ref') { 'missing-revision' } else { 'HEAD' }
& (Join-Path $Repository 'scripts/performance/package-size.ps1') -Baseline $ref -OutputDirectory $output
exit $LASTEXITCODE
'@
    $cases = @(
        @{ name = 'clean'; status = 'passed'; exitCode = 0 },
        @{ name = 'failure'; status = 'failed'; exitCode = 1 },
        @{ name = 'no-files'; status = 'failed'; exitCode = 1 },
        @{ name = 'missing-bytecode'; status = 'failed'; exitCode = 1 },
        @{ name = 'invalid-ref'; status = 'failed'; exitCode = 1 },
        @{ name = 'dirty-tracked'; status = 'partial'; exitCode = 2 },
        @{ name = 'dirty-untracked'; status = 'partial'; exitCode = 2 },
        @{ name = 'dirty-ignored'; status = 'partial'; exitCode = 2 }
    )
    foreach ($case in $cases) {
        $output = @(& pwsh -NoProfile -File $wrapper -Repository $repository -Case $case.name 2>&1 | ForEach-Object { $_.ToString() })
        $exitCode = $LASTEXITCODE
        $report = Read-PerformanceJson (Join-Path $repository "logs/performance/$($case.name)/report.json")
        Assert-Performance ($exitCode -eq $case.exitCode -and $report.status -eq $case.status) "Mocked bundle $($case.name): expected $($case.status)/$($case.exitCode), got $($report.status)/$exitCode`n$($output -join "`n")`n$($report.error)`nCleanup: $($report.worktreeCleanup.reason)"
        if ($case.status -eq 'passed') {
            Assert-Performance ($report.results.Count -eq 2 -and $report.results[0].totals.files -eq 4 -and $report.results[0].files.name -contains 'assets/resource.bin') 'Bundle bytes must include nested files and separate two builds.'
            Assert-Performance ($report.worktreeCleanup.status -eq 'removed' -and -not (Test-Path -LiteralPath $report.worktreeCleanup.directory)) 'Only this invocation''s clean worktree may be removed.'
        }
        if ($case.status -eq 'partial') {
            Assert-Performance ($report.worktreeCleanup.status -eq 'preserved' -and (Test-Path -LiteralPath $report.worktreeCleanup.directory)) 'Dirty worktrees must survive without --force.'
            $preservedPath = switch ($case.name) { 'dirty-tracked' { 'sentinel.txt' }; 'dirty-untracked' { 'user-file.txt' }; 'dirty-ignored' { '.nsh/keep.txt' } }
            Assert-Performance ((Get-Content -LiteralPath (Join-Path $report.worktreeCleanup.directory $preservedPath) -Raw).Contains('survive')) 'Tracked, untracked and ignored user content must not be discarded.'
        }
        foreach ($command in $report.commands | Where-Object name -eq 'worktree-remove') { Assert-Performance ($command.arguments -notcontains '--force' -and $command.arguments -notcontains '-f') 'Cleanup must never use force.' }
    }
    $cleanReportPath = Join-Path $repository 'logs/performance/clean/report.json'
    $hashBefore = (Get-FileHash $cleanReportPath).Hash
    $overwriteOutput = @(& pwsh -NoProfile -File $wrapper -Repository $repository -Case 'overwrite' 2>&1 | ForEach-Object { $_.ToString() })
    Assert-Performance ($LASTEXITCODE -ne 0 -and (Get-FileHash $cleanReportPath).Hash -eq $hashBefore) 'A second invocation must refuse to overwrite historical build evidence.'
    Write-Output "Bundle measurement: $($cases.Count + 1) mocked build, recursive-byte, failure, evidence-preservation and safe-cleanup cases passed; no actual NSH build executed."
} finally {
    # Every file/worktree here was made by this test invocation. The sandbox is
    # disposable; production cleanup above is deliberately stricter/non-forced.
    Remove-PerformanceSandbox $sandbox
}
