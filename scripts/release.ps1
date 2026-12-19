# One release of the desktop app, on the build PC:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release.ps1 [-Site https://ybtianke.com] [-Percent 100] [-SkipStudioTests]
# Stops at the first failure. In order:
#   1. the version: package.json's, newer than any installer in dist/ (raise it in package.json first);
#   2. Studio: the Studio build that goes in (studio/dist/Ybtianke-Offline-Studio/app) is the version in studio/package.json, and
#      Studio's sources have not changed since that build (else: python studio/build.py);
#   3. tests: npm test, the window's type check, and Studio's tests;
#   4. build: node scripts/build.js <site> (the window, the installer, latest.yml, the blockmap);
#   5. smoke: the window shows words in English and in Chinese (scripts/smoke.js);
#   6. sign: <installer>.sig with the release key in ..\private\app-signing (scripts/sign-release.js; never in a repo);
# then prints the commands that put it on the site. It publishes nothing itself.
param(
    [string]$Site = 'https://ybtianke.com',
    [ValidateRange(1, 100)][int]$Percent = 100,
    [switch]$SkipStudioTests
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Run([string]$what, [scriptblock]$block) {
    & $block
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" }
}

Step 'Version'
$pkg = Get-Content -Raw -Encoding UTF8 package.json | ConvertFrom-Json
$version = [string]$pkg.version
if (-not $pkg.scripts -or -not $pkg.build) { throw 'package.json has no scripts or build section: restore it from git (it is not the packaged copy)' }
$older = Get-ChildItem dist -Filter 'Ybtianke-Setup-*.exe' -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.Name -match '^Ybtianke-Setup-(\d+\.\d+\.\d+)\.exe$') { [version]$Matches[1] }
} | Where-Object { $_ -ge [version]$version }
if ($older) { throw "dist/ already has an installer of $version or newer: raise version in package.json" }
Write-Host "Ybtianke $version for $Site"

Step 'Studio that goes in'
$studioPkg = Get-Content -Raw -Encoding UTF8 studio/package.json | ConvertFrom-Json
$built = Get-Content -Raw -Encoding UTF8 studio/dist/Ybtianke-Offline-Studio/app/version.json | ConvertFrom-Json
if ([string]$built.tool -ne [string]$studioPkg.version) { throw "the Studio build is $($built.tool), studio/package.json says $($studioPkg.version): run python studio/build.py" }
# Studio's sources against the commit the build was made from (tests and the build's output are not shipped)
$changed = git diff --name-only $built.commit -- studio ':!studio/dist' ':!studio/tests' ':!studio/spike-out' 2>$null
if ($LASTEXITCODE -ne 0) { throw "the Studio build's commit $($built.commit) is not in this repository" }
$changed += git ls-files --others --exclude-standard -- studio ':!studio/dist' ':!studio/tests' ':!studio/spike-out'
if ($changed) { throw "Studio changed since its build ($($built.commit.Substring(0, 7))): python studio/build.py`n$($changed -join "`n")" }
Write-Host "Studio $($built.tool), built from $($built.commit.Substring(0, 7))"

Step 'Tests'
Run 'npm test' { npm test --silent }
Run 'type check' { npm run typecheck --silent }
if (-not $SkipStudioTests) { Run "Studio's tests" { python studio/tests/run.py } }

Step 'Build'
Run 'build' { node scripts/build.js $Site }
$exe = "dist/Ybtianke-Setup-$version.exe"
foreach ($f in @($exe, "$exe.blockmap", 'dist/latest.yml')) { if (-not (Test-Path $f)) { throw "the build left no $f" } }

Step 'Smoke'
Run 'smoke' { node scripts/smoke.js --no-build }

Step 'Sign'
Run 'sign' { node scripts/sign-release.js $exe --version $version }

$size = [math]::Round((Get-Item $exe).Length / 1MB)
Step "Ready: $exe ($size MB) and its .sig, .blockmap and latest.yml"
Write-Host 'Put it on the site (from the website folder; the key and address stay out of this script):'
Write-Host "  scp dist/Ybtianke-Setup-$version.exe dist/Ybtianke-Setup-$version.exe.blockmap dist/Ybtianke-Setup-$version.exe.sig dist/latest.yml <server>:/tmp/r$($version -replace '\.', '')/"
Write-Host "  node backend/scripts/app-release.js windows /tmp/r$($version -replace '\.', '')/Ybtianke-Setup-$version.exe --version $version --sig /tmp/r$($version -replace '\.', '')/Ybtianke-Setup-$version.exe.sig --also /tmp/r$($version -replace '\.', '')/latest.yml --also /tmp/r$($version -replace '\.', '')/Ybtianke-Setup-$version.exe.blockmap --percent $Percent --zh '...' --en '...'"
Write-Host 'Raise the share later with --set-percent; take a bad version back with --pull <version>.'
