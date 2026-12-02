# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Restart.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Restart Service):
#   - ป้องกันการทำงานชนกับ Install / Update / Rollback ด้วย Operation Lock
#   - แจ้งเตือน Downtime และขอการยืนยันจากผู้ดูแลระบบก่อน Restart (ยกเว้นระบุ -Force)
#   - Restart เฉพาะบริการ ProcurementStandalone เท่านั้น (ไม่กระทบ Sam_Att หรือบริการอื่น)
#   - ตรวจสอบ HTTPS Health Check (/health/live, /health/ready, /health/version, /Procurement/) หลัง Restart
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$HostIp      = "10.2.0.23",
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

$configDir = "$InstallRoot\Config"
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null

try {
    try {
        $lockStream = [System.IO.File]::Open(
            $lockFilePath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
        $lockPayload = (@{
            operation = "RESTART"
            service   = $ServiceName
            pid       = $PID
            user      = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
            startedAt = (Get-Date).ToString("o")
        } | ConvertTo-Json -Compress)
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $lockStream.Write($bytes, 0, $bytes.Length)
        $lockStream.Flush()
    } catch {
        throw "[FAIL-CLOSED] มีงานติดตั้ง อัปเดต ย้อนกลับ หรือรีสตาร์ทอื่นกำลังทำงานอยู่ ($lockFilePath) กรุณารอให้เสร็จสิ้นก่อน"
    }

    Write-Host "============================================================================" -ForegroundColor Cyan
    Write-Host "  [SAM-DEV V1.3] รีสตาร์ทบริการระบบทะเบียนคุมพัสดุ (Restart Service)" -ForegroundColor Cyan
    Write-Host "  Target Service : $ServiceName (Port $Port)" -ForegroundColor Cyan
    Write-Host "  หมายเหตุ       : กระทบเฉพาะ $ServiceName ไม่กระทบระบบ Sam_Att หรือบริการอื่น" -ForegroundColor Cyan
    Write-Host "============================================================================" -ForegroundColor Cyan

    if (-not $Force) {
        $confirm = Read-Host "ยืนยันการรีสตาร์ทบริการ '$ServiceName' ชั่วคราวหรือไม่? พิมพ์ YES เพื่อยืนยัน"
        if ($confirm.Trim().ToUpper() -ne "YES") {
            Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการรีสตาร์ทบริการ" -ForegroundColor Yellow
            exit 1
        }
    }

    $appDir = "$InstallRoot\App"
    $stopScript = if (Test-Path "$appDir\scripts\stop-service.ps1") { "$appDir\scripts\stop-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\stop-service.ps1" }
    $startScript = if (Test-Path "$appDir\scripts\start-service.ps1") { "$appDir\scripts\start-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\start-service.ps1" }
    $healthScript = if (Test-Path "$appDir\scripts\check-health.ps1") { "$appDir\scripts\check-health.ps1" } else { Join-Path $PSScriptRoot "..\scripts\check-health.ps1" }

    Write-Host "[1/3] กำลังหยุดบริการ '$ServiceName'..." -ForegroundColor Cyan
    & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "stop-service.ps1"
    Start-Sleep -Seconds 2

    Write-Host "[2/3] กำลังเริ่มต้นบริการ '$ServiceName'..." -ForegroundColor Cyan
    & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "start-service.ps1"
    Start-Sleep -Seconds 3

    Write-Host "[3/3] กำลังตรวจสอบ HTTPS Health Check หลังรีสตาร์ท..." -ForegroundColor Cyan
    & $healthScript -ServiceName $ServiceName -InstallRoot $InstallRoot -HostIp $HostIp -Port $Port
    Assert-NativeExitCode "check-health.ps1"

    Write-Host "=== [RESTART SUCCESS] รีสตาร์ทบริการ '$ServiceName' และตรวจสอบ Health Check สำเร็จ ===" -ForegroundColor Green
    exit 0
} finally {
    if ($lockStream) {
        $lockStream.Close()
        $lockStream.Dispose()
    }
    if (Test-Path $lockFilePath) {
        Remove-Item -Path $lockFilePath -Force -ErrorAction SilentlyContinue
    }
}
