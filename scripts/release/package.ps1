param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$NotesPath,
    [Parameter(Mandatory)][string]$ReleaseUrl,
    [string[]]$PreviousArchive = @(),
    [Parameter(Mandatory)][string]$UpdateKeyPath
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$application = Get-Content -LiteralPath 'nsh.json' -Raw | ConvertFrom-Json
nsh package --target windows --out $OutputDirectory | Out-Host
$archives = @(Get-ChildItem -LiteralPath $OutputDirectory -Filter "*-$($application.version)-windows-x86_64.zip" -File)
if ($archives.Count -ne 1) { throw "Expected one versioned Windows x64 update archive in $OutputDirectory; found $($archives.Count)." }
$archive = $archives[0]
$manifestArgs = @($archive.FullName, '--notes', $NotesPath, '--out', $OutputDirectory, '--base-url', $ReleaseUrl)
$previousVersions = @()
foreach ($previousPath in $PreviousArchive) {
    $previous = Get-Item -LiteralPath $previousPath
    if ($previous.Name -notmatch '^.+-(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)-windows-x86_64\.zip$') { throw "Previous archive is not a Windows x64 NSH update archive: $previousPath" }
    $previousVersion = $Matches.version
    if ($previousVersion -ceq $application.version -or $previousVersions -contains $previousVersion) { throw "Previous archive version is current or duplicated: $previousVersion" }
    $previousVersions += $previousVersion
    $manifestArgs += @('--previous', $previous.FullName)
}
if (-not (Test-Path -LiteralPath $UpdateKeyPath -PathType Leaf)) { throw "NSH update signing key does not exist: $UpdateKeyPath" }
$manifestArgs += @('--key', (Get-Item -LiteralPath $UpdateKeyPath).FullName)
nsh update-manifest @manifestArgs | Out-Host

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
$signaturePath = "$manifestPath.sig"
if (-not (Test-Path -LiteralPath $signaturePath -PathType Leaf)) { throw 'Update manifest signature was not generated.' }
$patches = @(Get-ChildItem -LiteralPath $OutputDirectory -Filter "$($archive.BaseName).from-*.patch" -File)
if ($previousVersions.Count -and $patches.Count -lt 1) { throw 'The previous update archive was provided, but NSH generated no incremental patch.' }
$deltas = @($asset.deltas | Where-Object { $null -ne $_ })
if ($deltas.Count -ne $previousVersions.Count -or $patches.Count -ne $previousVersions.Count) { throw 'Update manifest must reference one incremental patch per previous archive, without orphan patches.' }
$seenVersions = @()
foreach ($delta in $deltas) {
    if ($delta.from -notin $previousVersions -or $delta.from -in $seenVersions) { throw 'Update manifest incremental source version does not match the previous archives.' }
    $seenVersions += $delta.from
    if ($delta.base -notmatch '^[0-9a-fA-F]{64}$' -or $delta.result -notmatch '^[0-9a-fA-F]{64}$') { throw 'Update manifest incremental base or result hash is invalid.' }
    $patchName = "$($archive.BaseName).from-$($delta.from).patch"
    $patch = $patches | Where-Object { $_.Name -ceq $patchName }
    if (-not $patch) { throw "Update manifest incremental patch was not generated: $patchName" }
    $patchHash = (Get-FileHash -LiteralPath $patch.FullName -Algorithm SHA256).Hash
    if ($delta.size -ne $patch.Length -or $delta.sha256 -ne $patchHash) { throw 'Update manifest does not match the incremental patch size or hash.' }
    if ([Uri]::UnescapeDataString([string]$delta.url) -cne "$($ReleaseUrl.TrimEnd('/'))/$patchName") { throw 'Update manifest incremental URL is not pinned to this release.' }
}

[pscustomobject]@{
    archivePath = $archive.FullName
    manifestPath = $manifestPath
    signaturePath = if (Test-Path -LiteralPath $signaturePath -PathType Leaf) { $signaturePath } else { $null }
    patchPaths = @($patches | ForEach-Object { $_.FullName })
}
