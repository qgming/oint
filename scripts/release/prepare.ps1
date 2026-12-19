param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][long]$Build,
    [Parameter(Mandatory)][string]$Repository,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$number = '(0|[1-9][0-9]*)'
$identifier = '(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
$tagPattern = "^v$number\.$number\.$number(?:-$identifier(?:\.$identifier)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
if ($Tag -notmatch $tagPattern) { throw "Expected a SemVer tag such as v0.1.1; received $Tag." }
if ($Build -lt 1) { throw 'The build number must be positive.' }

$version = $Tag.Substring(1).Split('+')[0]
$manifest = Get-Content -LiteralPath 'nsh.json' -Raw | ConvertFrom-Json
$manifest.version = $version
$manifest.build = $Build
$manifest | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath 'nsh.json' -Encoding utf8NoBOM
$out = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$notesPath = Join-Path $out 'release-notes.md'

$PSNativeCommandUseErrorActionPreference = $false
try {
    $previousTag = & git describe --tags --match 'v[0-9]*' --abbrev=0 "$Tag^" 2>$null
    if ($LASTEXITCODE -ne 0 -or $previousTag -notmatch $tagPattern) { $previousTag = $null }
} finally {
    $PSNativeCommandUseErrorActionPreference = $true
}

$changelogPath = Join-Path 'changelogs' "$version.md"
if (Test-Path -LiteralPath $changelogPath) {
    $releaseDescription = (Get-Content -LiteralPath $changelogPath -Raw).Trim()
    if (-not $releaseDescription) { throw "Changelog is empty: $changelogPath" }
} else {
    $notesArgs = @('api', '--method', 'POST', "repos/$Repository/releases/generate-notes", '-f', "tag_name=$Tag")
    if ($previousTag) { $notesArgs += @('-f', "previous_tag_name=$previousTag") }
    $releaseDescription = ((& gh @notesArgs --jq '.body') -join [Environment]::NewLine).Trim()
}
$range = if ($previousTag) { "$previousTag..$Tag" } else { $Tag }
$commits = @(& git log '--format=- %s (%h)' $range)
$notes = @($releaseDescription, '', '## 提交记录', '')
$notes += if ($commits.Count) { $commits } else { '本次发布没有新的代码提交。' }
($notes -join [Environment]::NewLine) | Set-Content -LiteralPath $notesPath -Encoding utf8NoBOM
[pscustomobject]@{
    outputDirectory = $out
    notesPath = $notesPath
    prerelease = $version.Split('+')[0].Contains('-').ToString().ToLowerInvariant()
    releaseTag = $Tag
}
