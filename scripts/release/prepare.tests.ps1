$ErrorActionPreference = 'Stop'
$preparePath = Join-Path $PSScriptRoot 'prepare.ps1'
$temporaryRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$sandbox = Join-Path $temporaryRoot ("oint-release-tests-" + [guid]::NewGuid().ToString('N'))

function Assert-Release([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function git {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    if ($Arguments[0] -eq 'describe') { return 'v0.1.2' }
    if ($Arguments[0] -eq 'log') { return '- Release regression fixture (1234567)' }
    throw "Unexpected Git operation: $Arguments"
}

function gh { throw 'A version changelog must be used without requesting generated release notes.' }

New-Item -ItemType Directory -Path $sandbox | Out-Null
Push-Location -LiteralPath $sandbox
try {
    New-Item -ItemType Directory -Path 'changelogs' | Out-Null
    $cases = @(
        @{ tag = 'v0.1.5'; version = '0.1.5'; prerelease = 'false' },
        @{ tag = 'v0.1.5+build.2'; version = '0.1.5'; prerelease = 'false' },
        @{ tag = 'v0.1.5-rc.1+build.2'; version = '0.1.5-rc.1'; prerelease = 'true' }
    )
    foreach ($case in $cases) {
        @{ name = 'Oint'; version = '0.0.0'; build = 1 } | ConvertTo-Json | Set-Content -LiteralPath 'nsh.json' -Encoding utf8NoBOM
        $description = "# Oint $($case.version)`nCLI slash command release notes"
        $description | Set-Content -LiteralPath "changelogs/$($case.version).md" -Encoding utf8NoBOM
        $metadata = & $preparePath -Tag $case.tag -Build 42 -Repository 'fixture/oint' -OutputDirectory (Join-Path $sandbox 'output')
        $manifest = Get-Content -LiteralPath 'nsh.json' -Raw | ConvertFrom-Json
        Assert-Release ($manifest.version -ceq $case.version) "Unexpected application version for $($case.tag)."
        Assert-Release ($manifest.build -eq 42) 'The release build number must come from the workflow.'
        Assert-Release ($metadata.prerelease -ceq $case.prerelease) "Unexpected prerelease flag for $($case.tag)."
        Assert-Release ($metadata.releaseTag -ceq $case.tag) "Unexpected release tag for $($case.tag)."
        $notes = Get-Content -LiteralPath $metadata.notesPath -Raw
        Assert-Release ($notes.Contains($description)) 'Release notes must use the application version changelog.'
        Assert-Release ($notes.Contains('Release regression fixture')) 'Release notes must contain the commit list.'
        Assert-Release ([System.IO.File]::ReadAllBytes((Join-Path $sandbox 'nsh.json'))[0] -eq 123) 'The manifest must be written as UTF-8 without a BOM.'
    }
    foreach ($tag in @('0.1.5', 'v01.1.5', 'v0.1.5+')) {
        $rejected = $false
        try { & $preparePath -Tag $tag -Build 42 -Repository 'fixture/oint' -OutputDirectory (Join-Path $sandbox 'output') | Out-Null }
        catch { $rejected = $true }
        Assert-Release $rejected "Invalid tag must be rejected: $tag."
    }
    $rejected = $false
    try { & $preparePath -Tag 'v0.1.3' -Build 0 -Repository 'fixture/oint' -OutputDirectory (Join-Path $sandbox 'output') | Out-Null }
    catch { $rejected = $true }
    Assert-Release $rejected 'Non-positive build numbers must be rejected.'
    Write-Output 'Release preparation: 7 cases passed.'
} finally {
    Pop-Location
    $resolved = [System.IO.Path]::GetFullPath($sandbox)
    $prefix = $temporaryRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    if (-not $resolved.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) -or [System.IO.Path]::GetFileName($resolved) -notlike 'oint-release-tests-*') {
        throw "Refusing to remove a directory outside the release test sandbox: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
