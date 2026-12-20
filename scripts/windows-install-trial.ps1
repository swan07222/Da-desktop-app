# Elevated harness. Only the disposable, non-administrator account runs installers.
[CmdletBinding()]
param([switch]$CleanCandidateOnly, [string]$TrialName, [string]$TrialSid)
$ErrorActionPreference = 'Stop'
if ($TrialName) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ($TrialName -notmatch '^YbtQA[a-f0-9]{10}$' -or $identity.User.Value -ne $TrialSid -or
        ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Refusing to install outside the disposable standard user'
    }
    $profileDir = [Environment]::GetFolderPath('UserProfile')
    if ($profileDir -ne "C:\Users\$TrialName") { throw "Unexpected profile $profileDir" }
    $env:USERPROFILE = $profileDir
    $env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
    $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
    if ($env:LOCALAPPDATA -ne "$profileDir\AppData\Local" -or $env:APPDATA -ne "$profileDir\AppData\Roaming") {
        throw 'Unexpected AppData directory'
    }
    $env:TEMP = $env:TMP = "$env:LOCALAPPDATA\Temp"
    New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
    $install = "$env:LOCALAPPDATA\Programs\Ybtianke"
    $exe = "$install\Ybtianke.exe"
    $record = Join-Path $profileDir 'trial.log'
    $marker = "$env:APPDATA\Model3D\trial-marker.txt"
    $config = Get-Content -Raw -LiteralPath "$PSScriptRoot\trial.json" | ConvertFrom-Json
    function Get-TrialEntry {
        Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall -ErrorAction SilentlyContinue |
            ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath } | Where-Object DisplayName -eq 'Ybtianke'
    }
    function Invoke-TrialSetup([string]$stepName, $buildInfo, [string]$flags) {
        $installer = Join-Path $PSScriptRoot $buildInfo.file
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash -ne $buildInfo.sha256) { throw 'Installer hash mismatch' }
        $process = Start-Process -FilePath $installer -ArgumentList $flags -WindowStyle Hidden -Wait -PassThru
        if ($process.ExitCode -ne 0) { throw "$stepName failed with exit $($process.ExitCode)" }
        $product = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
        $entry = Get-TrialEntry
        if ($product -ne "$($buildInfo.version).0" -or $entry.DisplayVersion -ne $buildInfo.version) {
            throw "$stepName version mismatch, exe $product, registry $($entry.DisplayVersion)"
        }
        $manifest = Get-Content -LiteralPath "$install\resources\studio\app\version.json" -Raw | ConvertFrom-Json
        if ($manifest.tool -ne $buildInfo.studio -or ($buildInfo.revision -and $manifest.bundleRevision -ne $buildInfo.revision)) {
            throw "$stepName Studio version mismatch"
        }
        if ((Get-FileHash -LiteralPath "$install\resources\app.asar").Hash -ne $buildInfo.asar) { throw "$stepName app archive mismatch" }
        if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $TrialName) { throw 'Profile data lost' }
        Add-Content -LiteralPath $record -Value "PASS $stepName Desktop $product Studio $($manifest.tool) registry archive profile"
    }
    try {
        if ((Test-Path -LiteralPath $install) -or (Get-TrialEntry)) { throw 'Unexpected existing installation' }
        New-Item -ItemType Directory -Path (Split-Path $marker -Parent) -Force | Out-Null
        Set-Content -LiteralPath $marker -Value $TrialName
        if ($config.clean) {
            Invoke-TrialSetup 'clean install' $config.next '/S /currentuser'
        } else {
            Invoke-TrialSetup 'clean install' $config.old '/S /currentuser'
            Invoke-TrialSetup 'upgrade' $config.next '/S /currentuser --updated'
            Invoke-TrialSetup 'rollback' $config.old '/S /currentuser --updated'
        }
        $uninstaller = Join-Path $install 'Uninstall Ybtianke.exe'
        $uninstalled = Start-Process -FilePath $uninstaller -ArgumentList '/S /currentuser' -WindowStyle Hidden -PassThru -Wait
        if ($uninstalled.ExitCode -ne 0 -or (Test-Path -LiteralPath $exe) -or (Get-TrialEntry)) { throw 'Uninstall incomplete' }
        Add-Content -LiteralPath $record -Value 'PASS uninstall'
    } catch {
        Add-Content -LiteralPath $record -Value "FAIL $($_.Exception.Message)"
        throw
    }
    exit 0
}
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path $env:ProgramData ('YbtTrial-' + [guid]::NewGuid().ToString('N'))
$name = 'YbtQA' + [guid]::NewGuid().ToString('N').Substring(0,10)
$profilePath = "C:\Users\$name"
if (Test-Path -LiteralPath $profilePath) { throw 'Existing profile' }
if (Get-Process -Name Ybtianke,Model3D -ErrorAction SilentlyContinue) { throw 'Another desktop app is running' }
function Get-TrialBuild([string]$output) {
    $data = & node "$PSScriptRoot\verify-release.js" $output
    if ($LASTEXITCODE) { throw 'Unsigned or inconsistent release' }
    $release = $data | ConvertFrom-Json
    $studio = Get-Content "$output\win-unpacked\resources\studio\app\version.json" -Raw | ConvertFrom-Json
    Copy-Item -LiteralPath (Join-Path $output $release.file) -Destination $stage
    return @{ file = $release.file; version = $release.version; sha256 = $release.sha256
        studio = $studio.tool; revision = $studio.bundleRevision; asar = (Get-FileHash "$output\win-unpacked\resources\app.asar").Hash }
}
$user = $null
try {
    New-Item -ItemType Directory -Path $stage | Out-Null
    $config = @{ clean = $CleanCandidateOnly.IsPresent; next = Get-TrialBuild "$root\dist\candidate" }
    $logName = 'windows-clean-install.log'
    if (-not $CleanCandidateOnly) {
        $config.old = Get-TrialBuild "$root\dist"
        if ([version]$config.old.version -ge [version]$config.next.version) { throw 'Expected a newer candidate' }
        $logName = 'windows-install.log'
    }
    $config | ConvertTo-Json | Set-Content -LiteralPath "$stage\trial.json" -Encoding ascii
    Copy-Item -LiteralPath $PSCommandPath -Destination "$stage\trial.ps1"
    $password = ConvertTo-SecureString ('Aa9!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
    $user = New-LocalUser -Name $name -Password $password -AccountExpires (Get-Date).AddHours(1) -Description 'Temporary installer test'
    $sid = $user.SID.Value
    $cred = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
    $shell = (Get-Command pwsh.exe).Source
    $scriptPath = "$stage\trial.ps1"
    $run = Start-Process -FilePath $shell -Credential $cred -LoadUserProfile -WorkingDirectory $stage -WindowStyle Hidden -Wait -PassThru -ArgumentList "-NoProfile -NonInteractive -File ""$scriptPath"" -TrialName $name -TrialSid $sid" -RedirectStandardError "$stage\errors.log"
    if (Test-Path -LiteralPath "$profilePath\trial.log") {
        Get-Content -LiteralPath "$profilePath\trial.log" | Tee-Object -FilePath "$root\dist\candidate\$logName"
    }
    if ($run.ExitCode -ne 0) {
        Get-Content -LiteralPath "$stage\errors.log" -Tail 12
        throw "Windows installation trial failed with exit $($run.ExitCode)"
    }
} finally {
    if ($user) {
        try {
            Disable-LocalUser -SID $user.SID
            $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$sid'"
            for ($i = 0; $profile.Loaded -and $i -lt 20; $i++) {
                Start-Sleep -Milliseconds 500
                $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$sid'"
            }
            if ($profile) {
                if ($profile.Special -or $profile.Loaded -or $profile.LocalPath -ne $profilePath) { throw "Check temporary profile $name" }
                Remove-CimInstance -InputObject $profile
            }
        } finally {
            Remove-LocalUser -SID $user.SID
        }
    }
    if ((Split-Path $stage -Parent) -eq $env:ProgramData -and (Split-Path $stage -Leaf) -match '^YbtTrial-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
