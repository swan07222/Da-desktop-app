# Run npm run release for a signed Windows build, or use -CheckCandidate for read-only checks.
# This script never uploads files. dist/ stays available for rollback.
param(
    [string]$Site = 'https://ybtianke.com',
    [ValidateRange(1, 100)][int]$Percent = 100,
    [switch]$SkipStudioTests,
    [switch]$CheckCandidate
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
$studioPkg = Get-Content -Raw -Encoding UTF8 studio/package.json | ConvertFrom-Json
$tool = $studioPkg.version
$folder = "studio/dist/$tool"
$studioApp = "$folder/Ybtianke-Offline-Studio/app"
$zip = "$folder/Ybtianke-Offline-Studio-$tool.zip"
$output = 'dist/candidate'
$exe = "$output/Ybtianke-Setup-$version.exe"
$unpacked = "$output/win-unpacked"
Write-Host "Desktop $version with Studio $tool revision $($studioPkg.bundleRevision)"

if (-not $CheckCandidate) {
    $older = Get-ChildItem dist -Filter 'Ybtianke-Setup-*.exe' -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_.Name -match '^Ybtianke-Setup-(\d+\.\d+\.\d+)\.exe$') { [version]$Matches[1] }
    } | Where-Object { $_ -ge [version]$version }
    if ($older) { throw "dist/ already has an installer of $version or newer." }
    if (-not ($env:WIN_CSC_LINK -or $env:CSC_LINK -or $env:MODEL3D_CERT_THUMBPRINT)) {
        throw 'Configure the Windows code-signing certificate in MODEL3D_CERT_THUMBPRINT, WIN_CSC_LINK or CSC_LINK before a public release.'
    }
    # Rebuild directly from the current sources and pinned inputs. A commit
    # marked +changes is not a Git ref and cannot establish bundle freshness.
    Invoke-ReleaseStep 'Build pinned Studio' { python studio/build.py --zip }
}

$built = Get-Content -Raw -Encoding UTF8 "$studioApp/version.json" | ConvertFrom-Json
if ($built.tool -ne $tool -or $built.bundleRevision -ne $studioPkg.bundleRevision) {
    throw "Wrong Studio build in $studioApp. Run python studio/build.py --zip."
}
if (-not $CheckCandidate) {
    Invoke-ReleaseStep 'Desktop tests' { npm.cmd test --silent }
    Invoke-ReleaseStep 'Type check' { npm.cmd run typecheck --silent }
    if (-not $SkipStudioTests) { Invoke-ReleaseStep 'Studio tests' { python studio/tests/run.py } }
    Invoke-ReleaseStep 'Build Windows installer' { node scripts/build.js $Site --candidate --studio $studioApp }
    Invoke-ReleaseStep 'Smoke test' { node scripts/smoke.js --no-build }
}

Invoke-ReleaseStep 'Compare portable Studio with desktop resources' {
    python studio/tests/verify_candidate.py $zip "$unpacked/resources/studio/app"
}
Invoke-ReleaseStep 'Verify complete and differential installer' { node scripts/check-upgrade.js dist $output }
# Use this shell's own module even when npm inherited another PowerShell version's PSModulePath.
Import-Module "$PSHOME/Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1" -ErrorAction Stop
$signatures = @($exe, "$unpacked/Ybtianke.exe") | ForEach-Object {
    Get-AuthenticodeSignature -LiteralPath (Resolve-Path -LiteralPath $_).Path
}
$valid = @($signatures | Where-Object Status -eq 'Valid')
$trusted = $valid.Count -eq 2 -and $valid[0].SignerCertificate.Thumbprint -eq $valid[1].SignerCertificate.Thumbprint
if ($trusted -and $env:MODEL3D_CERT_THUMBPRINT) {
    $trusted = $valid[0].SignerCertificate.Thumbprint -eq ($env:MODEL3D_CERT_THUMBPRINT -replace '\s', '')
}
if (-not $trusted) {
    if (-not $CheckCandidate) { throw 'Installer and desktop executable need valid Authenticode signatures from the same publisher.' }
    Write-Warning 'Windows publisher signatures are missing or inconsistent. Keep this candidate off the public feed.'
}
if (-not $CheckCandidate) {
    # Authenticode changes installer bytes. Sign the updater metadata last.
    Invoke-ReleaseStep 'Sign automatic update' { node scripts/sign-release.js $exe --version $version }
}
Invoke-ReleaseStep 'Verify manifest and detached signature with desktop trust pins' {
    node scripts/verify-release.js $output $version
}
if ($CheckCandidate) {
    Write-Host "Candidate verified. Windows publisher verification passed = $trusted. Nothing published."
    return
}
Write-Host "Verified release files in $output. Nothing published."
Write-Host "Rollout share $Percent%. Stage the installer, its .sig, .blockmap and latest.yml together."
