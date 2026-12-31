# Only for a disposable GitHub-hosted Windows runner. Never run the installer.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:HOST_TYPE -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:GITHUB_REF -ne 'refs/heads/main' -or
    $env:GITHUB_REPOSITORY -ne 'borisxxz/thunderbird_account_doctor') {
    throw 'Only the manual upstream job on GitHub-hosted Windows x64 may run this check.'
}

$versions = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'clients.json') -Raw | ConvertFrom-Json -AsHashtable
$version = $env:CLIENT_VERSION
if (-not $versions.ContainsKey($version)) { throw 'Unreviewed Thunderbird version.' }
$pin = $versions[$version]

function Assert-MozillaBinary([string]$Path, [string]$Algorithm, [string]$Digest) {
    if ((Get-FileHash -Algorithm $Algorithm -LiteralPath $Path).Hash -ne $Digest) {
        throw "Unexpected $Algorithm for $([IO.Path]::GetFileName($Path))."
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'Mozilla Corporation' -or
        $signature.SignerCertificate.Thumbprint -ne '6663D5C4FDAF9EFD5F823A26C9C410DC9928C44A') {
        throw "Invalid Mozilla signature for $([IO.Path]::GetFileName($Path))."
    }
    Write-Host "Verified Mozilla Authenticode and $Algorithm $Digest"
}

$parent = (Resolve-Path -LiteralPath $env:RUNNER_TEMP).ProviderPath
$session = 'thunderbird-' + [guid]::NewGuid().ToString('N')
$root = (New-Item -ItemType Directory -Path (Join-Path $parent $session)).FullName
$rules = @()
try {
    $base = "https://archive.mozilla.org/pub/thunderbird/releases/$version"
    $name = "win64/en-US/Thunderbird Setup $version.exe"
    $archive = Join-Path $root 'setup.exe'
    $sums = Join-Path $root 'SHA512SUMS'
    $request = @{ MaximumRedirection = 0; MaximumRetryCount = 2; RetryIntervalSec = 5; TimeoutSec = 180 }
    Invoke-WebRequest @request -Uri "$base/SHA512SUMS" -OutFile $sums
    $entries = @(Get-Content -LiteralPath $sums | Where-Object { $_.EndsWith("  $name") })
    if ($entries.Count -ne 1 -or $entries[0] -cne "$($pin.Archive)  $name") {
        throw 'Mozilla SHA512SUMS does not match the reviewed version.'
    }
    Invoke-WebRequest @request -Uri "$base/$($name.Replace(' ', '%20'))" -OutFile $archive
    Assert-MozillaBinary $archive SHA512 $pin.Archive
    $seven = Join-Path $env:ProgramFiles '7-Zip\7z.exe'
    & $seven x -y "-o$root" $archive 'core\*' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the signed archive.' }
    $core = Join-Path $root 'core'
    $exe = Join-Path $core 'thunderbird.exe'
    Assert-MozillaBinary $exe SHA256 $pin.Client
    $ini = Get-Content -LiteralPath (Join-Path $core 'application.ini')
    if ($ini -cnotcontains 'Name=Thunderbird' -or $ini -cnotcontains "BuildID=$($pin.Build)" -or
        $ini -cnotcontains "Version=$($version.Replace('esr', ''))") {
        throw 'Extracted application metadata mismatch.'
    }

    # Apply rules only to this disposable copy. Leave the runner agent and
    # the public package downloader alone. Loopback is used for local fixtures.
    $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
    if (-not $profiles.Count -or ($profiles | Where-Object { $_.Enabled -ne 'True' })) {
        throw 'Windows firewall protection is unavailable.'
    }
    foreach ($program in Get-ChildItem -LiteralPath $core -Filter '*.exe' -File -Recurse) {
        $rule = "$session-$($rules.Count)"
        New-NetFirewallRule -Name $rule -DisplayName $rule -Direction Outbound -Action Block -Profile Any -Enabled True -Program $program.FullName | Out-Null
        $rules += $rule
    }
    $active = @(Get-NetFirewallRule -Name $rules -PolicyStore ActiveStore)
    if (-not $rules.Count -or $active.Count -ne $rules.Count -or
        ($active | Where-Object { $_.Action -ne 'Block' -or $_.Enabled -ne 'True' })) {
        throw 'The application network rules are not active.'
    }
    Write-Host "Verified $($rules.Count) outbound blocks for this Thunderbird copy."
    "### Thunderbird $version on Windows x64" >> $env:GITHUB_STEP_SUMMARY
    "Mozilla signatures, installer SHA-512, binary SHA-256 and build $($pin.Build) verified." >> $env:GITHUB_STEP_SUMMARY
    python -I -B "$PSScriptRoot\acceptance.py" --work $root --build $pin.Build
    if ($LASTEXITCODE -ne 0) { throw 'Native add-on acceptance failed.' }
} finally {
    foreach ($rule in $rules) { Remove-NetFirewallRule -Name $rule -ErrorAction Continue }
    $actual = (Resolve-Path -LiteralPath $root).ProviderPath
    if ((Split-Path -Parent $actual) -eq $parent -and (Split-Path -Leaf $actual) -eq $session) {
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
