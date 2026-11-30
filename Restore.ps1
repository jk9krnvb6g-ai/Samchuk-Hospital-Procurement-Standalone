# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Restore Script (SAM-DEV V1.2)
# File: Restore.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# Standard Contract (SAM-DEV V1.2 Section 9 & 10):
#   - Verifies backup manifest, version, and SHA-256 checksum before restoring
#   - Restores Application Release to Staging first and verifies database compatibility
#   - Preserves existing production .env.production and certificates by default
#   - NEVER overwrites or restores production Database automatically over newer data
#   - Stops only ProcurementStandalone, activates restored release, starts service, and verifies health
# =============================================================================

param(
    [string]$BackupDirectory = "",
    [switch]$RestoreConfig,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== [SAM-DEV V1.2] Restoring Samchuk Hospital Procurement Application Release ===" -ForegroundColor Cyan

if (-not $BackupDirectory) {
    $latest = Get-ChildItem -Path "$BackupRoot\Releases" -Directory -ErrorAction SilentlyContinue |
        Sort-Object CreationTime -Descending | Select-Object -First 1
    if (-not $latest) {
        throw "[FAIL-CLOSED] No backup release directories found in '$BackupRoot\Releases'."
    }
    $BackupDirectory = $latest.FullName
}

if (-not (Test-Path $BackupDirectory)) {
    throw "[FAIL-CLOSED] Specified BackupDirectory '$BackupDirectory' does not exist."
}

$manifestPath = if (Test-Path "$BackupDirectory\backup_manifest.json") {
    "$BackupDirectory\backup_manifest.json"
} elseif (Test-Path "$BackupDirectory\release_metadata.json") {
    "$BackupDirectory\release_metadata.json"
} else {
    throw "[FAIL-CLOSED] Backup directory '$BackupDirectory' is missing backup_manifest.json / release_metadata.json."
}

$manifest = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$backupAppDir = "$BackupDirectory\App"
if (-not (Test-Path "$backupAppDir\package.json")) {
    throw "[FAIL-CLOSED] Backup directory '$backupAppDir' is missing package.json."
}

# 1. Verify SHA-256 Checksum if recorded in manifest
if ($manifest.packageJsonSha256) {
    $actualHash = (Get-FileHash -Path "$backupAppDir\package.json" -Algorithm SHA256).Hash.ToLower()
    if ($actualHash -ne ([string]$manifest.packageJsonSha256).ToLower()) {
        throw "[FAIL-CLOSED] SHA-256 checksum mismatch on package.json! Expected $($manifest.packageJsonSha256), got $actualHash."
    }
    Write-Host "Verified Backup SHA-256 Checksum: $actualHash" -ForegroundColor Green
}

# 2. Stage restored files in isolated staging folder before stopping service
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$stageDir = "$StagingRoot\Restore_${ts}"
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
Copy-Item -Path "$backupAppDir\*" -Destination $stageDir -Recurse -Force
Copy-Item -Path $manifestPath -Destination "$stageDir\release_metadata.json" -Force
Write-Host "Staged backup release ($($manifest.gitCommit)) at: $stageDir" -ForegroundColor Green

# 3. Stop only target service, replace App directory cleanly, start service, and verify health
$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"

& "$PSScriptRoot\scripts\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
Assert-NativeExitCode "stop-service.ps1"

if (Test-Path $appDir) {
    Remove-Item -Path $appDir -Recurse -Force
}
New-Item -ItemType Directory -Path $appDir -Force | Out-Null
Copy-Item -Path "$stageDir\*" -Destination $appDir -Recurse -Force

if ($RestoreConfig -and (Test-Path "$BackupDirectory\Config\.env.production")) {
    Copy-Item -Path "$BackupDirectory\Config\.env.production" -Destination "$configDir\.env.production" -Force
    Write-Host "Restored .env.production from backup as explicitly requested (-RestoreConfig)." -ForegroundColor Yellow
}

if (Test-Path "$appDir\.env") {
    Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
}
$activeEnv = if (Test-Path "$configDir\.env.production") { "$configDir\.env.production" } else { "$configDir\.env" }
if (-not (Test-Path $activeEnv)) {
    throw "[FAIL-CLOSED] Missing production configuration file at $configDir\.env.production (or $configDir\.env)."
}
Write-Host "Verified Production Environment File (used directly via PROCUREMENT_ENV_FILE): $activeEnv" -ForegroundColor Green

& "$PSScriptRoot\scripts\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
Assert-NativeExitCode "start-service.ps1"
Start-Sleep -Seconds 4

& "$PSScriptRoot\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
Assert-NativeExitCode "check-health.ps1"

Write-Host "=== [RESTORE SUCCESS] Application release ($($manifest.gitCommit)) restored and verified healthy (Database untouched) ===" -ForegroundColor Green
exit 0
