# Run the sibling site's own test fixtures against a fresh, private PostgreSQL cluster.
param(
    [ValidateSet('routes', 'browser', 'smoke', 'load', 'benchmark', 'archives', 'sessions', 'performance', 'release')][string]$Suite = 'load',
    [string]$Node = 'node',
    [string]$PostgresBin = 'C:\Program Files\PostgreSQL\16\bin',
    [ValidateRange(8,1000)][int]$Users = 60,
    [ValidateRange(1,50)][int]$PoolMax = 10,
    [ValidateRange(1,10)][int]$Rounds = 3,
    [ValidateRange(0,300)][int]$Seconds = 0,
    [switch]$LargeUploads,
    [switch]$DesktopPages,
    [switch]$ProfileDatabase
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$site = (Resolve-Path (Join-Path $repo '../website')).Path
$nodeExe = (Get-Command $Node).Source
if ((& $nodeExe -p 'process.versions.node.split(".")[0]') -ne '26') { throw 'Use Node 26 for the website.' }
$env:Path = (Split-Path -Parent $nodeExe) + ';' + $env:Path
if (Test-Path 'C:/Program Files/7-Zip/7z.exe') { $env:Path = 'C:\Program Files\7-Zip;' + $env:Path }
$result = Join-Path $repo "dist/site-trials/$Suite-$([guid]::NewGuid().ToString('N').Substring(0,8))"
New-Item -ItemType Directory -Path $result | Out-Null
Write-Output "Report folder $result"
$root = [System.IO.Directory]::CreateTempSubdirectory('studio-trial-').FullName
$cluster = Join-Path $root 'pg'
$secret = Join-Path $root 'password'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$ctl = Join-Path $PostgresBin 'pg_ctl.exe'
$started = $false
$env:MODEL3D_ENV_FILE = ''
$env:NODE_ENV = 'test'
$env:MODEL3D_DATABASE_URL = ''
$env:MODEL3D_DB_POOL_MAX = [string]$PoolMax
$env:TRIAL_DESKTOP_PAGES = [string][int]$DesktopPages.IsPresent
$env:MODEL3D_WATCH = '0'
$env:CI = ''
$password = [Guid]::NewGuid().ToString('N')
$env:MODEL3D_TEST_DATABASE_URL = "postgres://trial:$password@127.0.0.1:$port/postgres"
$env:TRIAL_RESULTS = $result
$env:TRIAL_SITE = $site
Push-Location $site
try {
    Set-Content -LiteralPath $secret -Value $password -Encoding ascii
    & (Join-Path $PostgresBin 'initdb.exe') -D $cluster -U trial -A scram-sha-256 "--pwfile=$secret" --encoding=UTF8 --locale=C --no-sync *> (Join-Path $result 'init.log')
    if ($LASTEXITCODE) { throw 'initdb failed' }
    & $ctl -D $cluster -l (Join-Path $root 'postgres.log') -o "-h 127.0.0.1 -p $port" -w start
    if ($LASTEXITCODE) { throw 'PostgreSQL startup failed' }
    $started = $true
    switch ($Suite) {
        'load' { $arguments = @((Join-Path $PSScriptRoot 'site-users.js'),$Users,$Rounds,$Seconds,([int]$LargeUploads.IsPresent),([int]$ProfileDatabase.IsPresent)) }
        'release' { $arguments = @((Join-Path $PSScriptRoot 'site-release-trial.js')) }
        'smoke' { $arguments = @('backend/scripts/smoke.js') }
        'benchmark' { $arguments = @('backend/tests/helpers/e2e-site.js','--benchmark') }
        'browser' {
            if (!$env:E2E_CHANNEL -and (Test-Path 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')) { $env:E2E_CHANNEL = 'msedge' }
            $arguments = @('node_modules/@playwright/test/cli.js','test','--config','frontend/e2e/playwright.config.cjs','--output',(Join-Path $result 'browser'),'--reporter=list') }
        'sessions' {
            $arguments = @('--test','--test-reporter=tap','--test-concurrency=1',
                'backend/tests/workbench/upload-limits.test.js','backend/tests/accounts/sessions.test.js','backend/tests/site/live-hints.test.js',
                'backend/tests/site/architecture.test.js','backend/tests/workbench/work-routes.test.js')
        }
        'performance' {
            $arguments = @('--test','--test-reporter=tap','--test-concurrency=2','--test-timeout=300000',
                'backend/tests/workbench/work-routes.test.js','backend/tests/workbench/workbench-site.test.js',
                'backend/tests/dispatch/dispatch-counts.test.js','backend/tests/dispatch/dispatch-report-and-links.test.js',
                'backend/tests/site/architecture.test.js','backend/tests/ops/metrics.test.js','backend/tests/core/list-views.test.js')
        }
        'archives' {
            $arguments = @('--test','--test-reporter=tap','--test-concurrency=1','--test-timeout=300000',
                'backend/tests/delivery/deliverable.test.js','backend/tests/review/team-review.test.js',
                'backend/tests/review/review-fixes.test.js','backend/tests/workbench/scene-json-size.test.js')
        }
        'routes' {
            $arguments = @('--test','--test-reporter=tap','--test-concurrency=2','--test-timeout=300000')
            foreach ($group in 'apps','chat','workbench','dispatch','delivery','review','accounts','payouts','notices','site') {
                $arguments += @(Get-ChildItem "backend/tests/$group" -File -Filter '*.test.js' | Select-Object -ExpandProperty FullName)
            }
        }
    }
    $log = Join-Path $result 'run.log'
    & $nodeExe @arguments *> $log
    $status = $LASTEXITCODE
    Get-Content $log -Tail 14
    if ($status) { throw "$Suite failed with exit code $status" }
} finally {
    Pop-Location
    if ($started) { & $ctl -D $cluster -m fast -w stop }
    if ($root -and (Split-Path $root -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $root -Leaf) -like 'studio-trial-*' -and !(Test-Path (Join-Path $cluster 'postmaster.pid'))) {
        for ($attempt=1; $attempt -le 8; $attempt++) {
            Start-Sleep -Milliseconds 500
            try { Remove-Item -LiteralPath $root -Recurse -Force; break }
            catch { if ($attempt -eq 8) { throw } }
        }
    }
}
