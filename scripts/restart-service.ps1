# =============================================================================
# Samchuk Hospital Procurement Standalone — Restart Service Script (V1.1)
# File: scripts/restart-service.ps1
# Restarts ONLY ProcurementStandalone and verifies HTTPS health check on port 4102.
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$HostIp      = "10.2.0.23",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

Write-Host "=== Restarting '$ServiceName' ===" -ForegroundColor Cyan
& "$PSScriptRoot\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
if ($LASTEXITCODE -ne 0) {
    throw "stop-service.ps1 failed with exit code $LASTEXITCODE"
}
Start-Sleep -Seconds 2

& "$PSScriptRoot\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
if ($LASTEXITCODE -ne 0) {
    throw "start-service.ps1 failed with exit code $LASTEXITCODE"
}
Start-Sleep -Seconds 3

& "$PSScriptRoot\check-health.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -HostIp $HostIp -Port $Port
if ($LASTEXITCODE -ne 0) {
    throw "check-health.ps1 failed with exit code $LASTEXITCODE"
}
