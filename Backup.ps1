# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Backup Script (SAM-DEV V1.3)
# File: Backup.ps1 (Root Compatibility Entry Point -> PowerShell\Backup.ps1)
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================

param(
    [string]$ServiceName       = "ProcurementStandalone",
    [string]$InstallRoot       = "D:\WebApps\Procurement",
    [string]$BackupRoot        = "D:\Backups\Procurement",
    [int]$Port                 = 4102,
    [string]$NodeRuntimeExe    = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ParentLockOwnerId = "",
    [switch]$PassThruPath
)

$ErrorActionPreference = "Stop"

$kitScript = Join-Path $PSScriptRoot "PowerShell\Backup.ps1"
if (-not (Test-Path $kitScript)) {
    throw "[FAIL-CLOSED] Missing PowerShell\Backup.ps1 at '$kitScript'"
}

$forwardArgs = @{
    ServiceName    = $ServiceName
    InstallRoot    = $InstallRoot
    BackupRoot     = $BackupRoot
    Port           = $Port
    NodeRuntimeExe = $NodeRuntimeExe
}
if ($ParentLockOwnerId) {
    $forwardArgs["ParentLockOwnerId"] = $ParentLockOwnerId
}
if ($PassThruPath) {
    $forwardArgs["PassThruPath"] = $true
}

& $kitScript @forwardArgs
if ($LASTEXITCODE -ne 0) {
    throw "[FAIL-CLOSED] PowerShell\Backup.ps1 failed with Exit Code $LASTEXITCODE."
}
exit 0
