# =============================================================================
# Samchuk Hospital Procurement Standalone — WinSW Service Uninstaller
# File: scripts/uninstall-windows-service.ps1
# Safely stops and uninstalls ONLY ProcurementStandalone without affecting Sam_Att.
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"
$serviceExe = "$InstallRoot\Service\$ServiceName.exe"

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    Write-Host "Service '$ServiceName' is not installed." -ForegroundColor Yellow
    exit 0
}

if ($svc.Status -ne 'Stopped') {
    Write-Host "Stopping service '$ServiceName' gracefully..." -ForegroundColor Cyan
    & "$PSScriptRoot\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot
}

if (Test-Path $serviceExe) {
    & $serviceExe uninstall
    if ($LASTEXITCODE -ne 0) {
        throw "WinSW uninstall failed with exit code $LASTEXITCODE"
    }
    Write-Host "=== [SUCCESS] Uninstalled service '$ServiceName' ===" -ForegroundColor Green
} else {
    throw "WinSW executable not found at $serviceExe"
}
