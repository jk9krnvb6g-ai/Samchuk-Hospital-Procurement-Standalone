# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Uninstaller (SAM-DEV V1.3)
# File: Uninstall.ps1 (Root Compatibility Entry Point -> PowerShell\Uninstall.ps1)
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$TaskName    = "ProcurementStandaloneUpdater",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [int]$Port           = 4102,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$kitScript = Join-Path $PSScriptRoot "PowerShell\Uninstall.ps1"
if (-not (Test-Path $kitScript)) {
    throw "[FAIL-CLOSED] Missing PowerShell\Uninstall.ps1 at '$kitScript'"
}

$forwardArgs = @{
    ServiceName = $ServiceName
    TaskName    = $TaskName
    InstallRoot = $InstallRoot
    BackupRoot  = $BackupRoot
    Port        = $Port
}
if ($Force) { $forwardArgs["Force"] = $true }

& $kitScript @forwardArgs
if ($LASTEXITCODE -ne 0) {
    throw "[FAIL-CLOSED] PowerShell\Uninstall.ps1 failed with Exit Code $LASTEXITCODE."
}
exit 0
