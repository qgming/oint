$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Assert-Performance([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-PerformanceThrows([scriptblock]$Action, [string]$Pattern) {
    $failure = $null
    try { & $Action | Out-Null } catch { $failure = $_.Exception.Message }
    if (-not $failure -or $failure -notmatch $Pattern) { throw "Expected failure matching '$Pattern'; got '$failure'" }
}

function New-PerformanceSandbox([string]$Label) {
    $preferred = 'C:\Users\31645\AppData\Local\Temp\opencode'
    $temporaryRoot = if (Test-Path -LiteralPath $preferred -PathType Container) { $preferred } else { [IO.Path]::GetTempPath() }
    $sandbox = Join-Path $temporaryRoot ("oint-performance-$Label-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $sandbox | Out-Null
    return $sandbox
}

function Remove-PerformanceSandbox([string]$Path) {
    $resolved = [IO.Path]::GetFullPath($Path)
    if ([IO.Path]::GetFileName($resolved) -notlike 'oint-performance-*' -or $resolved -eq (Get-Location).Path) { throw "Refusing to remove non-test sandbox: $resolved" }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}

function Invoke-PerformanceTestGit([string]$Root, [string[]]$Arguments) {
    $output = @(& git -C $Root @Arguments 2>&1 | ForEach-Object { $_.ToString() })
    if ($LASTEXITCODE -ne 0) { throw "Fixture git failed: $($output -join ' ')" }
    return $output
}

function Initialize-PerformanceTestGit([string]$Root) {
    Invoke-PerformanceTestGit $Root @('init', '-q') | Out-Null
    Invoke-PerformanceTestGit $Root @('config', 'user.name', 'Performance Fixture') | Out-Null
    Invoke-PerformanceTestGit $Root @('config', 'user.email', 'performance@example.invalid') | Out-Null
    Invoke-PerformanceTestGit $Root @('config', 'core.autocrlf', 'false') | Out-Null
    Invoke-PerformanceTestGit $Root @('config', 'commit.gpgsign', 'false') | Out-Null
}
