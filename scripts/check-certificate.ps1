# =============================================================================
# Samchuk Hospital Procurement Standalone — HTTPS Certificate & SAN Inspector
# File: scripts/check-certificate.ps1
# Verifies server.crt & server.key existence, expiration date, and SAN IP 10.2.0.23
# =============================================================================

param(
    [string]$CertPath = "D:\WebApps\Procurement\Certs\server.crt",
    [string]$KeyPath  = "D:\WebApps\Procurement\Certs\server.key",
    [string]$ExpectedIp = "10.2.0.23",
    [int]$MinDaysRemaining = 14
)

$ErrorActionPreference = "Stop"

Write-Host "=== [ProcurementStandalone] HTTPS Certificate Verification ===" -ForegroundColor Cyan

if (-not (Test-Path $CertPath)) {
    throw "[FAIL-CLOSED] Certificate file not found at: $CertPath"
}
if (-not (Test-Path $KeyPath)) {
    throw "[FAIL-CLOSED] Private key file not found at: $KeyPath"
}

$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
$now = Get-Date
$daysRemaining = ($cert.NotAfter - $now).Days

Write-Host "Subject       : $($cert.Subject)"
Write-Host "Issuer        : $($cert.Issuer)"
Write-Host "Thumbprint    : $($cert.Thumbprint)"
Write-Host "Valid From    : $($cert.NotBefore)"
Write-Host "Valid Until   : $($cert.NotAfter) ($daysRemaining days remaining)"

if ($now -lt $cert.NotBefore) {
    throw "[FAIL-CLOSED] Certificate is not valid yet (NotBefore: $($cert.NotBefore))."
}
if ($daysRemaining -le 0) {
    throw "[FAIL-CLOSED] Certificate has EXPIRED on $($cert.NotAfter)."
}
if ($daysRemaining -lt $MinDaysRemaining) {
    Write-Host "[WARNING] Certificate expires in $daysRemaining days (< $MinDaysRemaining days)." -ForegroundColor Yellow
}

# Inspect Subject Alternative Name (SAN) extension for 10.2.0.23
$sanExt = $cert.Extensions | Where-Object { $_.Oid.FriendlyName -match "Subject Alternative Name" -or $_.Oid.Value -eq "2.5.29.17" }
if ($sanExt) {
    $sanText = $sanExt.Format($true)
    Write-Host "SAN Extension :`n$sanText"
    if ($sanText -notmatch [regex]::Escape($ExpectedIp)) {
        Write-Host "[WARNING] Certificate SAN does not explicitly list IP $ExpectedIp. Clients connecting via https://${ExpectedIp}:4102 may see a hostname mismatch warning." -ForegroundColor Yellow
    } else {
        Write-Host "[PASS] Certificate SAN includes target IP $ExpectedIp." -ForegroundColor Green
    }
} else {
    Write-Host "[WARNING] Certificate does not have a Subject Alternative Name (SAN) extension." -ForegroundColor Yellow
}

Write-Host "=== [SUCCESS] HTTPS Certificate is valid and readable ===" -ForegroundColor Green
