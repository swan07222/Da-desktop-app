# Run npm run release for a signed Windows build, or use -CheckCandidate for read-only checks.
# -Unsigned builds without a Windows code-signing certificate (Windows SmartScreen then warns and names no publisher). The
# update is still signed with the release key, which installed apps check.
# -Previous names the folder of the version people have now; by default the newest older release kept under dist/ is taken.
# -SkipChecks (or YBTIANKE_SKIP_CHECKS=1, for callers that cannot pass it) leaves out the tests, type check, smoke test,
# trial start and upgrade check: the installer goes out untried. The version check and the update signature stay.
# This script never uploads files. dist/ stays available for rollback: a version is built once (one that was built before, or is
# newer, stops the script), and the build before this one moves from dist/candidate to dist/release-<version>.
param(
    [string]$Site = 'https://ybtianke.com',
    [ValidateRange(1, 100)][int]$Percent = 10,
    [string]$Previous = 'auto',
    [switch]$CheckCandidate,
    [switch]$Unsigned,
    [switch]$SkipChecks
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

function Invoke-ReleaseStep([string]$Name, [scriptblock]$Action) {
    Write-Host "== $Name" -ForegroundColor Cyan
    & $Action
    if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" }
}

$pkg = Get-Content -Raw -Encoding UTF8 package.json | ConvertFrom-Json
$version = [string]$pkg.version
if (-not $pkg.scripts -or -not $pkg.build) { throw 'The source package.json is missing scripts or build.' }
$output = 'dist/candidate'
$exe = "$output/Ybtianke-Setup-$version.exe"
$unpacked = "$output/win-unpacked"
Write-Host "Desktop $version"
$skip = -not $CheckCandidate -and ($SkipChecks -or $env:YBTIANKE_SKIP_CHECKS -eq '1')
if ($skip) { Write-Warning 'Checks switched off: tests, type check, smoke test, trial start and upgrade check.' }

if (-not $CheckCandidate) {
    Invoke-ReleaseStep 'Not built before' { node scripts/candidates.js check $version }
    if (-not $Unsigned -and -not ($env:WIN_CSC_LINK -or $env:CSC_LINK -or $env:MODEL3D_CERT_THUMBPRINT)) {
        throw 'Configure the Windows code-signing certificate in MODEL3D_CERT_THUMBPRINT, WIN_CSC_LINK or CSC_LINK before a public release.'
    }
}

if (-not $CheckCandidate) {
    if (-not $skip) {
        Invoke-ReleaseStep 'Desktop tests' { npm.cmd test --silent }
        Invoke-ReleaseStep 'Type check' { npm.cmd run typecheck --silent }
    }
    Invoke-ReleaseStep 'Keep the build before this one' { node scripts/candidates.js keep }
    Invoke-ReleaseStep 'Build Windows installer' { node scripts/build.js $Site --candidate }
    if (-not $skip) {
        Invoke-ReleaseStep 'Smoke test' { node scripts/smoke.js --no-build }
        # the smoke test runs the source: the packaged program is started too, with folders of its own
        Invoke-ReleaseStep 'Start the packaged program' { node scripts/self-check.js "$unpacked/Ybtianke.exe" }
    }
}

if (-not $skip) {
    Invoke-ReleaseStep 'Verify complete and differential installer' { node scripts/check-upgrade.js $Previous $output }
}
if ($CheckCandidate) {
    if (-not $Unsigned) { & "$PSScriptRoot/verify-publisher.ps1" -Installer $exe | Out-Null }
} else {
    # The signer verifies Authenticode on both binaries before accessing the update key.
    $mode = @(if ($Unsigned) { '--unsigned' })
    Invoke-ReleaseStep 'Sign automatic update' { node scripts/sign-release.js $exe --version $version @mode }
}
Invoke-ReleaseStep 'Verify manifest and detached signature with desktop trust pins' {
    node scripts/verify-release.js $output $version
}
if ($CheckCandidate) {
    Write-Host $(if ($Unsigned) { "Candidate verified (unsigned: no Windows publisher). Nothing published." } else { "Candidate and Windows publisher verified. Nothing published." })
    return
}
Write-Host "Verified release files in $output. Nothing published."
Write-Host "Rollout share $Percent%. Stage the installer, its .sig, .publisher.json, .blockmap and latest.yml together."
