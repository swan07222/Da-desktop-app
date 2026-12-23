# Both the release command and the standalone updater signer use this check.
param([Parameter(Mandatory = $true)][string]$Installer)
$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME/Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1"
$setup = (Resolve-Path -LiteralPath $Installer).Path
$app = Join-Path (Split-Path -Parent $setup) 'win-unpacked\Ybtianke.exe'
$expected = ($env:MODEL3D_CERT_THUMBPRINT -replace '\s', '')
foreach ($file in @($setup, $app)) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        !$signature.SignerCertificate.Thumbprint) {
        throw "A trusted Authenticode signature is required for $file ($($signature.Status))."
    }
    if ($expected -and $signature.SignerCertificate.Thumbprint -ne $expected) {
        throw "The Windows publisher certificate does not match for $file."
    }
    $expected = $signature.SignerCertificate.Thumbprint
}
Write-Output $expected
