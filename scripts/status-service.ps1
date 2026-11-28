# =============================================================================
# Samchuk Hospital Procurement Standalone — Service Status Script
# File: scripts/status-service.ps1
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

Write-Host "=== [ProcurementStandalone] Windows Service & Port Status ===" -ForegroundColor Cyan

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    Write-Host "Service Status : NOT INSTALLED" -ForegroundColor Red
    exit 1
}

$cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
Write-Host "Service Name   : $($svc.Name)"
Write-Host "Display Name   : $($svc.DisplayName)"
Write-Host "Status         : $($svc.Status)" -ForegroundColor $(if ($svc.Status -eq 'Running') { 'Green' } else { 'Yellow' })
Write-Host "Start Mode     : $($cimSvc.StartMode)"
Write-Host "Wrapper PID    : $($cimSvc.ProcessId)"
Write-Host "PathName       : $($cimSvc.PathName)"

$portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portConn) {
    $listenPid = $portConn[0].OwningProcess
    Write-Host "HTTPS Port $Port : LISTENING (Node.js PID: $listenPid)" -ForegroundColor Green
} else {
    Write-Host "HTTPS Port $Port : NOT LISTENING" -ForegroundColor Yellow
}
