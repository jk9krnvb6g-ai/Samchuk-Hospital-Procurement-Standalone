# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Restore Script (SAM-DEV V1.3)
# File: Restore.ps1 (Root Compatibility Entry Point -> PowerShell\Restore.ps1)
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Reference: Uses PROCUREMENT_ENV_FILE from D:\WebApps\Procurement\Config\.env.production
# =============================================================================

param(
    [string]$BackupDirectory = "",
    [string]$TargetCommit    = "",
    [switch]$RestoreConfig,
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102
)

$ErrorActionPreference = "Stop"

$kitScript = Join-Path $PSScriptRoot "PowerShell\Restore.ps1"
if (-not (Test-Path $kitScript)) {
    throw "[FAIL-CLOSED] Missing PowerShell\Restore.ps1 at '$kitScript'"
}

$forwardArgs = @{
    ServiceName = $ServiceName
    InstallRoot = $InstallRoot
    BackupRoot  = $BackupRoot
    StagingRoot = $StagingRoot
    HostIp      = $HostIp
    Port        = $Port
}
if ($BackupDirectory) { $forwardArgs["BackupDirectory"] = $BackupDirectory }
if ($TargetCommit)    { $forwardArgs["TargetCommit"]    = $TargetCommit }
if ($RestoreConfig)   { $forwardArgs["RestoreConfig"]   = $true }
if ($Force)           { $forwardArgs["Force"]           = $true }

& $kitScript @forwardArgs
if ($LASTEXITCODE -ne 0) {
    throw "[FAIL-CLOSED] PowerShell\Restore.ps1 failed with Exit Code $LASTEXITCODE."
}
exit 0
