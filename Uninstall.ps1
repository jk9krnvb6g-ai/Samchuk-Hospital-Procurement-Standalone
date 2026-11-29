# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Uninstaller (SAM-DEV V1.2)
# File: Uninstall.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# =============================================================================
#
# Standard Contract (SAM-DEV V1.2 Section 9 & 10):
#   - Stops and unregisters ONLY the ProcurementStandalone Windows Service
#   - Removes the ProcurementStandaloneUpdater Scheduled Task if present
#   - NEVER deletes Database (procurement_db), Config (D:\WebApps\Procurement\Config),
#     Certificates (D:\WebApps\Procurement\Certs), or Backups (D:\Backups\Procurement) automatically
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$TaskName    = "ProcurementStandaloneUpdater",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== [SAM-DEV V1.2] Uninstalling Service '$ServiceName' (Preserving Database, Config, Certs & Backups) ===" -ForegroundColor Cyan

# 1. Remove Independent Updater Scheduled Task if present
$taskCheck = & schtasks.exe /Query /TN $TaskName 2>$null
if ($LASTEXITCODE -eq 0) {
    & schtasks.exe /Delete /TN $TaskName /F | Out-Null
    Assert-NativeExitCode "schtasks.exe /Delete $TaskName"
    Write-Host "Removed Independent Updater Scheduled Task: $TaskName" -ForegroundColor Green
}

# 2. Stop and unregister Windows Service via uninstall-windows-service.ps1
$uninstScript = Join-Path $PSScriptRoot "scripts\uninstall-windows-service.ps1"
if (Test-Path $uninstScript) {
    & $uninstScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "uninstall-windows-service.ps1"
}

Write-Host "=== [UNINSTALL COMPLETE] Service '$ServiceName' removed. Database, '$InstallRoot\Config', '$InstallRoot\Certs', and '$BackupRoot' were preserved safely. ===" -ForegroundColor Green
exit 0
