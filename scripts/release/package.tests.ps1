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
    $deltas = @()
    for ($index = 0; $index -lt $Arguments.Count; $index += 1) {
        if ($Arguments[$index] -ne '--previous') { continue }
        $previousName = [System.IO.Path]::GetFileName($Arguments[$index + 1])
        if ($previousName -notmatch '^Oint-(?<version>.+)-windows-x86_64.zip$') { throw "Invalid fixture archive: $previousName" }
        $previousVersion = $Matches.version
        $patchName = "$($archive.BaseName).from-$previousVersion.patch"
        $patchPath = Join-Path $outputDirectory $patchName
        $patchContent = "Incremental patch fixture $previousVersion"
        if ($fixture.name -ne 'missing-patch') { Set-Content -LiteralPath $patchPath -Value $patchContent -Encoding utf8NoBOM -NoNewline }
        $patchHash = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($patchContent)))
        $deltas += @{
            from = $previousVersion
            base = '1' * 64
            result = '2' * 64
            url = "$releaseUrl/$patchName"
            sha256 = $patchHash
            size = [System.Text.Encoding]::UTF8.GetByteCount($patchContent)
        }
    }
    if ($deltas.Count) {
        switch ($fixture.name) {
            'invalid-delta-from' { $deltas[0].from = '0.1.3' }
            'invalid-delta-size' { $deltas[0].size += 1 }
            'invalid-delta-hash' { $deltas[0].sha256 = 'f' * 64 }
            'invalid-delta-base' { $deltas[0].base = '' }
            'invalid-delta-result' { $deltas[0].result = 'invalid' }
            'invalid-delta-url' { $deltas[0].url = 'https://example.invalid/patch' }
            'duplicate-delta' { $deltas += $deltas[0] }
            'orphan-patch' { Set-Content -LiteralPath (Join-Path $outputDirectory "$($archive.BaseName).from-0.1.2.patch") -Value 'orphan patch' -Encoding utf8NoBOM }
        }
        if ($fixture.name -ne 'missing-delta') { $asset.deltas = $deltas }
        if ($fixture.name -eq 'missing-delta') { $asset.deltas = @() }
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
    $olderPreviousPath = Join-Path $sandbox 'Oint-0.1.3-windows-x86_64.zip'
    $invalidPreviousPath = Join-Path $sandbox 'Oint-0.1.4.zip'
    Set-Content -LiteralPath $previousPath -Value 'Previous package fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath $olderPreviousPath -Value 'Older previous package fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath $invalidPreviousPath -Value 'Invalid previous package fixture' -Encoding utf8NoBOM
    $cases = @(
        @{ name = 'full'; previous = $false; failure = $null },
        @{ name = 'incremental'; previous = $true; failure = $null },
        @{ name = 'multiple-previous'; previous = $true; failure = $null },
        @{ name = 'missing-patch'; previous = $true; failure = 'NSH generated no incremental patch' },
        @{ name = 'missing-delta'; previous = $true; failure = 'one incremental patch per previous archive' },
        @{ name = 'duplicate-delta'; previous = $true; failure = 'one incremental patch per previous archive' },
        @{ name = 'orphan-patch'; previous = $true; failure = 'one incremental patch per previous archive' },
        @{ name = 'invalid-delta-from'; previous = $true; failure = 'source version does not match' },
        @{ name = 'invalid-delta-size'; previous = $true; failure = 'incremental patch size or hash' },
        @{ name = 'invalid-delta-hash'; previous = $true; failure = 'incremental patch size or hash' },
        @{ name = 'invalid-delta-base'; previous = $true; failure = 'incremental base or result hash is invalid' },
        @{ name = 'invalid-delta-result'; previous = $true; failure = 'incremental base or result hash is invalid' },
        @{ name = 'invalid-delta-url'; previous = $true; failure = 'incremental URL is not pinned' },
        @{ name = 'invalid-zip-size'; previous = $false; failure = 'Windows ZIP size or hash' },
        @{ name = 'invalid-zip-hash'; previous = $false; failure = 'Windows ZIP size or hash' },
        @{ name = 'invalid-url'; previous = $false; failure = 'URL is not pinned to this release' },
        @{ name = 'missing-signature'; previous = $false; failure = 'signature was not generated' },
        @{ name = 'invalid-previous'; previous = $true; failure = 'not a Windows x64 NSH update archive' },
        @{ name = 'duplicate-previous'; previous = $true; failure = 'version is current or duplicated' }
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
            if ($fixture.name -eq 'multiple-previous') { $arguments.PreviousArchive = @($previousPath, $olderPreviousPath) }
            if ($fixture.name -eq 'duplicate-previous') { $arguments.PreviousArchive = @($previousPath, $previousPath) }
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
            $expectedCount = if ($fixture.name -eq 'multiple-previous') { 2 } else { 1 }
            Assert-Package ($metadata.patchPaths.Count -eq $expectedCount -and $metadata.patchPaths -ccontains $patchPath) 'Incremental patch names must exclude the ZIP extension and cover each previous archive.'
            if ($fixture.name -eq 'multiple-previous') {
                Assert-Package ($metadata.patchPaths -ccontains (Join-Path $outputDirectory 'Oint-0.1.5-windows-x86_64.from-0.1.3.patch')) 'Every previous archive must have a generated patch.'
            }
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
