# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Installer (SAM-DEV V1.2)
# File: Install.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Database: MariaDB 10.11 (10.1.0.201:3306)
# =============================================================================
#
# Standard Contract (SAM-DEV V1.2 Section 8, 9 & 10):
#   - Verifies Pinned Node.js Runtime (D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe)
#   - Never overwrites existing .env.production or HTTPS Certificates
#   - Preserves AUTO_MIGRATE=false, AUTO_BACKFILL=false, SKIP_INITIAL_SEED=true,
#     ALLOW_SQLITE_FALLBACK=false, USE_MOCK_DATA=false, BUILTIN_SYSTEM_UPDATE_ENABLED=false
#   - Delegates full 13-step staging build, read-only DB schema audit, WinSW service registration,
#     and post-start health check to deployment\Deploy_Procurement.ps1 -Install
# =============================================================================

param(
    [string]$ServiceName    = "ProcurementStandalone",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$BackupRoot     = "D:\Backups\Procurement",
    [string]$StagingRoot    = "D:\Deployments\Procurement",
    [string]$HostIp         = "10.2.0.23",
    [int]$Port              = 4102,
    [string]$NodeRuntimeExe = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [switch]$RegisterUpdaterTask
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== [SAM-DEV V1.2] Installing Samchuk Hospital Procurement Standalone ===" -ForegroundColor Cyan

# 1. Create standard directory layout without touching existing Config or Certs
$dirs = @(
    "$InstallRoot\App",
    "$InstallRoot\Config",
    "$InstallRoot\Config\update-queue",
    "$InstallRoot\Runtime",
    "$InstallRoot\Service",
    "$InstallRoot\Certs",
    "$InstallRoot\Logs",
    "$InstallRoot\Logs\Service",
    "$BackupRoot\Releases",
    "$BackupRoot\Application"
)
foreach ($d in $dirs) {
    if (-not (Test-Path $d)) {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

# 2. Verify Pinned Node.js Runtime exists (Never substitute global runtime silently)
if (-not (Test-Path $NodeRuntimeExe)) {
    throw "[FAIL-CLOSED] Pinned Node.js runtime not found at '$NodeRuntimeExe'. Please extract node-v22.23.5-win-x64 into '$InstallRoot\Runtime\node-v22.23.5-win-x64'."
}
$runtimeDir = Split-Path -Parent $NodeRuntimeExe
$env:PATH = "$runtimeDir;$env:PATH"
$nodeVer = & $NodeRuntimeExe -v
Assert-NativeExitCode "Pinned Node.js runtime verification"
Write-Host "Verified Pinned Node.js Runtime: $NodeRuntimeExe ($nodeVer)" -ForegroundColor Green

# 3. Protect Existing Configuration (.env.production) — NEVER Overwrite Existing Config!
$envProdPath = "$InstallRoot\Config\.env.production"
$envLegacyPath = "$InstallRoot\Config\.env"
if (Test-Path $envProdPath) {
    Write-Host "Preserving existing configuration file: $envProdPath (Never overwritten)" -ForegroundColor Green
} elseif (Test-Path $envLegacyPath) {
    Copy-Item -Path $envLegacyPath -Destination $envProdPath -Force
    Write-Host "Migrated existing $envLegacyPath to $envProdPath without overwriting values." -ForegroundColor Green
} else {
    $examplePath = Join-Path $PSScriptRoot ".env.example"
    if (Test-Path $examplePath) {
        Copy-Item -Path $examplePath -Destination $envProdPath
        Write-Host "Created initial template at $envProdPath from .env.example. Please configure DB credentials before running in production." -ForegroundColor Yellow
    } else {
        throw "[FAIL-CLOSED] Missing production configuration at $envProdPath."
    }
}

# 4. Initialize OS-Admin Approved Release Allowlist if not present (Never overwrite existing allowlist)
$approvedFile = "$InstallRoot\Config\approved-releases.json"
if (-not (Test-Path $approvedFile)) {
    $initJson = @{ approvedReleases = @() } | ConvertTo-Json -Depth 4
    Set-Content -Path $approvedFile -Value $initJson -Encoding UTF8
    Write-Host "Initialized OS-Admin Approved Release Allowlist: $approvedFile" -ForegroundColor Green
}

# 5. Execute 13-Step Validated Install Pipeline (Preflight -> Staging -> npm ci -> Build -> Read-Only DB Audit -> Service -> Health Check)
$deployScript = Join-Path $PSScriptRoot "deployment\Deploy_Procurement.ps1"
& $deployScript -Install -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -StagingRoot $StagingRoot -HostIp $HostIp -Port $Port
Assert-NativeExitCode "Deploy_Procurement.ps1 -Install"

# 6. Optionally register Independent Background Updater Scheduled Task if requested by OS Admin
if ($RegisterUpdaterTask) {
    $regTaskScript = Join-Path $PSScriptRoot "scripts\register-updater-task.ps1"
    & $regTaskScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port
    Assert-NativeExitCode "register-updater-task.ps1"
}

Write-Host "=== [INSTALL SUCCESS] Service '$ServiceName' is running on https://${HostIp}:${Port}/Procurement/ ===" -ForegroundColor Green
exit 0
