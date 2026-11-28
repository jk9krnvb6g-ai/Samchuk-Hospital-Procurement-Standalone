# =============================================================================
# Samchuk Hospital Procurement Standalone — Health & Readiness Verification
# File: scripts/check-health.ps1
# Verifies HTTPS Frontend (/Procurement/) and Backend (/api/Procurement/health/*)
# =============================================================================

param(
    [string]$HostIp = "10.2.0.23",
    [int]$Port      = 4102,
    [string]$ServiceName = "ProcurementStandalone"
)

$ErrorActionPreference = "Stop"

Write-Host "=== [ProcurementStandalone] Health Check on https://${HostIp}:${Port} ===" -ForegroundColor Cyan

# 1. Check Windows Service Status if running locally on Windows Server
$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
    Write-Host "1. Windows Service '$ServiceName': $($svc.Status)" -ForegroundColor $(if ($svc.Status -eq 'Running') { 'Green' } else { 'Red' })
    if ($svc.Status -ne 'Running') {
        throw "Windows Service '$ServiceName' is not running."
    }
}

# Allow self-signed hospital intranet SAN certificate during local PowerShell health probes
if ($PSVersionTable.PSVersion.Major -lt 6) {
    [System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
}

$baseUrl = "https://${HostIp}:${Port}"

# 2. Verify Live Endpoint
$liveUrl = "$baseUrl/api/Procurement/health/live"
$liveRes = Invoke-RestMethod -Uri $liveUrl -Method Get -TimeoutSec 10
if ($liveRes.status -ne "UP") {
    throw "Health Live Check failed: $($liveRes | ConvertTo-Json -Compress)"
}
Write-Host "2. Backend Live ($liveUrl)  : PASS (PID: $($liveRes.pid), Uptime: $($liveRes.uptimeSeconds)s)" -ForegroundColor Green

# 3. Verify Ready Endpoint (Database Connectivity & Schema Compatibility)
$readyUrl = "$baseUrl/api/Procurement/health/ready"
$readyRes = Invoke-RestMethod -Uri $readyUrl -Method Get -TimeoutSec 10
if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
    throw "Health Ready Check failed: $($readyRes | ConvertTo-Json -Compress)"
}
Write-Host "3. Backend Ready ($readyUrl): PASS (Engine: $($readyRes.databaseEngine), SchemaCompatible: $($readyRes.schemaCompatible))" -ForegroundColor Green

# 4. Verify Version Endpoint
$verUrl = "$baseUrl/api/Procurement/health/version"
$verRes = Invoke-RestMethod -Uri $verUrl -Method Get -TimeoutSec 10
Write-Host "4. Version ($verUrl)        : PASS (v$($verRes.applicationVersion), Commit: $($verRes.gitCommit))" -ForegroundColor Green

# 5. Verify Frontend Base Path (/Procurement/)
$feUrl = "$baseUrl/Procurement/"
$feRes = Invoke-WebRequest -Uri $feUrl -Method Get -UseBasicParsing -TimeoutSec 10
if ($feRes.StatusCode -ne 200) {
    throw "Frontend Base Path Check failed with HTTP $($feRes.StatusCode)"
}
Write-Host "5. Frontend ($feUrl)        : PASS (HTTP $($feRes.StatusCode))" -ForegroundColor Green

Write-Host "=== [ALL HEALTH CHECKS PASSED] ===" -ForegroundColor Green
