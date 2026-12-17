param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$NotesPath,
    [Parameter(Mandatory)][string]$ReleaseUrl
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$application = Get-Content -LiteralPath 'nsh.json' -Raw | ConvertFrom-Json
nsh package --target windows --out $OutputDirectory | Out-Host
$archives = @(Get-ChildItem -LiteralPath $OutputDirectory -Filter "*-$($application.version)-windows-x86_64.zip" -File)
if ($archives.Count -ne 1) { throw "Expected one versioned Windows x64 update archive in $OutputDirectory; found $($archives.Count)." }
$archive = $archives[0]
nsh update-manifest $archive.FullName --notes $NotesPath --out $OutputDirectory --base-url $ReleaseUrl | Out-Host

$manifestPath = Join-Path $archive.DirectoryName 'latest.json'
$update = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$asset = $update.platforms.'windows-x86_64'
$expectedUrl = "$($ReleaseUrl.TrimEnd('/'))/$($archive.Name)"
$hash = (Get-FileHash -LiteralPath $archive.FullName -Algorithm SHA256).Hash
$notes = Get-Content -LiteralPath $NotesPath -Raw
if ($update.id -cne $application.id -or $update.version -cne $application.version) { throw 'Update manifest does not match the packaged app.' }
if (-not $asset -or $asset.size -ne $archive.Length -or $asset.sha256 -ne $hash) { throw 'Update manifest does not match the Windows ZIP size or hash.' }
if ([Uri]::UnescapeDataString($asset.url) -cne $expectedUrl) { throw 'Update manifest URL is not pinned to this release.' }
if (([string]$update.notes).TrimEnd() -cne $notes.TrimEnd()) { throw 'Update manifest does not include the release notes.' }

[pscustomobject]@{
    archivePath = $archive.FullName
    manifestPath = $manifestPath
}
