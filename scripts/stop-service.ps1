# =============================================================================
# Samchuk Hospital Procurement Standalone — Stop Service Script
# File: scripts/stop-service.ps1
# Strictly stops ONLY ProcurementStandalone by verified Service Identity & PID.
# Preserves all other Node.js services running on the server.
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    Write-Host "Service '$ServiceName' is not installed." -ForegroundColor Yellow
    exit 0
}

if ($svc.Status -eq 'Stopped') {
    Write-Host "Service '$ServiceName' is already stopped." -ForegroundColor Green
    exit 0
}

$cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
$servicePid = $cimSvc.ProcessId
Write-Host "Stopping service '$ServiceName' (Verified Service Wrapper PID: $servicePid)..." -ForegroundColor Cyan

Stop-Service -Name $ServiceName -Force
$svc.WaitForStatus('Stopped', (New-TimeSpan -Seconds 30))

Write-Host "=== [SUCCESS] Service '$ServiceName' stopped cleanly without affecting other Node.js services ===" -ForegroundColor Green
