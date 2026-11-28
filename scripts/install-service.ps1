# =============================================================================
# Samchuk Hospital Procurement Standalone — WinSW Service Installer Entry Point (V1.2)
# File: scripts/install-service.ps1
# Standardized parameter contract forwarding to scripts/install-windows-service.ps1 (P0-06)
# =============================================================================

param(
    [string]$ServiceName    = "ProcurementStandalone",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$BackupRoot     = "D:\Backups\Procurement",
    [int]$Port              = 4102,
    [string]$ServiceAccount = "NT AUTHORITY\LocalService",
    [string]$WinSwSource    = "D:\Installers\WinSW-x64.exe"
)

$ErrorActionPreference = "Stop"

& "$PSScriptRoot\install-windows-service.ps1" `
    -ServiceName $ServiceName `
    -InstallRoot $InstallRoot `
    -BackupRoot $BackupRoot `
    -Port $Port `
    -ServiceAccount $ServiceAccount `
    -WinSwSource $WinSwSource

if ($LASTEXITCODE -ne 0) {
    throw "install-windows-service.ps1 failed with exit code $LASTEXITCODE"
}
exit 0
