$ErrorActionPreference = 'Stop'
$packagePath = Join-Path $PSScriptRoot 'package.ps1'
$temporaryRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$sandbox = Join-Path $temporaryRoot ("oint-package-tests-" + [guid]::NewGuid().ToString('N'))

function Assert-Package([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function nsh {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $global:LASTEXITCODE = 0
    $outputDirectory = $Arguments[[array]::IndexOf($Arguments, '--out') + 1]
    if ($Arguments[0] -eq 'package') {
        New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $outputDirectory 'Oint-0.1.5-windows-x86_64.zip') -Value 'Windows package fixture' -Encoding utf8NoBOM -NoNewline
        return
    }
    if ($Arguments[0] -ne 'update-manifest') { throw "Unexpected NSH operation: $Arguments" }
    $archive = Get-Item -LiteralPath $Arguments[1]
    $notesPath = $Arguments[[array]::IndexOf($Arguments, '--notes') + 1]
    $releaseUrl = $Arguments[[array]::IndexOf($Arguments, '--base-url') + 1]
    $asset = @{
        url = "$releaseUrl/$($archive.Name)"
        sha256 = (Get-FileHash -LiteralPath $archive.FullName -Algorithm SHA256).Hash
        size = $archive.Length
    }
    if ($Arguments -contains '--previous') {
        $patchName = "$([System.IO.Path]::GetFileNameWithoutExtension($archive.Name)).from-0.1.4.patch"
        if ($fixture.name -ne 'missing-patch') {
            Set-Content -LiteralPath (Join-Path $outputDirectory $patchName) -Value 'Incremental patch fixture' -Encoding utf8NoBOM -NoNewline
        }
        $asset.deltas = @(@{ from = '0.1.4'; url = "$releaseUrl/$patchName" })
    }
    if ($fixture.name -eq 'invalid-zip-size') { $asset.size += 1 }
    if ($fixture.name -eq 'invalid-zip-hash') { $asset.sha256 = 'invalid' }
    if ($fixture.name -eq 'invalid-url') { $asset.url = 'https://example.invalid/package.zip' }
    $manifestPath = Join-Path $outputDirectory 'latest.json'
    @{
        id = 'com.qgming.oint'
        version = '0.1.5'
        notes = Get-Content -LiteralPath $notesPath -Raw
        platforms = @{ 'windows-x86_64' = $asset }
    } | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM
    if ($fixture.name -ne 'missing-signature') {
        Set-Content -LiteralPath "$manifestPath.sig" -Value 'Signature fixture' -Encoding utf8NoBOM -NoNewline
    }
}

New-Item -ItemType Directory -Path $sandbox | Out-Null
Push-Location -LiteralPath $sandbox
try {
    @{ id = 'com.qgming.oint'; version = '0.1.5' } | ConvertTo-Json | Set-Content -LiteralPath 'nsh.json' -Encoding utf8NoBOM
    $notesPath = Join-Path $sandbox 'release-notes.md'
    $keyPath = Join-Path $sandbox 'update.secret'
    Set-Content -LiteralPath $notesPath -Value 'Release notes fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath $keyPath -Value 'Signing key fixture' -Encoding utf8NoBOM
    $previousPath = Join-Path $sandbox 'Oint-0.1.4-windows-x86_64.zip'
    $invalidPreviousPath = Join-Path $sandbox 'Oint-0.1.4.zip'
    Set-Content -LiteralPath $previousPath -Value 'Previous package fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath $invalidPreviousPath -Value 'Invalid previous package fixture' -Encoding utf8NoBOM
    $cases = @(
        @{ name = 'full'; previous = $false; failure = $null },
        @{ name = 'incremental'; previous = $true; failure = $null },
        @{ name = 'missing-patch'; previous = $true; failure = 'NSH generated no incremental patch' },
        @{ name = 'invalid-zip-size'; previous = $false; failure = 'Windows ZIP size or hash' },
        @{ name = 'invalid-zip-hash'; previous = $false; failure = 'Windows ZIP size or hash' },
        @{ name = 'invalid-url'; previous = $false; failure = 'URL is not pinned to this release' },
        @{ name = 'missing-signature'; previous = $false; failure = 'signature was not generated' },
        @{ name = 'invalid-previous'; previous = $true; failure = 'not a Windows x64 NSH update archive' }
    )
    foreach ($fixture in $cases) {
        $outputDirectory = Join-Path $sandbox $fixture.name
        $arguments = @{
            OutputDirectory = $outputDirectory
            NotesPath = $notesPath
            ReleaseUrl = 'https://github.com/fixture/oint/releases/download/v0.1.5'
            UpdateKeyPath = $keyPath
        }
        if ($fixture.previous) {
            $arguments.PreviousArchive = if ($fixture.name -eq 'invalid-previous') { $invalidPreviousPath } else { $previousPath }
        }
        $failure = $null
        $metadata = $null
        try { $metadata = & $packagePath @arguments }
        catch { $failure = $_.Exception.Message }
        if ($fixture.failure) {
            Assert-Package ($failure -and $failure.Contains($fixture.failure)) "Unexpected failure for $($fixture.name): $failure"
            continue
        }
        Assert-Package (-not $failure) "Packaging $($fixture.name) must succeed: $failure"
        Assert-Package ($metadata.archivePath -ceq (Join-Path $outputDirectory 'Oint-0.1.5-windows-x86_64.zip')) 'The package archive must be returned.'
        Assert-Package ($metadata.manifestPath -ceq (Join-Path $outputDirectory 'latest.json')) 'The update manifest must be returned.'
        Assert-Package ($metadata.signaturePath -ceq (Join-Path $outputDirectory 'latest.json.sig')) 'The update signature must be returned.'
        if ($fixture.previous) {
            $patchPath = Join-Path $outputDirectory 'Oint-0.1.5-windows-x86_64.from-0.1.4.patch'
            Assert-Package ($metadata.patchPaths.Count -eq 1 -and $metadata.patchPaths[0] -ceq $patchPath) 'Incremental patch names must exclude the ZIP extension.'
        } else {
            Assert-Package ($metadata.patchPaths.Count -eq 0) 'A full update must not require an incremental patch.'
        }
        $encodedPatchPaths = ConvertTo-Json -InputObject @($metadata.patchPaths) -Compress
        $decodedPatchPaths = @($encodedPatchPaths | ConvertFrom-Json)
        Assert-Package ($decodedPatchPaths.Count -eq $metadata.patchPaths.Count) 'Patch paths must survive workflow environment serialization.'
        if ($fixture.previous) {
            Assert-Package ($decodedPatchPaths[0] -ceq $metadata.patchPaths[0]) 'The release must upload the exact patch returned by packaging.'
        }
    }
    Write-Output "Release packaging: $($cases.Count) cases passed."
} finally {
    Pop-Location
    $resolved = [System.IO.Path]::GetFullPath($sandbox)
    $prefix = $temporaryRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    if (-not $resolved.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) -or [System.IO.Path]::GetFileName($resolved) -notlike 'oint-package-tests-*') {
        throw "Refusing to remove a directory outside the package test sandbox: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
