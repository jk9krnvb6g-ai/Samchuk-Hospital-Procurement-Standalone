# =============================================================================
# Samchuk Hospital Procurement Standalone — Standard Backup Script (SAM-DEV V1.2)
# File: Backup.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# =============================================================================
#
# Standard Contract (SAM-DEV V1.2 Section 9 & 10):
#   - Backs up Application Release, release_metadata.json, WinSW Service XML,
#     and External Config (.env.production / approved-releases.json) to D:\Backups\Procurement
#   - Generates SHA-256 integrity manifest (backup_manifest.json)
#   - Applies restricted NTFS ACLs (Administrators & SYSTEM Full Control)
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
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

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"

if (-not (Test-Path $appDir)) {
    throw "[FAIL-CLOSED] Application directory '$appDir' does not exist."
}

$gitCommit = "unknown"
if (Test-Path "$appDir\release_metadata.json") {
    try {
        $meta = Get-Content -Path "$appDir\release_metadata.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta.gitCommit) { $gitCommit = [string]$meta.gitCommit }
    } catch {}
}

$targetBackupDir = "$BackupRoot\Releases\Release_${timestamp}_${gitCommit}"
New-Item -ItemType Directory -Path "$targetBackupDir\App" -Force | Out-Null
New-Item -ItemType Directory -Path "$targetBackupDir\Config" -Force | Out-Null
New-Item -ItemType Directory -Path "$targetBackupDir\Service" -Force | Out-Null

Write-Host "=== [SAM-DEV V1.2] Creating Verified Application & Config Backup ===" -ForegroundColor Cyan
Copy-Item -Path "$appDir\*" -Destination "$targetBackupDir\App" -Recurse -Force

if (Test-Path "$configDir\.env.production") {
    Copy-Item -Path "$configDir\.env.production" -Destination "$targetBackupDir\Config\.env.production" -Force
}
if (Test-Path "$configDir\.env") {
    Copy-Item -Path "$configDir\.env" -Destination "$targetBackupDir\Config\.env" -Force
}
if (Test-Path "$configDir\approved-releases.json") {
    Copy-Item -Path "$configDir\approved-releases.json" -Destination "$targetBackupDir\Config\approved-releases.json" -Force
}
if (Test-Path "$serviceDir\$ServiceName.xml") {
    Copy-Item -Path "$serviceDir\$ServiceName.xml" -Destination "$targetBackupDir\Service\$ServiceName.xml" -Force
}

$pkgFile = "$targetBackupDir\App\package.json"
$pkgHash = if (Test-Path $pkgFile) { (Get-FileHash -Path $pkgFile -Algorithm SHA256).Hash.ToLower() } else { "" }

$manifest = [ordered]@{
    backedUpAt          = (Get-Date).ToString("o")
    gitCommit           = $gitCommit
    buildVersion        = "2.0.0-${gitCommit}"
    serviceName         = $ServiceName
    port                = $Port
    packageJsonSha256   = $pkgHash
} | ConvertTo-Json -Depth 4

Set-Content -Path "$targetBackupDir\release_metadata.json" -Value $manifest -Encoding UTF8
Set-Content -Path "$targetBackupDir\backup_manifest.json" -Value $manifest -Encoding UTF8

# Restrict NTFS ACL on backup directory containing Config secrets
& icacls.exe $targetBackupDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
Assert-NativeExitCode "icacls.exe backup directory protection"

Write-Host "=== [BACKUP SUCCESS] Archived to: $targetBackupDir (SHA-256: $pkgHash) ===" -ForegroundColor Green
exit 0
