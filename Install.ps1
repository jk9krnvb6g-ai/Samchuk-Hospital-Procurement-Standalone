# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Installer (SAM-DEV V1.3)
# File: Install.ps1 (Root Compatibility Entry Point -> PowerShell\Install.ps1)
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================

param(
    [string]$TargetCommit    = "",
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$NodeRuntimeExe  = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [switch]$RegisterUpdaterTask
)

$ErrorActionPreference = "Stop"

$kitScript = Join-Path $PSScriptRoot "PowerShell\Install.ps1"
if (-not (Test-Path $kitScript)) {
    throw "[FAIL-CLOSED] Missing PowerShell\Install.ps1 at '$kitScript'"
}

$forwardArgs = @{
    ServiceName    = $ServiceName
    InstallRoot    = $InstallRoot
    BackupRoot     = $BackupRoot
    StagingRoot    = $StagingRoot
    HostIp         = $HostIp
    Port           = $Port
    NodeRuntimeExe = $NodeRuntimeExe
}
if ($TargetCommit)        { $forwardArgs["TargetCommit"]        = $TargetCommit }
if ($Force)               { $forwardArgs["Force"]               = $true }
if ($RegisterUpdaterTask) { $forwardArgs["RegisterUpdaterTask"] = $true }

& $kitScript @forwardArgs
if ($LASTEXITCODE -ne 0) {
    throw "[FAIL-CLOSED] PowerShell\Install.ps1 failed with Exit Code $LASTEXITCODE."
}
exit 0
