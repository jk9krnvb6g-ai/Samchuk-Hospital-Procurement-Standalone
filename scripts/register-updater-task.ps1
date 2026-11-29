# =============================================================================
# Samchuk Hospital Procurement Standalone — Register Independent Updater Scheduled Task
# File: scripts/register-updater-task.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# Standard: SAM-DEV V1.2 Section 6 (Independent Background Updater)
# =============================================================================

param(
    [string]$TaskName    = "ProcurementStandaloneUpdater",
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

function Assert-TaskExitCode {
    param([string]$Step)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Step' with Exit Code $LASTEXITCODE."
    }
}

$updaterScript = "$InstallRoot\App\scripts\invoke-independent-updater.ps1"
if (-not (Test-Path $updaterScript)) {
    $updaterScript = Join-Path $PSScriptRoot "invoke-independent-updater.ps1"
}

Write-Host "=== Registering Independent Background Updater Task ($TaskName) ===" -ForegroundColor Cyan

# Ensure approved-releases.json template exists in Config (controlled by OS Administrator)
$configDir = "$InstallRoot\Config"
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
$approvedPath = "$configDir\approved-releases.json"
if (-not (Test-Path $approvedPath)) {
    $initialAllowlist = @{
        approvedReleases = @()
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $approvedPath -Value $initialAllowlist -Encoding UTF8
    Write-Host "Initialized empty OS-Admin Approved Release Allowlist at: $approvedPath" -ForegroundColor Green
}

# Register Scheduled Task running under SYSTEM so it can stop/start ProcurementStandalone independently
$taskCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$updaterScript`" -ServiceName `"$ServiceName`" -InstallRoot `"$InstallRoot`" -BackupRoot `"$BackupRoot`" -Port $Port"

& schtasks.exe /Create /TN $TaskName /TR $taskCmd /SC ONEVENT /EC Application /MO "*[System[Provider[@Name='ProcurementUpdater'] and EventID=4102]]" /RU "SYSTEM" /RL HIGHEST /F | Out-Null
Assert-TaskExitCode "schtasks.exe /Create $TaskName"

Write-Host "Registered Independent Updater Scheduled Task '$TaskName' successfully." -ForegroundColor Green
exit 0
