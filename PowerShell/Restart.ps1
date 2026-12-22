# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Restart.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Restart Service — P0-01, P0-03, P0-04):
#   1. P0-04 Operation Lock:
#      - ป้องกันการทำงานชนกับ Install / Update / Rollback / Backup ด้วย Operation Lock
#      - ปล่อยหรือลบ Lock ได้เฉพาะโปรเซสเจ้าของ Lock ($ownsLock -and ownerId ตรงกัน) เท่านั้น
#      - หากพบ Lock ค้าง จะแจ้งข้อมูลเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock อัตโนมัติ
#   2. P0-01 Privilege Separation:
#      - ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   3. Restart เฉพาะบริการ ProcurementStandalone เท่านั้น (ไม่กระทบ Sam_Att หรือบริการอื่น)
#      ตรวจสอบผล Stop Service (Stopped & Port 4102 ว่าง) ก่อน Start และตรวจ HTTPS Health Check หลัง Restart
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$HostIp      = "10.2.0.23",
    [int]$Port           = 4102,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

function Read-ExistingLockSummary {
    param([string]$LockPath)
    if (-not (Test-Path $LockPath)) { return "ไม่พบไฟล์ล็อก" }
    $fs = $null
    try {
        $fs = [System.IO.File]::Open($LockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
        $raw = $sr.ReadToEnd()
        $obj = $raw | ConvertFrom-Json
        return "Operation=$($obj.operation), OwnerId=$($obj.ownerId), PID=$($obj.pid), User=$($obj.user), StartedAt=$($obj.startedAt)"
    } catch {
        return "ไม่สามารถอ่านรายละเอียดไฟล์ล็อกได้ ($LockPath)"
    } finally {
        if ($fs) { $fs.Dispose() }
    }
}

$configDir = "$InstallRoot\Config"
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null
$ownsLock = $false
$lockOwnerId = [guid]::NewGuid().ToString()

try {
    if (Test-Path $lockFilePath) {
        $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: พบไฟล์ล็อกการทำงานค้างอยู่ที่ '$lockFilePath' ($lockSummary) กรุณาตรวจสอบเจ้าของ Lock ก่อนดำเนินการ ห้ามลบไฟล์ล็อกอัตโนมัติ"
    }
    try {
        $lockStream = [System.IO.File]::Open(
            $lockFilePath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::Read
        )
        $lockPayload = (@{
            ownerId   = $lockOwnerId
            operation = "RESTART"
            service   = $ServiceName
            pid       = $PID
            user      = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
            startedAt = (Get-Date).ToString("o")
        } | ConvertTo-Json -Compress)
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $lockStream.Write($bytes, 0, $bytes.Length)
        $lockStream.Flush()
        $ownsLock = $true
    } catch {
        $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: มีงานอื่นกำลังทำงานอยู่ ($lockSummary) กรุณารอให้เสร็จสิ้นก่อน"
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

    # 1. หยุดเฉพาะบริการ ProcurementStandalone และตรวจสอบว่า Stopped จริง
    Write-Host "[1/3] กำลังหยุดบริการ '$ServiceName'..." -ForegroundColor Cyan
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) {
        throw "[FAIL-CLOSED] ไม่พบบริการ Windows Service '$ServiceName'"
    }
    if ($svc.Status -ne 'Stopped') {
        Stop-Service -Name $ServiceName -Force
        $svc.WaitForStatus('Stopped', (New-TimeSpan -Seconds 30))
    }
    $svcAfterStop = Get-Service -Name $ServiceName
    if ($svcAfterStop.Status -ne 'Stopped') {
        throw "[FAIL-CLOSED] บริการ '$ServiceName' ยังไม่หยุดทำงาน (Status: $($svcAfterStop.Status))"
    }

    $portWaitDeadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $portWaitDeadline) {
        $listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) { break }
        Start-Sleep -Milliseconds 500
    }

    # 2. เริ่มต้นบริการ ProcurementStandalone
    Write-Host "[2/3] กำลังเริ่มต้นบริการ '$ServiceName'..." -ForegroundColor Cyan
    $portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($portConn) {
        throw "[FAIL-CLOSED] พอร์ต $Port ถูกใช้งานโดย PID $($portConn[0].OwningProcess) ก่อนเริ่มบริการ '$ServiceName'"
    }
    Start-Service -Name $ServiceName
    $svc.WaitForStatus('Running', (New-TimeSpan -Seconds 30))
    Start-Sleep -Seconds 3

    # 3. ตรวจสอบ HTTPS Health Check หลังรีสตาร์ทโดยไม่เรียกสคริปต์ใน $InstallRoot\App
    Write-Host "[3/3] กำลังตรวจสอบ HTTPS Health Check หลังรีสตาร์ท..." -ForegroundColor Cyan
    $baseUrl = "https://${HostIp}:${Port}"
    $liveRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/live" -Method Get -TimeoutSec 10
    if ($liveRes.status -ne "UP" -or $liveRes.service -ne $ServiceName) {
        throw "[HEALTH FAIL] /api/Procurement/health/live ตอบกลับผิดปกติ"
    }
    $readyRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/ready" -Method Get -TimeoutSec 10
    if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
        throw "[HEALTH FAIL] /api/Procurement/health/ready ไม่พร้อมใช้งาน"
    }
    $feRes = Invoke-WebRequest -Uri "$baseUrl/Procurement/" -Method Get -UseBasicParsing -TimeoutSec 10
    if ($feRes.StatusCode -ne 200) {
        throw "[HEALTH FAIL] หน้าเว็บ /Procurement/ ตอบกลับ HTTP $($feRes.StatusCode)"
    }

    Write-Host "=== [RESTART SUCCESS] รีสตาร์ทบริการ '$ServiceName' และตรวจสอบ Health Check สำเร็จ ===" -ForegroundColor Green
    exit 0
} finally {
    if ($ownsLock) {
        if ($lockStream) {
            try {
                $lockStream.Close()
                $lockStream.Dispose()
            } catch {}
        }
        if (Test-Path $lockFilePath) {
            try {
                $verifyRaw = [System.IO.File]::ReadAllText($lockFilePath, [System.Text.Encoding]::UTF8)
                $verifyObj = $verifyRaw | ConvertFrom-Json
                if ($verifyObj.ownerId -eq $lockOwnerId) {
                    Remove-Item -Path $lockFilePath -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }
}
