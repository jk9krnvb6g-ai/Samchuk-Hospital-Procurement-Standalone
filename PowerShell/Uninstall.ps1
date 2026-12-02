# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Uninstall.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Uninstall Service):
#   - หยุดและถอนการลงทะเบียนเฉพาะ Windows Service 'ProcurementStandalone'
#   - ลบ Scheduled Task 'ProcurementStandaloneUpdater' (หากมี)
#   - ห้ามลบฐานข้อมูล, Config (D:\WebApps\Procurement\Config),
#     ใบรับรอง HTTPS (D:\WebApps\Procurement\Certs) หรือชุดสำรองข้อมูล (D:\Backups\Procurement)
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$TaskName    = "ProcurementStandaloneUpdater",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [int]$Port           = 4102,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] คำสั่งล้มเหลวระหว่าง '$Context' (Exit Code: $LASTEXITCODE)"
    }
}

Write-Host "=== [SAM-DEV V1.3] ถอนการติดตั้งบริการ '$ServiceName' (รักษาฐานข้อมูล, Config, Certs และ Backups) ===" -ForegroundColor Cyan

if (-not $Force) {
    $confirm = Read-Host "ยืนยันการถอนการติดตั้งบริการ '$ServiceName' หรือไม่? (ข้อมูลและ Config จะไม่ถูกลบ) พิมพ์ YES เพื่อยืนยัน"
    if ($confirm.Trim().ToUpper() -ne "YES") {
        Write-Host "[ยกเลิก / CANCELLED] ยกเลิกการถอนการติดตั้งบริการ" -ForegroundColor Yellow
        exit 1
    }
}

# 1. ลบ Independent Updater Scheduled Task หากเคยลงทะเบียนไว้
$taskCheck = & schtasks.exe /Query /TN $TaskName 2>$null
if ($LASTEXITCODE -eq 0) {
    & schtasks.exe /Delete /TN $TaskName /F | Out-Null
    Assert-NativeExitCode "schtasks.exe /Delete $TaskName"
    Write-Host "ลบ Scheduled Task: $TaskName เรียบร้อยแล้ว" -ForegroundColor Green
}

# 2. หยุดและถอนการลงทะเบียนบริการผ่าน uninstall-windows-service.ps1
$appDir = "$InstallRoot\App"
$uninstScript = if (Test-Path "$appDir\scripts\uninstall-windows-service.ps1") {
    "$appDir\scripts\uninstall-windows-service.ps1"
} else {
    Join-Path $PSScriptRoot "..\scripts\uninstall-windows-service.ps1"
}

if (Test-Path $uninstScript) {
    & $uninstScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "uninstall-windows-service.ps1"
}

Write-Host "=== [UNINSTALL COMPLETE] ถอนการลงทะเบียนบริการ '$ServiceName' สำเร็จ (ฐานข้อมูล, '$InstallRoot\Config', '$InstallRoot\Certs' และ '$BackupRoot' ถูกรักษาไว้อย่างปลอดภัย) ===" -ForegroundColor Green
exit 0
