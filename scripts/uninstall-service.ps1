# =============================================================================
# Samchuk Hospital Procurement Standalone — WinSW Service Uninstaller Entry Point (V1.2)
# File: scripts/uninstall-service.ps1
# Standardized parameter contract forwarding to scripts/uninstall-windows-service.ps1 (P0-06)
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

& "$PSScriptRoot\uninstall-windows-service.ps1" `
    -ServiceName $ServiceName `
    -InstallRoot $InstallRoot `
    -Port $Port

if ($LASTEXITCODE -ne 0) {
    throw "uninstall-windows-service.ps1 failed with exit code $LASTEXITCODE"
}
exit 0
