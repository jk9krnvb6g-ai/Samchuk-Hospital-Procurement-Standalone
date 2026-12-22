# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Restore.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Reference: Preserves PROCUREMENT_ENV_FILE at D:\WebApps\Procurement\Config\.env.production
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Restore / P0-02 Config Preservation):
#   - คงความเข้ากันได้กับ V1.1/V1.2 Restore.ps1 โดยเรียกใช้กลไกย้อนกลับและตรวจสอบ
#     ความสมบูรณ์จาก PowerShell/Rollback.ps1
#   - รักษา Config\.env.production, Database Target, Credentials, HTTPS Certificate
#     และ Safety Flags ปัจจุบันเสมอ (ห้ามนำ .env.production เก่ามาทับ Config ปัจจุบัน)
# =============================================================================

param(
    [string]$BackupDirectory = "",
    [string]$TargetCommit    = "",
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$NodeRuntimeExe  = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe"
)

$ErrorActionPreference = "Stop"

$rollbackScript = Join-Path $PSScriptRoot "Rollback.ps1"
if (-not (Test-Path $rollbackScript)) {
    throw "[FAIL-CLOSED] ไม่พบสคริปต์ '$rollbackScript'"
}

$rbArgs = @{
    ServiceName    = $ServiceName
    InstallRoot    = $InstallRoot
    BackupRoot     = $BackupRoot
    HostIp         = $HostIp
    Port           = $Port
    NodeRuntimeExe = $NodeRuntimeExe
}
if ($BackupDirectory) { $rbArgs["BackupDirectory"] = $BackupDirectory }
if ($TargetCommit)    { $rbArgs["TargetCommit"]    = $TargetCommit }
if ($Force)           { $rbArgs["Force"]           = $true }

& $rollbackScript @rbArgs
if ($LASTEXITCODE -ne 0) {
    throw "[FAIL-CLOSED] Restore/Rollback ล้มเหลว (Exit Code: $LASTEXITCODE)"
}
exit 0
