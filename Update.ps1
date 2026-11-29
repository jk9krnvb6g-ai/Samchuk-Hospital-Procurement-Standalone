# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Updater (SAM-DEV V1.2)
# File: Update.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# Standard Contract (SAM-DEV V1.2 Section 5, 9 & 10):
#   - Verifies clean Git state and fetches target commit/release
#   - Stages dependencies (npm ci) and production build in isolated Staging directory
#   - Performs Read-Only Database Compatibility Audit (NEVER auto-migrates or drops DB)
#   - Backs up current known-good Application Release and Config before stopping service
#   - Stops ONLY ProcurementStandalone service
#   - Activates new release and starts service
#   - Verifies HTTPS, /api/Procurement/health/ready, and /api/Procurement/health/version
#   - Automatically rolls back Application Release if verification fails (never rolls back DB)
# =============================================================================

param(
    [string]$TargetCommit   = "",
    [switch]$CheckOnly,
    [switch]$DryRun,
    [string]$ServiceName    = "ProcurementStandalone",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$BackupRoot     = "D:\Backups\Procurement",
    [string]$StagingRoot    = "D:\Deployments\Procurement",
    [string]$HostIp         = "10.2.0.23",
    [int]$Port              = 4102,
    [string]$NodeRuntimeExe = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe"
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== [SAM-DEV V1.2] Updating Samchuk Hospital Procurement Standalone ===" -ForegroundColor Cyan

if (Test-Path $NodeRuntimeExe) {
    $runtimeDir = Split-Path -Parent $NodeRuntimeExe
    $env:PATH = "$runtimeDir;$env:PATH"
}

$deployScript = Join-Path $PSScriptRoot "deployment\Deploy_Procurement.ps1"
if (-not (Test-Path $deployScript)) {
    throw "[FAIL-CLOSED] Missing deployment pipeline script at $deployScript"
}

$deployArgs = @{
    Update      = $true
    ServiceName = $ServiceName
    InstallRoot = $InstallRoot
    BackupRoot  = $BackupRoot
    StagingRoot = $StagingRoot
    HostIp      = $HostIp
    Port        = $Port
}
if ($TargetCommit) { $deployArgs["TargetCommit"] = $TargetCommit }
if ($CheckOnly)    { $deployArgs["CheckOnly"]    = $true }
if ($DryRun)       { $deployArgs["DryRun"]       = $true }

& $deployScript @deployArgs
Assert-NativeExitCode "Deploy_Procurement.ps1 -Update"

Write-Host "=== [UPDATE SUCCESS] ProcurementStandalone updated and verified healthy on Port $Port ===" -ForegroundColor Green
exit 0
